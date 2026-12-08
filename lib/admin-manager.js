"use strict";

var crypto = require("crypto");
var dns = require("dns");
var net = require("net");
var https = require("https");
var http = require("http");
var ipaddr = require("ipaddr.js");
var publicIpPolicy = require("./public-ip-policy.js");
var publicDnsLookup = publicIpPolicy.createPublicLookup(dns.lookup);

var DEFAULT_ADMIN_PASSWORD = "ibossadmin";

function sha256Hex(str) {
  return crypto.createHash("sha256").update(String(str)).digest("hex");
}

function safeEqual(a, b) {
  var bufA = crypto.createHash("sha256").update(String(a)).digest();
  var bufB = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeIp(rawIp) {
  if (!rawIp) return "127.0.0.1";
  var first = String(rawIp).split(",")[0].trim();
  if (first.indexOf("::ffff:") === 0) {
    return first.slice(7);
  }
  if (first === "::1") {
    return "127.0.0.1";
  }
  return first || "127.0.0.1";
}

// Returns the normalized address only when it really is an IP literal.
// Header-derived values are attacker-controlled, so anything else ("__proto__",
// "unknown", hostnames, ...) must never reach the IP-keyed buckets.
function normalizeIpOrNull(rawIp) {
  if (rawIp === undefined || rawIp === null) return null;
  var candidate = normalizeIp(rawIp);
  return net.isIP(candidate) ? candidate : null;
}

// Chat authors are shown to every other user, so the display name must not
// reveal part of the poster's IP address (the last octet used to be used
// verbatim). Derive a stable pseudonym from a per-process random key instead:
// consistent for the length of the process, but not reversible to an address
// and not correlatable across restarts.
var chatPseudonymKey = crypto.randomBytes(32);

function chatPseudonym(ip) {
  return crypto
    .createHmac("sha256", chatPseudonymKey)
    .update(String(ip || ""))
    .digest("hex")
    .slice(0, 6);
}

// Admin-supplied URLs that end up in a browser navigation or an outbound
// request (LootLabs unlock link, Discord webhook) must be absolute http(s)
// URLs. Anything else - most importantly "javascript:" and "data:" - is
// dropped, including values arriving through imported cloud state.
function sanitizeExternalUrl(value, maxLen) {
  var raw = String(value === undefined || value === null ? "" : value)
    .trim()
    .slice(0, maxLen || 500);
  if (!raw) return "";
  if (!/^https?:\/\/[^\s]+$/i.test(raw)) return "";
  try {
    // eslint-disable-next-line no-new
    new URL(raw);
  } catch (_err) {
    return "";
  }
  return raw;
}

function toIpAddr(rawIp) {
  try {
    return ipaddr.process(String(rawIp).replace(/^\[|\]$/g, ""));
  } catch (_err) {
    return null;
  }
}

function matchesCidr(addr, cidr) {
  if (!addr || !cidr) return false;
  var net = cidr[0];
  var prefixLen = cidr[1];
  if (addr.kind() === net.kind()) {
    return addr.match(net, prefixLen);
  }
  // ipaddr.process() converts IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) to
  // IPv4 objects, while parseCIDR("::ffff:192.0.2.0/120") yields an IPv6 CIDR.
  // Normalize IPv4-mapped IPv6 ranges (::ffff:0:0/96 and narrower) so mapped
  // CIDR bans and TRUSTED_PROXIES rules match both IPv4 and ::ffff: clients
  // without causing unrelated IPv6 ranges (e.g. ::/0) to match IPv4.
  if (
    addr.kind() === "ipv4" &&
    net.kind() === "ipv6" &&
    prefixLen >= 96 &&
    typeof net.isIPv4MappedAddress === "function" &&
    net.isIPv4MappedAddress()
  ) {
    return addr.toIPv4MappedAddress().match(net, prefixLen);
  }
  if (
    addr.kind() === "ipv6" &&
    net.kind() === "ipv4" &&
    typeof addr.isIPv4MappedAddress === "function" &&
    addr.isIPv4MappedAddress()
  ) {
    return addr.toIPv4Address().match(net, prefixLen);
  }
  return false;
}

// Builds a matcher for the configured trusted-proxy list. Forwarded headers
// are only honored when the immediate socket peer is one of these proxies;
// otherwise every client could spoof X-Forwarded-For / CF-Connecting-IP /
// X-Real-IP to dodge bans, rate limits, and brute-force lockouts.
function createTrustedProxyMatcher(trustedProxies) {
  var rules = [];
  var list = Array.isArray(trustedProxies)
    ? trustedProxies
    : String(trustedProxies || "").split(",");
  list.forEach(function (entry) {
    var raw = String(entry || "").trim();
    if (!raw) return;
    try {
      if (raw.indexOf("/") !== -1) {
        rules.push({ cidr: ipaddr.parseCIDR(raw) });
      } else {
        rules.push({ address: ipaddr.process(raw) });
      }
    } catch (_err) {
      // Ignore malformed entries rather than failing boot, but log a warning
      // so misconfigured TRUSTED_PROXIES entries do not fail silently.
      console.warn("[ibossbad] Ignoring malformed TRUSTED_PROXIES entry:", raw);
    }
  });
  return function isTrustedProxy(rawIp) {
    if (!rules.length || !rawIp) return false;
    var addr = toIpAddr(rawIp);
    if (!addr) return false;
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (rule.cidr) {
        if (matchesCidr(addr, rule.cidr)) {
          return true;
        }
      } else if (rule.address.toString() === addr.toString()) {
        return true;
      }
    }
    return false;
  };
}

function rawSocketIp(req) {
  return (
    (req && req.socket && req.socket.remoteAddress) ||
    (req && req.connection && req.connection.remoteAddress) ||
    ""
  );
}

// Created per admin manager (see createAdminManager) so forwarded headers are
// only honored for each instance's configured trusted proxy list.
function makeGetClientIp(trustedProxies) {
  var trustedProxyMatcher = createTrustedProxyMatcher(trustedProxies);
  return function getClientIp(req) {
    var sockRaw = rawSocketIp(req);
    if (trustedProxyMatcher(sockRaw)) {
      var headers = (req && req.headers) || {};
      var xff = headers["x-forwarded-for"];
      if (xff) {
        // Reverse proxies commonly *append* to X-Forwarded-For (nginx's
        // $proxy_add_x_forwarded_for), so the left-most entry is whatever the
        // client sent and can be spoofed at will. Walk from the right and
        // return the first hop that is not itself a trusted proxy; that is
        // the address the closest trusted proxy actually observed.
        var hops = String(xff)
          .split(",")
          .map(function (entry) {
            return entry.trim();
          })
          .filter(Boolean);
        for (var i = hops.length - 1; i >= 0; i--) {
          var hop = normalizeIpOrNull(hops[i]);
          if (!hop) continue; // malformed entries cannot identify a client
          if (!trustedProxyMatcher(hop)) return hop;
        }
        // Every hop is a trusted proxy: the left-most one is the origin.
        for (var j = 0; j < hops.length; j++) {
          var firstHop = normalizeIpOrNull(hops[j]);
          if (firstHop) return firstHop;
        }
      }
      // Cloudflare and nginx overwrite these headers rather than appending,
      // so a single validated value is trustworthy from a configured proxy.
      var cf = normalizeIpOrNull(headers["cf-connecting-ip"]);
      if (cf) return cf;
      var xr = normalizeIpOrNull(headers["x-real-ip"]);
      if (xr) return xr;
    }
    return normalizeIpOrNull(sockRaw) || "127.0.0.1";
  };
}

function extractDomain(urlStr) {
  try {
    return new URL(urlStr).hostname
      .toLowerCase()
      .replace(/\.+$/, "")
      .replace(/^www\./, "");
  } catch (_e) {
    return "";
  }
}

function postJsonWebhook(webhookUrl, payload) {
  if (!webhookUrl || !/^https?:\/\//i.test(webhookUrl)) return;
  var parsed;
  try {
    parsed = new URL(webhookUrl);
  } catch (_e) {
    return;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    return;
  }

  var client = parsed.protocol === "https:" ? https : http;
  var hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  var body = JSON.stringify(payload);
  var finished = false;
  var req = null;
  var timer = setTimeout(function () {
    finished = true;
    if (req) req.destroy();
  }, 5000);
  if (timer.unref) timer.unref();

  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
  }

  publicDnsLookup(hostname, { all: true }, function (dnsErr, addresses) {
    if (finished) return;
    if (dnsErr || !Array.isArray(addresses) || !addresses.length) {
      return finish();
    }

    try {
      req = client.request(
        {
          protocol: parsed.protocol,
          hostname: hostname,
          port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          timeout: 5000,
          agent: false,
          lookup: publicIpPolicy.createPinnedLookup(addresses[0]),
        },
        function (res) {
          res.on("error", finish);
          res.on("end", finish);
          res.resume();
        }
      );
      req.on("error", finish);
      req.on("timeout", function () {
        req.destroy();
      });
      req.write(body);
      req.end();
    } catch (_err) {
      finish();
    }
  });
}

function ipMatchesRule(clientIp, ruleIp) {
  if (!clientIp || !ruleIp) return false;
  var cleanRule = String(ruleIp).trim();
  var cleanClient = String(clientIp).trim();
  if (!cleanRule || !cleanClient) return false;

  // CIDR rules for both IPv4 and IPv6, matched through ipaddr.js so IPv6
  // bans and arbitrary prefix lengths work instead of silently no-oping.
  if (cleanRule.indexOf("/") !== -1) {
    var clientAddr = toIpAddr(cleanClient);
    if (!clientAddr) return false;
    try {
      var cidr = ipaddr.parseCIDR(cleanRule);
      return matchesCidr(clientAddr, cidr);
    } catch (_err) {
      return false;
    }
  }

  // Wildcard glob rules, matched segment-by-segment so "10.0.0.*" cannot
  // match across octet boundaries and IPv6 groups work too.
  if (cleanRule.indexOf("*") !== -1) {
    var separator = cleanRule.indexOf(":") !== -1 ? ":" : ".";
    var ruleParts = cleanRule.split(separator);
    var clientParts = cleanClient.split(separator);
    if (clientParts.length !== ruleParts.length) return false;
    for (var i = 0; i < ruleParts.length; i++) {
      if (ruleParts[i] === "*") continue;
      if (ruleParts[i].toLowerCase() !== clientParts[i].toLowerCase()) {
        return false;
      }
    }
    return true;
  }

  // Exact match, normalized so IPv4-mapped IPv6 forms compare equal.
  var ruleAddr = toIpAddr(cleanRule);
  var targetAddr = toIpAddr(cleanClient);
  if (!ruleAddr || !targetAddr) return cleanRule === cleanClient;
  return ruleAddr.toString() === targetAddr.toString();
}

function createAdminManager(opts) {
  opts = opts || {};
  var adminPassword =
    opts.adminPassword !== undefined
      ? String(opts.adminPassword)
      : process.env.ADMIN_PASSWORD || "ibossadmin";

  // Refuse to boot with a weak or publicly known ADMIN_PASSWORD in
  // production. The built-in default is especially dangerous because it is
  // committed in this source tree and protects bans, keys, lockdown and
  // remote commands. An explicit opt-out exists for test harnesses and local
  // experiments (IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD=1); non-production runs
  // only warn so existing development setups keep working.
  var weakPasswordAllowed =
    opts.allowWeakAdminPassword === true ||
    process.env.IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD === "1";
  var usesDefaultPassword = adminPassword === DEFAULT_ADMIN_PASSWORD;
  var passwordTooShort = String(adminPassword).length < 12;
  if ((usesDefaultPassword || passwordTooShort) && !weakPasswordAllowed) {
    var weakMsg = usesDefaultPassword
      ? "ADMIN_PASSWORD is still the built-in default."
      : "ADMIN_PASSWORD is shorter than 12 characters.";
    weakMsg +=
      " The admin password is the only guard on bans, keys, lockdown and remote commands.";
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        weakMsg +
          " Set a unique password of at least 12 characters. " +
          "Set IBOSSBAD_ALLOW_WEAK_ADMIN_PASSWORD=1 only for local testing."
      );
    }
    console.warn("[ibossbad] WARNING: " + weakMsg);
  }

  var envAdminEmails = String(
    opts.adminEmails !== undefined
      ? opts.adminEmails
      : process.env.ADMIN_EMAILS || ""
  )
    .split(",")
    .map(function (s) {
      return s.trim().toLowerCase();
    })
    .filter(Boolean);

  var supabaseUrl = (opts.supabaseUrl || "").replace(/\/+$/, "");
  var supabaseAnonKey = opts.supabaseAnonKey || "";
  var jsonRequest = opts.jsonRequest;

  var effectiveTrustedProxies =
    opts.trustedProxies !== undefined && opts.trustedProxies !== null
      ? opts.trustedProxies
      : ["127.0.0.1", "::1"];
  var getClientIp = makeGetClientIp(effectiveTrustedProxies);
  var trustedPeerMatcher = createTrustedProxyMatcher(effectiveTrustedProxies);

  // Shared with the proxy engine so X-Forwarded-Host/Proto are honored with
  // exactly the same trust policy as client-IP attribution.
  function isTrustedPeer(req) {
    return trustedPeerMatcher(rawSocketIp(req));
  }

  // Chat payloads returned to non-admin callers must not include the
  // poster's IP address (or any future moderation-only field).
  function publicChatMessage(msg) {
    return {
      id: msg.id,
      author: msg.author,
      role: msg.role,
      text: msg.text,
      createdAt: msg.createdAt,
    };
  }

  var state = {
    passcodeOverride: null, // null = use createApp initial passcode
    camouflageEnabled: false, // toggleable Study-App Front Door
    camouflageTrigger: "calculator", // typing passcode or Ctrl+Shift+U always works
    lockdownEnabled: false,
    lockdownMessage:
      "Server is temporarily in maintenance mode. Check back shortly.",
    banPageMessage:
      "Your IP address has been restricted by the instance administrator.",
    chatEnabled: true,
    rateLimitPerMin: 240,
    bruteForceMaxAttempts: 8,
    bruteForceBanMinutes: 15,
    whitelistMode: false,
    domainWhitelist: [
      "wikipedia.org",
      "duckduckgo.com",
      "neal.fun",
      "monkeygg2.github.io",
      "play2048.co",
    ],
    domainBlacklist: [],
    perTargetRules: Object.create(null), // key (ip or email/uid) -> { blockedDomains: [], rateLimit: 0, chatMuted: false }
    schedule: {
      enabled: false,
      startHour: 8,
      endHour: 15,
      action: "camouflage", // "camouflage" or "lockdown"
      timezone: "", // IANA zone; empty = SCHEDULE_TIMEZONE env or the server zone
    },
    lootlabs: {
      enabled: false,
      linkUrl: "",
      durationHours: 12,
    },
    discordWebhookUrl: "",
    ipBans: [], // { ip, reason, createdAt, expiresAt, auto }
    accessKeys: [], // { code, label, durationHours, maxUses, uses, createdAt, expiresAt, revoked }
    inviteLinks: [], // { code, label, durationHours, maxUses, uses, createdAt, expiresAt, revoked }
    motd: {
      id: "motd-1",
      enabled: false,
      title: "Welcome to Ibossbad",
      body: "",
      updatedAt: 0,
    },
    activePoll: null, // { id, question, options: [{ id, label, votes }], voters: Object.create(null), createdAt, closed }
    roles: Object.create(null), // emailOrUidLower -> "VIP" | "MOD" | "ADMIN"
    auditLog: [], // { id, action, target, ts }
    chatSlowModeSec: 0,
    chatBlockedWords: [],
    customGames: [], // { title, url, category, aliases, addedBy, createdAt }
    chatMessages: [], // { id, author, role, text, ip, createdAt }
    gameRequests: [], // { id, title, url, kind, notes, submittedBy, ip, status, createdAt }
    revokedSessionIds: Object.create(null), // sid -> timestamp
    broadcast: null, // { id, text, level, createdAt, expiresAt }
    massCloakEpoch: 0,
  };

  var accessLogs = []; // newest first, max 1500
  var activeSessions = Object.create(null); // sid -> { sid, uid, email, mode, role, ip, ua, currentUrl, engine, createdAt, lastSeen, expiresAt, frozen: null, queue: [] }
  // Client-keyed maps use null prototypes so a header-derived key such as
  // "__proto__" can never collide with Object.prototype members.
  var rateBuckets = Object.create(null); // ip -> { windowStart, count }
  var chatCooldownBuckets = Object.create(null); // key -> lastPostTs
  var failedAuthBuckets = Object.create(null); // ip -> { firstAt, count }
  var minuteTrafficBuckets = Object.create(null); // minuteEpoch -> count
  var totalRequestsServed = 0;

  // Listeners notified when sessions must be disconnected immediately (IP
  // ban, kick). The app registers a handler that destroys live WebSocket /
  // Wisp relay sockets so enforcement is not limited to future requests.
  var revocationListeners = [];
  function onSessionsRevoked(listener) {
    if (typeof listener === "function") revocationListeners.push(listener);
  }
  function emitSessionsRevoked(event) {
    revocationListeners.forEach(function (listener) {
      try {
        listener(event);
      } catch (_err) {
        // A broken listener must never break ban/kick enforcement.
      }
    });
  }

  // Cloud access-log writes are queued and flushed in batches instead of one
  // RPC (carrying the admin secret) per visited page.
  var pendingLogRows = [];
  var logFlushTimer = null;
  var logFlushInFlight = false;
  var logFlushWaiters = []; // callbacks queued behind an in-flight batch
  var batchLogRpcSupported = true;
  var logFlushIntervalMs = num(opts.logFlushIntervalMs, 5000, 250, 60000);
  var LOG_QUEUE_MAX = 500;
  var LOG_BATCH_MAX = 50;

  function cloudLogsEnabled() {
    return Boolean(
      jsonRequest && supabaseUrl && supabaseAnonKey && !isDefaultAdminSecret()
    );
  }

  function scheduleLogFlush() {
    if (logFlushTimer || !pendingLogRows.length) return;
    logFlushTimer = setTimeout(function () {
      logFlushTimer = null;
      flushAccessLogs();
    }, logFlushIntervalMs);
    if (logFlushTimer.unref) logFlushTimer.unref();
  }

  function sendLogRows(rows, cb) {
    if (!rows.length) return cb ? cb() : undefined;
    if (batchLogRpcSupported) {
      return jsonRequest(
        supabaseUrl + "/rest/v1/rpc/ibossbad_append_access_logs",
        {
          method: "POST",
          headers: {
            apikey: supabaseAnonKey,
            Authorization: "Bearer " + supabaseAnonKey,
          },
          body: { p_secret: adminPassword, p_entries: rows },
        },
        function (err, resp) {
          if (!err && resp && resp.status < 400) {
            return cb ? cb() : undefined;
          }
          // Older deployments only have the single-row RPC (its definition
          // predates this repository's bundled schema). Fall back only when
          // the batch endpoint itself is missing/incompatible (404/400), not
          // on transient 5xx or network errors that would amplify one failed
          // flush into dozens of redundant RPCs.
          if (resp && (resp.status === 404 || resp.status === 400)) {
            batchLogRpcSupported = false;
            return sendLogRowsOneByOne(rows, cb);
          }
          if (cb) cb();
        }
      );
    }
    return sendLogRowsOneByOne(rows, cb);
  }

  function sendLogRowsOneByOne(rows, cb) {
    var idx = 0;
    function next() {
      if (idx >= rows.length) return cb ? cb() : undefined;
      var row = rows[idx++];
      jsonRequest(
        supabaseUrl + "/rest/v1/rpc/ibossbad_append_access_log",
        {
          method: "POST",
          headers: {
            apikey: supabaseAnonKey,
            Authorization: "Bearer " + supabaseAnonKey,
          },
          body: {
            p_secret: adminPassword,
            p_ip: row.ip,
            p_user_label: row.user_label,
            p_user_mode: row.user_mode,
            p_engine: row.engine,
            p_target_url: row.target_url,
            p_domain: row.domain,
          },
        },
        function () {
          next();
        }
      );
    }
    next();
  }

  function flushAccessLogs(cb) {
    if (logFlushTimer) {
      clearTimeout(logFlushTimer);
      logFlushTimer = null;
    }
    if (!cloudLogsEnabled()) {
      pendingLogRows.length = 0;
      return cb ? cb() : undefined;
    }
    if (logFlushInFlight) {
      // A batch is already on the wire. Chain behind it so a graceful
      // shutdown waits for the in-flight send (and then drains the rest)
      // instead of exiting while rows are still being written.
      if (cb) logFlushWaiters.push(cb);
      return;
    }
    if (!pendingLogRows.length) {
      return cb ? cb() : undefined;
    }
    logFlushInFlight = true;
    var rows = pendingLogRows.splice(0, LOG_BATCH_MAX);
    sendLogRows(rows, function () {
      logFlushInFlight = false;
      var waiters = logFlushWaiters.splice(0, logFlushWaiters.length);
      var finish = function () {
        for (var i = 0; i < waiters.length; i++) {
          waiters[i]();
        }
        if (cb) cb();
      };
      if (pendingLogRows.length) {
        // An explicit callback (graceful shutdown) drains the whole queue.
        if (cb || waiters.length) return flushAccessLogs(finish);
        scheduleLogFlush();
        return;
      }
      finish();
    });
  }

  function stopLogFlushTimer() {
    if (logFlushTimer) {
      clearTimeout(logFlushTimer);
      logFlushTimer = null;
    }
  }

  function sendDiscordAlert(title, description, color) {
    if (!state.discordWebhookUrl) return;
    postJsonWebhook(state.discordWebhookUrl, {
      embeds: [
        {
          title: "Ibossbad Admin · " + title,
          description: String(description || "").slice(0, 1800),
          color: color || 3447003,
          timestamp: new Date().toISOString(),
        },
      ],
    });
  }

  function exportableState() {
    return {
      passcodeOverride: state.passcodeOverride,
      camouflageEnabled: state.camouflageEnabled,
      lockdownEnabled: state.lockdownEnabled,
      lockdownMessage: state.lockdownMessage,
      banPageMessage: state.banPageMessage,
      chatEnabled: state.chatEnabled,
      rateLimitPerMin: state.rateLimitPerMin,
      bruteForceMaxAttempts: state.bruteForceMaxAttempts,
      bruteForceBanMinutes: state.bruteForceBanMinutes,
      whitelistMode: state.whitelistMode,
      domainWhitelist: state.domainWhitelist,
      domainBlacklist: state.domainBlacklist,
      perTargetRules: state.perTargetRules,
      schedule: state.schedule,
      lootlabs: state.lootlabs,
      discordWebhookUrl: state.discordWebhookUrl,
      ipBans: state.ipBans,
      accessKeys: state.accessKeys,
      inviteLinks: state.inviteLinks,
      motd: state.motd,
      activePoll: state.activePoll,
      roles: state.roles,
      auditLog: (state.auditLog || []).slice(0, 120),
      chatSlowModeSec: state.chatSlowModeSec,
      chatBlockedWords: state.chatBlockedWords,
      customGames: state.customGames,
      chatMessages: state.chatMessages.slice(-150),
      gameRequests: state.gameRequests.slice(0, 200),
      broadcast: state.broadcast,
    };
  }

  // Imported backups and the remote admin store are untrusted input: a
  // malformed value (wrong type, null entries, huge strings) must never be
  // able to crash request handling or silently disable enforcement. Every
  // field is coerced to its expected shape and bad entries are dropped.
  function str(value, maxLen) {
    return String(value === undefined || value === null ? "" : value).slice(
      0,
      maxLen || 300
    );
  }
  function num(value, fallback, min, max) {
    var n = Number(value);
    if (!isFinite(n)) n = fallback;
    if (typeof min === "number" && n < min) n = min;
    if (typeof max === "number" && n > max) n = max;
    return n;
  }
  function strArray(value, maxItems, maxLen) {
    if (!Array.isArray(value)) return [];
    return value
      .map(function (v) {
        return str(v, maxLen || 200).trim();
      })
      .filter(Boolean)
      .slice(0, maxItems || 500);
  }
  function sanitizePerTargetRules(value) {
    var out = Object.create(null);
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    Object.keys(value)
      .slice(0, 500)
      .forEach(function (key) {
        var rule = value[key];
        if (!rule || typeof rule !== "object") return;
        out[str(key, 200).toLowerCase()] = {
          blockedDomains: strArray(rule.blockedDomains, 500),
          rateLimit: num(rule.rateLimit, 0, 0, 1000000),
          chatMuted: Boolean(rule.chatMuted),
        };
      });
    return out;
  }
  function sanitizeKeyLike(value, maxItems, codeLen) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.slice(0, maxItems).forEach(function (k) {
      if (!k || typeof k !== "object" || !k.code) return;
      out.push({
        code: str(k.code, codeLen || 64),
        label: str(k.label, 80),
        durationHours: num(k.durationHours, 12, 1, 24 * 365),
        maxUses: num(k.maxUses, 1, 1, 1000000),
        uses: num(k.uses, 0, 0, 1000000000),
        createdAt: num(k.createdAt, Date.now(), 0),
        expiresAt:
          k.expiresAt === null || k.expiresAt === undefined
            ? null
            : num(k.expiresAt, Date.now(), 0),
        revoked: Boolean(k.revoked),
      });
    });
    return out;
  }
  function sanitizeChatMessages(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.slice(-150).forEach(function (m) {
      if (!m || typeof m !== "object" || !m.text) return;
      out.push({
        id: str(m.id, 64),
        author: str(m.author, 80),
        role: ["USER", "VIP", "MOD", "ADMIN"].includes(m.role)
          ? m.role
          : "USER",
        text: str(m.text, 360),
        ip: str(m.ip, 64),
        createdAt: num(m.createdAt, Date.now(), 0),
      });
    });
    return out;
  }
  function sanitizeCustomGames(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.slice(0, 500).forEach(function (g) {
      if (!g || typeof g !== "object" || !g.title || !g.url) return;
      var rawUrl = str(g.url, 500).trim();
      var safeUrl =
        rawUrl.indexOf("/mgg-games/") === 0 && rawUrl.indexOf("..") === -1
          ? rawUrl
          : sanitizeExternalUrl(rawUrl, 500);
      if (!safeUrl) return;
      out.push({
        title: str(g.title, 80),
        url: safeUrl,
        category: str(g.category, 32) || "featured",
        aliases: strArray(g.aliases, 10, 80),
        addedBy: str(g.addedBy, 80),
        createdAt: num(g.createdAt, Date.now(), 0),
      });
    });
    return out;
  }
  function sanitizeGameRequests(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.slice(0, 200).forEach(function (r) {
      if (!r || typeof r !== "object" || !r.title) return;
      out.push({
        id: str(r.id, 64),
        title: str(r.title, 100),
        url: str(r.url, 500),
        kind: r.kind === "bug" ? "bug" : "game",
        notes: str(r.notes, 400),
        submittedBy: str(r.submittedBy, 120),
        ip: str(r.ip, 64),
        status: ["open", "approved", "dismissed"].includes(r.status)
          ? r.status
          : "open",
        createdAt: num(r.createdAt, Date.now(), 0),
      });
    });
    return out;
  }
  function sanitizeRoles(value) {
    var out = Object.create(null);
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    Object.keys(value)
      .slice(0, 1000)
      .forEach(function (key) {
        var role = String(value[key] || "").toUpperCase();
        if (role === "VIP" || role === "MOD" || role === "ADMIN") {
          out[str(key, 200).toLowerCase()] = role;
        }
      });
    return out;
  }
  function sanitizePoll(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    if (!value.question || !Array.isArray(value.options)) return null;
    var options = value.options
      .slice(0, 5)
      .map(function (o, idx) {
        if (!o || typeof o !== "object") return null;
        return { id: str(o.id, 32) || "opt-" + idx, label: str(o.label, 80) };
      })
      .filter(function (o) {
        return o && o.label;
      });
    if (options.length < 2) return null;
    var voters = Object.create(null);
    if (value.voters && typeof value.voters === "object") {
      Object.keys(value.voters)
        .slice(0, 5000)
        .forEach(function (vk) {
          voters[str(vk, 120)] = str(value.voters[vk], 32);
        });
    }
    return {
      id: str(value.id, 64),
      question: str(value.question, 160),
      options: options,
      voters: voters,
      createdAt: num(value.createdAt, Date.now(), 0),
      closed: Boolean(value.closed),
    };
  }
  function sanitizeBroadcast(value) {
    if (!value || typeof value !== "object" || !value.text) return null;
    return {
      id: str(value.id, 64),
      text: str(value.text, 400),
      level: str(value.level, 20) || "info",
      createdAt: num(value.createdAt, Date.now(), 0),
      expiresAt:
        value.expiresAt === null || value.expiresAt === undefined
          ? null
          : num(value.expiresAt, Date.now(), 0),
    };
  }
  function sanitizeMotd(value) {
    if (!value || typeof value !== "object") return state.motd;
    return {
      id: str(value.id, 64) || "motd-1",
      enabled: Boolean(value.enabled),
      title: str(value.title, 100) || "Announcement",
      body: str(value.body, 1500),
      updatedAt: num(value.updatedAt, 0, 0),
    };
  }
  function sanitizeSchedule(value) {
    if (!value || typeof value !== "object") return state.schedule;
    return {
      enabled: Boolean(value.enabled),
      startHour: num(value.startHour, 8, 0, 23),
      endHour: num(value.endHour, 15, 0, 23),
      action: value.action === "lockdown" ? "lockdown" : "camouflage",
      timezone: isValidTimeZone(str(value.timezone, 64).trim())
        ? str(value.timezone, 64).trim()
        : "",
    };
  }
  function sanitizeLootlabs(value) {
    if (!value || typeof value !== "object") return state.lootlabs;
    return {
      enabled: Boolean(value.enabled),
      linkUrl: sanitizeExternalUrl(value.linkUrl, 500),
      durationHours: num(value.durationHours, 12, 1, 24 * 30),
    };
  }
  function sanitizeIpBans(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.slice(0, 1000).forEach(function (b) {
      if (!b || typeof b !== "object" || !b.ip) return;
      out.push({
        ip: str(b.ip, 80).trim(),
        reason: str(b.reason, 240),
        createdAt: num(b.createdAt, Date.now(), 0),
        expiresAt:
          b.expiresAt === null || b.expiresAt === undefined
            ? null
            : num(b.expiresAt, Date.now(), 0),
        auto: Boolean(b.auto),
      });
    });
    return out;
  }
  function sanitizeAuditLog(value) {
    if (!Array.isArray(value)) return [];
    var out = [];
    value.slice(0, 150).forEach(function (a) {
      if (!a || typeof a !== "object") return;
      out.push({
        id: str(a.id, 64),
        action: str(a.action, 80),
        target: str(a.target, 200),
        ts: num(a.ts, Date.now(), 0),
      });
    });
    return out;
  }

  function importPersistedState(incoming) {
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      return;
    }
    var sanitizers = {
      passcodeOverride: function (v) {
        return v === null ? null : str(v, 200);
      },
      camouflageEnabled: Boolean,
      lockdownEnabled: Boolean,
      lockdownMessage: function (v) {
        return str(v, 300);
      },
      banPageMessage: function (v) {
        return str(v, 300);
      },
      chatEnabled: Boolean,
      rateLimitPerMin: function (v) {
        return num(v, 240, 0, 1000000);
      },
      bruteForceMaxAttempts: function (v) {
        return num(v, 8, 0, 10000);
      },
      bruteForceBanMinutes: function (v) {
        return num(v, 15, 1, 24 * 60);
      },
      whitelistMode: Boolean,
      domainWhitelist: function (v) {
        return strArray(v, 1000).map(function (d) {
          return d.toLowerCase();
        });
      },
      domainBlacklist: function (v) {
        return strArray(v, 1000).map(function (d) {
          return d.toLowerCase();
        });
      },
      perTargetRules: sanitizePerTargetRules,
      schedule: sanitizeSchedule,
      lootlabs: sanitizeLootlabs,
      discordWebhookUrl: function (v) {
        // The webhook URL is used for outbound requests from the server, so
        // only absolute http(s) URLs are accepted.
        return sanitizeExternalUrl(v, 500);
      },
      ipBans: sanitizeIpBans,
      accessKeys: function (v) {
        return sanitizeKeyLike(v, 500);
      },
      inviteLinks: function (v) {
        return sanitizeKeyLike(v, 500);
      },
      motd: sanitizeMotd,
      activePoll: sanitizePoll,
      roles: sanitizeRoles,
      auditLog: sanitizeAuditLog,
      chatSlowModeSec: function (v) {
        return num(v, 0, 0, 300);
      },
      chatBlockedWords: function (v) {
        return strArray(v, 200, 80).map(function (w) {
          return w.toLowerCase();
        });
      },
      customGames: sanitizeCustomGames,
      chatMessages: sanitizeChatMessages,
      gameRequests: sanitizeGameRequests,
      broadcast: sanitizeBroadcast,
    };
    Object.keys(sanitizers).forEach(function (k) {
      if (incoming[k] !== undefined) {
        state[k] = sanitizers[k](incoming[k]);
      }
    });
  }

  var warnedDefaultSecret = false;
  // null = not attempted yet, true/false = result of the last cloud RPC.
  // Surfaced through /api/status so the admin panel only falls back to
  // browser-side Supabase calls (which require holding the admin password in
  // page memory) when the server itself cannot reach the project.
  var lastCloudSyncOk = null;

  // The cloud admin store is guarded only by the admin password sent as
  // p_secret to public RPCs. Syncing while the built-in default password is
  // active would publish this instance's bans, keys, roles & webhook URL to
  // anyone who guesses the (committed, public) default, so refuse to sync
  // until an operator sets or rotates ADMIN_PASSWORD.
  function isDefaultAdminSecret() {
    return adminPassword === DEFAULT_ADMIN_PASSWORD;
  }

  function warnDefaultSecret() {
    if (warnedDefaultSecret || !isDefaultAdminSecret()) return;
    warnedDefaultSecret = true;
    console.warn(
      "[ibossbad] WARNING: ADMIN_PASSWORD is still the built-in default. " +
        "Supabase state sync is disabled until you set ADMIN_PASSWORD or " +
        "rotate the admin password, because the cloud store would be " +
        "readable/writable by anyone with the public anon key."
    );
  }

  function persistToSupabaseNow(cb) {
    if (!jsonRequest || !supabaseUrl || !supabaseAnonKey) {
      if (cb) cb(null, { synced: false, fallbackDirect: true });
      return;
    }
    if (isDefaultAdminSecret()) {
      warnDefaultSecret();
      if (cb)
        cb(null, {
          synced: false,
          fallbackDirect: true,
          reason: "default-admin-password",
        });
      return;
    }
    jsonRequest(
      supabaseUrl + "/rest/v1/rpc/ibossbad_admin_save",
      {
        method: "POST",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: "Bearer " + supabaseAnonKey,
        },
        body: {
          p_secret: adminPassword,
          p_state: exportableState(),
        },
      },
      function (err, resp) {
        if (err || !resp || resp.status >= 400) {
          lastCloudSyncOk = false;
          if (cb)
            cb(null, {
              synced: false,
              fallbackDirect: true,
              reason: err ? "unreachable" : "rpc-rejected",
              status: resp ? resp.status : null,
            });
          return;
        }
        lastCloudSyncOk = true;
        if (cb) cb(null, { synced: true });
      }
    );
  }

  // Every chat message, poll vote, key redemption and ban used to trigger a
  // full-state RPC. A busy room therefore multiplied the payload size by the
  // number of posts. Coalesce: the first change is written immediately, and
  // anything that happens inside the debounce window is flushed once at the
  // end of it. Callers that need a durable write (shutdown, explicit sync)
  // pass a callback and bypass the coalescing.
  var persistDebounceMs = num(opts.persistDebounceMs, 2000, 0, 60000);
  var lastPersistAt = 0;
  var persistTimer = null;
  var persistPending = false;

  function persistToSupabase(cb) {
    if (cb || persistDebounceMs === 0) {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      persistPending = false;
      lastPersistAt = Date.now();
      persistToSupabaseNow(cb);
      return;
    }
    var elapsed = Date.now() - lastPersistAt;
    if (elapsed >= persistDebounceMs) {
      lastPersistAt = Date.now();
      persistToSupabaseNow();
      return;
    }
    persistPending = true;
    if (persistTimer) return;
    persistTimer = setTimeout(function () {
      persistTimer = null;
      if (!persistPending) return;
      persistPending = false;
      lastPersistAt = Date.now();
      persistToSupabaseNow();
    }, persistDebounceMs - elapsed);
    if (persistTimer.unref) persistTimer.unref();
  }

  function flushPendingPersist(cb) {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!persistPending) {
      if (cb) cb(null, { synced: false, skipped: true });
      return;
    }
    persistPending = false;
    lastPersistAt = Date.now();
    persistToSupabaseNow(cb);
  }

  function loadFromSupabase(cb) {
    if (!jsonRequest || !supabaseUrl || !supabaseAnonKey) {
      if (cb) cb(null, false);
      return;
    }
    if (isDefaultAdminSecret()) {
      warnDefaultSecret();
      if (cb) cb(null, false);
      return;
    }
    jsonRequest(
      supabaseUrl + "/rest/v1/rpc/ibossbad_admin_load",
      {
        method: "POST",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: "Bearer " + supabaseAnonKey,
        },
        body: { p_secret: adminPassword },
      },
      function (err, resp) {
        if (err || !resp || resp.status >= 400 || !resp.data) {
          lastCloudSyncOk = false;
          if (cb) cb(null, false);
          return;
        }
        lastCloudSyncOk = true;
        if (resp.data.state && Object.keys(resp.data.state).length) {
          importPersistedState(resp.data.state);
        }
        if (Array.isArray(resp.data.logs) && resp.data.logs.length) {
          accessLogs = resp.data.logs.map(function (r) {
            return {
              id: r.id,
              ip: r.ip,
              userLabel: r.user_label,
              userMode: r.user_mode,
              engine: r.engine,
              url: r.target_url,
              domain: r.domain,
              ts: new Date(r.created_at).getTime() || Date.now(),
            };
          });
        }
        if (cb) cb(null, true);
      }
    );
  }

  function verifyAdminPassword(candidate) {
    if (!candidate) return false;
    return safeEqual(candidate, adminPassword);
  }

  // The admin password is the only guard on bans, keys, lockdown, remote
  // command execution ("redirect"/"cloak"/popup) and the cloud state, so
  // rotations and the ADMIN_PASSWORD env var must not accept trivially
  // guessable values.
  var ADMIN_PASSWORD_MIN_LENGTH = 12;
  function validateAdminPassword(candidate) {
    var value =
      candidate === undefined || candidate === null ? "" : String(candidate);
    if (value.length < ADMIN_PASSWORD_MIN_LENGTH) {
      return (
        "Admin password must be at least " +
        ADMIN_PASSWORD_MIN_LENGTH +
        " characters."
      );
    }
    if (value === DEFAULT_ADMIN_PASSWORD) {
      return "Admin password must differ from the built-in default.";
    }
    return null;
  }

  var rotationInFlight = false;
  function rotateAdminPassword(oldPwd, newPwd, cb) {
    if (rotationInFlight) {
      return cb(
        new Error("An admin password rotation is already in progress.")
      );
    }
    if (!verifyAdminPassword(oldPwd)) {
      return cb(new Error("Current admin password is incorrect."));
    }
    var validationError = validateAdminPassword(newPwd);
    if (validationError) {
      return cb(new Error(validationError));
    }
    var prev = adminPassword;
    var nextPwd = String(newPwd);
    if (jsonRequest && supabaseUrl && supabaseAnonKey) {
      rotationInFlight = true;
      jsonRequest(
        supabaseUrl + "/rest/v1/rpc/ibossbad_rotate_admin_secret",
        {
          method: "POST",
          headers: {
            apikey: supabaseAnonKey,
            Authorization: "Bearer " + supabaseAnonKey,
          },
          body: { p_old_secret: prev, p_new_secret: nextPwd },
        },
        function (err, resp) {
          rotationInFlight = false;
          if (err || !resp || resp.status >= 400) {
            lastCloudSyncOk = false;
            return cb(
              new Error(
                err
                  ? "Could not reach cloud store to rotate admin password."
                  : "Cloud store rejected admin password rotation (HTTP " +
                    resp.status +
                    ")."
              )
            );
          }
          // Only swap the in-memory secret after the cloud store commits the
          // rotation so concurrent logins/saves never observe an unconfirmed
          // password or clobber state on rollback.
          adminPassword = nextPwd;
          lastCloudSyncOk = true;
          cb(null, true);
        }
      );
    } else {
      adminPassword = nextPwd;
      cb(null, true);
    }
  }

  function getAdminSecretHash() {
    return crypto
      .createHash("sha256")
      .update(String(adminPassword))
      .digest("hex");
  }

  function getEffectivePasscode(defaultPasscode) {
    if (
      state.passcodeOverride !== null &&
      state.passcodeOverride !== undefined
    ) {
      return state.passcodeOverride;
    }
    return defaultPasscode;
  }

  // Scheduled lockdown/camouflage windows are wall-clock times in the
  // *school's* timezone, which is rarely the server's. Resolve the zone
  // explicitly (schedule.timezone -> SCHEDULE_TIMEZONE -> server zone) so an
  // operator can predict when a window opens instead of guessing the host's
  // TZ, and report the resolved zone back to the admin panel.
  var serverTimeZone = (function () {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch (_err) {
      return "UTC";
    }
  })();
  function isValidTimeZone(tz) {
    if (!tz || typeof tz !== "string") return false;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch (_err) {
      return false;
    }
  }

  var envScheduleTimeZone = String(process.env.SCHEDULE_TIMEZONE || "").trim();
  var defaultScheduleTimeZone = isValidTimeZone(envScheduleTimeZone)
    ? envScheduleTimeZone
    : isValidTimeZone(serverTimeZone)
    ? serverTimeZone
    : "UTC";

  function getScheduleTimeZone() {
    var tz = state.schedule && state.schedule.timezone;
    return isValidTimeZone(tz) ? tz : defaultScheduleTimeZone;
  }

  function currentHourIn(timeZone) {
    try {
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: timeZone,
        hour12: false,
        hour: "numeric",
      }).formatToParts(new Date());
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === "hour") {
          var hour = Number(parts[i].value);
          if (isFinite(hour)) return hour === 24 ? 0 : hour;
        }
      }
    } catch (_err) {
      // fall through to the server-local hour
    }
    return new Date().getHours();
  }

  function getScheduleEffect() {
    var sch = state.schedule;
    if (!sch || !sch.enabled) return null;
    var hr = currentHourIn(getScheduleTimeZone());
    var inWindow =
      sch.startHour <= sch.endHour
        ? hr >= sch.startHour && hr < sch.endHour
        : hr >= sch.startHour || hr < sch.endHour;
    return inWindow ? sch.action : null;
  }

  function isCamouflageActive() {
    if (state.camouflageEnabled) return true;
    return getScheduleEffect() === "camouflage";
  }

  function isLockdownActive() {
    if (state.lockdownEnabled) return true;
    return getScheduleEffect() === "lockdown";
  }

  function recordAudit(action, target) {
    if (!Array.isArray(state.auditLog)) state.auditLog = [];
    state.auditLog.unshift({
      id: "aud-" + Date.now() + "-" + Math.random().toString(36).slice(2, 5),
      action: String(action || "").slice(0, 80),
      target: String(target || "").slice(0, 200),
      ts: Date.now(),
    });
    if (state.auditLog.length > 150) {
      state.auditLog.length = 150;
    }
  }

  function getRoleForUser(session) {
    if (!session) return "USER";
    if (session.isAdmin) return "ADMIN";
    var emailKey = (session.email || "").toLowerCase();
    var uidKey = (session.uid || "").toLowerCase();
    if (emailKey && envAdminEmails.indexOf(emailKey) !== -1) return "ADMIN";
    if (emailKey && state.roles[emailKey]) return state.roles[emailKey];
    if (uidKey && state.roles[uidKey]) return state.roles[uidKey];
    return "USER";
  }

  function pruneExpiredBans() {
    var now = Date.now();
    state.ipBans = state.ipBans.filter(function (b) {
      return !b.expiresAt || b.expiresAt > now;
    });
  }

  // findActiveBan() runs on every request and several times per tunnel
  // upgrade. Walking up to 1000 rules and re-parsing each with ipaddr.js is
  // needlessly expensive, so keep an exact-address map plus a short list of
  // pattern rules (CIDR / wildcard) that still need real matching. The index
  // is rebuilt whenever state.ipBans is replaced (ban/unban/prune/import all
  // reassign the array) or a rule's expiry has passed.
  var banIndex = { exact: Object.create(null), patterns: [] };
  var banIndexSource = null;
  var banIndexPrunedAt = 0;
  var BAN_PRUNE_INTERVAL_MS = 1000;

  function canonicalIpKey(raw) {
    var addr = toIpAddr(String(raw || "").trim());
    return addr ? addr.toString() : null;
  }

  function rebuildBanIndex() {
    var exact = Object.create(null);
    var patterns = [];
    for (var i = 0; i < state.ipBans.length; i++) {
      var ban = state.ipBans[i];
      var rule = String((ban && ban.ip) || "");
      if (rule.indexOf("/") !== -1 || rule.indexOf("*") !== -1) {
        patterns.push(ban);
        continue;
      }
      // Non-IP "exact" rules (hostnames, typos) fall back to the literal
      // string, matching the previous ipMatchesRule behavior.
      var key = canonicalIpKey(rule) || rule;
      if (key && !exact[key]) exact[key] = ban;
    }
    banIndex = { exact: exact, patterns: patterns };
    banIndexSource = state.ipBans;
    banIndexPrunedAt = Date.now();
  }

  function findActiveBan(ip) {
    var now = Date.now();
    if (
      banIndexSource !== state.ipBans ||
      now - banIndexPrunedAt > BAN_PRUNE_INTERVAL_MS
    ) {
      pruneExpiredBans();
      rebuildBanIndex();
    }
    var key = canonicalIpKey(ip);
    var hit = key ? banIndex.exact[key] : null;
    if (hit && (!hit.expiresAt || hit.expiresAt > now)) return hit;
    for (var i = 0; i < banIndex.patterns.length; i++) {
      var ban = banIndex.patterns[i];
      if (ban.expiresAt && ban.expiresAt <= now) continue;
      if (ipMatchesRule(ip, ban.ip)) return ban;
    }
    return null;
  }

  function banIp(ip, reason, durationMinutes, isAuto) {
    var raw = String(ip || "").trim();
    if (!raw) return null;
    // Preserve CIDR/wildcard syntax verbatim (e.g. ::ffff:192.0.2.0/120) so
    // normalizeIp does not strip ::ffff: and break the IPv6 prefix length.
    var isPattern = raw.indexOf("/") !== -1 || raw.indexOf("*") !== -1;
    var clean = isPattern ? raw : normalizeIp(raw);
    if (!clean) return null;
    var cleanCanon = isPattern ? null : canonicalIpKey(clean);
    state.ipBans = state.ipBans.filter(function (b) {
      if (b.ip === clean) return false;
      if (cleanCanon && b.ip.indexOf("/") === -1 && b.ip.indexOf("*") === -1) {
        return canonicalIpKey(b.ip) !== cleanCanon;
      }
      return true;
    });
    var expiresAt =
      durationMinutes && Number(durationMinutes) > 0
        ? Date.now() + Number(durationMinutes) * 60 * 1000
        : null;
    var entry = {
      ip: clean,
      reason: String(reason || "Policy violation").slice(0, 240),
      createdAt: Date.now(),
      expiresAt: expiresAt,
      auto: Boolean(isAuto),
    };
    state.ipBans.unshift(entry);

    // Revoke any active sessions belonging to that IP
    Object.keys(activeSessions).forEach(function (sid) {
      if (ipMatchesRule(activeSessions[sid].ip, clean)) {
        state.revokedSessionIds[sid] = Date.now();
        delete activeSessions[sid];
      }
    });

    // Disconnect live relay/WebSocket sockets from the banned address too.
    emitSessionsRevoked({ type: "ban", ip: clean });

    persistToSupabase();
    return entry;
  }

  // Removes the ban rule whose text matches exactly (a single address, a CIDR
  // range or a wildcard pattern). Returns the number of rules removed so the
  // admin panel can report "no matching rule" instead of silently doing
  // nothing when the address is only covered by a wider range.
  function unbanIp(ip) {
    var clean = String(ip || "").trim();
    var isPattern = clean.indexOf("/") !== -1 || clean.indexOf("*") !== -1;
    var normalized = isPattern ? clean : normalizeIp(clean);
    var cleanCanon = isPattern ? null : canonicalIpKey(clean);
    var before = state.ipBans.length;
    state.ipBans = state.ipBans.filter(function (b) {
      if (b.ip === clean || b.ip === normalized) return false;
      if (cleanCanon && b.ip.indexOf("/") === -1 && b.ip.indexOf("*") === -1) {
        return canonicalIpKey(b.ip) !== cleanCanon;
      }
      return true;
    });
    delete failedAuthBuckets[normalized];
    var removed = before - state.ipBans.length;
    if (removed > 0) {
      persistToSupabase();
    }
    return removed;
  }

  function recordFailedAuth(ip, contextLabel) {
    pruneAuthState(false);
    var clean = normalizeIp(ip);
    var now = Date.now();
    var b = failedAuthBuckets[clean];
    if (!b || now - b.firstAt > 10 * 60 * 1000) {
      b = { firstAt: now, count: 0 };
      failedAuthBuckets[clean] = b;
    }
    b.count++;
    var rawMax = Number(state.bruteForceMaxAttempts);
    var maxAllowed =
      state.bruteForceMaxAttempts !== "" &&
      state.bruteForceMaxAttempts !== null &&
      state.bruteForceMaxAttempts !== undefined &&
      Number.isFinite(rawMax) &&
      rawMax >= 0
        ? rawMax
        : 8;
    if (maxAllowed > 0 && b.count >= maxAllowed) {
      var mins = Number(state.bruteForceBanMinutes) || 15;
      banIp(
        clean,
        "Auto-banned after " +
          b.count +
          " failed " +
          (contextLabel || "auth") +
          " attempts",
        mins,
        true
      );
      sendDiscordAlert(
        "Brute-Force Auto-Ban",
        "IP `" +
          clean +
          "` was temporarily banned for " +
          mins +
          "m after " +
          b.count +
          " failed " +
          (contextLabel || "login") +
          " attempts.",
        15158332
      );
      delete failedAuthBuckets[clean];
      return { autoBanned: true, minutes: mins };
    }
    return { autoBanned: false, attempts: b.count };
  }

  function clearFailedAuth(ip) {
    delete failedAuthBuckets[normalizeIp(ip)];
  }

  // rateBuckets / failedAuthBuckets / chatCooldownBuckets / revokedSessionIds
  // are keyed by client-controlled values (IPs, sids). Without pruning, a
  // client rotating spoofable source addresses can grow them until the
  // process runs out of memory. Prune opportunistically at most once a minute.
  var lastAuthStatePrune = 0;
  function pruneAuthState(force) {
    var now = Date.now();
    if (!force && now - lastAuthStatePrune < 60000) return;
    lastAuthStatePrune = now;

    Object.keys(rateBuckets).forEach(function (ip) {
      var bucket = rateBuckets[ip];
      if (!bucket || now - bucket.windowStart > 120000) {
        delete rateBuckets[ip];
      }
    });
    Object.keys(failedAuthBuckets).forEach(function (ip) {
      var bucket = failedAuthBuckets[ip];
      if (!bucket || now - bucket.firstAt > 600000) {
        delete failedAuthBuckets[ip];
      }
    });
    Object.keys(chatCooldownBuckets).forEach(function (key) {
      if (now - Number(chatCooldownBuckets[key] || 0) > 3600000) {
        delete chatCooldownBuckets[key];
      }
    });
    Object.keys(state.revokedSessionIds || {}).forEach(function (sid) {
      // Sessions live at most SESSION_TTL (7 days); keep the revocation list
      // only as long as a stolen cookie could still be presented.
      if (
        now - Number(state.revokedSessionIds[sid] || 0) >
        8 * 24 * 60 * 60 * 1000
      ) {
        delete state.revokedSessionIds[sid];
      }
    });
    pruneStaleSessions();
  }

  function debugStateSizes() {
    return {
      rateBuckets: Object.keys(rateBuckets).length,
      failedAuthBuckets: Object.keys(failedAuthBuckets).length,
      chatCooldownBuckets: Object.keys(chatCooldownBuckets).length,
      revokedSessionIds: Object.keys(state.revokedSessionIds || {}).length,
      activeSessions: Object.keys(activeSessions).length,
    };
  }

  function lookupTargetRule(ip, session) {
    var clean = normalizeIp(ip);
    var list = [];
    if (clean && state.perTargetRules[clean]) {
      list.push(state.perTargetRules[clean]);
    }
    var emailKey =
      session && session.email ? String(session.email).toLowerCase() : "";
    if (emailKey && state.perTargetRules[emailKey]) {
      list.push(state.perTargetRules[emailKey]);
    }
    var uidKey =
      session && session.uid ? String(session.uid).toLowerCase() : "";
    if (uidKey && uidKey !== emailKey && state.perTargetRules[uidKey]) {
      list.push(state.perTargetRules[uidKey]);
    }
    return list;
  }

  // `options.bucket` / `options.limitMultiplier` let the caller pace a class of
  // cheap requests (the shell's own scripts, styles, vendored blobs, cover
  // images and its periodic status/presence/chat polls) in its own bucket with
  // a higher ceiling. Sharing the strict proxy budget made one catalog visit
  // (~207 cover images) or a handful of tabs behind a single NAT address
  // exhaust the 240/min window, which then 429'd the shell and /api/status.
  function checkRateLimit(ip, session, options) {
    var role = getRoleForUser(session);
    if (role === "ADMIN" || role === "VIP") {
      return { allowed: true };
    }
    pruneAuthState(false);
    var clean = normalizeIp(ip);
    // An explicit 0 disables the global limit ("unlimited"); only a missing
    // or invalid value falls back to the 240/min default. A per-target rule
    // of 0 still means "inherit the global limit".
    var matchingRules = lookupTargetRule(ip, session);
    var customLimit = NaN;
    for (var i = 0; i < matchingRules.length; i++) {
      var candidate = Number(matchingRules[i].rateLimit);
      if (isFinite(candidate) && candidate > 0) {
        customLimit = isFinite(customLimit)
          ? Math.min(customLimit, candidate)
          : candidate;
      }
    }
    var globalLimit = Number(state.rateLimitPerMin);
    if (!isFinite(globalLimit) || globalLimit < 0) globalLimit = 240;
    var limit =
      isFinite(customLimit) && customLimit > 0 ? customLimit : globalLimit;
    if (limit <= 0) return { allowed: true };

    var bucketName =
      options && typeof options.bucket === "string" ? options.bucket : "";
    // Clamp so a caller cannot turn the limiter off by passing 0 or a negative
    // multiplier; a bucket is always at least as strict as the global budget.
    var multiplier = Number(options && options.limitMultiplier);
    if (!isFinite(multiplier) || multiplier < 1) multiplier = 1;
    var bucketLimit = Math.ceil(limit * multiplier);
    var bucketKey = bucketName ? clean + "|" + bucketName : clean;

    var now = Date.now();
    var bucket = rateBuckets[bucketKey];
    if (!bucket || now - bucket.windowStart > 60000) {
      bucket = { windowStart: now, count: 0 };
      rateBuckets[bucketKey] = bucket;
    }
    bucket.count++;
    if (bucket.count > bucketLimit) {
      // Report the real time left in the window so clients back off for the
      // right amount instead of a fixed (and often wrong) 30 seconds.
      var retryAfterSec = Math.max(
        1,
        Math.ceil((60000 - (now - bucket.windowStart)) / 1000)
      );
      return { allowed: false, retryAfterSec: retryAfterSec };
    }
    return { allowed: true };
  }

  function validateAccessCodeOrKey(submitted, defaultPasscode, options) {
    var shouldConsume = !(options && options.consume === false);
    var val = String(submitted || "").trim();
    if (!val) return { ok: false };

    var activePass = getEffectivePasscode(defaultPasscode);
    if (activePass && safeEqual(val, activePass)) {
      return { ok: true, mode: "passcode", expiresAt: null, keyCode: null };
    }

    var now = Date.now();
    for (var i = 0; i < state.accessKeys.length; i++) {
      var k = state.accessKeys[i];
      if (k.revoked) continue;
      if (k.expiresAt && now > k.expiresAt) continue;
      if (k.maxUses > 0 && k.uses >= k.maxUses) continue;
      if (safeEqual(val.toUpperCase(), String(k.code).toUpperCase())) {
        var keyExp =
          k.expiresAt || now + (Number(k.durationHours) || 12) * 60 * 60 * 1000;
        if (shouldConsume) {
          k.uses = (k.uses || 0) + 1;
          if (!k.expiresAt) {
            k.expiresAt = keyExp;
          }
          persistToSupabase();
        }
        return {
          ok: true,
          mode: "temp_key",
          expiresAt: keyExp,
          keyCode: k.code,
        };
      }
    }
    return { ok: false };
  }

  function generateAccessKey(options) {
    options = options || {};
    var hours = Math.max(1, Number(options.durationHours) || 12);
    var maxUses = Math.max(1, Number(options.maxUses) || 1);
    var initialUses = num(options.initialUses, 0, 0, maxUses);
    var raw = crypto.randomBytes(5).toString("hex").toUpperCase();
    var code =
      "IBOSS-" + raw.slice(0, 4) + "-" + raw.slice(4, 8) + "-" + hours + "H";
    var entry = {
      code: code,
      label: String(options.label || hours + "h Access Key").slice(0, 80),
      durationHours: hours,
      maxUses: maxUses,
      uses: initialUses,
      createdAt: Date.now(),
      expiresAt: Date.now() + hours * 60 * 60 * 1000,
      revoked: false,
    };
    state.accessKeys.unshift(entry);
    persistToSupabase();
    return entry;
  }

  function revokeAccessKey(code) {
    var found = false;
    state.accessKeys.forEach(function (k) {
      if (k.code === code) {
        k.revoked = true;
        found = true;
      }
    });
    if (found) persistToSupabase();
    return found;
  }

  function checkDomainAllowed(targetUrl, ip, session) {
    var domain = extractDomain(targetUrl);
    if (!domain) return { allowed: true };

    var role = getRoleForUser(session);
    if (role === "ADMIN") return { allowed: true };

    function matchesList(list) {
      if (!Array.isArray(list)) return false;
      for (var i = 0; i < list.length; i++) {
        var d = String(list[i] || "")
          .toLowerCase()
          .trim()
          .replace(/\.+$/, "")
          .replace(/^www\./, "");
        if (d && (domain === d || domain.endsWith("." + d))) {
          return true;
        }
      }
      return false;
    }

    if (state.whitelistMode && !matchesList(state.domainWhitelist)) {
      return {
        allowed: false,
        reason:
          "Whitelist-only mode is active: " +
          domain +
          " is not on the approved list.",
      };
    }

    if (matchesList(state.domainBlacklist)) {
      return {
        allowed: false,
        reason: domain + " has been blocked by the instance administrator.",
      };
    }

    var cleanIp = normalizeIp(ip);
    var ipRule = state.perTargetRules[cleanIp];
    if (ipRule && matchesList(ipRule.blockedDomains)) {
      return {
        allowed: false,
        reason: domain + " is restricted for your connection.",
      };
    }

    var emailKey = session && session.email ? session.email.toLowerCase() : "";
    var userRule = emailKey ? state.perTargetRules[emailKey] : null;
    if (userRule && matchesList(userRule.blockedDomains)) {
      return {
        allowed: false,
        reason: domain + " is restricted for your account.",
      };
    }

    var uidKey =
      session && session.uid ? String(session.uid).toLowerCase() : "";
    var uidRule =
      uidKey && uidKey !== emailKey ? state.perTargetRules[uidKey] : null;
    if (uidRule && matchesList(uidRule.blockedDomains)) {
      return {
        allowed: false,
        reason: domain + " is restricted for your account.",
      };
    }

    return { allowed: true };
  }

  var lastTrafficPruneMinute = -1;

  function recordTrafficTick() {
    totalRequestsServed++;
    var minuteKey = Math.floor(Date.now() / 60000);
    minuteTrafficBuckets[minuteKey] =
      (minuteTrafficBuckets[minuteKey] || 0) + 1;
    // Prune buckets older than 30 minutes. Doing this once per minute instead
    // of on every visit keeps the per-request cost O(1).
    if (minuteKey !== lastTrafficPruneMinute) {
      lastTrafficPruneMinute = minuteKey;
      Object.keys(minuteTrafficBuckets).forEach(function (mk) {
        if (Number(mk) < minuteKey - 30) {
          delete minuteTrafficBuckets[mk];
        }
      });
    }
  }

  function logVisit(info) {
    recordTrafficTick();
    if (!info || !info.url) return;
    var urlStr = String(info.url).slice(0, 1024);
    if (urlStr.indexOf("iboss://") === 0 || urlStr.indexOf("blob:") === 0) {
      return;
    }
    var domain = extractDomain(urlStr);
    var cleanIp = normalizeIp(info.ip);
    var userLabel =
      (info.session && (info.session.email || info.session.uid)) ||
      "passcode-user";
    var userMode = (info.session && info.session.mode) || "passcode";
    var engine = String(info.engine || "scramjet").slice(0, 24);

    // Deduplicate identical consecutive log within 3 seconds from same IP
    var head = accessLogs[0];
    var now = Date.now();
    if (
      head &&
      head.ip === cleanIp &&
      head.url === urlStr &&
      now - head.ts < 3000
    ) {
      return;
    }

    var entry = {
      id: now + "-" + Math.random().toString(36).slice(2, 6),
      ip: cleanIp,
      userLabel: userLabel,
      userMode: userMode,
      engine: engine,
      url: urlStr,
      domain: domain,
      ts: now,
    };
    accessLogs.unshift(entry);
    if (accessLogs.length > 1500) {
      accessLogs.pop();
    }

    if (cloudLogsEnabled()) {
      pendingLogRows.push({
        ip: cleanIp,
        user_label: userLabel,
        user_mode: userMode,
        engine: engine,
        target_url: urlStr,
        domain: domain,
      });
      // Bound the queue so a Supabase outage cannot grow memory without limit.
      if (pendingLogRows.length > LOG_QUEUE_MAX) {
        pendingLogRows.splice(0, pendingLogRows.length - LOG_QUEUE_MAX);
      }
      if (pendingLogRows.length >= LOG_BATCH_MAX) {
        flushAccessLogs();
      } else {
        scheduleLogFlush();
      }
    }
  }

  function clearLogs(cb) {
    accessLogs = [];
    pendingLogRows.length = 0;
    if (cloudLogsEnabled()) {
      jsonRequest(
        supabaseUrl + "/rest/v1/rpc/ibossbad_clear_access_logs",
        {
          method: "POST",
          headers: {
            apikey: supabaseAnonKey,
            Authorization: "Bearer " + supabaseAnonKey,
          },
          body: { p_secret: adminPassword },
        },
        function () {
          if (cb) cb();
        }
      );
    } else if (cb) {
      cb();
    }
  }

  function isSessionRevoked(session) {
    if (!session) return false;
    if (
      session.sid &&
      Object.prototype.hasOwnProperty.call(
        state.revokedSessionIds,
        session.sid
      ) &&
      state.revokedSessionIds[session.sid]
    ) {
      return true;
    }
    return false;
  }

  function revokeSessionId(sid) {
    if (!sid || typeof sid !== "string") return;
    pruneAuthState(false);
    state.revokedSessionIds[sid] = Date.now();
    delete activeSessions[sid];
    emitSessionsRevoked({ type: "kick", sid: sid });
  }

  function touchPresence(session, ip, ua, payload) {
    if (!session || !session.sid) return null;
    var now = Date.now();
    var existing = activeSessions[session.sid];
    var role = getRoleForUser(session);
    if (!existing) {
      existing = {
        sid: session.sid,
        uid: session.uid,
        email: session.email || null,
        mode: session.mode || "passcode",
        role: role,
        ip: normalizeIp(ip),
        ua: String(ua || "").slice(0, 140),
        currentUrl: "",
        tabCount: 1,
        engine: "scramjet",
        createdAt: now,
        lastSeen: now,
        expiresAt: session.exp || null,
        frozen: null,
        queue: [],
      };
      activeSessions[session.sid] = existing;
    } else {
      existing.ip = normalizeIp(ip);
      existing.lastSeen = now;
      existing.role = role;
      if (session.email) existing.email = session.email;
    }

    if (payload && typeof payload === "object") {
      var navUrl =
        payload.currentUrl !== undefined ? payload.currentUrl : payload.url;
      if (navUrl !== undefined) {
        existing.currentUrl = String(navUrl || "").slice(0, 500);
      }
      if (payload.engine) {
        existing.engine = String(payload.engine).slice(0, 24);
      }
      if (payload.tabCount !== undefined) {
        existing.tabCount = Math.max(1, Number(payload.tabCount) || 1);
      }
    }

    var commands = existing.queue.splice(0, existing.queue.length);
    var activeBroadcast =
      state.broadcast &&
      (!state.broadcast.expiresAt || state.broadcast.expiresAt > now)
        ? state.broadcast
        : null;

    return {
      role: existing.role,
      expiresAt: existing.expiresAt,
      keySession: session.mode === "temp_key" || session.mode === "key",
      frozen: existing.frozen,
      freezeMessage: existing.frozen ? existing.frozen.message : "",
      commands: commands,
      broadcast: activeBroadcast,
      massCloakEpoch: state.massCloakEpoch,
      chatEnabled: state.chatEnabled,
    };
  }

  function pruneStaleSessions() {
    var cutoff = Date.now() - 5 * 60 * 1000;
    Object.keys(activeSessions).forEach(function (sid) {
      if (activeSessions[sid].lastSeen < cutoff) {
        delete activeSessions[sid];
      }
    });
  }

  function performSessionAction(targetSid, action, data) {
    var excludeSid = data && data.excludeSid ? String(data.excludeSid) : "";
    if (targetSid === "ALL") {
      Object.keys(activeSessions).forEach(function (sid) {
        var s = activeSessions[sid];
        if (
          sid === excludeSid ||
          sid === "admin-local" ||
          (s && (s.role === "ADMIN" || s.mode === "admin"))
        ) {
          return;
        }
        performSessionAction(sid, action, data);
      });
      return true;
    }
    var sess = activeSessions[targetSid];
    if (action === "kick") {
      state.revokedSessionIds[targetSid] = Date.now();
      if (sess) {
        sess.queue.push({ type: "kick" });
        delete activeSessions[targetSid];
      }
      emitSessionsRevoked({ type: "kick", sid: targetSid });
      return true;
    }
    if (!sess) return false;

    if (action === "redirect") {
      var rawRedirect = String((data && data.url) || "").trim();
      var rUrl = rawRedirect
        ? sanitizeExternalUrl(rawRedirect, 500)
        : "https://classroom.google.com";
      if (!rUrl) return false;
      sess.queue.push({
        type: "redirect",
        url: rUrl,
        data: { url: rUrl },
        wholeWindow: Boolean(data && data.wholeWindow),
      });
      return true;
    }
    if (action === "popup") {
      var pMsg = String((data && data.message) || "").slice(0, 600);
      sess.queue.push({
        type: "popup",
        title: String((data && data.title) || "Message from Admin").slice(
          0,
          80
        ),
        message: pMsg,
        data: { message: pMsg },
      });
      return true;
    }
    if (action === "freeze") {
      sess.frozen = {
        active: true,
        message: String(
          (data && data.message) ||
            "Your session has been paused by the administrator."
        ).slice(0, 300),
      };
      return true;
    }
    if (action === "unfreeze") {
      sess.frozen = null;
      return true;
    }
    if (action === "cloak") {
      sess.queue.push({ type: "cloak" });
      return true;
    }
    return false;
  }

  function triggerMassCloak() {
    state.massCloakEpoch = Date.now();
    Object.keys(activeSessions).forEach(function (sid) {
      activeSessions[sid].queue.push({ type: "cloak" });
    });
    return state.massCloakEpoch;
  }

  function setBroadcast(text, level, durationMinutes) {
    if (!text || !String(text).trim()) {
      state.broadcast = null;
      persistToSupabase();
      return null;
    }
    var mins = Math.max(1, Number(durationMinutes) || 30);
    state.broadcast = {
      id: "bc-" + Date.now(),
      text: String(text).trim().slice(0, 400),
      level: level || "info",
      createdAt: Date.now(),
      expiresAt: Date.now() + mins * 60 * 1000,
    };
    persistToSupabase();
    return state.broadcast;
  }

  function postChatMessage(session, ip, text, isAdminOverride) {
    if (!state.chatEnabled && !isAdminOverride) {
      return { ok: false, error: "Instance chat is currently disabled." };
    }
    var cleanText = String(text || "")
      .trim()
      .slice(0, 360);
    if (!cleanText) {
      return { ok: false, error: "Message cannot be empty." };
    }
    var cleanIp = normalizeIp(ip);
    var ipRule = state.perTargetRules[cleanIp];
    var emailKey = session && session.email ? session.email.toLowerCase() : "";
    var userRule = emailKey ? state.perTargetRules[emailKey] : null;
    if (
      !isAdminOverride &&
      ((ipRule && ipRule.chatMuted) || (userRule && userRule.chatMuted))
    ) {
      return { ok: false, error: "You are muted in instance chat." };
    }

    var role = isAdminOverride ? "ADMIN" : getRoleForUser(session);
    var isPrivileged = role === "ADMIN" || role === "MOD";

    if (!isPrivileged && Array.isArray(state.chatBlockedWords)) {
      var lowerMsg = cleanText.toLowerCase();
      for (var w = 0; w < state.chatBlockedWords.length; w++) {
        var bw = String(state.chatBlockedWords[w] || "")
          .trim()
          .toLowerCase();
        if (bw && lowerMsg.indexOf(bw) !== -1) {
          return {
            ok: false,
            error: "Message blocked by instance word filter.",
          };
        }
      }
    }

    var slowSec = Number(state.chatSlowModeSec) || 0;
    if (!isPrivileged && slowSec > 0) {
      var coolKey = (session && session.sid) || cleanIp;
      var lastTs = chatCooldownBuckets[coolKey] || 0;
      var elapsed = Date.now() - lastTs;
      if (elapsed < slowSec * 1000) {
        var waitSec = Math.ceil((slowSec * 1000 - elapsed) / 1000);
        return {
          ok: false,
          error:
            "Slow mode active: wait " + waitSec + "s before sending again.",
        };
      }
      chatCooldownBuckets[coolKey] = Date.now();
    }

    var author = isAdminOverride
      ? "Admin"
      : session && session.email
      ? session.email.split("@")[0]
      : "User-" + chatPseudonym(cleanIp);

    var msg = {
      id: "msg-" + Date.now() + "-" + Math.random().toString(36).slice(2, 5),
      author: author,
      role: role,
      text: cleanText,
      ip: cleanIp,
      createdAt: Date.now(),
    };
    state.chatMessages.push(msg);
    if (state.chatMessages.length > 150) {
      state.chatMessages.splice(0, state.chatMessages.length - 150);
    }
    persistToSupabase();
    return { ok: true, message: msg };
  }

  function deleteChatMessage(msgId) {
    var before = state.chatMessages.length;
    state.chatMessages = state.chatMessages.filter(function (m) {
      return m.id !== msgId;
    });
    if (state.chatMessages.length !== before) {
      persistToSupabase();
      return true;
    }
    return false;
  }

  function clearChat() {
    state.chatMessages = [];
    persistToSupabase();
  }

  function submitGameRequest(session, ip, body) {
    var title = String((body && body.title) || "")
      .trim()
      .slice(0, 100);
    var url = String((body && body.url) || "")
      .trim()
      .slice(0, 500);
    var kind = body && body.kind === "bug" ? "bug" : "game";
    var notes = String((body && body.notes) || "")
      .trim()
      .slice(0, 400);
    if (!title) {
      return { ok: false, error: "Title is required." };
    }
    var item = {
      id: "req-" + Date.now() + "-" + Math.random().toString(36).slice(2, 5),
      title: title,
      url: url,
      kind: kind,
      notes: notes,
      submittedBy:
        (session && (session.email || session.uid)) || "passcode-user",
      ip: normalizeIp(ip),
      status: "open",
      createdAt: Date.now(),
    };
    state.gameRequests.unshift(item);
    if (state.gameRequests.length > 200) {
      state.gameRequests.pop();
    }
    persistToSupabase();
    sendDiscordAlert(
      kind === "bug" ? "Broken Site Report" : "New Game Request",
      "**" +
        title +
        "**\nURL: " +
        (url || "N/A") +
        "\nNotes: " +
        (notes || "None") +
        "\nFrom: `" +
        item.submittedBy +
        "` (`" +
        item.ip +
        "`)",
      5763719
    );
    return { ok: true, request: item };
  }

  function resolveGameRequest(reqId, action, category) {
    var target = null;
    for (var i = 0; i < state.gameRequests.length; i++) {
      if (state.gameRequests[i].id === reqId) {
        target = state.gameRequests[i];
        break;
      }
    }
    if (!target) return { ok: false, error: "Request not found." };

    if (action === "approve") {
      var safeGameUrl = sanitizeExternalUrl(target.url, 500);
      if (!safeGameUrl) {
        return {
          ok: false,
          error: "Request does not contain a valid http(s) URL.",
        };
      }
      target.status = "approved";
      state.customGames.unshift({
        title: target.title,
        url: safeGameUrl,
        category: category || "community",
        aliases: [],
        addedBy: "admin",
        createdAt: Date.now(),
      });
    } else if (action === "dismiss") {
      target.status = "dismissed";
    } else if (action === "delete") {
      state.gameRequests = state.gameRequests.filter(function (r) {
        return r.id !== reqId;
      });
    }
    persistToSupabase();
    return { ok: true };
  }

  function getAnalyticsSnapshot(defaultPasscode) {
    pruneStaleSessions();
    pruneExpiredBans();

    var nowMin = Math.floor(Date.now() / 60000);
    var chartSeries = [];
    for (var m = 14; m >= 0; m--) {
      var mk = nowMin - m;
      chartSeries.push({
        minuteOffset: -m,
        requests: minuteTrafficBuckets[mk] || 0,
      });
    }

    var domainCounts = Object.create(null);
    accessLogs.forEach(function (l) {
      if (!l.domain) return;
      domainCounts[l.domain] = (domainCounts[l.domain] || 0) + 1;
    });
    var topDomains = Object.keys(domainCounts)
      .map(function (d) {
        return { domain: d, count: domainCounts[d] };
      })
      .sort(function (a, b) {
        return b.count - a.count;
      })
      .slice(0, 15);

    var onlineList = Object.keys(activeSessions).map(function (sid) {
      var s = activeSessions[sid];
      return {
        sid: s.sid,
        uid: s.uid,
        email: s.email,
        mode: s.mode,
        role: s.role,
        ip: s.ip,
        ua: s.ua,
        currentUrl: s.currentUrl,
        tabCount: s.tabCount,
        engine: s.engine,
        createdAt: s.createdAt,
        lastSeen: s.lastSeen,
        expiresAt: s.expiresAt,
        frozen: s.frozen,
      };
    });

    var mem = process.memoryUsage();
    return {
      stats: {
        onlineCount: onlineList.length,
        totalRequests: totalRequestsServed,
        loggedVisits: accessLogs.length,
        activeBans: state.ipBans.length,
        activeKeys: state.accessKeys.filter(function (k) {
          return !k.revoked && (!k.expiresAt || k.expiresAt > Date.now());
        }).length,
        openRequests: state.gameRequests.filter(function (r) {
          return r.status === "open";
        }).length,
        uptimeSec: Math.floor(process.uptime()),
        rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      },
      config: {
        defaultPasswordWarning: adminPassword === "ibossadmin",
        activePasscode: getEffectivePasscode(defaultPasscode),
        camouflageEnabled: state.camouflageEnabled,
        scheduleActiveEffect: getScheduleEffect(),
        scheduleTimeZone: getScheduleTimeZone(),
        scheduleCurrentHour: currentHourIn(getScheduleTimeZone()),
        lockdownEnabled: state.lockdownEnabled,
        lockdownMessage: state.lockdownMessage,
        banPageMessage: state.banPageMessage,
        chatEnabled: state.chatEnabled,
        rateLimitPerMin: state.rateLimitPerMin,
        bruteForceMaxAttempts: state.bruteForceMaxAttempts,
        bruteForceBanMinutes: state.bruteForceBanMinutes,
        whitelistMode: state.whitelistMode,
        domainWhitelist: state.domainWhitelist,
        domainBlacklist: state.domainBlacklist,
        perTargetRules: state.perTargetRules,
        schedule: state.schedule,
        lootlabs: state.lootlabs,
        discordWebhookUrl: state.discordWebhookUrl,
        broadcast: state.broadcast,
        motd: state.motd,
        chatSlowModeSec: state.chatSlowModeSec,
        chatBlockedWords: state.chatBlockedWords || [],
      },
      onlineUsers: onlineList,
      ipBans: state.ipBans,
      accessKeys: state.accessKeys.slice(0, 100),
      inviteLinks: (state.inviteLinks || []).slice(0, 100),
      activePoll: getPublicPoll(null),
      roles: state.roles,
      auditLog: (state.auditLog || []).slice(0, 80),
      customGames: state.customGames,
      gameRequests: state.gameRequests.slice(0, 100),
      chatMessages: state.chatMessages.slice(-80),
      logs: accessLogs.slice(0, 300),
      topDomains: topDomains,
      chartSeries: chartSeries,
    };
  }

  function renderBlockedHtml(title, message, clientIp, statusCode) {
    function escHtml(v) {
      return String(v || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }
    var code = Number(statusCode) || 403;
    var badgeLabel =
      code === 429
        ? "429 · RATE LIMITED"
        : code === 503
        ? "503 · SERVICE UNAVAILABLE"
        : code + " · ACCESS DENIED";
    var safeTitle = escHtml(title || "Access Restricted");
    var safeMsg = escHtml(message || "");
    var safeIp = escHtml(clientIp || "");
    return (
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>" +
      safeTitle +
      "</title>" +
      "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#080c14;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px}" +
      ".box{max-width:480px;width:100%;background:#111827;border:1px solid #1f2937;border-radius:16px;padding:30px;box-shadow:0 24px 48px rgba(0,0,0,.5)}" +
      ".badge{display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(239,68,68,.15);color:#f87171;font-size:12px;font-weight:700;margin-bottom:14px}" +
      "h1{margin:0 0 10px;font-size:22px;color:#f8fafc}p{margin:0 0 14px;color:#94a3b8;line-height:1.55;font-size:14px}" +
      ".meta{font-family:monospace;font-size:12px;color:#64748b;border-top:1px solid #1f2937;padding-top:12px;margin-top:16px}</style></head>" +
      '<body><div class="box"><span class="badge">' +
      badgeLabel +
      "</span><h1>" +
      safeTitle +
      "</h1><p>" +
      safeMsg +
      '</p><div class="meta">Connection IP: ' +
      safeIp +
      "</div></div></body></html>"
    );
  }

  function createInviteLink(opts2) {
    opts2 = opts2 || {};
    var hours = Math.max(1, Number(opts2.durationHours) || 12);
    var maxUses = Math.max(1, Number(opts2.maxUses) || 5);
    var label = String(opts2.label || "Shareable Invite").slice(0, 60);
    var code = "INV-" + crypto.randomBytes(6).toString("hex").toUpperCase();
    var entry = {
      code: code,
      label: label,
      durationHours: hours,
      maxUses: maxUses,
      uses: 0,
      createdAt: Date.now(),
      expiresAt: Date.now() + hours * 3600 * 1000,
      revoked: false,
    };
    if (!Array.isArray(state.inviteLinks)) state.inviteLinks = [];
    state.inviteLinks.unshift(entry);
    persistToSupabase();
    return entry;
  }

  function revokeInviteLink(code) {
    if (!Array.isArray(state.inviteLinks)) return false;
    for (var i = 0; i < state.inviteLinks.length; i++) {
      if (state.inviteLinks[i].code === code) {
        state.inviteLinks[i].revoked = true;
        persistToSupabase();
        return true;
      }
    }
    return false;
  }

  function redeemInviteLink(code) {
    var clean = String(code || "")
      .trim()
      .toUpperCase();
    if (!clean || !Array.isArray(state.inviteLinks)) {
      return { ok: false, error: "Invalid invite link." };
    }
    for (var i = 0; i < state.inviteLinks.length; i++) {
      var inv = state.inviteLinks[i];
      if (safeEqual(String(inv.code || "").toUpperCase(), clean)) {
        if (inv.revoked) {
          return { ok: false, error: "This invite link has been revoked." };
        }
        if (inv.expiresAt && Date.now() > inv.expiresAt) {
          return { ok: false, error: "This invite link has expired." };
        }
        if (inv.uses >= inv.maxUses) {
          return {
            ok: false,
            error: "This invite link has reached its maximum uses.",
          };
        }
        inv.uses++;
        var sessionExp = Date.now() + inv.durationHours * 3600 * 1000;
        persistToSupabase();
        return {
          ok: true,
          code: inv.code,
          durationHours: inv.durationHours,
          expiresAt: sessionExp,
        };
      }
    }
    return { ok: false, error: "Invite link not found." };
  }

  function setMotd(motdObj) {
    motdObj = motdObj || {};
    var enabled = Boolean(motdObj.enabled);
    var title = String(motdObj.title || "Announcement")
      .trim()
      .slice(0, 100);
    var body = String(motdObj.body || "")
      .trim()
      .slice(0, 1500);
    state.motd = {
      id: "motd-" + Date.now(),
      enabled: enabled && Boolean(body),
      title: title,
      body: body,
      updatedAt: Date.now(),
    };
    persistToSupabase();
    return state.motd;
  }

  function createPoll(question, rawOptions) {
    var q = String(question || "")
      .trim()
      .slice(0, 160);
    var list = Array.isArray(rawOptions)
      ? rawOptions
          .map(function (o) {
            return String(o || "")
              .trim()
              .slice(0, 80);
          })
          .filter(Boolean)
      : [];
    if (!q || list.length < 2) {
      return { ok: false, error: "Poll requires a question and 2+ options." };
    }
    state.activePoll = {
      id: "poll-" + Date.now(),
      question: q,
      options: list.slice(0, 5).map(function (lbl, idx) {
        return { id: "opt-" + idx, label: lbl };
      }),
      voters: Object.create(null),
      createdAt: Date.now(),
      closed: false,
    };
    persistToSupabase();
    return { ok: true, poll: getPublicPoll(null) };
  }

  function closePoll() {
    if (state.activePoll) {
      state.activePoll = null;
      persistToSupabase();
    }
    return true;
  }

  function getPublicPoll(voterKey) {
    var p = state.activePoll;
    if (!p || p.closed) return null;
    var counts = Object.create(null);
    p.options.forEach(function (o) {
      counts[o.id] = 0;
    });
    var total = 0;
    var voters = p.voters || Object.create(null);
    Object.keys(voters).forEach(function (vk) {
      var oid = voters[vk];
      if (Object.prototype.hasOwnProperty.call(counts, oid)) {
        counts[oid]++;
        total++;
      }
    });
    var ownVote =
      voterKey && Object.prototype.hasOwnProperty.call(voters, voterKey)
        ? voters[voterKey]
        : null;
    return {
      id: p.id,
      question: p.question,
      totalVotes: total,
      myVote: ownVote || null,
      options: p.options.map(function (o) {
        return {
          id: o.id,
          label: o.label,
          votes: counts[o.id] || 0,
        };
      }),
    };
  }

  function votePoll(optionId, voterKey) {
    if (!state.activePoll || state.activePoll.closed) {
      return { ok: false, error: "No active poll right now." };
    }
    var valid = state.activePoll.options.some(function (o) {
      return o.id === optionId;
    });
    if (!valid) {
      return { ok: false, error: "Invalid poll option." };
    }
    if (!state.activePoll.voters) {
      state.activePoll.voters = Object.create(null);
    }
    var safeKey = String(voterKey || "anon");
    if (
      safeKey === "__proto__" ||
      safeKey === "constructor" ||
      safeKey === "prototype"
    ) {
      return { ok: false, error: "Invalid voter identifier." };
    }
    state.activePoll.voters[safeKey] = optionId;
    persistToSupabase();
    return { ok: true, poll: getPublicPoll(voterKey) };
  }

  return {
    state: state,
    sha256Hex: sha256Hex,
    getClientIp: getClientIp,
    isTrustedPeer: isTrustedPeer,
    publicChatMessage: publicChatMessage,
    onSessionsRevoked: onSessionsRevoked,
    flushAccessLogs: flushAccessLogs,
    stopLogFlushTimer: stopLogFlushTimer,
    extractDomain: extractDomain,
    verifyAdminPassword: verifyAdminPassword,
    rotateAdminPassword: rotateAdminPassword,
    getEffectivePasscode: getEffectivePasscode,
    isCamouflageActive: isCamouflageActive,
    isLockdownActive: isLockdownActive,
    getRoleForUser: getRoleForUser,
    recordAudit: recordAudit,
    getOnlineCount: function () {
      var cutoff = Date.now() - 45000;
      return Object.keys(activeSessions).filter(function (sid) {
        return activeSessions[sid] && activeSessions[sid].lastSeen >= cutoff;
      }).length;
    },
    findActiveBan: findActiveBan,
    banIp: banIp,
    unbanIp: unbanIp,
    recordFailedAuth: recordFailedAuth,
    clearFailedAuth: clearFailedAuth,
    checkRateLimit: checkRateLimit,
    validateAccessCodeOrKey: validateAccessCodeOrKey,
    generateAccessKey: generateAccessKey,
    revokeAccessKey: revokeAccessKey,
    createInviteLink: createInviteLink,
    revokeInviteLink: revokeInviteLink,
    redeemInviteLink: redeemInviteLink,
    setMotd: setMotd,
    createPoll: createPoll,
    closePoll: closePoll,
    votePoll: votePoll,
    getPublicPoll: getPublicPoll,
    checkDomainAllowed: checkDomainAllowed,
    recordTrafficTick: recordTrafficTick,
    logVisit: logVisit,
    clearLogs: clearLogs,
    getLogs: function () {
      return accessLogs;
    },
    isSessionRevoked: isSessionRevoked,
    revokeSessionId: revokeSessionId,
    getAdminSecretHash: getAdminSecretHash,
    sanitizePerTargetRules: sanitizePerTargetRules,
    touchPresence: touchPresence,
    performSessionAction: performSessionAction,
    triggerMassCloak: triggerMassCloak,
    setBroadcast: setBroadcast,
    postChatMessage: postChatMessage,
    deleteChatMessage: deleteChatMessage,
    clearChat: clearChat,
    submitGameRequest: submitGameRequest,
    resolveGameRequest: resolveGameRequest,
    getAnalyticsSnapshot: getAnalyticsSnapshot,
    exportableState: exportableState,
    importPersistedState: importPersistedState,
    debugStateSizes: debugStateSizes,
    pruneAuthState: function () {
      pruneAuthState(true);
    },
    ipMatchesRule: ipMatchesRule,
    persistToSupabase: persistToSupabase,
    flushPendingPersist: flushPendingPersist,
    loadFromSupabase: loadFromSupabase,
    cloudSyncReachable: function () {
      return lastCloudSyncOk;
    },
    sanitizeExternalUrl: sanitizeExternalUrl,
    normalizeScheduleTimeZone: function (tz) {
      var candidate = String(tz === undefined || tz === null ? "" : tz)
        .trim()
        .slice(0, 64);
      return isValidTimeZone(candidate) ? candidate : "";
    },
    sendDiscordAlert: sendDiscordAlert,
    renderBlockedHtml: renderBlockedHtml,
  };
}

module.exports = createAdminManager;
