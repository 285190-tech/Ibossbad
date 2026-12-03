"use strict";

// Regression tests for the review-fix batch (auth/admin/API surface):
//  - /api/chat never exposes poster IPs to non-admin callers
//  - x-admin-password header guesses feed the brute-force lockout
//  - knowing an admin email does not bypass the gate/lockdown on login
//  - wrong Supabase credentials feed the brute-force lockout
//  - LootLabs flow: POST contract, {callback} substitution, single-use
//    IP-bound claim tokens, start throttling
//  - rateLimitPerMin: 0 means unlimited
//  - the access gate never redirect-loops on a proxy Referer
//  - no Supabase project is baked into the source
//  - imported admin state is validated instead of trusted
//  - CSV exports are formula-injection safe

var http = require("http");
var tap = require("tap");
var createApp = require("../lib/app.js");
var createAdminManager = require("../lib/admin-manager.js");

function startApp(options) {
  var instance = createApp(
    Object.assign(
      {
        autoLoadSupabase: false,
        skipInternetProbe: true,
        passcode: "spec-pass",
        adminPassword: "spec-admin-password",
        sessionSecret: "spec-session-secret",
      },
      options || {}
    )
  );
  var server = http.createServer(instance.app);
  instance.attachUpgrade(server);
  return new Promise(function (resolve) {
    server.listen(0, "127.0.0.1", function () {
      resolve({
        instance: instance,
        server: server,
        port: server.address().port,
      });
    });
  });
}

function stopApp(handle) {
  return new Promise(function (resolve) {
    handle.instance.shutdown(function () {
      handle.server.close(resolve);
    });
  });
}

function request(port, method, path, body, headers) {
  return new Promise(function (resolve, reject) {
    var payload = body ? JSON.stringify(body) : null;
    var reqHeaders = Object.assign({}, headers || {});
    if (payload !== null) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    var req = http.request(
      {
        hostname: "127.0.0.1",
        port: port,
        path: path,
        method: method,
        headers: reqHeaders,
      },
      function (res) {
        var chunks = [];
        res.on("data", function (c) {
          chunks.push(c);
        });
        res.on("end", function () {
          var text = Buffer.concat(chunks).toString("utf8");
          var json = null;
          try {
            json = JSON.parse(text);
          } catch (_e) {
            // non-JSON body
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: text,
            json: json,
          });
        });
      }
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function cookiesFrom(res) {
  var raw = res.headers["set-cookie"] || [];
  return raw
    .map(function (c) {
      return c.split(";")[0];
    })
    .join("; ");
}

async function loginUser(port) {
  var res = await request(port, "POST", "/api/auth/passcode", {
    passcode: "spec-pass",
  });
  return cookiesFrom(res);
}

async function loginAdmin(port) {
  var res = await request(port, "POST", "/api/admin/login", {
    password: "spec-admin-password",
  });
  return cookiesFrom(res);
}

tap.test(
  "chat API hides poster IPs from non-admins and keeps them for admins",
  async function (t) {
    var app = await startApp();
    try {
      var poster = await loginUser(app.port);
      await request(
        app.port,
        "POST",
        "/api/chat",
        { text: "hello from poster" },
        { Cookie: poster }
      );

      var other = await loginUser(app.port);
      var asUser = await request(app.port, "GET", "/api/chat", null, {
        Cookie: other,
      });
      t.equal(asUser.status, 200);
      var msg = asUser.json.messages[asUser.json.messages.length - 1];
      t.equal(msg.text, "hello from poster");
      t.notOk("ip" in msg, "no ip field for non-admin callers");

      var admin = await loginAdmin(app.port);
      var asAdmin = await request(app.port, "GET", "/api/chat", null, {
        Cookie: admin,
      });
      var adminMsg = asAdmin.json.messages[asAdmin.json.messages.length - 1];
      t.ok(adminMsg.ip, "admin retains the moderation IP field");
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "x-admin-password header guesses trigger the brute-force auto-ban",
  async function (t) {
    var app = await startApp();
    try {
      // Default threshold is 8 failures; the header path must count too.
      for (var i = 0; i < 8; i++) {
        await request(app.port, "GET", "/api/admin/dashboard", null, {
          "x-admin-password": "wrong-guess-" + i,
        });
      }
      var login = await request(app.port, "POST", "/api/auth/passcode", {
        passcode: "spec-pass",
      });
      t.equal(
        login.status,
        403,
        "IP is auto-banned after repeated header guesses"
      );
      t.ok(login.json.banned, "ban is reported");

      // A correct header before the threshold still works and resets.
      var app2 = await startApp();
      try {
        var ok = await request(app2.port, "GET", "/api/admin/dashboard", null, {
          "x-admin-password": "spec-admin-password",
        });
        t.equal(ok.status, 200, "correct header authenticates");
      } finally {
        await stopApp(app2);
      }
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "admin email alone does not bypass lockdown or the passcode gate on login",
  async function (t) {
    var app = await startApp({
      adminEmails: "boss@example.com",
      supabaseUrl: "http://127.0.0.1:9",
      supabaseAnonKey: "test-anon-key",
    });
    try {
      var admin = await loginAdmin(app.port);
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        { lockdownEnabled: true },
        { Cookie: admin }
      );

      var normal = await request(app.port, "POST", "/api/auth/login", {
        email: "pleb@example.com",
        password: "wrong-password",
      });
      t.equal(normal.status, 503, "normal account is locked down");

      var boss = await request(app.port, "POST", "/api/auth/login", {
        email: "boss@example.com",
        password: "wrong-password",
      });
      t.equal(
        boss.status,
        503,
        "knowing the admin email does not skip lockdown before authentication"
      );
      t.ok(boss.json.lockdown, "lockdown response, not an upstream attempt");
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "account-login failures use the shared brute-force lockout",
  async function (t) {
    // The login route labels Supabase credential failures "account-login";
    // they share the same counter/threshold as passcode and admin failures.
    var mgr = createAdminManager({ adminPassword: "x-secret" });
    for (var i = 0; i < 7; i++) {
      var out = mgr.recordFailedAuth("9.9.9.9", "account-login");
      t.notOk(out.autoBanned);
    }
    var last = mgr.recordFailedAuth("9.9.9.9", "account-login");
    t.ok(last.autoBanned, "8th failure auto-bans");
    t.ok(mgr.findActiveBan("9.9.9.9"), "ban is active");
    t.end();
  }
);

tap.test(
  "LootLabs flow: POST contract, {callback}, single-use IP-bound claims",
  async function (t) {
    var app = await startApp({ trustedProxies: ["127.0.0.1"] });
    try {
      var admin = await loginAdmin(app.port);
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        {
          lootlabs: {
            enabled: true,
            linkUrl: "https://provider.example/go?dest={callback}",
            durationHours: 12,
          },
        },
        { Cookie: admin }
      );

      var getRes = await request(
        app.port,
        "GET",
        "/api/keys/lootlabs-start",
        null,
        {}
      );
      t.equal(getRes.status, 404, "GET is not part of the contract");

      var start = await request(
        app.port,
        "POST",
        "/api/keys/lootlabs-start",
        {},
        { "X-Forwarded-For": "203.0.113.10" }
      );
      t.equal(start.status, 200);
      t.ok(start.json.lootlabsUrl, "lootlabsUrl returned");
      t.ok(start.json.callbackUrl, "callbackUrl returned");
      t.ok(
        start.json.lootlabsUrl.indexOf(
          encodeURIComponent(start.json.callbackUrl)
        ) !== -1,
        "{callback} placeholder is replaced with the encoded claim URL"
      );

      // The callback URL already carries the percent-encoded token.
      var claimPath =
        "/api/keys/lootlabs-claim?token=" +
        start.json.callbackUrl.split("token=")[1];

      var wrongIp = await request(app.port, "GET", claimPath, null, {
        "X-Forwarded-For": "203.0.113.99",
      });
      t.equal(wrongIp.status, 302);
      t.match(
        wrongIp.headers.location,
        /key_error=ip_mismatch/,
        "claim from another IP is rejected"
      );

      var claim = await request(app.port, "GET", claimPath, null, {
        "X-Forwarded-For": "203.0.113.10",
      });
      t.equal(claim.status, 302);
      t.match(claim.headers.location, /key_claimed=/, "first claim succeeds");
      t.ok(
        (claim.headers["set-cookie"] || []).length,
        "claim establishes a session"
      );

      var replay = await request(app.port, "GET", claimPath, null, {
        "X-Forwarded-For": "203.0.113.10",
      });
      t.equal(replay.status, 302);
      t.match(
        replay.headers.location,
        /key_error=already_claimed/,
        "token cannot be replayed"
      );

      var throttle = await request(
        app.port,
        "POST",
        "/api/keys/lootlabs-start",
        {},
        { "X-Forwarded-For": "203.0.113.10" }
      );
      t.equal(throttle.status, 429, "start is throttled per IP");
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "rateLimitPerMin: 0 disables the global limit instead of falling back to 240",
  async function (t) {
    var mgr = createAdminManager({});
    mgr.state.rateLimitPerMin = 0;
    var allowed = true;
    for (var i = 0; i < 500; i++) {
      if (!mgr.checkRateLimit("8.8.8.8", null).allowed) allowed = false;
    }
    t.ok(allowed, "0 means unlimited");

    mgr.state.rateLimitPerMin = 5;
    var blocked = false;
    for (var j = 0; j < 20; j++) {
      if (!mgr.checkRateLimit("8.8.4.4", null).allowed) blocked = true;
    }
    t.ok(blocked, "a positive limit still enforces");

    mgr.state.rateLimitPerMin = "not-a-number";
    var fallbackBlocked = false;
    for (var k = 0; k < 300; k++) {
      if (!mgr.checkRateLimit("1.2.3.4", null).allowed) fallbackBlocked = true;
    }
    t.ok(fallbackBlocked, "invalid values fall back to the 240/min default");
    t.end();
  }
);

tap.test(
  "the access gate serves the shell instead of redirect-looping on a proxy Referer",
  async function (t) {
    var app = await startApp();
    try {
      var res = await request(app.port, "GET", "/?locked=1", null, {
        Accept: "text/html",
        Referer: "http://127.0.0.1:" + app.port + "/proxy/https://example.com/",
      });
      t.equal(
        res.status,
        200,
        "gate page is served, not another /?locked=1 redirect"
      );

      var proxied = await request(
        app.port,
        "GET",
        "/proxy/https://example.com/",
        null,
        { Accept: "text/html" }
      );
      t.equal(proxied.status, 302, "proxy route still redirects to the gate");
      t.match(proxied.headers.location, /^\/\?locked=1/);
    } finally {
      await stopApp(app);
    }
  }
);

tap.test("no Supabase project is configured by default", async function (t) {
  var app = await startApp();
  try {
    var status = await request(app.port, "GET", "/api/status");
    t.equal(status.json.supabase.enabled, false);
    t.equal(status.json.supabase.url, "");
    t.equal(status.json.supabase.anonKey, "");

    var login = await request(app.port, "POST", "/api/auth/login", {
      email: "a@b.co",
      password: "secret123",
      passcode: "spec-pass",
    });
    t.equal(login.status, 503);
    t.match(login.json.error, /not configured/i);

    var signup = await request(app.port, "POST", "/api/auth/signup", {
      email: "a@b.co",
      password: "secret123",
      passcode: "spec-pass",
    });
    t.equal(signup.status, 503);
  } finally {
    await stopApp(app);
  }
});

tap.test("imported admin state is sanitized instead of trusted", function (t) {
  var mgr = createAdminManager({});
  mgr.importPersistedState({
    rateLimitPerMin: "garbage",
    ipBans: "not-an-array",
    accessKeys: [{ code: "K-1", maxUses: "lots" }, null, 42],
    roles: { "a@b.co": "ADMIN", "c@d.co": "SUPERUSER", evil: null },
    perTargetRules: { "1.2.3.4": { blockedDomains: "x", rateLimit: -5 } },
    chatMessages: [{ text: "ok", role: "HACKER" }, { nope: true }],
    domainBlacklist: [null, "EXAMPLE.com", 7],
    broadcast: { text: 123 },
    schedule: { enabled: "yes", startHour: 99 },
  });
  t.equal(mgr.state.rateLimitPerMin, 240, "invalid number → default");
  t.same(mgr.state.ipBans, [], "invalid ban list → empty array");
  t.equal(mgr.state.accessKeys.length, 1, "bad key entries dropped");
  t.equal(mgr.state.accessKeys[0].maxUses, 1, "key fields coerced");
  t.equal(mgr.state.roles["a@b.co"], "ADMIN");
  t.notOk(mgr.state.roles["c@d.co"], "unknown roles dropped");
  t.same(
    mgr.state.perTargetRules["1.2.3.4"].blockedDomains,
    [],
    "invalid domain list coerced"
  );
  t.equal(mgr.state.perTargetRules["1.2.3.4"].rateLimit, 0);
  t.equal(mgr.state.chatMessages.length, 1);
  t.equal(mgr.state.chatMessages[0].role, "USER", "unknown role → USER");
  t.same(mgr.state.domainBlacklist, ["example.com", "7"]);
  t.equal(mgr.state.broadcast.text, "123");
  t.equal(mgr.state.schedule.startHour, 23, "hours clamped");

  // Enforcement still works after a hostile import.
  t.ok(mgr.checkRateLimit("5.5.5.5", null).allowed);
  t.notOk(mgr.findActiveBan("5.5.5.5"));
  mgr.importPersistedState("a string, not an object");
  mgr.importPersistedState(["array"]);
  t.ok(mgr.checkRateLimit("5.5.5.5", null).allowed, "still functional");
  t.end();
});

tap.test("CSV export neutralizes spreadsheet formulas", async function (t) {
  var app = await startApp();
  try {
    var admin = await loginAdmin(app.port);
    app.instance.adminManager.logVisit({
      ip: "1.2.3.4",
      session: null,
      engine: "stream",
      url: "=cmd|' /C calc'!A0",
    });
    app.instance.adminManager.logVisit({
      ip: "1.2.3.4",
      session: null,
      engine: "stream",
      url: "https://ok.example/page",
    });
    var res = await request(
      app.port,
      "GET",
      "/api/admin/export?format=csv",
      null,
      { Cookie: admin }
    );
    t.equal(res.status, 200);
    t.notMatch(res.text, /"=cmd/, "formula prefix is defused");
    t.match(res.text, /"'=cmd/, "leading apostrophe added");
    res.text
      .split("\n")
      .slice(1)
      .forEach(function (line) {
        if (!line) return;
        // every field quoted
        t.match(line, /^"[^"]*"(,"[^"]*")+$/, "all fields are quoted: " + line);
      });
  } finally {
    await stopApp(app);
  }
});

tap.test("cloud access logs are queued and flushed in batches", function (t) {
  var calls = [];
  function spyJsonRequest(url, options, callback) {
    calls.push({ url: url, body: options && options.body });
    if (callback) callback(null, { status: 200, data: {} });
  }
  var mgr = createAdminManager({
    adminPassword: "a-real-secret",
    supabaseUrl: "https://proj.example",
    supabaseAnonKey: "anon",
    jsonRequest: spyJsonRequest,
    logFlushIntervalMs: 250,
  });
  for (var i = 0; i < 5; i++) {
    mgr.logVisit({
      ip: "1.2.3.4",
      session: null,
      engine: "stream",
      url: "https://site" + i + ".example/",
    });
  }
  t.equal(calls.length, 0, "visits do not fire one RPC each");
  mgr.flushAccessLogs(function () {
    t.equal(calls.length, 1, "a single batch RPC carries the queue");
    t.match(calls[0].url, /ibossbad_append_access_logs$/);
    t.equal(calls[0].body.p_entries.length, 5);
    mgr.stopLogFlushTimer();
    t.end();
  });
});

tap.test("batch log RPC falls back to the legacy single-row RPC", function (t) {
  var calls = [];
  function spyJsonRequest(url, options, callback) {
    calls.push(url);
    if (/append_access_logs$/.test(url)) {
      return callback(null, { status: 404, data: null });
    }
    callback(null, { status: 200, data: {} });
  }
  var mgr = createAdminManager({
    adminPassword: "a-real-secret",
    supabaseUrl: "https://proj.example",
    supabaseAnonKey: "anon",
    jsonRequest: spyJsonRequest,
  });
  mgr.logVisit({
    ip: "1.2.3.4",
    session: null,
    engine: "stream",
    url: "https://a.example/",
  });
  mgr.logVisit({
    ip: "1.2.3.4",
    session: null,
    engine: "stream",
    url: "https://b.example/",
  });
  mgr.flushAccessLogs(function () {
    t.equal(calls.length, 3, "batch attempt + two single-row fallbacks");
    mgr.logVisit({
      ip: "1.2.3.4",
      session: null,
      engine: "stream",
      url: "https://c.example/",
    });
    mgr.flushAccessLogs(function () {
      t.equal(calls.length, 4, "capability remembered: singles only");
      t.match(calls[3], /append_access_log$/);
      mgr.stopLogFlushTimer();
      t.end();
    });
  });
});
