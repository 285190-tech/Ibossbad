"use strict";

var fs = require("fs");
var path = require("path");
var net = require("net");
var AsyncLocalStorage = require("async_hooks").AsyncLocalStorage;
var zlib = require("zlib");
var tls = require("tls");
var https = require("https");
var http = require("http");
var crypto = require("crypto");
var express = require("express");
var mime = require("mime");
var libCookie = require("cookie");
// eslint-disable-next-line node/no-missing-require
var wispPkg = require("@mercuryworkshop/wisp-js/server");
// eslint-disable-next-line node/no-missing-require
var scramjetPath = require("@mercuryworkshop/scramjet/path").scramjetPath;
// eslint-disable-next-line node/no-missing-require
var baremuxPath = require("@mercuryworkshop/bare-mux/node").baremuxPath;
var libcurlPath = require("@mercuryworkshop/libcurl-transport").libcurlPath;
var epoxyPath = require("@mercuryworkshop/epoxy-transport").epoxyPath;
var Unblocker = require("./unblocker.js");
var createAdminManager = require("./admin-manager.js");
var createDnsCache = require("./dns-cache.js");
var createStaticCache = require("./static-cache.js");
var createVendorBundles = require("./vendor-patches.js").createVendorBundles;
var publicIpPolicy = require("./public-ip-policy.js");
var supabaseAuth = require("./supabase-auth.js");
var gamesCatalog = require("../public/games-catalog.js");

wispPkg.logging.set_level(wispPkg.logging.NONE);
wispPkg.server.options.dns_ttl = 300;
wispPkg.server.options.dns_cache_size = 8192;
wispPkg.server.options.dns_result_order = "ipv4first";
wispPkg.server.options.send_buffer_size = 512;

var sharedDnsCache = createDnsCache({
  maxEntries: 8192,
  ttlMs: 5 * 60 * 1000,
});
var publicDnsLookup = publicIpPolicy.createPublicLookup(sharedDnsCache.lookup);

function resolveWispPublicAddress(hostname) {
  return new Promise(function (resolve, reject) {
    var cleanHostname = String(hostname || "").replace(/^\[|\]$/g, "");
    publicDnsLookup(cleanHostname, { all: true }, function (err, addresses) {
      if (err) return reject(err);
      if (!Array.isArray(addresses) || !addresses.length) {
        return reject(publicIpPolicy.createAccessDeniedError(cleanHostname));
      }
      // Wisp passes this resolved address into its socket connect call, so the
      // validated address is pinned and is not looked up a second time.
      resolve(addresses[0].address);
    });
  });
}

function matchesWispHostnameRule(rules, hostname) {
  if (!Array.isArray(rules)) return false;
  for (var i = 0; i < rules.length; i++) {
    if (
      rules[i] &&
      typeof rules[i].test === "function" &&
      rules[i].test(hostname)
    ) {
      return true;
    }
  }
  return false;
}

var wispOptions = wispPkg.server.options;
var originalWispHostnameWhitelist = wispOptions.hostname_whitelist;
var originalWispHostnameBlacklist = wispOptions.hostname_blacklist;

// The upstream Wisp package exposes its options as process-global mutable
// state, and its hostname rules only receive the target hostname. To apply
// the *per-connection* admin domain policy (whitelist/blacklist/per-target
// rules) without losing the session context, each relay upgrade is run
// inside an AsyncLocalStorage scope that the hostname rule consults. Wisp
// evaluates CONNECT packets from async handlers registered during
// routeRequest, so they inherit this scope.
var wispConnectionContext = new AsyncLocalStorage();

var publicOnlyWispHostnameRule = {
  test: function (hostname) {
    var cleanHostname = String(hostname || "").replace(/^\[|\]$/g, "");
    var family = net.isIP(cleanHostname);
    if (family && !publicIpPolicy.isPublicAddress(cleanHostname)) return false;
    var ctx = wispConnectionContext.getStore();
    if (ctx && ctx.adminMgr) {
      var urlForm = family
        ? "https://" +
          (family === 6 ? "[" + cleanHostname + "]" : cleanHostname)
        : "https://" + cleanHostname;
      var check = ctx.adminMgr.checkDomainAllowed(
        urlForm,
        ctx.clientIp,
        ctx.session
      );
      if (!check.allowed) return false;
    }
    if (family) return true;
    if (originalWispHostnameWhitelist) {
      return matchesWispHostnameRule(originalWispHostnameWhitelist, hostname);
    }
    if (originalWispHostnameBlacklist) {
      return !matchesWispHostnameRule(originalWispHostnameBlacklist, hostname);
    }
    return true;
  },
};
wispOptions.hostname_whitelist = [publicOnlyWispHostnameRule];
wispOptions.allow_direct_ip = true;
wispOptions.allow_private_ips = false;
wispOptions.allow_loopback_ips = false;
wispOptions.dns_method = resolveWispPublicAddress;

// Patch the vendored Scramjet transports (see lib/vendor-patches.js) so WASM
// readiness is awaited before an HTTPSession is constructed and concurrent
// init() calls share a single in-flight promise. The helper validates the
// upstream bundle shape and refuses to serve a patch that cannot run.
var vendorBundles = createVendorBundles();
var patchedLibcurlMjsBuffer = vendorBundles.libcurl.buffer;
var patchedEpoxyMjsBuffer = vendorBundles.epoxy.buffer;

var libcurlMemoryEntry = {
  raw: patchedLibcurlMjsBuffer,
  etag: vendorBundles.libcurl.etag,
  br: null,
  gzip: null,
};

var epoxyMemoryEntry = {
  raw: patchedEpoxyMjsBuffer,
  etag: vendorBundles.epoxy.etag,
  br: null,
  gzip: null,
};

var COMPRESSIBLE_EXT_RE = /\.(js|mjs|cjs|css|html|json|svg|wasm|webmanifest|map|txt)$/i;
var staticFileCompressCache = createStaticCache({
  maxEntries: 192,
  // The cache includes raw files and whichever gzip/Brotli variants clients
  // request. A byte budget keeps large vendor/WASM assets from multiplying
  // memory use while retaining the count limit as a separate guard.
  maxBytes: 32 * 1024 * 1024,
});
var staticFileReadsInFlight = new Map();
var MAX_STATIC_COMPRESS_BYTES = 8 * 1024 * 1024;

function pickAcceptedEncoding(req) {
  var ae = String((req.headers && req.headers["accept-encoding"]) || "");
  if (!ae) return null;

  // Track the quality value instead of just presence: clients can express a
  // preference between Brotli and gzip, and `*` applies to encodings they did
  // not name explicitly. A specific q=0 always overrides the wildcard.
  var accepted = Object.create(null);
  ae.split(",").forEach(function (part) {
    var segments = part.split(";");
    var name = String(segments[0] || "")
      .trim()
      .toLowerCase();
    if (!name) return;
    var quality = 1;
    var qualitySeen = false;
    for (var i = 1; i < segments.length; i++) {
      var match = segments[i]
        .trim()
        .match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i);
      if (match) {
        quality = Number(match[1]);
        qualitySeen = true;
        break;
      }
    }
    // Ignore malformed quality values rather than treating them as an
    // explicit preference for a representation.
    if (qualitySeen || segments.length === 1) {
      accepted[name] = quality;
    }
  });

  function qualityFor(encoding) {
    if (Object.prototype.hasOwnProperty.call(accepted, encoding)) {
      return accepted[encoding];
    }
    return Object.prototype.hasOwnProperty.call(accepted, "*")
      ? accepted["*"]
      : 0;
  }

  var brQuality =
    typeof zlib.brotliCompress === "function" ? qualityFor("br") : 0;
  var gzipQuality = qualityFor("gzip");
  if (brQuality > 0 && brQuality >= gzipQuality) return "br";
  if (gzipQuality > 0) return "gzip";
  return null;
}

function ifNoneMatchMatches(headerValue, etag) {
  if (!headerValue || !etag) return false;
  var strip = function (value) {
    return String(value).trim().replace(/^W\//i, "");
  };
  var wanted = strip(etag);
  return String(headerValue)
    .split(",")
    .some(function (candidate) {
      var normalized = String(candidate).trim();
      return normalized === "*" || strip(normalized) === wanted;
    });
}

function sendMemoryEntry(req, res, entry, contentType, cacheControl) {
  res.setHeader("Vary", "Accept-Encoding");
  if (cacheControl) {
    res.setHeader("Cache-Control", cacheControl);
  }
  if (entry.etag) {
    res.setHeader("ETag", entry.etag);
    // If-None-Match may be a list ("a", "b") or a weak validator (W/"a"), and
    // a shared cache/proxy can legitimately add its own entry. Comparing the
    // whole header string made every revalidation after such a hop re-send
    // the full payload.
    if (
      ifNoneMatchMatches(
        req.headers && req.headers["if-none-match"],
        entry.etag
      )
    ) {
      return res.status(304).end();
    }
  }
  res.setHeader("Content-Type", contentType);

  var hasRange = Boolean(req.headers && req.headers.range);
  var enc = pickAcceptedEncoding(req);
  if (!enc || entry.raw.length < 512 || hasRange) {
    // Memory-backed entries (the patched transport bundles) cannot delegate
    // Range handling to express.static. Ignore their Range request and return
    // the complete identity representation, as permitted by HTTP semantics.
    res.setHeader("Content-Length", entry.raw.length);
    return res.end(req.method === "HEAD" ? undefined : entry.raw);
  }

  if (entry[enc]) {
    res.setHeader("Content-Encoding", enc);
    res.setHeader("Content-Length", entry[enc].length);
    return res.end(req.method === "HEAD" ? undefined : entry[enc]);
  }

  // Concurrent cold requests share the same compression job. Keep the raw
  // fallback on errors and allow a later request to retry compression.
  var pendingKey = enc + "Pending";
  if (!entry[pendingKey]) {
    entry[pendingKey] = new Promise(function (resolve) {
      function done(err, out) {
        if (!err && out) {
          if (entry.staticCacheKey) {
            staticFileCompressCache.setVariant(
              entry.staticCacheKey,
              entry,
              enc,
              out
            );
          } else {
            entry[enc] = out;
          }
        }
        resolve(!err && out ? out : null);
      }
      if (enc === "br") {
        var brParams = {};
        if (
          zlib.constants &&
          zlib.constants.BROTLI_PARAM_QUALITY !== undefined
        ) {
          brParams[zlib.constants.BROTLI_PARAM_QUALITY] = 5;
        }
        zlib.brotliCompress(entry.raw, { params: brParams }, done);
      } else {
        zlib.gzip(entry.raw, { level: 6 }, done);
      }
    });
    entry[pendingKey].then(function () {
      entry[pendingKey] = null;
    });
  }
  return entry[pendingKey].then(function (out) {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    var payload = out || entry.raw;
    if (out) res.setHeader("Content-Encoding", enc);
    res.setHeader("Content-Length", payload.length);
    res.end(req.method === "HEAD" ? undefined : payload);
  });
}

function getContentTypeForFile(filePath) {
  if (/\.wasm$/i.test(filePath)) {
    return "application/wasm";
  }
  if (/\.mjs$/i.test(filePath)) {
    return "application/javascript; charset=utf-8";
  }
  if (/\.webmanifest$/i.test(filePath)) {
    return "application/manifest+json; charset=utf-8";
  }
  var detected =
    (typeof mime.getType === "function"
      ? mime.getType(filePath)
      : mime.lookup && mime.lookup(filePath)) || "application/octet-stream";
  if (/^(text\/|application\/(javascript|json|xml))/i.test(detected)) {
    return detected + "; charset=utf-8";
  }
  return detected;
}

function createCompressedStaticMiddleware(rootDir, cacheControl) {
  var resolvedRoot = path.resolve(rootDir);
  return function compressedStaticMiddleware(req, res, next) {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    // Let express.static preserve byte-range requests instead of returning a
    // full compressed representation with an incorrect 200/Content-Range.
    if (req.headers && req.headers.range) return next();
    var enc = pickAcceptedEncoding(req);
    if (!enc) return next();

    var relPath = (req.path || "/").replace(/^\/+/, "");
    if (!relPath || !COMPRESSIBLE_EXT_RE.test(relPath)) return next();

    var fullPath = path.resolve(resolvedRoot, relPath);
    if (
      fullPath !== resolvedRoot &&
      fullPath.indexOf(resolvedRoot + path.sep) !== 0
    ) {
      return next();
    }

    var cacheKey = fullPath;
    var cached = staticFileCompressCache.get(cacheKey);
    if (cached && process.env.NODE_ENV === "production") {
      // Production assets are immutable for the lifetime of this process. Reuse
      // the in-memory bytes directly instead of issuing an fs.stat per request.
      return sendMemoryEntry(
        req,
        res,
        cached,
        cached.contentType,
        cacheControl
      );
    }

    fs.stat(fullPath, function (statErr, st) {
      if (
        statErr ||
        !st ||
        !st.isFile() ||
        st.size > MAX_STATIC_COMPRESS_BYTES
      ) {
        return next();
      }
      cached = staticFileCompressCache.get(cacheKey);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return sendMemoryEntry(
          req,
          res,
          cached,
          cached.contentType,
          cacheControl
        );
      }
      // Coalesce concurrent reads of the same file and metadata version. A
      // changed development file must never join an older in-flight read.
      var readKey = cacheKey + ":" + st.mtimeMs + ":" + st.size;
      var readPromise = staticFileReadsInFlight.get(readKey);
      if (!readPromise) {
        readPromise = new Promise(function (resolve) {
          fs.readFile(fullPath, function (readErr, buf) {
            if (readErr || !buf) return resolve(null);
            var entry = {
              raw: buf,
              mtimeMs: st.mtimeMs,
              size: st.size,
              etag:
                'W/"' +
                st.size.toString(16) +
                "-" +
                Math.floor(st.mtimeMs).toString(16) +
                '"',
              contentType: getContentTypeForFile(fullPath),
              br: null,
              gzip: null,
              staticCacheKey: cacheKey,
            };
            // Oversized entries are still served, but not retained. Compressed
            // variants are accounted for by the same byte budget when they
            // finish, including when they are requested concurrently.
            staticFileCompressCache.set(cacheKey, entry);
            resolve(entry);
          });
        });
        staticFileReadsInFlight.set(readKey, readPromise);
        readPromise.then(function () {
          staticFileReadsInFlight.delete(readKey);
        });
      }
      return readPromise.then(function (entry) {
        if (!entry) return next();
        return sendMemoryEntry(
          req,
          res,
          entry,
          entry.contentType,
          cacheControl
        );
      });
    });
  };
}

// Last Wisp stream limits applied by any app instance in this process. The
// upstream Wisp package keeps its options in process-global state, so a
// second instance with different limits needs a warning.
var lastWispLimitsApplied = null;

// Returns a probe function with its own state, so two createApp() instances
// in one process (tests, embedded use) cannot read each other's cached
// reachability result.
function createInternetProbe() {
  var serverInternetState = {
    checked: false,
    checking: false,
    ready: null,
    checkedAt: 0,
  };
  var probeHost = process.env.INTERNET_PROBE_HOST || "1.1.1.1";
  var probePort = parsePositiveInteger(process.env.INTERNET_PROBE_PORT, 443);

  function probeServerInternetOnce() {
    var now = Date.now();
    if (
      serverInternetState.checking ||
      (serverInternetState.checked &&
        now - serverInternetState.checkedAt < 60000)
    ) {
      return;
    }
    serverInternetState.checking = true;
    var sock = new net.Socket();
    var settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      serverInternetState.checking = false;
      serverInternetState.checked = true;
      serverInternetState.ready = Boolean(ok);
      serverInternetState.checkedAt = Date.now();
      try {
        sock.destroy();
      } catch (_e) {
        // ignore socket teardown error
      }
    }
    var timer = setTimeout(function () {
      finish(false);
    }, 1200);
    if (timer.unref) timer.unref();
    sock.on("connect", function () {
      clearTimeout(timer);
      finish(true);
    });
    sock.on("error", function () {
      clearTimeout(timer);
      finish(false);
    });
    try {
      sock.connect(probePort, probeHost);
      if (sock.unref) sock.unref();
    } catch (_err) {
      clearTimeout(timer);
      finish(false);
    }
  }

  return { probe: probeServerInternetOnce, state: serverInternetState };
}

var SESSION_COOKIE = "__ibossbad_session";
var ADMIN_COOKIE = "__ibossbad_admin";
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// No Supabase project is baked into the source any more. A committed default
// project meant every deployment that forgot to set SUPABASE_URL sent its
// users' credentials and cloud data to a third party's database. Cloud
// accounts/sync stay off until an operator configures their own project
// (see docs/supabase-setup.md and supabase/schema.sql).

function base64UrlEncode(str) {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(b64) {
  var normalized = String(b64).replace(/-/g, "+").replace(/_/g, "/");
  while (normalized.length % 4 !== 0) {
    normalized += "=";
  }
  return Buffer.from(normalized, "base64").toString("utf8");
}

function signSession(payload, secret) {
  var body = base64UrlEncode(JSON.stringify(payload));
  var sig = crypto
    .createHmac("sha256", secret)
    .update(body)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return body + "." + sig;
}

function verifySession(token, secret) {
  if (!token || typeof token !== "string") return null;
  var dot = token.indexOf(".");
  if (dot === -1) return null;
  var body = token.substr(0, dot);
  var sig = token.substr(dot + 1);
  var expected = crypto
    .createHmac("sha256", secret)
    .update(body)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  var sigBuf = Buffer.from(sig, "utf8");
  var expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    var payload = JSON.parse(base64UrlDecode(body));
    if (!payload || typeof payload.exp !== "number") return null;
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch (_err) {
    return null;
  }
}

// Supabase access tokens are verified by RS256 signature against the
// project's published JWKS keys (see lib/supabase-auth.js). Decoding payload
// claims without signature verification allowed anyone to mint sessions for
// arbitrary users and roles, so no unsigned-claim fallback exists here.

function parseTrustedProxies(raw) {
  if (raw === undefined || raw === null) {
    raw = process.env.TRUSTED_PROXIES;
  }
  if (raw === undefined || raw === null) return ["127.0.0.1", "::1"];
  var list = Array.isArray(raw) ? raw : String(raw).split(",");
  var parsed = list
    .map(function (entry) {
      return String(entry || "").trim();
    })
    .filter(Boolean);
  return parsed.length ? parsed : ["127.0.0.1", "::1"];
}

function jsonRequest(targetUrl, options, callback) {
  options = options || {};
  var parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (err) {
    return callback(err);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return callback(
      new Error("Only public HTTP(S) service targets are allowed.")
    );
  }

  var proto = parsed.protocol === "https:" ? https : http;
  var bodyStr = options.body ? JSON.stringify(options.body) : null;
  var headers = Object.assign(
    {
      Accept: "application/json",
    },
    options.headers || {}
  );
  if (bodyStr) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = Buffer.byteLength(bodyStr);
  }

  var done = false;
  var timeoutMs = options.timeout || 6000;
  var req = null;
  var hardTimer = setTimeout(function () {
    if (req) req.destroy(new Error("Upstream request timed out"));
    finish(new Error("Upstream request timed out"));
  }, timeoutMs);
  if (hardTimer.unref) hardTimer.unref();

  function finish(err, resData) {
    if (done) return;
    done = true;
    clearTimeout(hardTimer);
    callback(err, resData);
  }

  var hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  publicDnsLookup(hostname, { all: true }, function (dnsErr, addresses) {
    if (done) return;
    if (dnsErr || !Array.isArray(addresses) || !addresses.length) {
      return finish(dnsErr || publicIpPolicy.createAccessDeniedError(hostname));
    }

    try {
      // Pin the service request to the address validated above. Disable pooling
      // here so a socket opened by another caller cannot bypass this lookup.
      req = proto.request(
        {
          protocol: parsed.protocol,
          hostname: hostname,
          port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: options.method || "GET",
          headers: headers,
          timeout: timeoutMs,
          agent: false,
          lookup: publicIpPolicy.createPinnedLookup(addresses[0]),
        },
        function (res) {
          // A response stream that errors mid-body (reset by the peer,
          // truncated TLS record) must not crash the process: without this
          // listener Node raises an unhandled 'error' on the stream.
          res.on("error", function (err) {
            finish(err);
          });
          var chunks = [];
          var received = 0;
          // Never buffer an unbounded upstream response in memory: these
          // callers only expect small JSON documents.
          var maxBytes = options.maxResponseBytes || 5 * 1024 * 1024;
          res.on("data", function (c) {
            received += c.length;
            if (received > maxBytes) {
              res.destroy();
              finish(new Error("Upstream response exceeded the size limit."));
              return;
            }
            chunks.push(c);
          });
          res.on("end", function () {
            var raw = Buffer.concat(chunks).toString("utf8");
            var json = null;
            try {
              json = raw ? JSON.parse(raw) : null;
            } catch (_e) {
              json = null;
            }
            finish(null, {
              status: res.statusCode,
              data: json,
              raw: raw,
            });
          });
        }
      );

      req.on("error", function (err) {
        finish(err);
      });
      req.on("timeout", function () {
        req.destroy(new Error("Upstream request timed out"));
      });

      if (bodyStr) {
        req.write(bodyStr);
      }
      req.end();
    } catch (err) {
      finish(err);
    }
  });
}

function parsePositiveInteger(value, fallback) {
  var parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function createApp(options) {
  options = options || {};
  var internetProbe = createInternetProbe();
  var probeServerInternetOnce = internetProbe.probe;
  var serverInternetState = internetProbe.state;

  var hasCustomProxyAgent = Boolean(options.httpAgent || options.httpsAgent);
  if (
    hasCustomProxyAgent &&
    options.allowPrivateProxyTargets !== true &&
    options.trustCustomProxyAgents !== true
  ) {
    throw new Error(
      "Custom proxy agents bypass the default public-egress guard; set trustCustomProxyAgents: true only for a trusted agent."
    );
  }
  var bypassPublicProxyPolicy =
    options.allowPrivateProxyTargets === true ||
    (hasCustomProxyAgent && options.trustCustomProxyAgents === true);

  // Safe downloads stay public-unicast-only by default. The private-target
  // opt-in exists solely for local test fixtures, mirroring
  // allowPrivateProxyTargets / allowPrivateMggTargets.
  var allowPrivateDownloadTargets =
    options.allowPrivateDownloadTargets === true;
  var downloadLookup = allowPrivateDownloadTargets
    ? sharedDnsCache.lookup
    : publicDnsLookup;
  var downloadMaxBytes = parsePositiveInteger(
    options.downloadMaxBytes,
    100 * 1024 * 1024
  );

  // Restore the self-hosted Wisp relay's public-only policy whenever an app is
  // created; the upstream Wisp package exposes these as mutable global options.
  // NOTE: those globals (including stream limits) are shared process-wide —
  // run ONE createApp instance per process. Per-connection domain policy is
  // applied through wispConnectionContext, so it is instance-correct even
  // though the transport options are not.
  wispOptions.hostname_whitelist = [publicOnlyWispHostnameRule];
  wispOptions.allow_direct_ip = true;
  wispOptions.allow_private_ips = false;
  wispOptions.allow_loopback_ips = false;
  wispOptions.dns_method = resolveWispPublicAddress;

  // Wisp's stream limits are per WebSocket. Keep each relay connection bounded
  // by default, while allowing operators to tune the limits for their workload.
  wispPkg.server.options.stream_limit_total = parsePositiveInteger(
    options.wispStreamLimitTotal !== undefined
      ? options.wispStreamLimitTotal
      : process.env.WISP_STREAM_LIMIT_TOTAL,
    256
  );
  wispPkg.server.options.stream_limit_per_host = parsePositiveInteger(
    options.wispStreamLimitPerHost !== undefined
      ? options.wispStreamLimitPerHost
      : process.env.WISP_STREAM_LIMIT_PER_HOST,
    64
  );
  var wispLimitsNow = {
    total: wispPkg.server.options.stream_limit_total,
    perHost: wispPkg.server.options.stream_limit_per_host,
  };
  if (
    lastWispLimitsApplied &&
    (lastWispLimitsApplied.total !== wispLimitsNow.total ||
      lastWispLimitsApplied.perHost !== wispLimitsNow.perHost)
  ) {
    console.warn(
      "[ibossbad] WARNING: multiple createApp() instances with different " +
        "Wisp stream limits share one process; the relay's global options " +
        "use the last instance's values. Run one app per process."
    );
  }
  lastWispLimitsApplied = wispLimitsNow;

  var gameAvailabilityByUrl = Object.create(null);
  var pendingGameAvailabilityChecks = Object.create(null);
  var gameAvailabilityUsageByIp = Object.create(null);
  var gameAvailabilityTimer = null;
  var gameAvailabilityIntervalMs = Number(
    options.gameAvailabilityIntervalMs ||
      process.env.GAME_AVAILABILITY_INTERVAL_MS ||
      24 * 60 * 60 * 1000
  );
  if (
    !isFinite(gameAvailabilityIntervalMs) ||
    gameAvailabilityIntervalMs < 1000
  ) {
    gameAvailabilityIntervalMs = 24 * 60 * 60 * 1000;
  }
  var gameAvailabilityTimeoutMs = Number(
    options.gameAvailabilityTimeoutMs ||
      process.env.GAME_AVAILABILITY_TIMEOUT_MS ||
      3500
  );
  if (!isFinite(gameAvailabilityTimeoutMs) || gameAvailabilityTimeoutMs < 100) {
    gameAvailabilityTimeoutMs = 3500;
  }
  var gameAvailabilityConcurrency = Number(
    options.gameAvailabilityConcurrency || 8
  );
  if (
    !isFinite(gameAvailabilityConcurrency) ||
    gameAvailabilityConcurrency < 1
  ) {
    gameAvailabilityConcurrency = 8;
  }
  gameAvailabilityConcurrency = Math.min(gameAvailabilityConcurrency, 16);

  var prefix = options.prefix || process.env.PROXY_PREFIX || "/proxy/";
  if (prefix.substr(-1) !== "/") {
    prefix += "/";
  }

  var authRequired =
    options.authRequired !== undefined
      ? Boolean(options.authRequired)
      : process.env.REQUIRE_AUTH !== "false";

  var passcodeDisabled =
    options.disablePasscode !== undefined
      ? Boolean(options.disablePasscode)
      : process.env.DISABLE_PASSCODE === "true";

  var initialPasscode = passcodeDisabled
    ? ""
    : options.passcode !== undefined
    ? String(options.passcode)
    : process.env.PROXY_PASSCODE !== undefined
    ? String(process.env.PROXY_PASSCODE)
    : "ibossbad";

  var sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || "";
  if (!sessionSecret) {
    // Never derive the signing secret from the passcode: the fallback used to
    // be "ibossbad-session-key-v1-<passcode>", which made session and admin
    // cookies forgeable by anyone who knew (or guessed) the passcode. A
    // random per-process secret keeps cookies unverifiable offline; operators
    // who want sessions to survive restarts must set SESSION_SECRET.
    sessionSecret = crypto.randomBytes(32).toString("hex");
    console.warn(
      "[ibossbad] WARNING: SESSION_SECRET is not set. Generated a random " +
        "per-process signing secret; all sessions and cookies will be " +
        "invalidated on restart. Set SESSION_SECRET for stable sessions."
    );
  }

  // Client IPs come from the socket unless the immediate peer is a configured
  // trusted proxy. Default trusts only loopback so a same-host reverse proxy
  // keeps working while remote clients cannot spoof X-Forwarded-For to dodge
  // IP bans, rate limits, or brute-force lockouts.
  var trustedProxies = parseTrustedProxies(options.trustedProxies);

  // Optional origin isolation for the legacy Stream engine. Proxied HTML
  // executes JavaScript; on the application origin that script could call
  // /api/* with the viewer's cookies (including an admin's). When
  // PROXY_CONTENT_ORIGIN is configured, all /proxy/ content is served from a
  // separate origin that never serves the shell or the API, so remote code
  // is confined by the browser's same-origin policy. See
  // docs/security-audit-notes.md for the remaining Scramjet limitation.
  var contentOrigin = String(
    options.contentOrigin || process.env.PROXY_CONTENT_ORIGIN || ""
  ).trim();
  var contentHost = "";
  if (contentOrigin) {
    var parsedContentOrigin;
    try {
      parsedContentOrigin = new URL(contentOrigin);
    } catch (_err) {
      throw new Error("PROXY_CONTENT_ORIGIN must be a valid http(s) origin.");
    }
    if (
      (parsedContentOrigin.protocol !== "http:" &&
        parsedContentOrigin.protocol !== "https:") ||
      parsedContentOrigin.username ||
      parsedContentOrigin.password ||
      parsedContentOrigin.pathname !== "/" ||
      parsedContentOrigin.search ||
      parsedContentOrigin.hash
    ) {
      throw new Error(
        "PROXY_CONTENT_ORIGIN must be an http(s) origin without credentials, path, query, or fragment."
      );
    }
    contentOrigin = parsedContentOrigin.origin;
    contentHost = parsedContentOrigin.host.toLowerCase();
  }

  function getEffectiveRequestHost(req) {
    var host = String((req.headers && req.headers.host) || "");
    if (adminMgr.isTrustedPeer(req)) {
      var forwardedHost = req.headers && req.headers["x-forwarded-host"];
      if (forwardedHost) host = String(forwardedHost).split(",")[0].trim();
    }
    return host;
  }

  function isContentHostReq(req) {
    return Boolean(
      contentHost && getEffectiveRequestHost(req).toLowerCase() === contentHost
    );
  }

  var supabaseUrl = String(
    options.supabaseUrl || process.env.SUPABASE_URL || ""
  ).replace(/\/+$/, "");

  var supabaseAnonKey =
    options.supabaseAnonKey || process.env.SUPABASE_ANON_KEY || "";

  var supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

  // Verifies Supabase access tokens by RS256 signature (JWKS). Tests and
  // trusted integrations can inject their own verifier via the
  // verifySupabaseAccessToken option; the default never trusts unsigned claims.
  var verifySupabaseAccessToken =
    typeof options.verifySupabaseAccessToken === "function"
      ? options.verifySupabaseAccessToken
      : !supabaseConfigured
      ? async function () {
          return null;
        }
      : supabaseAuth.createJwksTokenVerifier({
          supabaseUrl: supabaseUrl,
          getJson: function (url) {
            return new Promise(function (resolve, reject) {
              jsonRequest(
                url,
                { method: "GET", timeout: 5000 },
                function (err, resp) {
                  if (err) return reject(err);
                  if (!resp || resp.status >= 400 || !resp.data) {
                    return reject(
                      new Error("Unable to fetch Supabase JWKS keys.")
                    );
                  }
                  return resolve(resp.data);
                }
              );
            });
          },
        });

  async function resolveSupabaseClaims(token) {
    try {
      return await verifySupabaseAccessToken(token, supabaseUrl);
    } catch (_err) {
      return null;
    }
  }

  var adminMgr = createAdminManager({
    adminPassword: options.adminPassword,
    adminEmails: options.adminEmails,
    supabaseUrl: supabaseUrl,
    supabaseAnonKey: supabaseAnonKey,
    jsonRequest: jsonRequest,
    trustedProxies: trustedProxies,
  });

  // Hydrate saved bans, keys, roles & config from Supabase in background
  if (options.autoLoadSupabase !== false) {
    adminMgr.loadFromSupabase();
  }

  if (authRequired && !adminMgr.getEffectivePasscode(initialPasscode)) {
    console.warn(
      "[ibossbad] NOTICE: no passcode is configured (PROXY_PASSCODE empty or " +
        "DISABLE_PASSCODE=true), so the access gate is OPEN to anyone who can " +
        "reach this port. Set PROXY_PASSCODE (or create a 12h key and enable " +
        "one) before exposing the instance to the internet."
    );
  }

  var app = express();
  app.disable("x-powered-by");
  // Express itself must only honor X-Forwarded-* from the configured trusted
  // proxies; getClientIp() applies the same policy for bans and rate limits.
  app.set("trust proxy", trustedProxies);

  function isHttpsReq(req) {
    if (req.protocol === "https") return true;
    if (req.socket && req.socket.encrypted) return true;
    // Raw forwarded headers are only trusted from a configured reverse
    // proxy, matching the client-IP policy (Express req.protocol already
    // applies the same trust list).
    return (
      adminMgr.isTrustedPeer(req) &&
      (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https"
    );
  }

  function getSessionFromReq(req) {
    var cookies = libCookie.parse((req.headers && req.headers.cookie) || "");
    var parsed = verifySession(cookies[SESSION_COOKIE], sessionSecret);
    if (!parsed) return null;
    if (adminMgr.isSessionRevoked(parsed)) return null;
    return parsed;
  }

  function currentAdminPwVersion() {
    return crypto
      .createHmac("sha256", sessionSecret)
      .update("adm-pwv:" + adminMgr.getAdminSecretHash())
      .digest("hex")
      .slice(0, 16);
  }

  function adminPwVersionMatches(candidate) {
    if (typeof candidate !== "string" || !candidate) return false;
    var expected = currentAdminPwVersion();
    var bufA = Buffer.from(candidate);
    var bufB = Buffer.from(expected);
    return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
  }

  function getAdminFromReq(req) {
    // The content origin never grants admin rights: proxied pages must not
    // be able to act as an administrator even if a cookie or header leaks.
    if (isContentHostReq(req)) return null;
    var cookies = libCookie.parse((req.headers && req.headers.cookie) || "");
    var parsed = verifySession(cookies[ADMIN_COOKIE], sessionSecret);
    if (
      parsed &&
      parsed.admin === true &&
      !adminMgr.isSessionRevoked(parsed) &&
      adminPwVersionMatches(parsed.pwv)
    ) {
      return parsed;
    }
    var hdrSecret = req.headers && req.headers["x-admin-password"];
    if (hdrSecret) {
      if (adminMgr.verifyAdminPassword(hdrSecret)) {
        adminMgr.clearFailedAuth(adminMgr.getClientIp(req));
        return { admin: true, viaHeader: true };
      }
      // Header-based admin guesses count toward the brute-force lockout
      // exactly like /api/admin/login failures. Record once per request:
      // getAdminFromReq runs in several middleware layers.
      if (!req._ibossAdminHeaderFailCounted) {
        req._ibossAdminHeaderFailCounted = true;
        adminMgr.recordFailedAuth(adminMgr.getClientIp(req), "admin-header");
      }
      return null;
    }
    var userSess = getSessionFromReq(req);
    if (
      userSess &&
      userSess.mode === "supabase" &&
      adminMgr.getRoleForUser(userSess) === "ADMIN"
    ) {
      return {
        admin: true,
        viaAccount: true,
        email: userSess.email,
        exp: userSess.exp,
      };
    }
    return null;
  }

  function isAuthenticated(req) {
    if (!authRequired) return true;
    // "Disable the passcode" (PROXY_PASSCODE="", DISABLE_PASSCODE=true, or an
    // admin override to an empty value) is documented as opening the gate.
    // Without this check the shell still rendered a gate with the passcode tab
    // hidden, so a fresh visitor had no way to get a session and every /proxy/,
    // /scramjet/ and /mgg-games/ request answered 401. verifyAccountGateAccess()
    // already treats "no passcode configured" as allowed; the proxy routes now
    // agree with it. Admins can still re-enable the gate at any time from the
    // admin panel, which re-locks new visitors on their next request.
    if (!adminMgr.getEffectivePasscode(initialPasscode)) return true;
    return Boolean(getSessionFromReq(req)) || Boolean(getAdminFromReq(req));
  }

  function appendSetCookieHeader(res, cookieStr) {
    var existing = res.getHeader("Set-Cookie");
    if (!existing) {
      res.setHeader("Set-Cookie", cookieStr);
    } else if (Array.isArray(existing)) {
      res.setHeader("Set-Cookie", existing.concat(cookieStr));
    } else {
      res.setHeader("Set-Cookie", [existing, cookieStr]);
    }
  }

  function setSessionCookie(req, res, sessionData) {
    var ttlMs = sessionData.expiresAt
      ? Math.max(60000, sessionData.expiresAt - Date.now())
      : SESSION_TTL_MS;
    var payload = {
      sid: sessionData.sid || "s-" + crypto.randomBytes(8).toString("hex"),
      uid: sessionData.uid,
      email: sessionData.email || null,
      mode: sessionData.mode,
      exp: sessionData.expiresAt || Date.now() + SESSION_TTL_MS,
    };
    var signed = signSession(payload, sessionSecret);
    var serialized = libCookie.serialize(SESSION_COOKIE, signed, {
      httpOnly: true,
      path: "/",
      maxAge: Math.floor(ttlMs / 1000),
      sameSite: "lax",
      secure: isHttpsReq(req),
    });
    appendSetCookieHeader(res, serialized);
    return payload;
  }

  function setAdminCookie(req, res) {
    var payload = {
      admin: true,
      sid: "adm-" + crypto.randomBytes(6).toString("hex"),
      pwv: currentAdminPwVersion(),
      exp: Date.now() + SESSION_TTL_MS,
    };
    var signed = signSession(payload, sessionSecret);
    var serialized = libCookie.serialize(ADMIN_COOKIE, signed, {
      httpOnly: true,
      path: "/",
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
      sameSite: "lax",
      secure: isHttpsReq(req),
    });
    appendSetCookieHeader(res, serialized);
    return payload;
  }

  function clearSessionCookies(req, res, includeAdmin) {
    var secure = isHttpsReq(req);
    var list = [
      libCookie.serialize(SESSION_COOKIE, "", {
        httpOnly: true,
        path: "/",
        maxAge: 0,
        sameSite: "lax",
        secure: secure,
      }),
      libCookie.serialize("__unblocker_origin", "", {
        httpOnly: true,
        path: "/",
        maxAge: 0,
        sameSite: "lax",
        secure: secure,
      }),
    ];
    if (includeAdmin) {
      list.push(
        libCookie.serialize(ADMIN_COOKIE, "", {
          httpOnly: true,
          path: "/",
          maxAge: 0,
          sameSite: "lax",
          secure: secure,
        })
      );
    }
    res.setHeader("Set-Cookie", list);
  }

  // Apply shell/API protections without imposing them on rewritten web content.
  app.use(function (req, res, next) {
    if (
      req.path === "/" ||
      req.path.indexOf("/ui/") === 0 ||
      req.path.indexOf("/api/") === 0
    ) {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "same-origin");
    }
    next();
  });

  // Cheap requests that only load or poll the application shell are paced in a
  // separate bucket with a much higher ceiling (see SHELL_RATE_LIMIT_MULTIPLIER).
  // The shell pulls ~20 scripts/styles plus up to 207 game covers, and it polls
  // /api/status, /api/presence/heartbeat and /api/chat every few seconds; all of
  // that used to drain the same 240/min budget as proxied traffic, so a single
  // catalog visit (or a school NAT shared by several tabs) answered 429 for
  // every request — including /api/status and the tunnel bootstrap — for a full
  // minute. Proxied content, downloads, uploads and auth attempts keep the
  // strict global budget.
  var SHELL_RATE_LIMIT_MULTIPLIER = 20;
  var SHELL_STATIC_PREFIXES = [
    "/ui/",
    "/vendor/",
    "/scram/",
    "/scramjet/",
    "/baremux/",
    "/libcurl/",
    "/epoxy/",
  ];
  var SHELL_STATIC_PATHS = [
    "/",
    "/index.html",
    "/sw.js",
    "/manifest.webmanifest",
    "/favicon.ico",
    "/robots.txt",
  ];
  // Read-only state endpoints the shell polls, plus the presence heartbeat that
  // every unlocked tab posts on a timer. Writes (chat messages, requests) stay
  // on the strict bucket.
  var SHELL_STATE_PATHS = [
    "/api/status",
    "/api/health",
    "/api/games",
    "/api/chat",
    "/api/presence/heartbeat",
  ];

  function getShellRateLimitBucket(req) {
    var path = String(req.path || "/");
    var isRead = req.method === "GET" || req.method === "HEAD";
    var isHeartbeat =
      req.method === "POST" && path === "/api/presence/heartbeat";
    if (!isRead && !isHeartbeat) return null;
    if (SHELL_STATIC_PATHS.indexOf(path) !== -1) return "shell";
    for (var i = 0; i < SHELL_STATIC_PREFIXES.length; i++) {
      if (path.indexOf(SHELL_STATIC_PREFIXES[i]) === 0) return "shell";
    }
    // The heartbeat is the only POST in this list, so an exact match is safe.
    if (isRead && SHELL_STATE_PATHS.indexOf(path) !== -1) return "shell";
    return null;
  }

  // Global IP Ban + Rate-Limit + Lockdown Enforcement Middleware
  app.use(function (req, res, next) {
    var clientIp = adminMgr.getClientIp(req);
    var isAdmin = Boolean(getAdminFromReq(req));
    // Exact match only: the Docker/Compose healthcheck must stay reachable
    // during bans and rate limiting, but unrelated paths should not inherit
    // that exemption just by sharing a prefix.
    var healthPath = req.path.replace(/\/+$/, "");
    var isHealthEndpoint = healthPath === "/api/health";
    var isAdminLoginEndpoint = req.url.indexOf("/api/admin/login") === 0;

    if (!isAdmin && !isHealthEndpoint) {
      var activeBan = adminMgr.findActiveBan(clientIp);
      // Enforce auto-bans (brute-force lockouts) even on /api/admin/login so
      // an attacker cannot keep guessing after being locked out. A manual
      // CIDR ban still lets an administrator recover via /api/admin/login
      // (subject to rate limiting and brute-force auto-ban below).
      if (activeBan && (!isAdminLoginEndpoint || activeBan.auto)) {
        if (req.url.indexOf("/api/") === 0) {
          return res.status(403).json({
            ok: false,
            banned: true,
            error: activeBan.reason + " — " + adminMgr.state.banPageMessage,
          });
        }
        return res
          .status(403)
          .type("html")
          .send(
            adminMgr.renderBlockedHtml(
              "Connection Restricted",
              activeBan.reason + " — " + adminMgr.state.banPageMessage,
              clientIp
            )
          );
      }

      var sess = getSessionFromReq(req);
      var shellBucket = getShellRateLimitBucket(req);
      var rl = adminMgr.checkRateLimit(
        clientIp,
        sess,
        shellBucket
          ? {
              bucket: shellBucket,
              limitMultiplier: SHELL_RATE_LIMIT_MULTIPLIER,
            }
          : null
      );
      if (!rl.allowed) {
        var retryAfterSec = Number(rl.retryAfterSec) || 30;
        res.setHeader("Retry-After", String(retryAfterSec));
        if (req.url.indexOf("/api/") === 0) {
          return res.status(429).json({
            ok: false,
            error: "Rate limit exceeded. Slow down for a moment.",
            retryAfterSec: retryAfterSec,
          });
        }
        return res
          .status(429)
          .type("html")
          .send(
            adminMgr.renderBlockedHtml(
              "Too Many Requests",
              "Your connection exceeded the per-minute request limit. Please wait " +
                retryAfterSec +
                " seconds.",
              clientIp,
              429
            )
          );
      }
    }

    next();
  });

  // --- Content-origin isolation (PROXY_CONTENT_ORIGIN) ---
  // On the content host, only proxy content and the assets it needs are
  // served. The shell, API, admin suite, Scramjet/Wisp endpoints, and game
  // mirrors stay on the application origin, so JavaScript from a proxied
  // site cannot reach them same-origin.
  var RESERVED_SHELL_PREFIXES = [
    "/api",
    "/ui",
    "/vendor",
    "/scram",
    "/scramjet",
    "/baremux",
    "/libcurl",
    "/epoxy",
    "/mgg-games",
    "/emulator-sandbox",
    "/sw.js",
    "/manifest.webmanifest",
  ];
  function isReservedShellPath(rawPath) {
    var norm = String(rawPath || "/")
      .replace(/^\/+/, "/")
      .toLowerCase();
    if (norm === "/") return true;
    for (var i = 0; i < RESERVED_SHELL_PREFIXES.length; i++) {
      var base = RESERVED_SHELL_PREFIXES[i];
      if (norm === base || norm.indexOf(base + "/") === 0) {
        return true;
      }
    }
    return false;
  }

  app.use(function (req, res, next) {
    if (!isContentHostReq(req)) return next();
    var p = req.path || "/";
    var allowed =
      p.indexOf(prefix) === 0 ||
      p === prefix.substr(0, prefix.length - 1) ||
      p.indexOf("/lesson-media/") === 0 ||
      p === "/__iboss_content" ||
      p === "/favicon.ico";
    if (!allowed) {
      // Never let Referer or __unblocker_origin expose Ibossbad's own shell,
      // API, service worker, vendor bundles, or game mirrors on the content
      // host — those Express routes run BEFORE unblocker and would be reached
      // same-origin by untrusted proxied scripts.
      if (isReservedShellPath(p)) {
        return res
          .status(404)
          .type("text/plain")
          .send("Not available on the content origin.");
      }
      // Referer-less subresource recovery (workers/fonts/dynamic imports)
      // still needs the unblocker's origin-cookie/referer fallback paths for
      // arbitrary upstream root-relative paths.
      var ref = String(req.headers.referer || "");
      var cookies = libCookie.parse(req.headers.cookie || "");
      var recoverable =
        ref.indexOf(prefix) !== -1 || Boolean(cookies.__unblocker_origin);
      if (!recoverable) {
        return res
          .status(404)
          .type("text/plain")
          .send("Not available on the content origin.");
      }
    }
    next();
  });

  // Signed cross-origin handoff: establishes the proxy session cookie on
  // the content host, then redirects to the requested proxy path.
  app.all("/__iboss_content", function (req, res, next) {
    if (!contentOrigin || !isContentHostReq(req)) return next();
    var rawTicket = req.query && req.query.ticket;
    var ticket = typeof rawTicket === "string" ? rawTicket : "";
    var verified = verifySession(ticket, sessionSecret);
    if (!verified || !verified.contentTicket || !verified.sid) {
      return res
        .status(403)
        .type("text/plain")
        .send("Invalid or expired content ticket. Reload the browser tab.");
    }
    if (adminMgr.isSessionRevoked({ sid: verified.sid })) {
      return res
        .status(403)
        .type("text/plain")
        .send("This session has been revoked.");
    }
    var rawNext = req.query && req.query.next;
    var nextUrl = typeof rawNext === "string" ? rawNext : prefix;
    var nextOk =
      nextUrl.indexOf("//") !== 0 &&
      nextUrl.indexOf("\\") === -1 &&
      !/[\r\n]/.test(nextUrl) &&
      (nextUrl.indexOf(prefix) === 0 ||
        nextUrl === prefix.substr(0, prefix.length - 1) ||
        nextUrl.indexOf("/lesson-media/") === 0);
    if (!nextOk) nextUrl = prefix;
    setSessionCookie(req, res, {
      sid: verified.sid,
      uid: verified.uid,
      email: verified.email || null,
      mode: verified.mode,
      expiresAt: verified.sessExp || Date.now() + SESSION_TTL_MS,
    });
    return res.redirect(
      req.method === "GET" || req.method === "HEAD" ? 302 : 307,
      nextUrl
    );
  });

  // Static UI assets & local WASM/AST/JSZip vendor modules (mounted BEFORE unblocker)
  var publicDir = path.join(__dirname, "..", "public");
  var staticCacheAge = process.env.NODE_ENV === "production" ? "1h" : 0;
  var uiCacheHeader =
    process.env.NODE_ENV === "production"
      ? "public, max-age=3600"
      : "public, max-age=0";
  var IMMUTABLE_CACHE_HEADER = "public, max-age=604800, immutable";

  function setImmutableWasmHeaders(res, filePath) {
    res.setHeader("Cache-Control", IMMUTABLE_CACHE_HEADER);
    if (/\.wasm$/i.test(filePath)) {
      res.setHeader("Content-Type", "application/wasm");
    }
  }

  var libcurlVendorDir = path.dirname(require.resolve("libcurl.js"));
  var acornVendorDir = path.dirname(require.resolve("acorn"));
  var acornWalkVendorDir = path.dirname(require.resolve("acorn-walk"));
  var jszipVendorDir = path.dirname(require.resolve("jszip/dist/jszip.min.js"));

  app.get("/manifest.webmanifest", function (req, res) {
    res.type("application/manifest+json; charset=utf-8");
    res.sendFile(path.join(publicDir, "manifest.webmanifest"));
  });
  app.use("/ui", createCompressedStaticMiddleware(publicDir, uiCacheHeader));
  app.use(
    "/ui",
    express.static(publicDir, {
      index: false,
      maxAge: staticCacheAge,
    })
  );
  app.use(
    "/vendor/libcurl",
    createCompressedStaticMiddleware(libcurlVendorDir, IMMUTABLE_CACHE_HEADER),
    express.static(libcurlVendorDir, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.use(
    "/vendor/acorn",
    createCompressedStaticMiddleware(acornVendorDir, IMMUTABLE_CACHE_HEADER),
    express.static(acornVendorDir, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.use(
    "/vendor/acorn-walk",
    createCompressedStaticMiddleware(
      acornWalkVendorDir,
      IMMUTABLE_CACHE_HEADER
    ),
    express.static(acornWalkVendorDir, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.use(
    "/vendor/jszip",
    createCompressedStaticMiddleware(jszipVendorDir, IMMUTABLE_CACHE_HEADER),
    express.static(jszipVendorDir, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.use(
    "/scram",
    createCompressedStaticMiddleware(scramjetPath, IMMUTABLE_CACHE_HEADER),
    express.static(scramjetPath, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.use(
    "/baremux",
    createCompressedStaticMiddleware(baremuxPath, IMMUTABLE_CACHE_HEADER),
    express.static(baremuxPath, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.get("/libcurl/index.mjs", function (req, res) {
    sendMemoryEntry(
      req,
      res,
      libcurlMemoryEntry,
      "application/javascript; charset=utf-8",
      IMMUTABLE_CACHE_HEADER
    );
  });
  app.use(
    "/libcurl",
    createCompressedStaticMiddleware(libcurlPath, IMMUTABLE_CACHE_HEADER),
    express.static(libcurlPath, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );
  app.get("/epoxy/index.mjs", function (req, res) {
    sendMemoryEntry(
      req,
      res,
      epoxyMemoryEntry,
      "application/javascript; charset=utf-8",
      IMMUTABLE_CACHE_HEADER
    );
  });
  app.use(
    "/epoxy",
    createCompressedStaticMiddleware(epoxyPath, IMMUTABLE_CACHE_HEADER),
    express.static(epoxyPath, {
      index: false,
      maxAge: "7d",
      immutable: true,
      setHeaders: setImmutableWasmHeaders,
    })
  );

  // Scoped COOP/COEP sandbox exclusively for EmulatorJS / multi-threaded WASM
  // (keeps main shell free of COOP so about:blank stealth popups remain intact)
  app.get("/emulator-sandbox", function (req, res) {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cache-Control", "no-cache");
    res
      .type("html")
      .send(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Emulator Sandbox</title>' +
          "<style>html,body,#game{margin:0;padding:0;width:100%;height:100%;background:#050811;overflow:hidden;color:#94a3b8;font:13px system-ui,sans-serif}#wait{display:flex;align-items:center;justify-content:center;height:100%}</style></head>" +
          '<body><div id="game"><div id="wait">Waiting for ROM payload...</div></div><script>' +
          "var booted=false;function bootRom(d){if(booted||!d||d.type!=='iboss-emu-boot')return;booted=true;" +
          "var w=document.getElementById('wait');if(w)w.remove();" +
          "var blob=new Blob([d.romBuffer],{type:'application/octet-stream'});" +
          "window.EJS_player='#game';window.EJS_core=d.core||'gba';window.EJS_gameName=d.title||'ROM';" +
          "window.EJS_gameUrl=URL.createObjectURL(blob);window.EJS_pathtodata='https://cdn.emulatorjs.org/stable/data/';" +
          "window.EJS_threads=Boolean(window.crossOriginIsolated&&typeof SharedArrayBuffer!=='undefined');" +
          "window.EJS_startOnLoaded=true;var s=document.createElement('script');s.src='https://cdn.emulatorjs.org/stable/data/loader.js';document.body.appendChild(s);}" +
          "window.addEventListener('message',function(ev){if(ev.origin!==window.location.origin)return;bootRom(ev.data);});" +
          "if(typeof BroadcastChannel!=='undefined'){var bc=new BroadcastChannel('ibossbad-emu-channel');bc.onmessage=function(ev){bootRom(ev.data);};bc.postMessage({type:'iboss-emu-ready',isolated:Boolean(window.crossOriginIsolated)});}" +
          "if(window.parent&&window.parent!==window){try{window.parent.postMessage({type:'iboss-emu-ready',isolated:Boolean(window.crossOriginIsolated)},window.location.origin);}catch(_e2){}}" +
          "</script></body></html>"
      );
  });

  // Serve Scramjet Service Worker at root scope /sw.js
  var swMiddleware = createCompressedStaticMiddleware(
    publicDir,
    "no-cache, no-store, must-revalidate"
  );
  app.get("/sw.js", function (req, res, next) {
    res.setHeader("Service-Worker-Allowed", "/");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    var origPath = req.path;
    req.url = "/sw.js";
    swMiddleware(req, res, function () {
      req.url = origPath;
      res.type("application/javascript");
      res.sendFile(path.join(publicDir, "sw.js"), function (err) {
        if (err) next(err);
      });
    });
  });

  // Helper: verify that an unauthenticated account signup/login/token-session
  // ALSO supplies a valid proxy passcode or 12h key when passcode protection is enabled.
  function verifyAccountGateAccess(req, options) {
    var existingSession = getSessionFromReq(req);
    if (existingSession || getAdminFromReq(req) || !authRequired) {
      return { ok: true, existingSession: existingSession, keyResult: null };
    }
    var activePass = adminMgr.getEffectivePasscode(initialPasscode);
    if (!activePass) {
      return { ok: true, existingSession: null, keyResult: null };
    }
    var submitted = (req.body && req.body.passcode) || "";
    var check = adminMgr.validateAccessCodeOrKey(
      submitted,
      initialPasscode,
      options
    );
    if (!check.ok) {
      var clientIp = adminMgr.getClientIp(req);
      var bf = adminMgr.recordFailedAuth(clientIp, "account-passcode");
      return {
        ok: false,
        status: bf.autoBanned ? 403 : 401,
        error: bf.autoBanned
          ? "Too many failed attempts. Your IP has been temporarily restricted."
          : "Access passcode (or active 12h key) is required to sign in or create an account.",
      };
    }
    adminMgr.clearFailedAuth(adminMgr.getClientIp(req));
    return {
      ok: true,
      existingSession: null,
      keyResult: check,
      submittedCode: submitted,
    };
  }

  var apiRouter = express.Router();
  apiRouter.use(express.json({ limit: "512kb" }));

  // --- CSRF guard for state-changing API calls ---
  // Session/admin cookies are SameSite=Lax, which stops *cross-site* form
  // posts, but a sibling origin on the same site (the PROXY_CONTENT_ORIGIN
  // host, a student page on the same domain, ...) is still allowed to send
  // them. Proxied page scripts could therefore drive /api/admin/* with the
  // viewer's cookies. Require unsafe methods to come from this exact origin:
  // either no browser metadata at all (curl, server-to-server) or an
  // Origin / Sec-Fetch-Site pair that matches the app origin.
  var CSRF_SAFE_METHODS = { GET: true, HEAD: true, OPTIONS: true };
  function expectedRequestOrigin(req) {
    return (
      (isHttpsReq(req) ? "https://" : "http://") + getEffectiveRequestHost(req)
    );
  }
  function isBrowserSameOriginRequest(req) {
    var fetchSite = String(
      (req.headers && req.headers["sec-fetch-site"]) || ""
    ).toLowerCase();
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return false;
    }

    var origin = req.headers && req.headers.origin;
    if (origin !== undefined) {
      // "null" is what sandboxed iframes, file:// pages and privacy-stripped
      // redirects send; it must never be treated as the app origin.
      var normalizedOrigin = String(origin).trim().toLowerCase();
      if (
        !normalizedOrigin ||
        normalizedOrigin === "null" ||
        normalizedOrigin !== expectedRequestOrigin(req).toLowerCase()
      ) {
        return false;
      }
    }
    return true;
  }
  apiRouter.use(function (req, res, next) {
    if (CSRF_SAFE_METHODS[req.method]) return next();
    if (!isBrowserSameOriginRequest(req)) {
      return res.status(403).json({
        ok: false,
        error: "Cross-origin state-changing request rejected.",
      });
    }
    next();
  });

  apiRouter.get("/health", function (req, res) {
    res.json({
      ok: true,
      uptime: Math.floor(process.uptime()),
    });
  });

  if (options.autoLoadSupabase !== false && !options.skipInternetProbe) {
    probeServerInternetOnce();
  }

  apiRouter.get("/status", function (req, res) {
    if (options.autoLoadSupabase !== false && !options.skipInternetProbe) {
      probeServerInternetOnce();
    }
    var session = getSessionFromReq(req);
    var adminSess = getAdminFromReq(req);
    var activePass = adminMgr.getEffectivePasscode(initialPasscode);
    var role = adminSess ? "ADMIN" : adminMgr.getRoleForUser(session);
    res.json({
      authenticated:
        !authRequired || !activePass || Boolean(session) || Boolean(adminSess),
      isAdmin: Boolean(adminSess),
      onlineCount: adminSess ? adminMgr.getOnlineCount() : undefined,
      authRequired: authRequired,
      passcodeEnabled: Boolean(activePass),
      camouflage: adminMgr.isCamouflageActive(),
      camouflageEnabled: adminMgr.isCamouflageActive(),
      lockdownEnabled: adminMgr.isLockdownActive(),
      lockdownMessage: adminMgr.state.lockdownMessage,
      chatEnabled: adminMgr.state.chatEnabled,
      motd:
        adminMgr.state.motd && adminMgr.state.motd.enabled
          ? adminMgr.state.motd
          : null,
      lootlabs: {
        enabled: Boolean(
          adminMgr.state.lootlabs &&
            adminMgr.state.lootlabs.enabled &&
            adminMgr.state.lootlabs.linkUrl
        ),
        durationHours:
          (adminMgr.state.lootlabs && adminMgr.state.lootlabs.durationHours) ||
          12,
      },
      prefix: prefix,
      scramjetPrefix: "/scramjet/",
      wispPath: "/wisp/",
      contentOrigin: contentOrigin || null,
      clientIp: adminSess ? adminMgr.getClientIp(req) : undefined,
      speed: {
        wispInternetReady: serverInternetState.ready,
        libcurlHash: vendorBundles.libcurl.hash,
        epoxyHash: vendorBundles.epoxy.hash,
        dnsCache: adminSess ? sharedDnsCache.getStats() : undefined,
      },
      user: session
        ? {
            id: session.uid,
            email: session.email,
            mode: session.mode,
            role: role,
            expiresAt: session.exp || null,
            keyExpiresAt:
              session.mode === "temp_key" ||
              session.mode === "key" ||
              session.mode === "invite"
                ? session.exp
                : null,
          }
        : adminSess
        ? {
            id: "admin",
            email: null,
            mode: "admin",
            role: "ADMIN",
            expiresAt: adminSess.exp,
          }
        : null,
      supabase: (function () {
        var enabled = Boolean(supabaseUrl && supabaseAnonKey);
        // Whether the server itself could reach the cloud admin store on its
        // last attempt. The admin panel only uses its browser-side fallback
        // (which needs the admin password in page memory) when this is false.
        var serverReachable = adminMgr.cloudSyncReachable();
        // Only expose the raw project credentials to authenticated callers.
        // The anon key is designed for public clients, but the server-side
        // auth/signup/login routes proxy those calls with it already, and
        // unauthenticated visitors have no legitimate use for it. Browser
        // fallbacks that need it run behind the access gate, which is why
        // the gate session counts as authenticated here.
        if (!enabled || (!session && !adminSess && authRequired !== false)) {
          return {
            enabled: enabled,
            url: "",
            anonKey: "",
            serverReachable: serverReachable,
          };
        }
        return {
          enabled: enabled,
          url: supabaseUrl,
          anonKey: supabaseAnonKey,
          serverReachable: serverReachable,
        };
      })(),
    });
  });

  apiRouter.post("/auth/passcode", function (req, res) {
    var clientIp = adminMgr.getClientIp(req);
    var submitted = (req.body && req.body.passcode) || "";

    // Allow Admin Password in the Passcode/Join box to bypass Maintenance Lockdown
    if (submitted && adminMgr.verifyAdminPassword(submitted)) {
      adminMgr.clearFailedAuth(clientIp);
      setAdminCookie(req, res);
      var adminSess = setSessionCookie(req, res, {
        uid: "admin",
        mode: "admin",
      });
      adminMgr.touchPresence(
        adminSess,
        clientIp,
        req.headers["user-agent"] || "",
        {}
      );
      return res.json({
        ok: true,
        isAdmin: true,
        user: {
          id: adminSess.uid,
          email: null,
          mode: "admin",
          role: "ADMIN",
          expiresAt: adminSess.exp,
          keyExpiresAt: null,
        },
      });
    }

    if (adminMgr.isLockdownActive() && !getAdminFromReq(req)) {
      return res.status(503).json({
        ok: false,
        lockdown: true,
        error: adminMgr.state.lockdownMessage,
      });
    }
    var activePass = adminMgr.getEffectivePasscode(initialPasscode);
    if (!activePass && adminMgr.state.accessKeys.length === 0) {
      return res
        .status(403)
        .json({ ok: false, error: "Passcode login is disabled." });
    }
    var check = adminMgr.validateAccessCodeOrKey(submitted, initialPasscode);
    if (!check.ok) {
      var bf = adminMgr.recordFailedAuth(clientIp, "passcode");
      return res.status(bf.autoBanned ? 403 : 401).json({
        ok: false,
        error: bf.autoBanned
          ? "Too many failed attempts. Temporarily banned for " +
            bf.minutes +
            " minutes."
          : "Incorrect passcode or expired key. Please try again.",
      });
    }

    adminMgr.clearFailedAuth(clientIp);
    var session = setSessionCookie(req, res, {
      uid: check.mode === "temp_key" ? "key-" + check.keyCode : "passcode-user",
      mode: check.mode,
      expiresAt: check.expiresAt,
    });
    adminMgr.touchPresence(
      session,
      clientIp,
      req.headers["user-agent"] || "",
      {}
    );
    return res.json({
      ok: true,
      user: {
        id: session.uid,
        email: null,
        mode: session.mode === "temp_key" ? "key" : session.mode,
        role: adminMgr.getRoleForUser(session),
        expiresAt: session.exp,
        keyExpiresAt:
          check.mode === "temp_key" ? check.expiresAt || session.exp : null,
      },
    });
  });

  apiRouter.post("/auth/invite", function (req, res) {
    if (adminMgr.isLockdownActive() && !getAdminFromReq(req)) {
      return res.status(503).json({
        ok: false,
        error: adminMgr.state.lockdownMessage,
      });
    }
    var clientIp = adminMgr.getClientIp(req);
    var inviteCode = String(
      (req.body && (req.body.code || req.body.invite)) || ""
    ).trim();
    var redeemed = adminMgr.redeemInviteLink(inviteCode);
    if (!redeemed.ok) {
      adminMgr.recordFailedAuth(clientIp, "invite");
      return res.status(401).json(redeemed);
    }
    adminMgr.clearFailedAuth(clientIp);
    var session = setSessionCookie(req, res, {
      uid: "inv-" + redeemed.code,
      mode: "invite",
      expiresAt: redeemed.expiresAt,
    });
    adminMgr.touchPresence(
      session,
      clientIp,
      req.headers["user-agent"] || "",
      {}
    );
    return res.json({
      ok: true,
      user: {
        id: session.uid,
        email: null,
        mode: "invite",
        role: "USER",
        expiresAt: session.exp,
        keyExpiresAt: redeemed.expiresAt,
      },
    });
  });

  apiRouter.post("/auth/login", function (req, res) {
    // The bypass requires an *authenticated* admin, never just a submitted
    // email that happens to have the ADMIN role: knowing an admin's address
    // must not skip the passcode gate or Maintenance Lockdown, and must not
    // enable unthrottled password guessing against that account.
    var hasAdminBypass = Boolean(getAdminFromReq(req));

    // Maintenance Lockdown is a global notice shown before the gate.
    if (adminMgr.isLockdownActive() && !hasAdminBypass) {
      return res.status(503).json({
        ok: false,
        lockdown: true,
        error: adminMgr.state.lockdownMessage,
      });
    }

    // The passcode gate is the outer security boundary: enforce it before
    // revealing cloud-config state or doing any account work, so a missing
    // passcode is always a 401 regardless of whether Supabase is configured.
    // Defer consuming single-use temp keys until upstream login succeeds so
    // invalid payloads, typos, or unreachable auth do not burn a key.
    var gateCheck = hasAdminBypass
      ? { ok: true, keyResult: null }
      : verifyAccountGateAccess(req, { consume: false });
    if (!gateCheck.ok) {
      return res
        .status(gateCheck.status)
        .json({ ok: false, error: gateCheck.error });
    }
    if (!supabaseConfigured) {
      return res.status(503).json({
        ok: false,
        error:
          "Cloud accounts are not configured on this instance. Use the site passcode instead.",
      });
    }
    var email = ((req.body && req.body.email) || "").trim();
    var password = (req.body && req.body.password) || "";

    if (!email || !password) {
      return res
        .status(400)
        .json({ ok: false, error: "Email and password are required." });
    }
    if (password.length < 6) {
      return res.status(400).json({
        ok: false,
        error: "Password must be at least 6 characters.",
      });
    }

    var keyExp =
      gateCheck.keyResult && gateCheck.keyResult.expiresAt
        ? gateCheck.keyResult.expiresAt
        : null;

    jsonRequest(
      supabaseUrl + "/auth/v1/token?grant_type=password",
      {
        method: "POST",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: "Bearer " + supabaseAnonKey,
        },
        body: { email: email, password: password },
      },
      function (err, response) {
        if (err) {
          // The auth service could not be reached. Answer with a real 502 so
          // proxies/monitoring can see the failure; the browser still falls
          // back to calling Supabase directly (fallbackDirect).
          return res.status(502).json({
            ok: false,
            fallbackDirect: true,
            error: "Account service is temporarily unreachable.",
          });
        }
        if (
          response.status >= 400 ||
          !response.data ||
          !response.data.user ||
          !response.data.access_token
        ) {
          var errMsg =
            (response.data &&
              (response.data.error_description ||
                response.data.msg ||
                response.data.message)) ||
            "Invalid email or password.";
          // Wrong-credential failures feed the same brute-force lockout as
          // passcode/admin failures (Supabase's own limits are per-project,
          // not per-instance).
          var invalidCredentials =
            response.status === 401 ||
            (response.data &&
              (response.data.error_code === "invalid_credentials" ||
                /invalid.*(credential|password|login)/i.test(errMsg)));
          if (invalidCredentials) {
            var bf = adminMgr.recordFailedAuth(
              adminMgr.getClientIp(req),
              "account-login"
            );
            if (bf.autoBanned) {
              return res.status(403).json({
                ok: false,
                error:
                  "Too many failed sign-in attempts. Temporarily banned for " +
                  bf.minutes +
                  " minutes.",
              });
            }
          }
          return res.status(401).json({ ok: false, error: errMsg });
        }
        adminMgr.clearFailedAuth(adminMgr.getClientIp(req));

        var supaUser = response.data.user;
        var role = adminMgr.getRoleForUser({
          uid: supaUser.id,
          email: supaUser.email,
        });
        if (
          adminMgr.isLockdownActive() &&
          role !== "ADMIN" &&
          !getAdminFromReq(req)
        ) {
          return res.status(503).json({
            ok: false,
            lockdown: true,
            error: adminMgr.state.lockdownMessage,
          });
        }
        if (
          gateCheck.keyResult &&
          gateCheck.keyResult.mode === "temp_key" &&
          role !== "VIP" &&
          role !== "ADMIN"
        ) {
          var consumedLogin = adminMgr.validateAccessCodeOrKey(
            gateCheck.submittedCode,
            initialPasscode,
            { consume: true }
          );
          if (!consumedLogin.ok) {
            return res.status(401).json({
              ok: false,
              error:
                "Access key is no longer valid or has already been redeemed.",
            });
          }
          keyExp = consumedLogin.expiresAt || keyExp;
        }
        if (role === "ADMIN") {
          setAdminCookie(req, res);
        }
        var sessCookie = setSessionCookie(req, res, {
          uid: supaUser.id,
          email: supaUser.email,
          mode: "supabase",
          expiresAt: role === "VIP" || role === "ADMIN" ? null : keyExp,
        });

        return res.json({
          ok: true,
          isAdmin: role === "ADMIN",
          session: {
            access_token: response.data.access_token,
            refresh_token: response.data.refresh_token,
            user: {
              id: supaUser.id,
              email: supaUser.email,
              mode: "supabase",
              role: role,
              expiresAt: sessCookie.exp,
            },
          },
        });
      }
    );
  });

  apiRouter.post("/auth/signup", function (req, res) {
    // Maintenance Lockdown is a global notice shown before the gate.
    if (adminMgr.isLockdownActive() && !getAdminFromReq(req)) {
      return res.status(503).json({
        ok: false,
        lockdown: true,
        error: adminMgr.state.lockdownMessage,
      });
    }
    // Passcode gate next (outer boundary), before cloud-config state, so a
    // missing passcode is a 401 even when Supabase is not configured.
    // Defer consuming single-use temp keys until signup succeeds with a session.
    var gateCheck = verifyAccountGateAccess(req, { consume: false });
    if (!gateCheck.ok) {
      return res
        .status(gateCheck.status)
        .json({ ok: false, error: gateCheck.error });
    }
    if (!supabaseConfigured) {
      return res.status(503).json({
        ok: false,
        error:
          "Cloud accounts are not configured on this instance. Use the site passcode instead.",
      });
    }
    var email = ((req.body && req.body.email) || "").trim();
    var password = (req.body && req.body.password) || "";
    if (!email || !password) {
      return res
        .status(400)
        .json({ ok: false, error: "Email and password are required." });
    }
    if (password.length < 6) {
      return res.status(400).json({
        ok: false,
        error: "Password must be at least 6 characters.",
      });
    }

    var keyExp =
      gateCheck.keyResult && gateCheck.keyResult.expiresAt
        ? gateCheck.keyResult.expiresAt
        : null;

    jsonRequest(
      supabaseUrl + "/auth/v1/signup",
      {
        method: "POST",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: "Bearer " + supabaseAnonKey,
        },
        body: { email: email, password: password },
      },
      function (err, response) {
        if (err) {
          return res.status(502).json({
            ok: false,
            fallbackDirect: true,
            error: "Account service is temporarily unreachable.",
          });
        }
        var userObj =
          response.data &&
          (response.data.user || (response.data.id ? response.data : null));
        if (response.status >= 400 || !userObj) {
          var errMsg =
            (response.data &&
              (response.data.error_description ||
                response.data.msg ||
                response.data.message)) ||
            "Unable to create account.";
          return res.status(400).json({ ok: false, error: errMsg });
        }

        if (!response.data.access_token) {
          return res.status(400).json({
            ok: false,
            error:
              "Please confirm your email address first, then sign in with your password.",
          });
        }

        var role = adminMgr.getRoleForUser({
          uid: userObj.id,
          email: userObj.email,
        });
        if (
          gateCheck.keyResult &&
          gateCheck.keyResult.mode === "temp_key" &&
          role !== "VIP" &&
          role !== "ADMIN"
        ) {
          var consumedSignup = adminMgr.validateAccessCodeOrKey(
            gateCheck.submittedCode,
            initialPasscode,
            { consume: true }
          );
          if (!consumedSignup.ok) {
            return res.status(401).json({
              ok: false,
              error:
                "Access key is no longer valid or has already been redeemed.",
            });
          }
          keyExp = consumedSignup.expiresAt || keyExp;
        }
        var sessCookie = setSessionCookie(req, res, {
          uid: userObj.id,
          email: userObj.email,
          mode: "supabase",
          expiresAt: role === "VIP" || role === "ADMIN" ? null : keyExp,
        });

        adminMgr.sendDiscordAlert(
          "New Cloud Account Registered",
          "Email: `" +
            userObj.email +
            "`\nIP: `" +
            adminMgr.getClientIp(req) +
            "`",
          3066993
        );

        return res.json({
          ok: true,
          session: {
            access_token: response.data.access_token,
            refresh_token: response.data.refresh_token || null,
            user: {
              id: userObj.id,
              email: userObj.email,
              mode: "supabase",
              role: role,
              expiresAt: sessCookie.exp,
            },
          },
        });
      }
    );
  });

  apiRouter.post("/auth/token-session", async function (req, res) {
    var accessToken = (req.body && req.body.access_token) || "";
    var claims = await resolveSupabaseClaims(accessToken);
    if (!claims) {
      return res
        .status(401)
        .json({ ok: false, error: "Invalid or expired Supabase token." });
    }

    // VIP accounts or already-unlocked sessions pass directly; otherwise require passcode/key
    var claimRole = adminMgr.getRoleForUser({
      uid: claims.sub,
      email: claims.email,
    });
    if (
      adminMgr.isLockdownActive() &&
      claimRole !== "ADMIN" &&
      !getAdminFromReq(req)
    ) {
      return res.status(503).json({
        ok: false,
        lockdown: true,
        error: adminMgr.state.lockdownMessage,
      });
    }
    if (claimRole === "ADMIN") {
      setAdminCookie(req, res);
    }
    var gateCheck =
      claimRole === "VIP" || claimRole === "MOD" || claimRole === "ADMIN"
        ? { ok: true, keyResult: null }
        : verifyAccountGateAccess(req);

    if (!gateCheck.ok) {
      return res
        .status(gateCheck.status)
        .json({ ok: false, error: gateCheck.error });
    }

    var keyExp =
      gateCheck.keyResult && gateCheck.keyResult.expiresAt
        ? gateCheck.keyResult.expiresAt
        : null;

    var sessCookie = setSessionCookie(req, res, {
      uid: claims.sub,
      email: claims.email || null,
      mode: "supabase",
      expiresAt: claimRole === "VIP" || claimRole === "ADMIN" ? null : keyExp,
    });

    return res.json({
      ok: true,
      user: {
        id: claims.sub,
        email: claims.email || null,
        mode: "supabase",
        role: claimRole,
        expiresAt: sessCookie.exp,
      },
    });
  });

  apiRouter.post("/auth/logout", function (req, res) {
    var existingSess = getSessionFromReq(req);
    if (existingSess && existingSess.sid) {
      adminMgr.revokeSessionId(existingSess.sid);
    }
    var cookies = libCookie.parse((req.headers && req.headers.cookie) || "");
    var existingAdmin = verifySession(cookies[ADMIN_COOKIE], sessionSecret);
    if (existingAdmin && existingAdmin.sid) {
      adminMgr.revokeSessionId(existingAdmin.sid);
    }
    clearSessionCookies(req, res, true);
    res.json({ ok: true });
  });

  // Mints a short-lived ticket the shell uses to hand the browser over to
  // the isolated content origin for Stream-engine navigation.
  apiRouter.post("/content-ticket", function (req, res) {
    if (!contentOrigin) {
      return res.status(404).json({
        ok: false,
        error: "Content-origin isolation is not configured.",
      });
    }
    if (!isAuthenticated(req)) {
      return res
        .status(401)
        .json({ ok: false, error: "Authentication required." });
    }
    var sess = getSessionFromReq(req) || {
      sid: "s-" + crypto.randomBytes(8).toString("hex"),
      uid: "admin",
      email: null,
      mode: "admin",
      exp: Date.now() + SESSION_TTL_MS,
    };
    var ticket = signSession(
      {
        contentTicket: true,
        sid: sess.sid,
        uid: sess.uid,
        email: sess.email || null,
        mode: sess.mode,
        sessExp: sess.exp,
        exp: Date.now() + 120 * 1000,
      },
      sessionSecret
    );
    return res.json({ ok: true, origin: contentOrigin, ticket: ticket });
  });

  // --- LootLabs 12h Key Redirect & Signed Claim Callback ---
  // The claim token is bound to the requesting IP and single-use (nonce
  // tracked below). NOTE: a third-party "complete this link" provider cannot
  // be verified server-side without a provider callback secret; the token
  // only proves the flow was started from this IP. Operators should use a
  // provider link whose destination is the callback URL ({callback}
  // placeholder) and understand the residual trust boundary.
  var consumedLootlabsNonces = new Map(); // nonce -> consumedAt
  var lootlabsStartByIp = new Map(); // ip -> lastStartTs
  function pruneLootlabsState(now) {
    consumedLootlabsNonces.forEach(function (ts, nonce) {
      if (now - ts > 35 * 60 * 1000) consumedLootlabsNonces.delete(nonce);
    });
    lootlabsStartByIp.forEach(function (ts, ip) {
      if (now - ts > 60 * 1000) lootlabsStartByIp.delete(ip);
    });
  }

  apiRouter.post("/keys/lootlabs-start", function (req, res) {
    if (adminMgr.isLockdownActive() && !getAdminFromReq(req)) {
      return res.status(503).json({
        ok: false,
        error: adminMgr.state.lockdownMessage,
      });
    }
    var ll = adminMgr.state.lootlabs;
    if (!ll || !ll.enabled || !ll.linkUrl) {
      return res.status(400).json({
        ok: false,
        error: "Free 12h key link is not enabled right now.",
      });
    }
    var clientIp = adminMgr.getClientIp(req);
    var now = Date.now();
    pruneLootlabsState(now);
    var lastStart = lootlabsStartByIp.get(clientIp) || 0;
    if (now - lastStart < 10 * 1000) {
      res.setHeader("Retry-After", "10");
      return res.status(429).json({
        ok: false,
        error: "Please wait a few seconds before requesting another key link.",
      });
    }
    lootlabsStartByIp.set(clientIp, now);
    var claimToken = signSession(
      {
        lootlabsClaim: true,
        ip: clientIp,
        hours: Number(ll.durationHours) || 12,
        nonce: crypto.randomBytes(12).toString("hex"),
        exp: now + 30 * 60 * 1000,
      },
      sessionSecret
    );
    var callbackUrl =
      expectedRequestOrigin(req) +
      "/api/keys/lootlabs-claim?token=" +
      encodeURIComponent(claimToken);
    // {callback} in the configured link is replaced with the signed claim
    // URL so providers that support a destination parameter can round-trip.
    var resolvedLink = String(ll.linkUrl).includes("{callback}")
      ? String(ll.linkUrl)
          .split("{callback}")
          .join(encodeURIComponent(callbackUrl))
      : ll.linkUrl;

    return res.json({
      ok: true,
      lootlabsUrl: resolvedLink,
      callbackUrl: callbackUrl,
    });
  });

  apiRouter.get("/keys/lootlabs-claim", function (req, res) {
    if (adminMgr.isLockdownActive() && !getAdminFromReq(req)) {
      return res.redirect(302, "/?key_error=lockdown");
    }
    var ll = adminMgr.state.lootlabs;
    if (!ll || !ll.enabled || !ll.linkUrl) {
      return res.redirect(302, "/?key_error=disabled");
    }
    var token = String(req.query.token || "");
    var verified = verifySession(token, sessionSecret);
    if (!verified || !verified.lootlabsClaim) {
      return res.redirect(302, "/?key_error=invalid_or_expired");
    }
    var clientIp = adminMgr.getClientIp(req);
    if (verified.ip && verified.ip !== clientIp) {
      return res.redirect(302, "/?key_error=ip_mismatch");
    }
    var nonce = String(verified.nonce || "");
    if (!nonce || consumedLootlabsNonces.has(nonce)) {
      return res.redirect(302, "/?key_error=already_claimed");
    }
    consumedLootlabsNonces.set(nonce, Date.now());
    var hours = Math.max(1, Number(verified.hours) || 12);
    var minted = adminMgr.generateAccessKey({
      label: "LootLabs " + hours + "h Claim",
      durationHours: hours,
      maxUses: 1,
      initialUses: 1,
    });
    setSessionCookie(req, res, {
      uid: "key-" + minted.code,
      mode: "temp_key",
      expiresAt: minted.expiresAt,
    });
    return res.redirect(
      302,
      "/?key_claimed=" + encodeURIComponent(minted.code)
    );
  });

  // --- Live Presence Heartbeat, Domain Policy Check & Visit Logging ---
  apiRouter.post("/presence/heartbeat", function (req, res) {
    if (!isAuthenticated(req)) {
      return res.status(401).json({ ok: false, locked: true });
    }
    var clientIp = adminMgr.getClientIp(req);
    var adminSess = getAdminFromReq(req);
    // The admin cookie has no session payload of its own, so synthesize one for
    // presence. A visitor on an open instance (no passcode configured) must NOT
    // inherit that synthetic admin identity: it would show up in the live-users
    // panel as an admin and hide them from moderation.
    var sess = getSessionFromReq(req) || {
      sid: adminSess
        ? "admin-local"
        : "guest-" +
          crypto
            .createHmac("sha256", sessionSecret)
            .update(String(clientIp || ""))
            .digest("hex")
            .slice(0, 12),
      uid: adminSess ? "admin" : "guest",
      email: null,
      mode: adminSess ? "admin" : "open",
      isAdmin: Boolean(adminSess),
      exp: Date.now() + SESSION_TTL_MS,
    };
    var body = req.body || {};

    if (body.logUrl) {
      adminMgr.logVisit({
        ip: clientIp,
        session: sess,
        engine: body.engine || "scramjet",
        url: body.logUrl,
      });
    }

    var presence = adminMgr.touchPresence(
      sess,
      clientIp,
      req.headers["user-agent"] || "",
      body
    );
    var isAdminCaller = Boolean(adminSess);
    if (isAdminCaller && presence && presence.revoked) {
      var refreshedSess = setSessionCookie(req, res, {
        uid: "admin",
        mode: "admin",
      });
      presence = adminMgr.touchPresence(
        refreshedSess,
        clientIp,
        req.headers["user-agent"] || "",
        body
      );
    }
    return res.json(
      Object.assign(
        {
          ok: true,
          presence: presence,
          isAdmin: isAdminCaller,
          onlineCount: isAdminCaller ? adminMgr.getOnlineCount() : undefined,
        },
        presence || {}
      )
    );
  });

  function handleCheckUrl(req, res) {
    if (!isAuthenticated(req)) {
      return res
        .status(401)
        .json({ ok: false, allowed: false, error: "Authentication required." });
    }
    var targetUrl = String(
      (req.body && req.body.url) || (req.query && req.query.url) || ""
    );
    var checkedUrl;
    try {
      checkedUrl = new URL(targetUrl);
      if (
        (checkedUrl.protocol !== "http:" && checkedUrl.protocol !== "https:") ||
        checkedUrl.username ||
        checkedUrl.password ||
        !checkedUrl.hostname
      )
        throw new Error("Invalid target");
    } catch (_err) {
      return res.status(400).json({
        ok: false,
        allowed: false,
        reason: "A valid HTTP or HTTPS URL without credentials is required.",
      });
    }
    var checkedHost = checkedUrl.hostname.replace(/^\[|\]$/g, "");
    if (
      !bypassPublicProxyPolicy &&
      net.isIP(checkedHost) &&
      !publicIpPolicy.isPublicAddress(checkedHost)
    ) {
      return res.status(403).json({
        ok: false,
        allowed: false,
        reason: "Proxy destinations must use public IP addresses.",
      });
    }
    var engine = String(
      (req.body && req.body.engine) ||
        (req.query && req.query.engine) ||
        "scramjet"
    );
    var clientIp = adminMgr.getClientIp(req);
    var sess = getSessionFromReq(req);
    var check = adminMgr.checkDomainAllowed(targetUrl, clientIp, sess);
    if (!check.allowed) {
      return res.status(403).json({
        ok: false,
        allowed: false,
        reason: check.reason,
      });
    }
    adminMgr.logVisit({
      ip: clientIp,
      session: sess,
      engine: engine,
      url: targetUrl,
    });
    return res.json({ ok: true, allowed: true });
  }

  apiRouter.get("/check-url", handleCheckUrl);
  apiRouter.post("/check-url", handleCheckUrl);

  // --- Safe-Filename Proxy File Downloader (with Private-IP SSRF Protection) ---
  apiRouter.get("/safe-download", function (req, res) {
    if (!isAuthenticated(req)) {
      return res
        .status(401)
        .json({ ok: false, error: "Unlock required to download files." });
    }
    var rawUrl = String((req.query && req.query.url) || "").trim();
    var customName = String((req.query && req.query.filename) || "").trim();
    var parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (_e) {
      return res.status(400).json({ ok: false, error: "Invalid file URL." });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return res
        .status(400)
        .json({ ok: false, error: "Only http/https URLs are supported." });
    }
    if (parsed.username || parsed.password) {
      return res.status(400).json({
        ok: false,
        error: "URLs with embedded credentials are not supported.",
      });
    }

    var clientIp = adminMgr.getClientIp(req);
    var isAdmin = Boolean(getAdminFromReq(req));
    var sess = getSessionFromReq(req);
    var effectiveSession = isAdmin
      ? Object.assign({}, sess || { uid: "admin", mode: "admin" }, {
          isAdmin: true,
        })
      : sess;
    var domCheck = adminMgr.checkDomainAllowed(
      rawUrl,
      clientIp,
      effectiveSession
    );
    if (!domCheck.allowed) {
      return res.status(403).json({ ok: false, error: domCheck.reason });
    }

    var cleanFilename = (
      customName ||
      path.basename(parsed.pathname) ||
      "study-document.bin"
    )
      .replace(/[^a-zA-Z0-9._ -]/g, "_")
      .replace(/^[\s.]+/, "")
      .trim()
      .slice(0, 120);
    if (!cleanFilename || cleanFilename === "." || cleanFilename === "..") {
      cleanFilename = "study-document.bin";
    }

    var downloadHostname = parsed.hostname.replace(/^\[|\]$/g, "");
    downloadLookup(
      downloadHostname,
      { all: true },
      function (dnsErr, addresses) {
        if (req.aborted || res.destroyed || res.writableEnded) {
          return;
        }
        if (dnsErr || !Array.isArray(addresses) || !addresses.length) {
          return res.status(403).json({
            ok: false,
            error:
              "Blocked private, reserved, or unresolvable download target.",
          });
        }

        var requestOptions = {
          timeout: 15000,
          agent: false,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
          },
        };
        if (!allowPrivateDownloadTargets) {
          // Use the exact validated address for the request; do not resolve
          // the hostname again after the SSRF check.
          requestOptions.lookup = publicIpPolicy.createPinnedLookup(
            addresses[0]
          );
        }

        adminMgr.logVisit({
          ip: clientIp,
          session: sess,
          engine: "downloader",
          url: rawUrl,
        });

        var proto = parsed.protocol === "https:" ? https : http;
        var aborted = false;
        var dlReq = proto.get(rawUrl, requestOptions, function (upRes) {
          if (upRes.statusCode < 200 || upRes.statusCode >= 300) {
            upRes.resume();
            return res.status(502).json({
              ok: false,
              error:
                upRes.statusCode >= 300 && upRes.statusCode < 400
                  ? "Remote server redirected (HTTP " +
                    upRes.statusCode +
                    "); provide the direct file URL."
                  : "Remote server returned HTTP " + upRes.statusCode,
            });
          }
          var declaredLength = Number(upRes.headers["content-length"]);
          if (declaredLength > downloadMaxBytes) {
            upRes.resume();
            dlReq.destroy();
            return res.status(502).json({
              ok: false,
              error:
                "File exceeds the " +
                Math.floor(downloadMaxBytes / (1024 * 1024)) +
                " MB download limit.",
            });
          }
          res.setHeader(
            "Content-Type",
            upRes.headers["content-type"] || "application/octet-stream"
          );
          res.setHeader(
            "Content-Disposition",
            'attachment; filename="' + cleanFilename + '"'
          );
          var seen = 0;
          upRes.on("error", function () {
            if (aborted) return;
            aborted = true;
            if (!res.headersSent) {
              res
                .status(502)
                .json({ ok: false, error: "Failed to read remote file." });
            } else {
              res.destroy();
            }
          });
          upRes.on("data", function (chunk) {
            if (aborted) return;
            seen += chunk.length;
            if (seen > downloadMaxBytes) {
              // Never deliver a silently truncated file as a successful
              // download: abort the transfer so the client sees a failure.
              aborted = true;
              upRes.destroy();
              dlReq.destroy();
              if (!res.headersSent) {
                res.status(502).json({
                  ok: false,
                  error: "File exceeds the download size limit.",
                });
              } else {
                res.destroy();
              }
              return;
            }
            if (!res.write(chunk)) {
              upRes.pause();
              res.once("drain", function () {
                if (!aborted) upRes.resume();
              });
            }
          });
          upRes.on("end", function () {
            if (!aborted) res.end();
          });
        });
        res.on("close", function () {
          if (res.writableFinished || aborted) return;
          aborted = true;
          dlReq.destroy();
        });
        dlReq.on("error", function () {
          if (aborted) return;
          if (!res.headersSent) {
            res
              .status(502)
              .json({ ok: false, error: "Failed to fetch remote file." });
          } else {
            res.destroy();
          }
        });
        dlReq.on("timeout", function () {
          dlReq.destroy(new Error("Timeout"));
        });
      }
    );
  });

  // --- Custom Games Catalog Additions, Chat, Polls & Game Requests ---
  apiRouter.get("/games", function (req, res) {
    res.json({
      ok: true,
      customGames: adminMgr.state.customGames || [],
      availability: getGameAvailabilitySnapshot(),
      mirrors: getMggMirrorSnapshot(),
    });
  });

  apiRouter.post("/games/check", function (req, res) {
    if (!isAuthenticated(req)) {
      return res.status(401).json({
        ok: false,
        error: "Unlock required to check game availability.",
      });
    }
    var urls = req.body && req.body.urls;
    if (
      !Array.isArray(urls) ||
      !urls.length ||
      urls.length > 24 ||
      urls.some(function (url) {
        return typeof url !== "string" || !url.trim();
      })
    ) {
      return res.status(400).json({
        ok: false,
        error: "Provide 1 to 24 catalog game URLs per check.",
      });
    }

    var catalogByUrl = Object.create(null);
    gamesCatalog
      .getAll(adminMgr.state.customGames || [])
      .forEach(function (game) {
        catalogByUrl[game.url] = game;
      });
    var requestedGames = [];
    var seenUrls = Object.create(null);
    for (var i = 0; i < urls.length; i++) {
      var requestedUrl = urls[i].trim();
      var game = catalogByUrl[requestedUrl];
      if (!game || !isGameAvailabilityCheckable(game)) {
        return res.status(400).json({
          ok: false,
          error: "Only checkable games already in the catalog can be tested.",
        });
      }
      if (!seenUrls[requestedUrl]) {
        seenUrls[requestedUrl] = true;
        requestedGames.push(game);
      }
    }

    var requestIp = adminMgr.getClientIp(req) || "unknown";
    var now = Date.now();
    if (
      !gameAvailabilityUsageByIp[requestIp] &&
      Object.keys(gameAvailabilityUsageByIp).length >= 2048
    ) {
      Object.keys(gameAvailabilityUsageByIp).forEach(function (ip) {
        if (now - gameAvailabilityUsageByIp[ip].windowStartedAt >= 60 * 1000) {
          delete gameAvailabilityUsageByIp[ip];
        }
      });
      var trackedIps = Object.keys(gameAvailabilityUsageByIp);
      if (trackedIps.length >= 2048)
        delete gameAvailabilityUsageByIp[trackedIps[0]];
    }
    var usage = gameAvailabilityUsageByIp[requestIp];
    if (!usage || now - usage.windowStartedAt >= 60 * 1000) {
      usage = { windowStartedAt: now, checks: 0 };
      gameAvailabilityUsageByIp[requestIp] = usage;
    }
    if (usage.checks + requestedGames.length > 240) {
      res.setHeader("Retry-After", "60");
      return res.status(429).json({
        ok: false,
        error: "Availability check limit reached. Try again in a minute.",
      });
    }
    usage.checks += requestedGames.length;

    var mirrorHealthCheck = requestedGames.some(function (game) {
      return game.source === "MonkeyGG2";
    })
      ? runMggMirrorHealthChecks()
      : Promise.resolve();
    mirrorHealthCheck
      .then(function () {
        return runGameAvailabilityChecks(requestedGames, 4);
      })
      .then(function (results) {
        var availability = Object.create(null);
        results.forEach(function (result) {
          availability[result.url] = result.status;
        });
        return res.json({
          ok: true,
          availability: availability,
          mirrors: getMggMirrorSnapshot(),
        });
      })
      .catch(function () {
        return res.status(502).json({
          ok: false,
          error: "Unable to complete game availability checks.",
        });
      });
  });

  apiRouter.get("/chat", function (req, res) {
    if (!isAuthenticated(req)) {
      return res.status(401).json({ ok: false, error: "Unlock required." });
    }
    var sess = getSessionFromReq(req);
    var voterKey =
      (sess && sess.sid) ||
      (sess && sess.uid && sess.uid !== "passcode-user"
        ? sess.uid
        : adminMgr.getClientIp(req));
    // Non-admin callers get public fields only — the raw records include
    // each poster's IP address, which must stay moderation-only.
    var includeModerationFields = Boolean(getAdminFromReq(req));
    res.json({
      ok: true,
      enabled: adminMgr.state.chatEnabled,
      messages: adminMgr.state.chatMessages.slice(-80).map(function (msg) {
        return includeModerationFields ? msg : adminMgr.publicChatMessage(msg);
      }),
      poll: adminMgr.getPublicPoll(voterKey),
    });
  });

  apiRouter.post("/chat/vote", function (req, res) {
    if (!isAuthenticated(req)) {
      return res.status(401).json({ ok: false, error: "Unlock required." });
    }
    var sess = getSessionFromReq(req);
    var voterKey =
      (sess && sess.sid) ||
      (sess && sess.uid && sess.uid !== "passcode-user"
        ? sess.uid
        : adminMgr.getClientIp(req));
    var out = adminMgr.votePoll(req.body && req.body.optionId, voterKey);
    if (!out.ok) return res.status(400).json(out);
    return res.json(out);
  });

  apiRouter.post("/chat", function (req, res) {
    if (!isAuthenticated(req)) {
      return res.status(401).json({ ok: false, error: "Unlock required." });
    }
    var isAdmin = Boolean(getAdminFromReq(req));
    var sess = getSessionFromReq(req);
    var out = adminMgr.postChatMessage(
      sess,
      adminMgr.getClientIp(req),
      req.body && req.body.text,
      isAdmin
    );
    if (!out.ok) {
      return res.status(400).json(out);
    }
    return res.json({
      ok: true,
      message: isAdmin ? out.message : adminMgr.publicChatMessage(out.message),
    });
  });

  apiRouter.post("/requests", function (req, res) {
    if (!isAuthenticated(req)) {
      return res.status(401).json({ ok: false, error: "Unlock required." });
    }
    var out = adminMgr.submitGameRequest(
      getSessionFromReq(req),
      adminMgr.getClientIp(req),
      req.body
    );
    if (!out.ok) {
      return res.status(400).json(out);
    }
    return res.json(out);
  });

  // --- Cloud User Data + Game Saves Sync ---
  apiRouter.get("/user-data", async function (req, res) {
    var token = req.headers["x-supabase-token"];
    var claims = await resolveSupabaseClaims(token);
    if (!claims) {
      return res
        .status(401)
        .json({ ok: false, error: "Valid Supabase token required." });
    }

    jsonRequest(
      supabaseUrl +
        "/rest/v1/ibossbad_user_data?user_id=eq." +
        encodeURIComponent(claims.sub) +
        "&select=bookmarks,settings,game_saves,updated_at&limit=1",
      {
        method: "GET",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: "Bearer " + token,
        },
      },
      function (err, response) {
        if (err) {
          // Upstream unreachable: report it with a real status code. The
          // browser still falls back to the direct Supabase call.
          return res.status(502).json({
            ok: false,
            fallbackDirect: true,
            error: "Cloud sync unavailable.",
          });
        }
        if (response.status >= 400) {
          return res.status(response.status).json({
            ok: false,
            error: "Failed to load cloud data.",
          });
        }
        var row = Array.isArray(response.data) ? response.data[0] : null;
        return res.json({
          ok: true,
          data: row || { bookmarks: [], settings: {}, game_saves: {} },
        });
      }
    );
  });

  apiRouter.put("/user-data", async function (req, res) {
    var token = req.headers["x-supabase-token"];
    var claims = await resolveSupabaseClaims(token);
    if (!claims) {
      return res
        .status(401)
        .json({ ok: false, error: "Valid Supabase token required." });
    }

    var payloadBody = {
      user_id: claims.sub,
      updated_at: new Date().toISOString(),
    };
    if (Array.isArray(req.body && req.body.bookmarks)) {
      payloadBody.bookmarks = req.body.bookmarks.slice(0, 150);
    }
    if (
      req.body &&
      req.body.settings &&
      typeof req.body.settings === "object" &&
      !Array.isArray(req.body.settings)
    ) {
      payloadBody.settings = req.body.settings;
    }
    if (
      req.body &&
      req.body.game_saves &&
      typeof req.body.game_saves === "object" &&
      !Array.isArray(req.body.game_saves)
    ) {
      payloadBody.game_saves = req.body.game_saves;
    }

    jsonRequest(
      supabaseUrl + "/rest/v1/ibossbad_user_data?on_conflict=user_id",
      {
        method: "POST",
        headers: {
          apikey: supabaseAnonKey,
          Authorization: "Bearer " + token,
          Prefer: "resolution=merge-duplicates,return=representation",
        },
        body: payloadBody,
      },
      function (err, response) {
        if (err) {
          // Upstream unreachable: report it with a real status code. The
          // browser still falls back to the direct Supabase call.
          return res.status(502).json({
            ok: false,
            fallbackDirect: true,
            error: "Cloud sync unavailable.",
          });
        }
        if (response.status >= 400) {
          return res.status(response.status).json({
            ok: false,
            error: "Failed to save cloud data.",
          });
        }
        var row = Array.isArray(response.data)
          ? response.data[0]
          : response.data;
        return res.json({
          ok: true,
          data: row,
        });
      }
    );
  });

  // --- Admin Command Center Router (/api/admin/*) ---
  var adminRouter = express.Router();

  adminRouter.post("/login", function (req, res) {
    var clientIp = adminMgr.getClientIp(req);
    var pwd = (req.body && req.body.password) || "";
    if (!adminMgr.verifyAdminPassword(pwd)) {
      var bf = adminMgr.recordFailedAuth(clientIp, "admin");
      return res.status(bf.autoBanned ? 403 : 401).json({
        ok: false,
        error: bf.autoBanned
          ? "Too many failed admin attempts. IP restricted."
          : "Incorrect Admin password.",
      });
    }
    adminMgr.clearFailedAuth(clientIp);
    setAdminCookie(req, res);
    var adminSession = getSessionFromReq(req);
    if (!adminSession) {
      adminSession = setSessionCookie(req, res, {
        uid: "admin",
        mode: "admin",
      });
    }
    if (req.body && req.body.disableLockdown) {
      adminMgr.state.lockdownEnabled = false;
      adminMgr.recordAudit(
        "Disable Lockdown",
        "Maintenance mode turned off via Admin Gate login"
      );
      adminMgr.persistToSupabase();
    }
    return res.json({
      ok: true,
      clientIp: clientIp,
      lockdownEnabled: adminMgr.isLockdownActive(),
      user: {
        id: adminSession.uid,
        email: adminSession.email || null,
        mode: adminSession.mode || "admin",
        role: "ADMIN",
        expiresAt: adminSession.exp,
      },
      snapshot: adminMgr.getAnalyticsSnapshot(initialPasscode),
    });
  });

  adminRouter.post("/logout", function (req, res) {
    var cookies = libCookie.parse((req.headers && req.headers.cookie) || "");
    var existingAdmin = verifySession(cookies[ADMIN_COOKIE], sessionSecret);
    if (existingAdmin && existingAdmin.sid) {
      adminMgr.revokeSessionId(existingAdmin.sid);
    }
    appendSetCookieHeader(
      res,
      libCookie.serialize(ADMIN_COOKIE, "", {
        httpOnly: true,
        path: "/",
        maxAge: 0,
        sameSite: "lax",
      })
    );
    res.json({ ok: true });
  });

  // Require Admin auth on all remaining /api/admin/* routes
  adminRouter.use(function (req, res, next) {
    if (!getAdminFromReq(req)) {
      return res
        .status(401)
        .json({ ok: false, error: "Admin authentication required." });
    }
    next();
  });

  adminRouter.get("/dashboard", function (req, res) {
    res.json({
      ok: true,
      clientIp: adminMgr.getClientIp(req),
      snapshot: adminMgr.getAnalyticsSnapshot(initialPasscode),
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/rotate-password", function (req, res) {
    var currentPwd = (req.body && req.body.currentPassword) || "";
    var newPwd = (req.body && req.body.newPassword) || "";
    adminMgr.rotateAdminPassword(currentPwd, newPwd, function (err) {
      if (err) {
        return res.status(400).json({ ok: false, error: err.message });
      }
      // Re-issue a fresh admin cookie stamped with the new password version so
      // the caller stays signed in while every older admin cookie is rejected.
      setAdminCookie(req, res);
      adminMgr.recordAudit("Rotate Password", "Admin password rotated");
      return res.json({ ok: true });
    });
  });

  adminRouter.post("/ban-ip", function (req, res) {
    var targetIp = String((req.body && req.body.ip) || "").trim();
    var reason = (req.body && req.body.reason) || "Banned by administrator";
    var durationMinutes = Number((req.body && req.body.durationMinutes) || 0);
    var callerIp = adminMgr.getClientIp(req);
    var forceSelf = Boolean(req.body && req.body.allowSelf);

    if (!targetIp) {
      return res
        .status(400)
        .json({ ok: false, error: "IP address is required." });
    }
    if (
      !forceSelf &&
      (targetIp === callerIp || adminMgr.ipMatchesRule(callerIp, targetIp))
    ) {
      return res.status(400).json({
        ok: false,
        error:
          "Self-ban safeguard: that matches your own IP (" + callerIp + ").",
      });
    }
    var entry = adminMgr.banIp(targetIp, reason, durationMinutes, false);
    adminMgr.recordAudit("Ban IP", targetIp + " (" + reason + ")");
    return res.json({
      ok: true,
      ban: entry,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/unban-ip", function (req, res) {
    var targetIp = String((req.body && req.body.ip) || "").trim();
    var removed = adminMgr.unbanIp(targetIp);
    adminMgr.recordAudit("Unban IP", targetIp);
    return res.json({
      ok: true,
      removed: removed,
      // A CIDR/wildcard rule is only removed by its exact text; tell the
      // admin when the address they typed is merely covered by a range.
      error:
        removed === 0
          ? "No ban rule matches that exact entry. CIDR and wildcard rules must be removed by their rule text."
          : undefined,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/session-action", function (req, res) {
    var sid = String((req.body && req.body.sid) || "");
    var action = String((req.body && req.body.action) || "");
    var callerSess = getSessionFromReq(req);
    var data = Object.assign({}, (req.body && req.body.data) || {});
    if (sid === "ALL" && callerSess && callerSess.sid && !data.excludeSid) {
      data.excludeSid = callerSess.sid;
    }
    var applied = adminMgr.performSessionAction(sid, action, data);
    adminMgr.recordAudit("Session Action", action + " -> " + sid);
    return res.json({ ok: applied });
  });

  adminRouter.post("/mass-cloak", function (req, res) {
    var epoch = adminMgr.triggerMassCloak();
    adminMgr.recordAudit("Global Mass-Cloak", "All active sessions");
    return res.json({ ok: true, massCloakEpoch: epoch });
  });

  adminRouter.post("/broadcast", function (req, res) {
    var text = req.body ? req.body.text : "";
    var level = (req.body && req.body.level) || "info";
    var mins = Number((req.body && req.body.durationMinutes) || 30);
    var bc = adminMgr.setBroadcast(text, level, mins);
    return res.json({
      ok: true,
      broadcast: bc,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.put("/config", function (req, res) {
    var b = req.body || {};
    if (b.passcode !== undefined) {
      adminMgr.state.passcodeOverride = String(b.passcode);
    }
    if (b.camouflageEnabled !== undefined) {
      adminMgr.state.camouflageEnabled = Boolean(b.camouflageEnabled);
    }
    if (b.lockdownEnabled !== undefined) {
      adminMgr.state.lockdownEnabled = Boolean(b.lockdownEnabled);
    }
    if (b.lockdownMessage !== undefined) {
      adminMgr.state.lockdownMessage = String(b.lockdownMessage).slice(0, 300);
    }
    if (b.banPageMessage !== undefined) {
      adminMgr.state.banPageMessage = String(b.banPageMessage).slice(0, 300);
    }
    if (b.chatEnabled !== undefined) {
      adminMgr.state.chatEnabled = Boolean(b.chatEnabled);
    }
    if (b.rateLimitPerMin !== undefined) {
      adminMgr.state.rateLimitPerMin = Math.max(
        0,
        Number(b.rateLimitPerMin) || 0
      );
    }
    if (b.bruteForceMaxAttempts !== undefined) {
      adminMgr.state.bruteForceMaxAttempts = Math.max(
        0,
        Number(b.bruteForceMaxAttempts) || 0
      );
    }
    if (b.bruteForceBanMinutes !== undefined) {
      adminMgr.state.bruteForceBanMinutes = Math.max(
        1,
        Number(b.bruteForceBanMinutes) || 15
      );
    }
    if (b.whitelistMode !== undefined) {
      adminMgr.state.whitelistMode = Boolean(b.whitelistMode);
    }
    if (Array.isArray(b.domainWhitelist)) {
      adminMgr.state.domainWhitelist = b.domainWhitelist
        .map(function (d) {
          return String(d).trim().toLowerCase();
        })
        .filter(Boolean);
    }
    if (Array.isArray(b.domainBlacklist)) {
      adminMgr.state.domainBlacklist = b.domainBlacklist
        .map(function (d) {
          return String(d).trim().toLowerCase();
        })
        .filter(Boolean);
    }
    if (b.perTargetRules && typeof b.perTargetRules === "object") {
      adminMgr.state.perTargetRules = adminMgr.sanitizePerTargetRules(
        b.perTargetRules
      );
    }
    if (b.schedule && typeof b.schedule === "object") {
      var rawStart = b.schedule.startHour;
      var parsedStart =
        rawStart !== "" && rawStart !== null && rawStart !== undefined
          ? Number(rawStart)
          : NaN;
      var rawEnd = b.schedule.endHour;
      var parsedEnd =
        rawEnd !== "" && rawEnd !== null && rawEnd !== undefined
          ? Number(rawEnd)
          : NaN;
      adminMgr.state.schedule = {
        enabled: Boolean(b.schedule.enabled),
        startHour: Math.min(
          23,
          Math.max(
            0,
            Number.isFinite(parsedStart) ? Math.floor(parsedStart) : 8
          )
        ),
        endHour: Math.min(
          23,
          Math.max(0, Number.isFinite(parsedEnd) ? Math.floor(parsedEnd) : 15)
        ),
        action: b.schedule.action === "lockdown" ? "lockdown" : "camouflage",
        timezone: adminMgr.normalizeScheduleTimeZone(b.schedule.timezone),
      };
    }
    if (b.lootlabs && typeof b.lootlabs === "object") {
      adminMgr.state.lootlabs = {
        enabled: Boolean(b.lootlabs.enabled),
        // Reuse the manager's sanitizer so the admin panel and imported
        // cloud state can never store a javascript:/data: link.
        linkUrl: adminMgr.sanitizeExternalUrl(b.lootlabs.linkUrl, 500),
        durationHours: Math.max(1, Number(b.lootlabs.durationHours) || 12),
      };
    }
    if (b.discordWebhookUrl !== undefined) {
      adminMgr.state.discordWebhookUrl = adminMgr.sanitizeExternalUrl(
        b.discordWebhookUrl,
        500
      );
    }
    if (b.chatSlowModeSec !== undefined) {
      adminMgr.state.chatSlowModeSec = Math.max(
        0,
        Math.min(300, Number(b.chatSlowModeSec) || 0)
      );
    }
    if (Array.isArray(b.chatBlockedWords)) {
      adminMgr.state.chatBlockedWords = b.chatBlockedWords
        .map(function (w) {
          return String(w || "")
            .trim()
            .toLowerCase();
        })
        .filter(Boolean)
        .slice(0, 200);
    }
    adminMgr.recordAudit("Update Policies", "Admin config saved");

    // Activating lockdown (or a schedule that is currently in a lockdown
    // window) also disconnects live non-admin tunnels immediately.
    enforceLockdownOnTunnels();

    adminMgr.persistToSupabase(function (_e, syncInfo) {
      res.json({
        ok: true,
        syncInfo: syncInfo,
        exportableState: adminMgr.exportableState(),
        snapshot: adminMgr.getAnalyticsSnapshot(initialPasscode),
      });
    });
  });

  adminRouter.post("/keys", function (req, res) {
    var keyObj = adminMgr.generateAccessKey(req.body || {});
    res.json({
      ok: true,
      key: keyObj,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.delete("/keys/:code", function (req, res) {
    adminMgr.revokeAccessKey(req.params.code);
    res.json({
      ok: true,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/invites", function (req, res) {
    var inv = adminMgr.createInviteLink(req.body || {});
    res.json({
      ok: true,
      invite: inv,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.delete("/invites/:code", function (req, res) {
    adminMgr.revokeInviteLink(req.params.code);
    res.json({
      ok: true,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/motd", function (req, res) {
    var motd = adminMgr.setMotd(req.body || {});
    res.json({
      ok: true,
      motd: motd,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/poll", function (req, res) {
    if (req.body && req.body.action === "close") {
      adminMgr.closePoll();
      return res.json({
        ok: true,
        poll: null,
        exportableState: adminMgr.exportableState(),
      });
    }
    var out = adminMgr.createPoll(
      req.body && req.body.question,
      req.body && req.body.options
    );
    if (!out.ok) return res.status(400).json(out);
    return res.json({
      ok: true,
      poll: out.poll,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.put("/roles", function (req, res) {
    var identifier = String((req.body && req.body.identifier) || "")
      .trim()
      .toLowerCase();
    var role = String((req.body && req.body.role) || "USER").toUpperCase();
    if (!identifier) {
      return res
        .status(400)
        .json({ ok: false, error: "Email or User ID is required." });
    }
    if (role === "USER" || role === "NONE") {
      delete adminMgr.state.roles[identifier];
    } else if (role === "VIP" || role === "MOD" || role === "ADMIN") {
      adminMgr.state.roles[identifier] = role;
    } else {
      return res.status(400).json({
        ok: false,
        error: "Invalid role. Expected USER, NONE, VIP, MOD, or ADMIN.",
      });
    }
    adminMgr.recordAudit("Assign Role", identifier + " -> " + role);
    adminMgr.persistToSupabase();
    return res.json({
      ok: true,
      roles: adminMgr.state.roles,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/games", function (req, res) {
    var title = String((req.body && req.body.title) || "").trim();
    var url = adminMgr.sanitizeExternalUrl(req.body && req.body.url, 500);
    var category = String((req.body && req.body.category) || "featured").trim();
    var aliases = Array.isArray(req.body && req.body.aliases)
      ? req.body.aliases
      : [];
    if (!title || !url) {
      return res.status(400).json({
        ok: false,
        error: "Valid game title and http(s) URL are required.",
      });
    }
    adminMgr.state.customGames.unshift({
      title: title.slice(0, 80),
      url: url,
      category: category.slice(0, 32),
      aliases: aliases.slice(0, 10),
      addedBy: "admin",
      createdAt: Date.now(),
    });
    adminMgr.persistToSupabase();
    return res.json({
      ok: true,
      customGames: adminMgr.state.customGames,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.delete("/games", function (req, res) {
    var url = String((req.body && req.body.url) || "");
    adminMgr.state.customGames = adminMgr.state.customGames.filter(function (
      g
    ) {
      return g.url !== url;
    });
    adminMgr.persistToSupabase();
    return res.json({
      ok: true,
      customGames: adminMgr.state.customGames,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/requests/:id", function (req, res) {
    var out = adminMgr.resolveGameRequest(
      req.params.id,
      req.body && req.body.action,
      req.body && req.body.category
    );
    if (!out.ok) return res.status(404).json(out);
    return res.json({
      ok: true,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.delete("/chat/:id", function (req, res) {
    adminMgr.deleteChatMessage(req.params.id);
    return res.json({
      ok: true,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/chat/clear", function (req, res) {
    adminMgr.clearChat();
    return res.json({
      ok: true,
      exportableState: adminMgr.exportableState(),
    });
  });

  adminRouter.post("/logs/clear", function (req, res) {
    adminMgr.clearLogs(function () {
      res.json({ ok: true });
    });
  });

  adminRouter.get("/export", function (req, res) {
    var fmt = String(req.query.format || "json").toLowerCase();
    if (fmt === "csv") {
      // Quote every field and neutralize spreadsheet formula prefixes
      // (=, +, -, @, tab, CR) so logged URLs/domains cannot execute as
      // formulas when the export is opened in Excel/Sheets.
      var csvCell = function (value) {
        var s = String(value === undefined || value === null ? "" : value);
        if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
      };
      var rows = ["timestamp,ip,user,mode,engine,domain,url"];
      adminMgr.getLogs().forEach(function (l) {
        rows.push(
          [
            csvCell(new Date(l.ts).toISOString()),
            csvCell(l.ip),
            csvCell(l.userLabel),
            csvCell(l.userMode),
            csvCell(l.engine),
            csvCell(l.domain),
            csvCell(l.url),
          ].join(",")
        );
      });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="ibossbad-access-logs.csv"'
      );
      return res.send(rows.join("\n"));
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="ibossbad-admin-backup.json"'
    );
    return res.send(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          state: adminMgr.exportableState(),
          logs: adminMgr.getLogs(),
        },
        null,
        2
      )
    );
  });

  adminRouter.post("/import-state", function (req, res) {
    if (req.body && req.body.state) {
      adminMgr.importPersistedState(req.body.state);
      adminMgr.recordAudit("Import State", "Admin state imported via API");
      enforceLockdownOnTunnels();
      destroyTunnelSockets(function (meta) {
        return !meta.isAdmin && Boolean(adminMgr.findActiveBan(meta.ip));
      });
      adminMgr.persistToSupabase();
    }
    res.json({
      ok: true,
      snapshot: adminMgr.getAnalyticsSnapshot(initialPasscode),
    });
  });

  apiRouter.use("/admin", adminRouter);

  // Unknown /api/* paths must answer JSON, not the generic HTML 404 page: API
  // clients (and the shell's fetch() calls) parse the body and a stray HTML
  // document turns a typo in a route name into a confusing parse error.
  apiRouter.use(function (req, res) {
    res.status(404).json({ ok: false, error: "Unknown API endpoint." });
  });

  app.use("/api", apiRouter);

  // Body-parser and router errors on /api/* must stay JSON. Without this the
  // generic proxy error page answers malformed or oversized API payloads with
  // a 502 "Couldn't reach that site" HTML document.
  // eslint-disable-next-line no-unused-vars
  app.use("/api", function (err, req, res, next) {
    if (res.headersSent) return next(err);
    var status = Number(err && (err.status || err.statusCode));
    var isClientError =
      Number.isInteger(status) && status >= 400 && status <= 499;
    var finalStatus = isClientError ? status : 500;
    var message =
      err && err.type === "entity.too.large"
        ? "Request body is too large."
        : err && err.type === "entity.parse.failed"
        ? "Malformed JSON request body."
        : isClientError
        ? (err && err.message) || "Invalid API request."
        : "Internal server error.";
    res.status(finalStatus).json({ ok: false, error: message });
  });

  var JOJO_HFTF_UPSTREAM_URL =
    "https://www.retrogames.cc/embed/8843-jojos-bizarre-adventure%3A-heritage-for-the-future-jojo-no-kimyou-na-bouken%3A-mirai-e-no-isan-japan-990927-no-cd.html";

  var STEALTH_EMBED_ALIASES = Object.create(null);
  STEALTH_EMBED_ALIASES["/lesson-media/unit-8843"] = JOJO_HFTF_UPSTREAM_URL;
  STEALTH_EMBED_ALIASES["/lesson-media/jojo-hftf"] = JOJO_HFTF_UPSTREAM_URL;

  function decodeStealthTokenServer(rawSeg) {
    if (!rawSeg || rawSeg.indexOf("u1_") !== 0) return null;
    try {
      var qIdx = rawSeg.indexOf("?");
      var tokenPart = qIdx === -1 ? rawSeg.slice(3) : rawSeg.slice(3, qIdx);
      var extraQuery = qIdx === -1 ? "" : rawSeg.slice(qIdx);
      if (!tokenPart || !/^[A-Za-z0-9_-]+$/.test(tokenPart)) return null;
      var b64 = tokenPart.replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var buf = Buffer.from(b64, "base64");
      var key = [90, 51, 113, 25];
      var out = Buffer.allocUnsafe(buf.length);
      for (var i = 0; i < buf.length; i++) {
        out[i] = buf[i] ^ key[i & 3];
      }
      var decoded = out.toString("utf8");
      if (!/^https?:\/\//i.test(decoded)) return null;
      if (extraQuery) {
        decoded +=
          (decoded.indexOf("?") === -1 ? "?" : "&") + extraQuery.slice(1);
      }
      return decoded;
    } catch (_err) {
      return null;
    }
  }

  function resolveStealthPathToTarget(urlPathAndQuery) {
    if (!urlPathAndQuery) return null;
    var qPos = urlPathAndQuery.indexOf("?");
    var cleanPath =
      qPos === -1 ? urlPathAndQuery : urlPathAndQuery.slice(0, qPos);
    var trailing =
      cleanPath.length > 1 && cleanPath.slice(-1) === "/"
        ? cleanPath.slice(0, -1)
        : cleanPath;
    if (STEALTH_EMBED_ALIASES[trailing]) {
      return {
        targetUrl: STEALTH_EMBED_ALIASES[trailing],
        perceived: "iboss://jojo",
      };
    }
    if (urlPathAndQuery.indexOf(prefix + "u1_") === 0) {
      var rawToken = urlPathAndQuery.slice(prefix.length);
      var decoded = decodeStealthTokenServer(rawToken);
      if (decoded) {
        return {
          targetUrl: decoded,
          perceived: rawToken,
        };
      }
    }
    return null;
  }

  // Decode first-party stealth embed aliases (/lesson-media/unit-8843) and
  // obfuscated /proxy/u1_<token> links before access/domain policy & unblocker
  app.use(function (req, res, next) {
    var resolved = resolveStealthPathToTarget(req.url);
    if (resolved) {
      req._stealthPerceivedTarget = resolved.perceived;
      req.url = prefix + resolved.targetUrl;
    }
    if (req.headers && req.headers.referer) {
      try {
        var refUrl = new URL(req.headers.referer);
        var refResolved = resolveStealthPathToTarget(
          refUrl.pathname + (refUrl.search || "")
        );
        if (refResolved) {
          req.headers.referer = refUrl.origin + prefix + refResolved.targetUrl;
        }
      } catch (_refErr) {
        // Ignore malformed Referer header
      }
    }
    next();
  });

  // Enforce access gate, lockdown & domain policy before forwarding proxy requests
  app.use(function (req, res, next) {
    var isProxyRoute =
      req.url === prefix.substr(0, prefix.length - 1) ||
      req.url.indexOf(prefix) === 0 ||
      req.url.indexOf("/scramjet/") === 0 ||
      req.url.indexOf("/mgg-games") === 0;

    // The shell/gate itself must stay reachable: gating "/" on a proxy
    // Referer made the locked-out redirect (/?locked=1) redirect to itself
    // forever when a session expired mid-browse.
    var isShellPath = req.path === "/" || req.path === "/favicon.ico";
    var hasProxyReferer =
      !isShellPath &&
      req.headers.referer &&
      req.headers.referer.indexOf(prefix) !== -1;
    var reqCookies =
      !isProxyRoute && !hasProxyReferer && !isShellPath && req.headers.cookie
        ? libCookie.parse(req.headers.cookie)
        : null;
    var hasOriginCookieRecovery = Boolean(
      reqCookies &&
        reqCookies.__unblocker_origin &&
        !isReservedShellPath(req.path)
    );

    if (isProxyRoute || hasProxyReferer || hasOriginCookieRecovery) {
      if (!isAuthenticated(req)) {
        var acceptsHtml =
          req.headers.accept && req.headers.accept.indexOf("text/html") !== -1;
        if (acceptsHtml && req.method === "GET") {
          var target = req._stealthPerceivedTarget
            ? req._stealthPerceivedTarget
            : req.url.indexOf(prefix) === 0
            ? req.url.substr(prefix.length)
            : "";
          var redirectUrl = target
            ? "/?locked=1&url=" + encodeURIComponent(target)
            : "/?locked=1";
          return res.redirect(302, redirectUrl);
        }
        return res.status(401).json({
          ok: false,
          error: "Authentication required to use proxy.",
        });
      }

      // Origin isolation: Stream-engine content is only served from the
      // dedicated content origin. The app origin hands the browser over
      // with a short-lived signed ticket that establishes a proxy-only
      // session cookie on the content host.
      if (
        contentOrigin &&
        !isContentHostReq(req) &&
        req.url.indexOf(prefix) === 0
      ) {
        var ticketSess = getSessionFromReq(req) || {
          sid: "s-" + crypto.randomBytes(8).toString("hex"),
          uid: "admin",
          email: null,
          mode: "admin",
          exp: Date.now() + SESSION_TTL_MS,
        };
        var ticket = signSession(
          {
            contentTicket: true,
            sid: ticketSess.sid,
            uid: ticketSess.uid,
            email: ticketSess.email || null,
            mode: ticketSess.mode,
            sessExp: ticketSess.exp,
            exp: Date.now() + 120 * 1000,
          },
          sessionSecret
        );
        var handoff =
          contentOrigin +
          "/__iboss_content?ticket=" +
          encodeURIComponent(ticket) +
          "&next=" +
          encodeURIComponent(req.url);
        return res.redirect(
          req.method === "GET" || req.method === "HEAD" ? 302 : 307,
          handoff
        );
      }

      var isAdmin = Boolean(getAdminFromReq(req));
      if (adminMgr.isLockdownActive() && !isAdmin) {
        return res
          .status(503)
          .type("html")
          .send(
            adminMgr.renderBlockedHtml(
              "Maintenance Lockdown",
              adminMgr.state.lockdownMessage,
              adminMgr.getClientIp(req),
              503
            )
          );
      }

      // Resolve the canonical target URL the same way unblocker and onUpgrade
      // do (handling double prefixes, bare hostnames, merged slashes, and
      // Referer / __unblocker_origin recovery) so none of those forms bypass
      // domain policy checks.
      var resolvedTarget =
        unblocker && typeof unblocker.resolveTargetUrl === "function"
          ? unblocker.resolveTargetUrl(req)
          : null;
      var policyTarget =
        resolvedTarget ||
        (req.url.indexOf(prefix) === 0 ? req.url.substr(prefix.length) : "");
      if (policyTarget) {
        var clientIp = adminMgr.getClientIp(req);
        var sess = getSessionFromReq(req);
        var effectiveSession = isAdmin
          ? Object.assign({}, sess || { uid: "admin", mode: "admin" }, {
              isAdmin: true,
            })
          : sess;
        var domCheck = adminMgr.checkDomainAllowed(
          policyTarget,
          clientIp,
          effectiveSession
        );
        if (!domCheck.allowed) {
          return res
            .status(403)
            .type("html")
            .send(
              adminMgr.renderBlockedHtml(
                "Site Restricted",
                domCheck.reason,
                clientIp,
                403
              )
            );
        }
        if (
          req.url.indexOf(prefix) === 0 &&
          req.headers.accept &&
          req.headers.accept.indexOf("text/html") !== -1
        ) {
          adminMgr.logVisit({
            ip: clientIp,
            session: sess,
            engine: "stream",
            url: policyTarget,
          });
        }
      }
    }
    next();
  });

  // Validate origin certificates by default. Operators can explicitly opt out
  // for legacy/self-signed destinations with PROXY_STRICT_SSL=false.
  var strictSsl = !/^(?:false|0|no|off)$/i.test(
    String(process.env.PROXY_STRICT_SSL || "").trim()
  );
  // Reject private/reserved origin addresses by default to prevent SSRF. The
  // explicit options are trusted escape hatches for LAN targets or custom agents.
  var proxyLookup = bypassPublicProxyPolicy
    ? sharedDnsCache.lookup
    : publicDnsLookup;
  var defaultHttpAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 30000,
    maxSockets: 256,
    maxFreeSockets: 64,
    scheduling: "lifo",
    lookup: proxyLookup,
  });
  var defaultHttpsAgent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs: 30000,
    maxSockets: 256,
    maxFreeSockets: 64,
    maxCachedSessions: 128,
    scheduling: "lifo",
    rejectUnauthorized: strictSsl,
    lookup: proxyLookup,
  });

  var unblocker = new Unblocker({
    prefix: prefix,
    host: options.host || process.env.PROXY_HOST || null,
    isTrustedPeer: adminMgr.isTrustedPeer,
    maxDecompressedBytes: parsePositiveInteger(
      options.maxDecompressedBytes,
      50 * 1024 * 1024
    ),
    httpAgent: options.httpAgent || defaultHttpAgent,
    httpsAgent: options.httpsAgent || defaultHttpsAgent,
    publicOnlyProxy: !bypassPublicProxyPolicy,
    rewriteLocation:
      options.rewriteLocation !== undefined ? options.rewriteLocation : true,
    isolateStorage:
      options.isolateStorage !== undefined ? options.isolateStorage : true,
    enableOriginCookie:
      options.enableOriginCookie !== undefined
        ? options.enableOriginCookie
        : true,
    maxHeaderSize: options.maxHeaderSize,
    // Time the proxy waits for an origin's response headers before giving up.
    // Defaults to 120 s; 0 disables the guard.
    upstreamTimeoutMs:
      options.upstreamTimeoutMs !== undefined
        ? Number(options.upstreamTimeoutMs)
        : Number(process.env.PROXY_UPSTREAM_TIMEOUT_MS),
    ignorePaths: [
      "/api/",
      "/ui/",
      "/vendor/",
      "/scram/",
      "/scramjet/",
      "/baremux/",
      "/libcurl/",
      "/epoxy/",
      "/sw.js",
      "/wisp/",
      "/mgg-games/",
      "/emulator-sandbox",
      "/manifest.webmanifest",
      "/favicon.ico",
    ],
    requestMiddleware: options.requestMiddleware || [],
    responseMiddleware: options.responseMiddleware || [],
  });

  // Direct GitHub-backed mirror for MonkeyGG2 HTML5, Unity WebGL & Ruffle Flash games.
  // Bypasses broken upstream GitHub Pages custom CNAMEs (e.g. pijgalk.desarrollos-lowcost.com)
  // and serves all 190+ games with proper MIME types and HTTP keep-alive caching.
  var mggTlsCa = Array.isArray(tls.rootCertificates)
    ? tls.rootCertificates.slice()
    : undefined;
  if (mggTlsCa && fs.existsSync("/etc/ssl/certs/ca-certificates.crt")) {
    try {
      mggTlsCa.push(
        fs.readFileSync("/etc/ssl/certs/ca-certificates.crt", "utf8")
      );
    } catch (_caErr) {
      // Ignore unreadable system CA file
    }
  }
  var allowPrivateMggTargets = options.allowPrivateMggTargets === true;
  var mggLookup = allowPrivateMggTargets
    ? sharedDnsCache.lookup
    : publicDnsLookup;
  var mggHttpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 64,
    lookup: mggLookup,
    ca: mggTlsCa,
  });
  var mggHttpAgent = new http.Agent({
    keepAlive: true,
    maxSockets: 32,
    lookup: mggLookup,
  });
  var defaultMggTiers = [
    {
      base:
        "https://raw.githubusercontent.com/MonkeyGG2/monkeygg2.github.io/main/games/",
      accept: "*/*",
    },
    {
      base:
        "https://cdn.jsdelivr.net/gh/MonkeyGG2/monkeygg2.github.io@main/games/",
      accept: "*/*",
    },
    {
      base:
        "https://api.github.com/repos/MonkeyGG2/monkeygg2.github.io/contents/games/",
      accept: "application/vnd.github.v3.raw",
    },
  ];
  var configuredMggMirrors = options.mggMirrors;
  if (configuredMggMirrors === undefined && process.env.MGG_MIRRORS) {
    configuredMggMirrors = process.env.MGG_MIRRORS;
  }
  var mggTierSource;
  if (configuredMggMirrors !== undefined) {
    mggTierSource = Array.isArray(configuredMggMirrors)
      ? configuredMggMirrors
      : String(configuredMggMirrors)
          .split(",")
          .map(function (base) {
            return base.trim();
          })
          .filter(Boolean);
  } else {
    var primaryMggBase =
      options.mggUpstreamBaseUrl || process.env.MGG_UPSTREAM_BASE_URL;
    var fallbackMggBase =
      options.mggFallbackBaseUrl || process.env.MGG_FALLBACK_BASE_URL;
    if (primaryMggBase) {
      mggTierSource = [primaryMggBase, fallbackMggBase || primaryMggBase];
    } else if (fallbackMggBase) {
      mggTierSource = [defaultMggTiers[0].base, fallbackMggBase];
    } else {
      mggTierSource = defaultMggTiers;
    }
  }

  var mggTiers = [];
  var seenMggBases = Object.create(null);
  mggTierSource.forEach(function (mirror) {
    var base = typeof mirror === "string" ? mirror : mirror && mirror.base;
    var parsed;
    try {
      parsed = new URL(String(base || "").trim());
    } catch (_err) {
      throw new Error("Every configured MGG mirror must be a valid URL.");
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(
        "MGG mirrors must be http(s) URLs without credentials, query strings, or fragments."
      );
    }
    var normalizedBase = parsed.origin + parsed.pathname.replace(/\/+$/, "");
    var dedupeKey = normalizedBase.toLowerCase();
    if (seenMggBases[dedupeKey]) return;
    seenMggBases[dedupeKey] = true;
    var customAccept = typeof mirror === "object" && mirror && mirror.accept;
    mggTiers.push({
      base: normalizedBase,
      accept:
        customAccept ||
        (parsed.hostname === "api.github.com"
          ? "application/vnd.github.v3.raw"
          : "*/*"),
    });
  });
  if (!mggTiers.length) {
    throw new Error("At least one MGG mirror URL must be configured.");
  }
  var mggMirrorAvailability = [];
  var mggMirrorHealthPending = null;
  var mggMirrorHealthCheckedAt = 0;
  var mggMirrorHealthTtlMs = 5 * 60 * 1000;
  var preferredMggTierIdx = 0;
  var preferredMggTierStickyUntil = 0;

  function resolveMggMimeAndEncoding(filePath) {
    var contentEncoding = null;
    var effectivePath = filePath;
    if (/\.br$/i.test(filePath)) {
      contentEncoding = "br";
      effectivePath = filePath.slice(0, -3);
    } else if (/\.gz$/i.test(filePath)) {
      contentEncoding = "gzip";
      effectivePath = filePath.slice(0, -3);
    }

    var contentType;
    if (/\.wasm$/i.test(effectivePath)) {
      contentType = "application/wasm";
    } else if (/\.swf$/i.test(effectivePath)) {
      contentType = "application/x-shockwave-flash";
    } else if (/\.(unityweb|data|mem|bin|pck)$/i.test(effectivePath)) {
      contentType = "application/octet-stream";
    } else {
      contentType = getContentTypeForFile(effectivePath);
    }
    return { contentType: contentType, contentEncoding: contentEncoding };
  }

  function fetchMggUpstream(
    fullUrl,
    acceptHeader,
    rangeHeader,
    cb,
    method,
    timeoutMs
  ) {
    var parsed;
    try {
      parsed = new URL(fullUrl);
    } catch (err) {
      return cb(err);
    }
    var isHttps = parsed.protocol === "https:";
    var transport = isHttps ? https : http;
    var hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    var headers = {
      "User-Agent": "Ibossbad-GameMirror/8.0",
      Accept: acceptHeader || "*/*",
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }
    var finished = false;
    function finish(err, upRes) {
      if (finished) {
        if (upRes) upRes.resume();
        return;
      }
      finished = true;
      cb(err, upRes);
    }

    function issueRequest(lookup) {
      var reqUp;
      try {
        reqUp = transport.request(
          {
            protocol: parsed.protocol,
            hostname: hostname,
            port: parsed.port || (isHttps ? 443 : 80),
            path: parsed.pathname + parsed.search,
            method: method || "GET",
            headers: headers,
            agent: isHttps ? mggHttpsAgent : mggHttpAgent,
            lookup: lookup,
            timeout: timeoutMs || 8000,
          },
          function (upRes) {
            finish(null, upRes);
          }
        );
      } catch (err) {
        return finish(err);
      }
      reqUp.on("timeout", function () {
        reqUp.destroy(new Error("Upstream game mirror timeout"));
      });
      reqUp.on("error", function (err) {
        finish(err);
      });
      reqUp.end();
    }

    if (allowPrivateMggTargets) {
      // Explicit trusted-development escape hatch for local mirror fixtures.
      return issueRequest(sharedDnsCache.lookup);
    }

    publicDnsLookup(hostname, { all: true }, function (dnsErr, addresses) {
      if (finished) return;
      if (dnsErr || !Array.isArray(addresses) || !addresses.length) {
        return finish(
          dnsErr || publicIpPolicy.createAccessDeniedError(hostname)
        );
      }
      // Pin each mirror request to the exact validated address. The agent's
      // public-only lookup remains a defense in depth for any future call path.
      issueRequest(publicIpPolicy.createPinnedLookup(addresses[0]));
    });
  }

  function getMggMirrorSnapshot() {
    return mggTiers.map(function (_tier, index) {
      var record = mggMirrorAvailability[index] || {};
      return {
        id: "mirror-" + (index + 1),
        label: "Mirror " + (index + 1),
        status: record.status || "unknown",
        httpStatus: record.httpStatus || null,
        lastCheckedAt: record.lastCheckedAt || null,
      };
    });
  }

  function recordMggMirrorAttempt(tierIdx, statusCode) {
    mggMirrorAvailability[tierIdx] = {
      status:
        typeof statusCode === "number" && statusCode < 500
          ? "available"
          : "unavailable",
      httpStatus: typeof statusCode === "number" ? statusCode : null,
      lastCheckedAt: Date.now(),
    };
  }

  function fetchMggAcrossTiers(
    relSuffix,
    rangeHeader,
    cb,
    method,
    onAttempt,
    timeoutMs
  ) {
    var now = Date.now();
    var startTier = now < preferredMggTierStickyUntil ? preferredMggTierIdx : 0;
    var order = [];
    for (var i = 0; i < mggTiers.length; i++) {
      order.push((startTier + i) % mggTiers.length);
    }

    var attemptIdx = 0;
    var lastStatus = 502;
    var sawNotFound = false;
    function tryNext() {
      if (attemptIdx >= order.length) {
        return cb(
          new Error("All game mirror tiers failed"),
          null,
          sawNotFound ? 404 : lastStatus,
          null
        );
      }
      var tierIdx = order[attemptIdx++];
      var tier = mggTiers[tierIdx];
      var fullUrl = tier.base.replace(/\/+$/, "") + "/" + relSuffix;
      fetchMggUpstream(
        fullUrl,
        tier.accept,
        rangeHeader,
        function (err, upRes) {
          if (!err && upRes) {
            recordMggMirrorAttempt(tierIdx, upRes.statusCode);
            if (typeof onAttempt === "function") {
              onAttempt(tierIdx, upRes.statusCode, null);
            }
            if (upRes.statusCode === 200 || upRes.statusCode === 206) {
              if (tierIdx === 0) {
                preferredMggTierIdx = 0;
                preferredMggTierStickyUntil = 0;
              } else {
                preferredMggTierIdx = tierIdx;
                preferredMggTierStickyUntil = Date.now() + 5 * 60 * 1000;
              }
              return cb(null, upRes, upRes.statusCode, tierIdx);
            }
            lastStatus = upRes.statusCode || lastStatus;
            if (upRes.statusCode === 404) sawNotFound = true;
            upRes.on("error", function () {});
            upRes.resume();
          } else {
            recordMggMirrorAttempt(tierIdx, null);
            if (typeof onAttempt === "function") {
              onAttempt(
                tierIdx,
                null,
                err || new Error("Mirror request failed")
              );
            }
          }
          tryNext();
        },
        method,
        timeoutMs
      );
    }
    tryNext();
  }

  function isGameAvailabilityCheckable(game) {
    return Boolean(
      game &&
        typeof game.url === "string" &&
        ((game.source === "MonkeyGG2" &&
          game.url.indexOf("/mgg-games/") === 0) ||
          /^https?:\/\//i.test(game.url))
    );
  }

  function getGameAvailabilitySnapshot() {
    var snapshot = Object.create(null);
    Object.keys(gameAvailabilityByUrl).forEach(function (url) {
      snapshot[url] = Object.assign({}, gameAvailabilityByUrl[url]);
    });
    return snapshot;
  }

  function getMggGameAvailabilityPath(game) {
    var parsed = new URL(game.url, "https://ibossbad.invalid");
    var pathname = decodeURIComponent(parsed.pathname);
    if (
      pathname.indexOf("/mgg-games/") !== 0 ||
      pathname.indexOf("..") !== -1
    ) {
      throw new Error("Invalid mirrored game path");
    }
    var relativePath = pathname.slice("/mgg-games/".length);
    var finalSegment = relativePath.split("/").pop() || "";
    if (!relativePath || relativePath.slice(-1) === "/") {
      relativePath += "index.html";
    } else if (finalSegment.indexOf(".") === -1) {
      relativePath += "/index.html";
    }
    return relativePath
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/");
  }

  function checkMggGameAvailability(game) {
    var relativePath;
    try {
      relativePath = getMggGameAvailabilityPath(game);
    } catch (_err) {
      return Promise.resolve({
        status: "unknown",
        lastCheckedAt: Date.now(),
        message: "Invalid mirrored game path.",
      });
    }

    return new Promise(function (resolve) {
      var attempts = [];
      fetchMggAcrossTiers(
        relativePath,
        "bytes=0-0",
        function (err, upRes, statusCode, tierIdx) {
          if (upRes) upRes.destroy();
          var ambiguous = attempts.some(function (attempt) {
            return (
              attempt.statusCode === 401 ||
              attempt.statusCode === 403 ||
              attempt.statusCode === 429
            );
          });
          var isAvailable = !err && Boolean(upRes);
          resolve({
            status: isAvailable
              ? "available"
              : ambiguous
              ? "unknown"
              : "unavailable",
            httpStatus: statusCode || null,
            mirrorId:
              isAvailable && typeof tierIdx === "number"
                ? "mirror-" + (tierIdx + 1)
                : null,
            lastCheckedAt: Date.now(),
            message: isAvailable
              ? undefined
              : ambiguous
              ? "The mirror did not permit an automated check."
              : statusCode === 404
              ? "The game entry was not found on the configured mirrors."
              : "No configured mirror returned the game entry.",
          });
        },
        "GET",
        function (tierIdx, statusCode, err) {
          attempts.push({
            tierIdx: tierIdx,
            statusCode: statusCode,
            error: err,
          });
        },
        gameAvailabilityTimeoutMs
      );
    });
  }

  function classifyExternalGameStatus(statusCode) {
    if (statusCode >= 200 && statusCode < 400) return "available";
    if (statusCode === 404 || statusCode === 410 || statusCode >= 500) {
      return "unavailable";
    }
    return "unknown";
  }

  function checkExternalGameAvailability(game) {
    var parsed;
    try {
      parsed = new URL(game.url);
    } catch (_err) {
      return Promise.resolve({
        status: "unknown",
        lastCheckedAt: Date.now(),
        message: "Invalid game URL.",
      });
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username ||
      parsed.password
    ) {
      return Promise.resolve({
        status: "unknown",
        lastCheckedAt: Date.now(),
        message: "Only public http(s) game URLs can be checked.",
      });
    }

    return new Promise(function (resolve) {
      var hostname = parsed.hostname.replace(/^\[|\]$/g, "");
      publicDnsLookup(hostname, { all: true }, function (dnsErr, addresses) {
        var publicAddress = !dnsErr && Array.isArray(addresses) && addresses[0];
        if (!publicAddress) {
          var blockedByPolicy = dnsErr && dnsErr.code === "EACCES";
          return resolve({
            status: dnsErr && !blockedByPolicy ? "unavailable" : "unknown",
            lastCheckedAt: Date.now(),
            message:
              dnsErr && !blockedByPolicy
                ? "The game host could not be resolved."
                : "Private or reserved hosts are not checked.",
          });
        }

        function requestPublicUrl(method) {
          var transport = parsed.protocol === "https:" ? https : http;
          var finished = false;
          function finish(record) {
            if (finished) return;
            finished = true;
            resolve(record);
          }
          var pinnedLookup = publicIpPolicy.createPinnedLookup(publicAddress);
          var headers = {
            "User-Agent": "Ibossbad-GameAvailability/1.0",
            Accept: "text/html,application/xhtml+xml,*/*",
          };
          if (method === "GET") headers.Range = "bytes=0-0";
          var req = transport.request(
            {
              protocol: parsed.protocol,
              hostname: hostname,
              port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
              path: parsed.pathname + parsed.search,
              method: method,
              headers: headers,
              agent: false,
              lookup: pinnedLookup,
              timeout: gameAvailabilityTimeoutMs,
            },
            function (upRes) {
              upRes.on("error", function () {
                finish({
                  status: "unknown",
                  lastCheckedAt: Date.now(),
                  message: "Error reading response from game host.",
                });
              });
              var statusCode = upRes.statusCode || 0;
              if (
                method === "HEAD" &&
                (statusCode === 405 || statusCode === 501)
              ) {
                upRes.resume();
                finished = true;
                return requestPublicUrl("GET");
              }
              var record = {
                status: classifyExternalGameStatus(statusCode),
                httpStatus: statusCode || null,
                lastCheckedAt: Date.now(),
              };
              if (
                statusCode === 401 ||
                statusCode === 403 ||
                statusCode === 429
              ) {
                record.message = "The site did not permit an automated check.";
              } else if (statusCode === 404 || statusCode === 410) {
                record.message =
                  "The game URL returned HTTP " + statusCode + ".";
              } else if (statusCode >= 500) {
                record.message =
                  "The game host returned HTTP " + statusCode + ".";
              }
              if (method === "GET") upRes.destroy();
              else upRes.resume();
              finish(record);
            }
          );
          req.on("timeout", function () {
            req.destroy(new Error("Game availability check timed out"));
          });
          req.on("error", function () {
            finish({
              status: "unavailable",
              lastCheckedAt: Date.now(),
              message: "The game host could not be reached.",
            });
          });
          req.end();
        }

        requestPublicUrl("HEAD");
      });
    });
  }

  function checkGameAvailability(game) {
    if (pendingGameAvailabilityChecks[game.url]) {
      return pendingGameAvailabilityChecks[game.url];
    }
    var check =
      game.source === "MonkeyGG2" && game.url.indexOf("/mgg-games/") === 0
        ? checkMggGameAvailability(game)
        : checkExternalGameAvailability(game);
    pendingGameAvailabilityChecks[game.url] = check.then(
      function (record) {
        gameAvailabilityByUrl[game.url] = record;
        delete pendingGameAvailabilityChecks[game.url];
        return Object.assign({}, record);
      },
      function () {
        var record = {
          status: "unavailable",
          lastCheckedAt: Date.now(),
          message: "The game availability check failed.",
        };
        gameAvailabilityByUrl[game.url] = record;
        delete pendingGameAvailabilityChecks[game.url];
        return Object.assign({}, record);
      }
    );
    return pendingGameAvailabilityChecks[game.url];
  }

  function runGameAvailabilityChecks(games, concurrency) {
    var results = new Array(games.length);
    var nextIndex = 0;
    var workerCount = Math.min(concurrency || 1, games.length);
    var workers = [];
    for (var workerIndex = 0; workerIndex < workerCount; workerIndex++) {
      workers.push(
        (async function () {
          while (nextIndex < games.length) {
            var index = nextIndex++;
            results[index] = {
              url: games[index].url,
              status: await checkGameAvailability(games[index]),
            };
          }
        })()
      );
    }
    return Promise.all(workers).then(function () {
      return results;
    });
  }

  function runMggMirrorHealthChecks(force) {
    if (mggMirrorHealthPending) return mggMirrorHealthPending;
    if (
      !force &&
      Date.now() - mggMirrorHealthCheckedAt < mggMirrorHealthTtlMs
    ) {
      return Promise.resolve([]);
    }

    var canaryGame = gamesCatalog.getAll([]).filter(function (game) {
      return game.source === "MonkeyGG2";
    })[0];
    if (!canaryGame) return Promise.resolve([]);

    var canaryPath;
    try {
      canaryPath = getMggGameAvailabilityPath(canaryGame);
    } catch (_err) {
      return Promise.resolve([]);
    }

    var checks = Promise.all(
      mggTiers.map(function (tier, tierIdx) {
        return new Promise(function (resolve) {
          var mirrorUrl = tier.base.replace(/\/+$/, "") + "/" + canaryPath;
          fetchMggUpstream(
            mirrorUrl,
            tier.accept,
            "bytes=0-0",
            function (err, upRes) {
              recordMggMirrorAttempt(
                tierIdx,
                !err && upRes ? upRes.statusCode : null
              );
              if (upRes) upRes.destroy();
              resolve();
            },
            "GET",
            gameAvailabilityTimeoutMs
          );
        });
      })
    );
    mggMirrorHealthPending = checks.then(
      function (result) {
        mggMirrorHealthCheckedAt = Date.now();
        mggMirrorHealthPending = null;
        return result;
      },
      function (err) {
        mggMirrorHealthPending = null;
        throw err;
      }
    );
    return mggMirrorHealthPending;
  }

  function runGameAvailabilitySweep() {
    var mirrorGames = gamesCatalog
      .getAll(adminMgr.state.customGames || [])
      .filter(function (game) {
        return game.source === "MonkeyGG2" && isGameAvailabilityCheckable(game);
      });
    return runMggMirrorHealthChecks(true).then(function () {
      return runGameAvailabilityChecks(
        mirrorGames,
        gameAvailabilityConcurrency
      );
    });
  }

  function startGameAvailabilitySchedule() {
    if (gameAvailabilityTimer) return;
    gameAvailabilityTimer = setInterval(function () {
      runGameAvailabilitySweep().catch(function () {});
    }, gameAvailabilityIntervalMs);
    if (gameAvailabilityTimer.unref) gameAvailabilityTimer.unref();
    runGameAvailabilitySweep().catch(function () {});
  }

  function stopGameAvailabilitySchedule() {
    if (!gameAvailabilityTimer) return;
    clearInterval(gameAvailabilityTimer);
    gameAvailabilityTimer = null;
  }

  app.use("/mgg-games", function (req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return res.status(405).end();
    }
    var rawPath = "/";
    try {
      rawPath = decodeURIComponent(req.path || "/");
    } catch (_e) {
      return res.status(400).send("Invalid game path");
    }
    if (
      rawPath.indexOf("..") !== -1 ||
      rawPath.indexOf("\\") !== -1 ||
      rawPath.indexOf("\0") !== -1
    ) {
      return res.status(400).send("Invalid game path");
    }

    var trimmed = rawPath.replace(/^\/+/, "");
    var encodedTrimmed = trimmed
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/");
    var lastSeg = trimmed.split("/").pop() || "";
    var qIndex = req.originalUrl.indexOf("?");
    var querySuffix = qIndex !== -1 ? req.originalUrl.slice(qIndex) : "";

    // Redirect bare folder paths (/mgg-games/slope -> /mgg-games/slope/) so relative assets resolve
    if (trimmed && rawPath.slice(-1) !== "/" && lastSeg.indexOf(".") === -1) {
      return res.redirect(
        302,
        "/mgg-games/" + encodedTrimmed + "/" + querySuffix
      );
    }

    var fileRel =
      !trimmed || rawPath.slice(-1) === "/" ? trimmed + "index.html" : trimmed;
    var encodedRel = fileRel
      .split("/")
      .filter(Boolean)
      .map(encodeURIComponent)
      .join("/");

    var rangeHeader = req.headers.range || "";

    function pipeUpstreamResponse(upRes) {
      if (req.aborted || res.destroyed || res.writableEnded) {
        upRes.destroy();
        return;
      }
      var meta = resolveMggMimeAndEncoding(fileRel);
      var statusCode = upRes.statusCode === 206 ? 206 : 200;
      res.status(statusCode);
      res.setHeader("Content-Type", meta.contentType);
      if (meta.contentEncoding) {
        res.setHeader("Content-Encoding", meta.contentEncoding);
      }
      if (upRes.headers["content-length"]) {
        res.setHeader("Content-Length", upRes.headers["content-length"]);
      }
      if (upRes.headers["content-range"]) {
        res.setHeader("Content-Range", upRes.headers["content-range"]);
      }
      if (upRes.headers["accept-ranges"]) {
        res.setHeader("Accept-Ranges", upRes.headers["accept-ranges"]);
      }
      res.setHeader(
        "Cache-Control",
        /\.html?$/i.test(fileRel)
          ? "public, max-age=600"
          : "public, max-age=86400"
      );
      upRes.on("error", function () {
        if (!res.headersSent) {
          res.status(502).send("Upstream game mirror error.");
        } else if (!res.destroyed) {
          res.destroy();
        }
      });
      if (req.method === "HEAD") {
        upRes.resume();
        return res.end();
      }
      res.on("close", function () {
        if (!res.writableFinished && !upRes.destroyed) {
          upRes.destroy();
        }
      });
      upRes.pipe(res);
    }

    var upstreamMethod = req.method === "HEAD" ? "HEAD" : "GET";
    fetchMggAcrossTiers(
      encodedRel,
      rangeHeader,
      function (err, upRes, statusCode) {
        if (!err && upRes) {
          return pipeUpstreamResponse(upRes);
        }
        // If an upstream mirror rejects HEAD, fall back once to GET and drop
        // the body immediately after forwarding headers.
        if (
          upstreamMethod === "HEAD" &&
          (statusCode === 405 || statusCode === 501)
        ) {
          return fetchMggAcrossTiers(
            encodedRel,
            rangeHeader,
            function (errGet, upResGet) {
              if (!errGet && upResGet) {
                upResGet.on("error", function () {});
                pipeUpstreamResponse(upResGet);
                upResGet.destroy();
                return;
              }
              res.status(502).send("Game mirror unavailable.");
            },
            "GET"
          );
        }
        // If a dotted folder slug (e.g. /mgg-games/paper.io) omitted trailing slash, check index.html
        if (
          statusCode === 404 &&
          rawPath.slice(-1) !== "/" &&
          !/\/index\.html$/i.test(fileRel)
        ) {
          return fetchMggAcrossTiers(
            encodedRel + "/index.html",
            "bytes=0-0",
            function (errIdx, idxRes) {
              if (idxRes) {
                idxRes.on("error", function () {});
                idxRes.destroy();
              }
              if (!errIdx && idxRes) {
                return res.redirect(
                  302,
                  "/mgg-games/" + encodedTrimmed + "/" + querySuffix
                );
              }
              res.status(404).send("Game asset not found.");
            },
            upstreamMethod
          );
        }
        res
          .status(statusCode === 404 ? 404 : 502)
          .send(
            statusCode === 404
              ? "Game asset not found."
              : "Unable to load game mirror asset."
          );
      },
      upstreamMethod
    );
  });

  // Bootstrap fallback if a /scramjet/* URL reaches the server before the Service Worker activates
  app.use("/scramjet", function (req, res) {
    res
      .status(200)
      .type("html")
      .send(
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Initializing Scramjet...</title>' +
          "<style>body{margin:0;background:#0b0f19;color:#94a3b8;font:14px -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh}</style>" +
          "</head><body><div>Starting Scramjet Service Worker...</div><script>" +
          "if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js',{scope:'/'}).then(function(){return navigator.serviceWorker.ready;}).then(function(){location.reload();}).catch(function(){location.replace('/');});}else{location.replace('/');}" +
          "</script></body></html>"
      );
  });

  // Serve browser shell UI at / (with Brotli/Gzip compression when accepted)
  var rootCompressedMiddleware = createCompressedStaticMiddleware(
    publicDir,
    "no-cache"
  );
  function serveShell(req, res, next) {
    var origUrl = req.url;
    req.url = "/index.html";
    rootCompressedMiddleware(req, res, function () {
      req.url = origUrl;
      res.sendFile(path.join(publicDir, "index.html"), function (err) {
        if (err) next(err);
      });
    });
  }

  // Gate callbacks (/?locked=1, /?key_claimed=..., /?key_error=...) must
  // reach the shell even when the Referer points at a proxied page —
  // otherwise the unblocker's root-relative recovery 307s them back into
  // /proxy/ and the access gate redirect-loops.
  app.get("/", function (req, res, next) {
    var q = req.query || {};
    if (
      q.locked !== undefined ||
      q.key_claimed !== undefined ||
      q.key_error !== undefined
    ) {
      return serveShell(req, res, next);
    }
    next();
  });

  app.use(unblocker);

  app.get("/", serveShell);

  app.get("/favicon.ico", function (req, res) {
    res.status(204).end();
  });

  // Friendly fallback for unmatched routes
  app.use(function (req, res) {
    res.status(404).send("Error 404: Resource not found.");
  });

  // Error handler for upstream network / DNS failures
  // eslint-disable-next-line no-unused-vars
  app.use(function (err, req, res, next) {
    if (res.headersSent) {
      return;
    }
    var rawStatus = err && (err.status || err.statusCode);
    var errorStatus =
      typeof rawStatus === "number" && rawStatus >= 400 && rawStatus < 600
        ? rawStatus
        : 502;
    var message = (err && err.message) || "Unable to reach target website.";
    var code = (err && err.code) || "PROXY_ERROR";
    res
      .status(errorStatus)
      .type("html")
      .send(
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Connection Error</title>' +
          "<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0b0f19;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}" +
          ".card{max-width:480px;width:100%;background:#131a2b;border:1px solid #1e293b;border-radius:16px;padding:28px;box-shadow:0 20px 40px rgba(0,0,0,.4)}" +
          "h1{margin:0 0 10px;font-size:20px;color:#f8fafc}p{margin:0 0 16px;color:#94a3b8;line-height:1.5;font-size:14px}" +
          "code{display:block;background:#090d16;border:1px solid #1e293b;padding:10px 12px;border-radius:8px;color:#f87171;font-size:12px;word-break:break-all;margin-bottom:18px}" +
          "button{background:#6366f1;color:#fff;border:0;border-radius:8px;padding:9px 16px;font-weight:600;cursor:pointer;font-size:13px}button:hover{background:#4f46e5}</style></head>" +
          '<body><div class="card"><h1>Couldn\'t reach that site</h1>' +
          "<p>The proxy server could not establish a connection to the target host. Check the domain name or try again in a moment.</p>" +
          "<code>" +
          String(code + ": " + message)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;") +
          "</code>" +
          '<button onclick="location.reload()">Retry</button></div></body></html>'
      );
  });

  // --- Live relay/WebSocket socket registry ---
  // Bans, kicks, and lockdown must disconnect established tunnels too, not
  // just block future requests. Every upgraded socket is tracked with its
  // session id, client IP, and admin flag so enforcement can destroy it.
  var liveTunnelSockets = new Map(); // socket -> { sid, ip, isAdmin }
  function trackTunnelSocket(socket, meta) {
    liveTunnelSockets.set(socket, meta);
    socket.on("close", function () {
      liveTunnelSockets.delete(socket);
    });
  }
  function destroyTunnelSockets(predicate) {
    liveTunnelSockets.forEach(function (meta, socket) {
      var match = false;
      try {
        match = predicate(meta);
      } catch (_err) {
        match = false;
      }
      if (match) {
        liveTunnelSockets.delete(socket);
        try {
          socket.destroy();
        } catch (_err) {
          // socket already gone
        }
      }
    });
  }
  adminMgr.onSessionsRevoked(function (event) {
    if (!event) return;
    if (event.type === "ban" && event.ip) {
      destroyTunnelSockets(function (meta) {
        return adminMgr.ipMatchesRule(meta.ip, event.ip);
      });
    } else if (event.type === "kick" && event.sid) {
      destroyTunnelSockets(function (meta) {
        return meta.sid === event.sid;
      });
    }
  });
  function enforceLockdownOnTunnels() {
    if (!adminMgr.isLockdownActive()) return;
    destroyTunnelSockets(function (meta) {
      return !meta.isAdmin;
    });
  }
  function closeLiveSockets() {
    destroyTunnelSockets(function () {
      return true;
    });
  }

  function onUpgrade(req, socket, head) {
    if (socket && typeof socket.setNoDelay === "function") {
      socket.setNoDelay(true);
    }
    if (socket && typeof socket.setKeepAlive === "function") {
      socket.setKeepAlive(true, 30000);
    }
    // Node hands the raw socket to the 'upgrade' listener without an error
    // handler. A client that resets the connection mid-handshake would then
    // raise an unhandled 'error' event and take the whole process down, so
    // attach a sink before anything else touches the socket.
    if (socket && typeof socket.on === "function") {
      socket.on("error", function () {
        try {
          socket.destroy();
        } catch (_err) {
          // socket already gone
        }
      });
    }
    // Reject cross-origin WebSocket upgrades (CSWSH). Session cookies are
    // SameSite=Lax, so a sibling same-site origin (including
    // PROXY_CONTENT_ORIGIN) would otherwise attach them when opening /wisp/.
    if (!isBrowserSameOriginRequest(req)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    var clientIp = adminMgr.getClientIp(req);
    var isAdmin = Boolean(getAdminFromReq(req));
    if (!isAdmin && adminMgr.findActiveBan(clientIp)) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    if (!isAuthenticated(req)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    if (adminMgr.isLockdownActive() && !isAdmin) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      return;
    }
    if (!isAdmin) {
      var rl = adminMgr.checkRateLimit(clientIp, getSessionFromReq(req));
      if (!rl.allowed) {
        socket.end("HTTP/1.1 429 Too Many Requests\r\n\r\n");
        return;
      }
    }
    var session = getSessionFromReq(req);
    var sid = (session && session.sid) || (isAdmin ? "admin" : "anon");
    var isWispPath =
      req.url &&
      (req.url === "/wisp" ||
        req.url.indexOf("/wisp/") === 0 ||
        req.url.indexOf("/wisp?") === 0);

    if (isContentHostReq(req)) {
      // The content origin only carries Stream-engine traffic.
      if (isWispPath) {
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
    } else if (contentOrigin && req.url && req.url.indexOf(prefix) === 0) {
      // With origin isolation enabled, Stream tunnels belong on the
      // content origin (a WebSocket handshake cannot follow redirects).
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }

    var effectiveSession = isAdmin
      ? Object.assign({}, session || { uid: "admin", mode: "admin" }, {
          isAdmin: true,
        })
      : session;

    if (isWispPath) {
      // Strip permessage-deflate so encrypted binary WISP frames are never double-compressed
      if (req.headers && req.headers["sec-websocket-extensions"]) {
        delete req.headers["sec-websocket-extensions"];
      }
      var qIdx = req.url.indexOf("?");
      var pathname = qIdx === -1 ? req.url : req.url.substr(0, qIdx);
      if (pathname.charAt(pathname.length - 1) !== "/") {
        req.url = pathname + "/";
      } else {
        req.url = pathname;
      }
      trackTunnelSocket(socket, { sid: sid, ip: clientIp, isAdmin: isAdmin });
      // The admin domain whitelist/blacklist is enforced per CONNECT inside
      // this scope (see publicOnlyWispHostnameRule).
      try {
        wispConnectionContext.run(
          {
            adminMgr: adminMgr,
            clientIp: clientIp,
            session: effectiveSession,
          },
          function () {
            wispPkg.server.routeRequest(req, socket, head);
          }
        );
      } catch (wispErr) {
        console.error("[ibossbad] Wisp relay upgrade failed:", wispErr.message);
        try {
          socket.destroy();
        } catch (_err) {
          // socket already gone
        }
      }
      return;
    }

    // Resolve the exact target URL that unblocker.onUpgrade will dial
    // (handling double prefixes, bare hostnames, merged slashes, and
    // Referer / __unblocker_origin recovery) so none of those forms can
    // bypass content-origin isolation or the admin domain policy.
    var wsTarget = unblocker.resolveTargetUrl(req);
    if (wsTarget && contentOrigin && !isContentHostReq(req)) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    if (wsTarget) {
      var wsCheck = adminMgr.checkDomainAllowed(
        wsTarget,
        clientIp,
        effectiveSession
      );
      if (!wsCheck.allowed) {
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
    }
    trackTunnelSocket(socket, { sid: sid, ip: clientIp, isAdmin: isAdmin });
    try {
      unblocker.onUpgrade(req, socket, head);
    } catch (upgradeErr) {
      console.error("[ibossbad] WebSocket upgrade failed:", upgradeErr.message);
      try {
        socket.destroy();
      } catch (_err) {
        // socket already gone
      }
    }
  }

  function attachUpgrade(server) {
    server.on("upgrade", onUpgrade);
    return server;
  }

  // Scheduled lockdown windows take effect without an admin request, so
  // live tunnels are re-checked periodically as well.
  var lockdownEnforcementTimer = setInterval(function () {
    enforceLockdownOnTunnels();
  }, 60 * 1000);
  if (lockdownEnforcementTimer.unref) lockdownEnforcementTimer.unref();

  // Graceful shutdown helper: stop background timers, flush queued cloud
  // logs, and disconnect live relay sockets so the process can exit cleanly.
  function shutdown(cb) {
    stopGameAvailabilitySchedule();
    clearInterval(lockdownEnforcementTimer);
    adminMgr.stopLogFlushTimer();
    closeLiveSockets();
    // Write any state change that is still sitting in the debounce window,
    // then drain the queued access-log rows.
    adminMgr.flushPendingPersist(function () {
      adminMgr.flushAccessLogs(function () {
        if (cb) cb();
      });
    });
  }

  return {
    app: app,
    unblocker: unblocker,
    adminManager: adminMgr,
    dnsCache: sharedDnsCache,
    onUpgrade: onUpgrade,
    attachUpgrade: attachUpgrade,
    signSession: signSession,
    verifySession: verifySession,
    startGameAvailabilitySchedule: startGameAvailabilitySchedule,
    stopGameAvailabilitySchedule: stopGameAvailabilitySchedule,
    runGameAvailabilitySweep: runGameAvailabilitySweep,
    closeLiveSockets: closeLiveSockets,
    shutdown: shutdown,
  };
}

module.exports = createApp;
