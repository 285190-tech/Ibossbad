"use strict";

// Regression tests for the 2026-12-07 repository audit remediation.

var crypto = require("crypto");
var dns = require("dns");
var fs = require("fs");
var http = require("http");
var path = require("path");
var vm = require("vm");
var zlib = require("zlib");
var PassThrough = require("stream").PassThrough;
var concat = require("concat-stream");
var JSDOM = require("jsdom").JSDOM;
var tap = require("tap");
var WebSocket = require("ws");

var createApp = require("../lib/app.js");
var createAdminManager = require("../lib/admin-manager.js");
var createClientScripts = require("../lib/client-scripts.js");
var cookies = require("../lib/cookies.js");
var createDnsCache = require("../lib/dns-cache.js");
var decompress = require("../lib/decompress.js");
var getRealUrl = require("../lib/get-real-url.js");
var metaRobots = require("../lib/meta-robots.js");
var middlewareDebugger = require("../lib/middleware-debugger.js");
var parseUrl = require("../lib/parse-url.js");
var supabaseAuth = require("../lib/supabase-auth.js");
var Unblocker = require("../lib/unblocker.js");
var urlPrefixer = require("../lib/url-prefixer.js");
var clientRuntime = require("../lib/client/unblocker-client.js");
var startServer = require("../server.js");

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
      if (typeof handle.server.closeIdleConnections === "function") {
        handle.server.closeIdleConnections();
      }
      handle.server.close(resolve);
    });
  });
}

function reqJson(port, method, reqPath, body, headers) {
  return new Promise(function (resolve, reject) {
    var payload =
      body !== undefined && body !== null ? JSON.stringify(body) : null;
    var reqHeaders = Object.assign({ Connection: "close" }, headers || {});
    if (payload !== null) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    var req = http.request(
      {
        hostname: "127.0.0.1",
        port: port,
        path: reqPath,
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
            // non-JSON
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
  return (res.headers["set-cookie"] || [])
    .map(function (c) {
      return c.split(";")[0];
    })
    .join("; ");
}

function openWs(url, headers) {
  return new Promise(function (resolve) {
    var ws = new WebSocket(url, {
      headers: headers || {},
      handshakeTimeout: 4000,
    });
    var done = false;
    ws.on("open", function () {
      if (done) return;
      done = true;
      resolve({ ok: true, ws: ws });
    });
    ws.on("unexpected-response", function (_req, res) {
      if (done) return;
      done = true;
      resolve({ ok: false, status: res.statusCode });
    });
    ws.on("error", function () {
      if (done) return;
      done = true;
      resolve({ ok: false, status: 0 });
    });
  });
}

tap.test(
  "cookies middleware strips internal auth cookies on same-site 3xx redirects",
  function (t) {
    var mw = cookies({ prefix: "/proxy/", processContentTypes: [] });
    var data = {
      url: "https://www.example.com/start",
      redirectUrl: "https://app.example.com/next",
      headers: {},
      clientRequest: {
        protocol: "https",
        headers: {
          cookie:
            "__ibossbad_session=secret-sess; __ibossbad_admin=secret-admin; __unblocker_origin=https%3A%2F%2Fexample.com; site_pref=dark",
        },
      },
      clientResponse: {},
    };
    mw.handleResponse(data);
    t.equal(
      data.headers["set-cookie"].length,
      1,
      "only the site cookie is copied"
    );
    t.match(data.headers["set-cookie"][0], /^site_pref=dark;/);
    t.notMatch(
      data.headers["set-cookie"].join("\n"),
      /__ibossbad_|__unblocker_/,
      "internal HttpOnly cookies are never re-emitted"
    );

    // When only internal cookies were present, no empty Set-Cookie header is added.
    var onlyInternal = {
      url: "https://www.example.com/start",
      redirectUrl: "https://app.example.com/next",
      headers: {},
      clientRequest: {
        protocol: "https",
        headers: { cookie: "__ibossbad_admin=secret-admin" },
      },
      clientResponse: {},
    };
    mw.handleResponse(onlyInternal);
    t.equal(onlyInternal.headers["set-cookie"], undefined);
    t.end();
  }
);

tap.test(
  "__proxy_cookies_to rejects cross-domain, non-http(s), array params and strips internal cookies",
  function (t) {
    var mw = cookies({ prefix: "/proxy/", processContentTypes: [] });
    var redirected = false;
    function run(url, cookieHeader) {
      redirected = false;
      var result = null;
      var data = {
        url: url,
        headers: { cookie: cookieHeader || "a=1; __ibossbad_admin=topsecret" },
        clientRequest: { protocol: "https" },
        clientResponse: {
          redirectTo: function (dest, hdrs) {
            redirected = true;
            result = { dest: dest, hdrs: hdrs };
          },
        },
      };
      mw.handleRequest(data);
      return result;
    }

    run(
      "https://example.com/?__proxy_cookies_to=" +
        encodeURIComponent("https://evil.org/steal")
    );
    t.notOk(redirected, "cross-domain cookie copy is blocked");

    run(
      "https://example.com/?__proxy_cookies_to=" +
        encodeURIComponent("javascript:alert(1)")
    );
    t.notOk(redirected, "javascript: redirect target is blocked");

    run(
      "https://example.com/?__proxy_cookies_to=https%3A%2F%2Fsub.example.com%2F&__proxy_cookies_to=https%3A%2F%2Fevil.org%2F"
    );
    t.notOk(redirected, "array query parameters are ignored");

    run(
      "http://127.0.0.1/?__proxy_cookies_to=" +
        encodeURIComponent("http://192.168.1.1/")
    );
    t.notOk(redirected, "IP-literal hosts without a public suffix are blocked");

    var ok = run(
      "https://example.com/?__proxy_cookies_to=" +
        encodeURIComponent("https://sub.example.com/")
    );
    t.ok(redirected, "same-registrable-domain redirect succeeds");
    t.same(ok.hdrs["set-cookie"], [
      "a=1; Path=/proxy/https://sub.example.com/; Secure",
    ]);
    t.end();
  }
);

tap.test(
  "cookies link rewriter escapes prefix/tld/dots and enforces host boundaries",
  function (t) {
    var mw = cookies({
      prefix: "/p.x/",
      processContentTypes: ["text/html"],
    });
    var source = new PassThrough({ encoding: "utf8" });
    var data = {
      url: "http://example.com/",
      contentType: "text/html",
      headers: {},
      stream: source,
      clientRequest: {},
      clientResponse: {},
    };
    mw.handleResponse(data);
    var html = [
      '<a href="/p.x/http://evil-example.com/">dash lookalike</a>',
      '<a href="/p.x/http://exampleXcom/">dot lookalike</a>',
      '<a href="/p.x/http://example.com.attacker.org/">suffix lookalike</a>',
      '<a href="/p.x/http://sub.example.com/ok">real subdomain</a>',
    ].join("\n");
    data.stream.pipe(
      concat(function (buf) {
        var out = buf.toString("utf8");
        t.match(out, /href="\/p\.x\/http:\/\/evil-example\.com\/"/);
        t.match(out, /href="\/p\.x\/http:\/\/exampleXcom\/"/);
        t.match(out, /href="\/p\.x\/http:\/\/example\.com\.attacker\.org\/"/);
        t.match(out, /__proxy_cookies_to=http%3A%2F%2Fsub\.example\.com%2Fok/);
        t.end();
      })
    );
    source.end(html);
  }
);

tap.test(
  "client-scripts preserves <head>/<body> tags and never emits $1 or expands $ patterns",
  function (t) {
    var cs = createClientScripts({ prefix: "/proxy/" });

    function inject(html, url) {
      return new Promise(function (resolve) {
        var source = new PassThrough();
        var data = {
          contentType: "text/html",
          url: url || "https://example.com/?q=$&$$$1$'",
          stream: source,
        };
        cs.injector(data);
        data.stream.pipe(
          concat(function (buf) {
            resolve(buf.toString("utf8"));
          })
        );
        source.end(html);
      });
    }

    return Promise.all([
      inject(
        '<html><head lang="en"><title>Ok</title></head><body>hi</body></html>'
      ),
      inject("<html><body><script>var x = '<head>';</script>hi</body></html>"),
    ]).then(function (results) {
      var withHead = results[0];
      t.match(
        withHead,
        /^<html><head lang="en">\n<script src="\/proxy\/client\/unblocker-client\.js\?v=2"><\/script>/
      );
      t.notMatch(withHead, /<html>\$1/, "no literal $1 replaces <head>");
      t.match(
        withHead,
        /\?q=\$(\\u0026)\$\$\$1\$'/,
        "$ patterns in URL stay literal (with & JSON-escaped)"
      );

      var bodyFirst = results[1];
      t.match(
        bodyFirst,
        /^<html>\n<script src="\/proxy\/client\/unblocker-client\.js\?v=2"><\/script>[\s\S]*<body><script>var x = '<head>';<\/script>/,
        "injects before <body> when <body> precedes a literal <head> string"
      );
    });
  }
);

tap.test(
  "JWKS verifier recovers after transient errors, refreshes rotated kid, and enforces UUID format",
  async function (t) {
    var kp1 = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    var kp2 = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    var jwk1 = Object.assign(kp1.publicKey.export({ format: "jwk" }), {
      kid: "k1",
      use: "sig",
      alg: "RS256",
    });
    var jwk2 = Object.assign(kp2.publicKey.export({ format: "jwk" }), {
      kid: "k2",
      use: "sig",
      alg: "RS256",
    });

    function b64u(obj) {
      return Buffer.from(JSON.stringify(obj))
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    }
    function sign(privKey, kid, payload) {
      var input =
        b64u({ alg: "RS256", typ: "JWT", kid: kid }) + "." + b64u(payload);
      var signer = crypto.createSign("RSA-SHA256");
      signer.update(input);
      var sig = signer
        .sign(privKey)
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
      return input + "." + sig;
    }

    var callCount = 0;
    var activeKeys = [jwk1];
    var verify = supabaseAuth.createJwksTokenVerifier({
      supabaseUrl: "https://proj.test-supabase.local",
      getJson: async function () {
        callCount++;
        if (callCount === 1) throw new Error("transient network outage");
        return { keys: activeKeys };
      },
    });

    var now = Math.floor(Date.now() / 1000);
    var base = {
      iss: "https://proj.test-supabase.local/auth/v1",
      sub: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      exp: now + 3600,
    };

    var tok1 = sign(kp1.privateKey, "k1", base);
    t.equal(await verify(tok1), null, "first call fails during outage");
    t.ok(await verify(tok1), "second call retries and succeeds (not wedged)");
    t.equal(callCount, 2);

    var badUuid = sign(
      kp1.privateKey,
      "k1",
      Object.assign({}, base, { sub: "------------------------------------" })
    );
    t.equal(await verify(badUuid), null, "36 hyphens is not a valid UUID");

    // Simulate key rotation past the 30s cooldown.
    activeKeys = [jwk2];
    var tok2 = sign(kp2.privateKey, "k2", base);
    t.equal(
      await verify(tok2),
      null,
      "cooldown throttles immediate unknown-kid JWKS refetch"
    );
    t.equal(callCount, 2);

    var realNow = Date.now;
    Date.now = function () {
      return realNow() + 31 * 1000;
    };
    try {
      t.ok(
        await verify(tok2),
        "unknown kid triggers JWKS refresh once cooldown elapses"
      );
      t.equal(callCount, 3);
    } finally {
      Date.now = realNow;
    }
  }
);

tap.test(
  "WebSocket onUpgrade blocks double-prefix, bare hostname, and Referer-recovered bypasses",
  async function (t) {
    var wss = new WebSocket.Server({ port: 0, host: "127.0.0.1" });
    await new Promise(function (resolve) {
      wss.on("listening", resolve);
    });
    var wsPort = wss.address().port;
    var app = await startApp({ allowPrivateProxyTargets: true });
    try {
      var userRes = await reqJson(app.port, "POST", "/api/auth/passcode", {
        passcode: "spec-pass",
      });
      var userCookie = cookiesFrom(userRes);
      var adminRes = await reqJson(app.port, "POST", "/api/admin/login", {
        password: "spec-admin-password",
      });
      var adminCookie = cookiesFrom(adminRes);

      await reqJson(
        app.port,
        "PUT",
        "/api/admin/config",
        { domainBlacklist: ["127.0.0.1"] },
        { Cookie: adminCookie }
      );

      var doublePrefixed = await openWs(
        "ws://127.0.0.1:" +
          app.port +
          "/proxy/http://proxy/http://127.0.0.1:" +
          wsPort +
          "/",
        { Cookie: userCookie }
      );
      t.equal(doublePrefixed.status, 403, "double-prefix WS bypass is blocked");

      var bareHost = await openWs(
        "ws://127.0.0.1:" + app.port + "/proxy/127.0.0.1:" + wsPort + "/",
        { Cookie: userCookie }
      );
      t.equal(bareHost.status, 403, "bare-hostname WS bypass is blocked");

      var refRecovered = await openWs("ws://127.0.0.1:" + app.port + "/ws", {
        Cookie: userCookie,
        Referer:
          "http://127.0.0.1:" +
          app.port +
          "/proxy/http://127.0.0.1:" +
          wsPort +
          "/page",
      });
      t.equal(
        refRecovered.status,
        403,
        "Referer-recovered WS bypass is blocked"
      );

      var originCookieRecovered = await openWs(
        "ws://127.0.0.1:" + app.port + "/ws",
        {
          Cookie:
            userCookie +
            "; __unblocker_origin=" +
            encodeURIComponent("http://127.0.0.1:" + wsPort),
        }
      );
      t.equal(
        originCookieRecovered.status,
        403,
        "origin-cookie-recovered WS bypass is blocked"
      );

      // Cookie-only admin still bypasses the domain blacklist.
      var adminWs = await openWs(
        "ws://127.0.0.1:" +
          app.port +
          "/proxy/http://127.0.0.1:" +
          wsPort +
          "/",
        {
          Cookie: adminCookie
            .split("; ")
            .filter(function (c) {
              return c.indexOf("__ibossbad_admin=") === 0;
            })
            .join(""),
        }
      );
      t.ok(adminWs.ok, "cookie-only admin is recognized on WebSocket upgrades");
      if (adminWs.ws) adminWs.ws.close();
    } finally {
      await stopApp(app);
      wss.close();
    }
  }
);

tap.test(
  "admin auth hardening: auto-ban on /api/admin/login, cookie rotation, logout revocation, CIDR self-ban, midnight schedule, temp key preservation, chat IP strip",
  async function (t) {
    var persistCalls = [];
    var app = await startApp({
      trustedProxies: ["127.0.0.1"],
    });
    try {
      // 1) Auto-ban locks out further guesses on /api/admin/login.
      for (var i = 0; i < 8; i++) {
        await reqJson(
          app.port,
          "POST",
          "/api/admin/login",
          { password: "bad-guess-" + i },
          { "X-Forwarded-For": "203.0.113.5" }
        );
      }
      var afterLockout = await reqJson(
        app.port,
        "POST",
        "/api/admin/login",
        { password: "spec-admin-password" },
        { "X-Forwarded-For": "203.0.113.5" }
      );
      t.equal(
        afterLockout.status,
        403,
        "auto-banned IP is rejected even on /api/admin/login"
      );
      t.equal(afterLockout.json.banned, true);

      // 2) Rotating password invalidates previously issued admin cookies while
      // keeping the caller signed in via the refreshed Set-Cookie.
      var admin1 = cookiesFrom(
        await reqJson(
          app.port,
          "POST",
          "/api/admin/login",
          { password: "spec-admin-password" },
          { "X-Forwarded-For": "10.0.0.1" }
        )
      );
      var admin2 = cookiesFrom(
        await reqJson(
          app.port,
          "POST",
          "/api/admin/login",
          { password: "spec-admin-password" },
          { "X-Forwarded-For": "10.0.0.2" }
        )
      );
      var rot = await reqJson(
        app.port,
        "POST",
        "/api/admin/rotate-password",
        {
          currentPassword: "spec-admin-password",
          newPassword: "brand-new-strong-secret-2026",
        },
        { Cookie: admin1, "X-Forwarded-For": "10.0.0.1" }
      );
      t.equal(rot.status, 200);
      var freshAdminCookie = cookiesFrom(rot);
      t.ok(freshAdminCookie.indexOf("__ibossbad_admin=") !== -1);

      var staleDash = await reqJson(
        app.port,
        "GET",
        "/api/admin/dashboard",
        null,
        { Cookie: admin2, "X-Forwarded-For": "10.0.0.2" }
      );
      t.equal(
        staleDash.status,
        401,
        "old admin cookie is rejected after rotation"
      );

      var freshDash = await reqJson(
        app.port,
        "GET",
        "/api/admin/dashboard",
        null,
        { Cookie: freshAdminCookie, "X-Forwarded-For": "10.0.0.1" }
      );
      t.equal(freshDash.status, 200, "caller's rotated cookie remains valid");

      // 3) CIDR self-ban safeguard.
      var cidrSelf = await reqJson(
        app.port,
        "POST",
        "/api/admin/ban-ip",
        { ip: "10.0.0.0/8", reason: "oops" },
        { Cookie: freshAdminCookie, "X-Forwarded-For": "10.0.0.1" }
      );
      t.equal(cidrSelf.status, 400, "CIDR self-ban is blocked");

      // 4) Midnight schedule hours (0) & perTargetRules sanitization.
      var cfgRes = await reqJson(
        app.port,
        "PUT",
        "/api/admin/config",
        {
          schedule: {
            enabled: true,
            startHour: 0,
            endHour: 0,
            action: "lockdown",
          },
          perTargetRules: {
            "1.2.3.4": { blockedDomains: "not-array", rateLimit: -9 },
          },
        },
        { Cookie: freshAdminCookie, "X-Forwarded-For": "10.0.0.1" }
      );
      t.equal(cfgRes.status, 200);
      t.equal(app.instance.adminManager.state.schedule.startHour, 0);
      t.equal(app.instance.adminManager.state.schedule.endHour, 0);
      t.same(
        app.instance.adminManager.state.perTargetRules["1.2.3.4"]
          .blockedDomains,
        []
      );
      t.equal(
        app.instance.adminManager.state.perTargetRules["1.2.3.4"].rateLimit,
        0
      );
      // Disable lockdown schedule for subsequent checks.
      await reqJson(
        app.port,
        "PUT",
        "/api/admin/config",
        { schedule: { enabled: false, startHour: 0, endHour: 6 } },
        { Cookie: freshAdminCookie, "X-Forwarded-For": "10.0.0.1" }
      );

      // 5) Single-use temp key is NOT burned when Supabase is unconfigured on /auth/login.
      var key = app.instance.adminManager.generateAccessKey({
        label: "Single Use",
        durationHours: 12,
        maxUses: 1,
      });
      var failedLogin = await reqJson(
        app.port,
        "POST",
        "/api/auth/login",
        { email: "a@b.co", password: "password123", passcode: key.code },
        { "X-Forwarded-For": "203.0.113.20" }
      );
      t.equal(failedLogin.status, 503);
      t.equal(key.uses, 0, "temp key was not burned on failed /auth/login");

      // 6) POST /api/chat hides poster ip from non-admin response, keeps for admin.
      var userCookie = cookiesFrom(
        await reqJson(
          app.port,
          "POST",
          "/api/auth/passcode",
          { passcode: key.code },
          { "X-Forwarded-For": "203.0.113.20" }
        )
      );
      t.equal(key.uses, 1, "temp key still works for passcode unlock");
      var chatUser = await reqJson(
        app.port,
        "POST",
        "/api/chat",
        { text: "hi" },
        { Cookie: userCookie, "X-Forwarded-For": "203.0.113.20" }
      );
      t.equal(chatUser.status, 200);
      t.notOk(
        "ip" in chatUser.json.message,
        "POST /api/chat hides ip from non-admins"
      );

      // 7) safe-download rejects embedded URL credentials.
      var dlCreds = await reqJson(
        app.port,
        "GET",
        "/api/safe-download?url=" +
          encodeURIComponent("https://user:pass@example.com/file.zip"),
        null,
        { Cookie: userCookie, "X-Forwarded-For": "203.0.113.20" }
      );
      t.equal(dlCreds.status, 400);

      // 8) Logout revokes the session cookie so replay fails.
      await reqJson(
        app.port,
        "POST",
        "/api/auth/logout",
        {},
        { Cookie: userCookie, "X-Forwarded-For": "203.0.113.20" }
      );
      var replayChat = await reqJson(app.port, "GET", "/api/chat", null, {
        Cookie: userCookie,
        "X-Forwarded-For": "203.0.113.20",
      });
      t.equal(
        replayChat.status,
        401,
        "logged-out session cookie cannot be replayed"
      );

      // 9) import-state records an audit entry & strips javascript: custom games.
      var imp = await reqJson(
        app.port,
        "POST",
        "/api/admin/import-state",
        {
          state: {
            customGames: [
              { title: "Bad", url: "javascript:alert(1)" },
              { title: "Good", url: "https://games.example/play" },
              { title: "Mirror", url: "/mgg-games/slope/" },
            ],
          },
        },
        { Cookie: freshAdminCookie, "X-Forwarded-For": "10.0.0.1" }
      );
      t.equal(imp.status, 200);
      t.equal(app.instance.adminManager.state.customGames.length, 2);
      t.ok(
        app.instance.adminManager.state.auditLog.some(function (e) {
          return e.action === "Import State";
        }),
        "import-state writes an audit log entry"
      );

      // 10) LootLabs uses trusted X-Forwarded-Host.
      await reqJson(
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
        { Cookie: freshAdminCookie, "X-Forwarded-For": "10.0.0.1" }
      );
      var llStart = await reqJson(
        app.port,
        "POST",
        "/api/keys/lootlabs-start",
        {},
        {
          "X-Forwarded-For": "203.0.113.30",
          "X-Forwarded-Host": "public.school.example",
          "X-Forwarded-Proto": "https",
        }
      );
      t.match(
        llStart.json.callbackUrl,
        /^https:\/\/public\.school\.example\/api\/keys\/lootlabs-claim\?token=/
      );
    } finally {
      await stopApp(app);
    }
    t.same(persistCalls, []);
  }
);

tap.test(
  "admin-manager: flushPendingPersist skips when clean, bruteForceMaxAttempts=0 disables auto-ban, rotate rolls back on RPC failure, IPv6 unban/CIDR, 5xx log flush, initialUses",
  function (t) {
    var rpcCalls = [];
    var failRotate = true;
    var mgr = createAdminManager({
      adminPassword: "strong-admin-password",
      supabaseUrl: "https://proj.example",
      supabaseAnonKey: "anon",
      persistDebounceMs: 500,
      jsonRequest: function (url, opts, cb) {
        rpcCalls.push({ url: url, body: opts && opts.body });
        if (/rotate_admin_secret$/.test(url) && failRotate) {
          return cb(null, { status: 500, data: null });
        }
        if (/append_access_logs$/.test(url)) {
          return cb(null, { status: 503, data: null });
        }
        cb(null, { status: 200, data: {} });
      },
    });
    t.teardown(function () {
      mgr.stopLogFlushTimer();
    });

    // flushPendingPersist with no pending write must NOT issue ibossbad_admin_save!
    var skippedResult = null;
    mgr.flushPendingPersist(function (_err, res) {
      skippedResult = res;
    });
    t.equal(
      rpcCalls.length,
      0,
      "no cloud overwrite when persistPending is false"
    );
    t.equal(skippedResult.skipped, true);

    // bruteForceMaxAttempts: 0 disables auto-ban.
    mgr.state.bruteForceMaxAttempts = 0;
    for (var i = 0; i < 20; i++) {
      t.notOk(mgr.recordFailedAuth("198.51.100.2", "passcode").autoBanned);
    }
    t.notOk(mgr.findActiveBan("198.51.100.2"));

    // rotateAdminPassword rolls back when cloud RPC fails.
    var rotErr = null;
    mgr.rotateAdminPassword(
      "strong-admin-password",
      "new-strong-password-123",
      function (err) {
        rotErr = err;
      }
    );
    t.ok(rotErr, "RPC error surfaced");
    t.ok(
      mgr.verifyAdminPassword("strong-admin-password"),
      "previous password restored on failure"
    );

    // Transient 503 on batch log RPC must NOT fan out to single-row RPCs.
    var beforeLogs = rpcCalls.length;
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
    mgr.flushAccessLogs(function () {});
    t.equal(
      rpcCalls.length - beforeLogs,
      1,
      "single batch attempt only on HTTP 503"
    );

    // IPv6 canonical unban + preserving ::ffff: CIDR prefix.
    mgr.banIp("2001:db8::1", "v6", 0);
    t.equal(mgr.unbanIp("2001:0db8:0000::1"), 1, "unbanIp canonicalizes IPv6");
    var cidrEntry = mgr.banIp("::ffff:192.0.2.0/120", "mapped-cidr", 0);
    t.equal(
      cidrEntry.ip,
      "::ffff:192.0.2.0/120",
      "CIDR preserves ::ffff: prefix"
    );

    // generateAccessKey persists initialUses immediately.
    var saveBefore = rpcCalls.length;
    var minted = mgr.generateAccessKey({
      label: "LootLabs",
      durationHours: 12,
      maxUses: 1,
      initialUses: 1,
    });
    t.equal(minted.uses, 1);
    mgr.flushPendingPersist(function () {});
    var lastSave = rpcCalls.slice(saveBefore).find(function (c) {
      return /admin_save$/.test(c.url);
    });
    t.ok(lastSave);
    t.equal(lastSave.body.p_state.accessKeys[0].uses, 1);

    // Invalid SCHEDULE_TIMEZONE env falls back safely.
    var prevTz = process.env.SCHEDULE_TIMEZONE;
    process.env.SCHEDULE_TIMEZONE = "Not/ARealZone";
    try {
      var mgr2 = createAdminManager({ adminPassword: "strong-admin-password" });
      var snap = mgr2.getAnalyticsSnapshot("");
      t.not(snap.config.scheduleTimeZone, "Not/ARealZone");
      mgr2.stopLogFlushTimer();
    } finally {
      if (prevTz === undefined) delete process.env.SCHEDULE_TIMEZONE;
      else process.env.SCHEDULE_TIMEZONE = prevTz;
    }

    // Null-prototype maps resist Object.prototype keys.
    t.equal(Object.getPrototypeOf(mgr.state.roles), null);
    t.equal(Object.getPrototypeOf(mgr.state.perTargetRules), null);
    t.equal(Object.getPrototypeOf(mgr.state.revokedSessionIds), null);
    t.end();
  }
);

tap.test(
  "/mgg-games encodes non-ASCII folder redirects and forwards HEAD upstream",
  async function (t) {
    var seenMethods = [];
    var mirror = http.createServer(function (req, res) {
      seenMethods.push(req.method);
      if (req.url === "/slope/index.html") {
        res.writeHead(200, { "content-length": "5", connection: "close" });
        return res.end(req.method === "HEAD" ? undefined : "hello");
      }
      res.writeHead(404, { connection: "close" });
      res.end();
    });
    await new Promise(function (resolve) {
      mirror.listen(0, "127.0.0.1", resolve);
    });
    var app = await startApp({
      authRequired: false,
      allowPrivateMggTargets: true,
      mggMirrors: ["http://127.0.0.1:" + mirror.address().port + "/"],
    });
    try {
      var nonAscii = await reqJson(
        app.port,
        "GET",
        "/mgg-games/" + encodeURIComponent("café")
      );
      t.equal(nonAscii.status, 302);
      t.equal(nonAscii.headers.location, "/mgg-games/caf%C3%A9/");

      var headRes = await reqJson(app.port, "HEAD", "/mgg-games/slope/");
      t.equal(headRes.status, 200);
      t.same(seenMethods, ["HEAD"], "HEAD does not trigger full upstream GET");
    } finally {
      await stopApp(app);
      mirror.close();
    }
  }
);

tap.test(
  "diagnostics-tools scientific calculator parses math without new Function",
  function (t) {
    var src = fs.readFileSync(
      path.join(__dirname, "..", "public", "diagnostics-tools.js"),
      "utf8"
    );
    t.notMatch(
      src,
      /new Function\(/,
      "no dynamic Function constructor remains"
    );

    var sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    var evalMath = sandbox.window.IbossDiagnosticsTools.evaluateMathExpression;

    t.equal(evalMath("2 + 3 * 4"), 14);
    t.equal(evalMath("sqrt(9) + 2^3 * cos(0)"), 11);
    t.equal(evalMath("2 ** -3"), 0.125);
    t.equal(evalMath("max(1, 7, 3) + min(4, 2)"), 9);
    t.ok(Math.abs(evalMath("sin(PI / 2)") - 1) < 1e-12);

    [
      "alert(1)",
      "window.location",
      "constructor.constructor('return 1')()",
      "1; process.exit(1)",
      "__proto__",
    ].forEach(function (bad) {
      t.throws(function () {
        evalMath(bad);
      }, "rejects unsafe input: " + bad);
    });
    t.end();
  }
);

tap.test(
  "unblocker-client initCreateElement preserves getter and rewrites subsequent src/href assignments",
  function (t) {
    var dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://proxy.example/proxy/https://target.example/index.html",
      runScripts: "outside-only",
    });
    var win = dom.window;
    t.teardown(function () {
      win.close();
    });
    clientRuntime.initForWindow(
      { prefix: "/proxy/", url: "https://target.example/index.html" },
      win
    );

    var img = win.document.createElement("img");
    t.equal(img.src, "", "native getter works before first assignment");
    img.src = "/first.png";
    t.match(
      img.getAttribute("src"),
      /^\/proxy\/https:\/\/target\.example\/first\.png$/
    );
    img.src = "/second.png";
    t.match(
      img.getAttribute("src"),
      /^\/proxy\/https:\/\/target\.example\/second\.png$/,
      "second assignment is still rewritten"
    );

    var a = win.document.createElement("a");
    t.equal(a.href, "", "anchor getter works before first assignment");
    a.href = "/one";
    t.match(
      a.getAttribute("href"),
      /^\/proxy\/https:\/\/target\.example\/one$/
    );
    a.href = "#section";
    t.equal(a.getAttribute("href"), "#section", "hash fragments preserved");
    a.href = "/two";
    t.match(
      a.getAttribute("href"),
      /^\/proxy\/https:\/\/target\.example\/two$/
    );
    t.end();
  }
);

tap.test(
  "service worker evicts LRU entries for chunked assets and gates loadConfig",
  async function (t) {
    var swSrc = fs.readFileSync(
      path.join(__dirname, "..", "public", "sw.js"),
      "utf8"
    );
    t.match(
      swSrc,
      /scramjet\$type === "loadConfig" &&\s*isShellClient\(ev\.source\)/,
      "loadConfig requires a shell sender"
    );

    function extract(sig) {
      var start = swSrc.indexOf(sig);
      if (start === -1) throw new Error(sig + " not found");
      var depth = 0;
      var seen = false;
      for (var i = start; i < swSrc.length; i++) {
        if (swSrc[i] === "{") {
          depth++;
          seen = true;
        } else if (swSrc[i] === "}") {
          depth--;
          if (seen && depth === 0) return swSrc.slice(start, i + 1);
        }
      }
      throw new Error("unbalanced " + sig);
    }

    var deleted = [];
    var store = {
      put: async function (_k, resp) {
        await resp.arrayBuffer();
      },
      delete: async function (k) {
        deleted.push(k);
        return true;
      },
    };
    var sandbox = {
      Response: global.Response,
      Headers: global.Headers,
      self: { TransformStream: global.TransformStream },
      MAX_SINGLE_ASSET_BYTES: 10000,
      MAX_TOTAL_CACHE_BYTES: 5000,
      lruByteMap: new Map([["old", 4000]]),
      totalCachedBytes: 4000,
      hydrateAssetCacheLedger: async function () {},
      openAssetCache: async function () {
        return store;
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(
      extract("async function storeInAssetCache(") +
        "\nthis.storeInAssetCache = storeInAssetCache;" +
        "\nthis.getTotal = function () { return totalCachedBytes; };",
      sandbox
    );

    // Chunked response with NO content-length header.
    var resp = new global.Response(new Uint8Array(3000), {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
    await sandbox.storeInAssetCache("new-chunked", resp);
    t.same(
      deleted,
      ["old"],
      "chunked write evicts oldest entry to honor total cap"
    );
    t.equal(sandbox.getTotal(), 3000);
  }
);

tap.test("core stream and utility bug fixes", async function (t) {
  // 1) url-prefixer preserves split multi-byte UTF-8 and escapes prefix.
  var up = urlPrefixer({
    prefix: "/p.x/",
    processContentTypes: ["text/html"],
  });
  var multi = "日本語🚀";
  var htmlBytes = Buffer.from(
    '<html xmlns="http://www.w3.org/1999/xhtml"><a href="/ok">' +
      multi +
      "</a></html>",
    "utf8"
  );
  var upOut = await new Promise(function (resolve) {
    var st = up.createStream(parseUrl("https://example.com/"));
    st.pipe(
      concat(function (buf) {
        resolve(buf.toString("utf8"));
      })
    );
    for (var i = 0; i < htmlBytes.length; i += 2) {
      st.write(htmlBytes.subarray(i, i + 2));
    }
    st.end();
  });
  t.match(upOut, new RegExp(multi));
  t.notMatch(upOut, /\uFFFD/);
  t.match(upOut, /xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/);

  // 2) meta-robots injects only before the first </head> across chunks.
  var mrOut = await new Promise(function (resolve) {
    var st = metaRobots().createStream();
    st.pipe(
      concat(function (buf) {
        resolve(buf.toString("utf8"));
      })
    );
    st.write("<html><head></head><body>");
    st.end("<script>var s='</head>';</script></body></html>");
  });
  t.equal((mrOut.match(/ROBOTS/g) || []).length, 1, "injected exactly once");

  // 3) decompress handles a 1-byte split zlib header in deflate responses.
  var deflated = zlib.deflateSync(Buffer.from("hello split deflate"));
  var decSrc = new PassThrough();
  var decData = {
    contentType: "text/html",
    headers: { "content-encoding": "deflate" },
    remoteResponse: { statusCode: 200 },
    clientResponse: { destroy: function () {} },
    stream: decSrc,
  };
  decompress({ processContentTypes: ["text/html"] }).handleResponse(decData);
  var decPromise = new Promise(function (resolve) {
    decData.stream.pipe(
      concat(function (buf) {
        resolve(buf.toString("utf8"));
      })
    );
  });
  decSrc.write(deflated.subarray(0, 1));
  decSrc.end(deflated.subarray(1));
  t.equal(await decPromise, "hello split deflate");

  // 4) parse-url handles empty-username password and malformed percent sequences.
  var pwOnly = parseUrl("http://:s3cr3t@example.com/path");
  t.equal(pwOnly.auth, ":s3cr3t");
  t.equal(pwOnly.hostname, "example.com");
  var badPct = parseUrl("http://user%ZZ:pass@example.com/path");
  t.equal(badPct.hostname, "example.com");

  // 5) get-real-url tolerates empty paths and regex metacharacters in prefix.
  var gru = getRealUrl({ prefix: "/p+x/" });
  t.equal(gru(""), "");
  t.equal(gru("/p+x/http://p+x/http://example.com/a"), "http://example.com/a");

  // 6) dns-cache cleans up inflight on synchronous dns.lookup throw.
  var origLookup = dns.lookup;
  var syncCalls = 0;
  dns.lookup = function (_host, _opts, cb) {
    syncCalls++;
    if (syncCalls === 1) throw new TypeError("sync boom");
    cb(null, [{ address: "93.184.216.34", family: 4 }]);
  };
  try {
    var cache = createDnsCache();
    await new Promise(function (resolve) {
      cache.lookup("example.com", function (err) {
        t.ok(err);
        resolve();
      });
    });
    cache.clear();
    await new Promise(function (resolve) {
      cache.lookup("example.com", function (err, addr) {
        t.equal(err, null);
        t.equal(addr, "93.184.216.34");
        resolve();
      });
    });
  } finally {
    dns.lookup = origLookup;
  }

  // 7) middleware-debugger updates data.prevHash.
  var dbgStack = middlewareDebugger.debugMiddleware([], "response");
  var dbgSrc = new PassThrough();
  var dbgData = { url: "http://example.com/", stream: dbgSrc };
  dbgStack[0](dbgData);
  await new Promise(function (resolve) {
    dbgData.stream.resume();
    dbgData.stream.on("end", resolve);
    dbgSrc.end("abc");
  });
  t.ok(dbgData.prevHash, "prevHash is populated");

  // 8) unblocker ignores malformed Referer without producing null//null.
  var ub = new Unblocker({ prefix: "/proxy/" });
  t.equal(
    ub.resolveTargetUrl({
      url: "/asset.js",
      headers: {
        host: "proxy.example",
        referer: "http://proxy.example/proxy/http://:bad",
      },
    }),
    null
  );

  // 9) server.js removes signal listeners when closed.
  var probe = http.createServer();
  var freePort = await new Promise(function (resolve) {
    probe.listen(0, "127.0.0.1", function () {
      var p = probe.address().port;
      probe.close(function () {
        resolve(p);
      });
    });
  });
  var beforeSig = process.listenerCount("SIGTERM");
  var srv = startServer({
    port: freePort,
    bindHost: "127.0.0.1",
    autoLoadSupabase: false,
    skipInternetProbe: true,
    adminPassword: "spec-admin-password",
    sessionSecret: "spec-session-secret",
    mggMirrors: ["http://127.0.0.1:1/"],
  });
  await new Promise(function (resolve) {
    srv.once("listening", resolve);
  });
  t.equal(process.listenerCount("SIGTERM"), beforeSig + 1);
  await new Promise(function (resolve) {
    srv.close(resolve);
  });
  t.equal(process.listenerCount("SIGTERM"), beforeSig, "SIGTERM cleaned up");
});

tap.test("docs, schema, and gitignore hygiene updates", function (t) {
  var root = path.join(__dirname, "..");
  var gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
  t.match(gitignore, /^\.env\.\*$/m);
  t.match(gitignore, /^!\.env\.example$/m);

  var envExample = fs.readFileSync(path.join(root, ".env.example"), "utf8");
  t.match(envExample, /Milliseconds the proxy waits/);

  var schema = fs.readFileSync(
    path.join(root, "supabase", "schema.sql"),
    "utf8"
  );
  t.match(schema, /jsonb_typeof\(v_entries\) <> 'array'/);
  t.notMatch(schema, /\bv_count\b/);

  var auditDoc = fs.readFileSync(
    path.join(root, "docs", "security-audit-notes.md"),
    "utf8"
  );
  t.notMatch(auditDoc, /\/iboss-service\//);
  t.notMatch(auditDoc, /GET \/api\/key\/claim/);
  t.match(auditDoc, /POST \/api\/keys\/lootlabs-start/);

  var deployDoc = fs.readFileSync(
    path.join(root, "docs", "deployment.md"),
    "utf8"
  );
  t.notMatch(deployDoc, /^ReadWritePaths=\/opt\/ibossbad$/m);
  t.end();
});
