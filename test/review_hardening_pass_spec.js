"use strict";

var fs = require("fs");
var path = require("path");
var http = require("http");
var crypto = require("crypto");
var PassThrough = require("stream").PassThrough;
var tap = require("tap");

var createApp = require("../lib/app.js");
var createAdminManager = require("../lib/admin-manager.js");
var Unblocker = require("../lib/unblocker.js");
var cookies = require("../lib/cookies.js");
var locationRewriter = require("../lib/location-rewriter.js");
var clientScripts = require("../lib/client-scripts.js");
var urlPrefixer = require("../lib/url-prefixer.js");

var ADMIN_SECRET = "review-hardening-secret-1234";
var CONTENT_HOST = "content.example.test:8443";
var CONTENT_ORIGIN = "https://" + CONTENT_HOST;

function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", function () {
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise(function (resolve) {
    if (!server || !server.listening) return resolve();
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    server.close(function () {
      resolve();
    });
  });
}

function shutdownApp(inst) {
  return new Promise(function (resolve) {
    if (!inst || typeof inst.shutdown !== "function") return resolve();
    inst.shutdown(function () {
      resolve();
    });
  });
}

function httpReq(port, opts) {
  return new Promise(function (resolve, reject) {
    var req = http.request(
      {
        hostname: "127.0.0.1",
        port: port,
        path: opts.path || "/",
        method: opts.method || "GET",
        headers: opts.headers || {},
      },
      function (res) {
        var chunks = [];
        res.on("data", function (c) {
          chunks.push(c);
        });
        res.on("end", function () {
          var body = Buffer.concat(chunks).toString("utf8");
          var json = null;
          try {
            json = JSON.parse(body);
          } catch (_e) {
            // not json
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: body,
            json: json,
          });
        });
      }
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function rawUpgrade(port, reqPath, extraHeaders) {
  return new Promise(function (resolve, reject) {
    var key = crypto.randomBytes(16).toString("base64");
    var headers = Object.assign(
      {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
      },
      extraHeaders || {}
    );
    var req = http.request({
      hostname: "127.0.0.1",
      port: port,
      path: reqPath,
      method: "GET",
      headers: headers,
    });
    var done = false;
    function finish(result) {
      if (done) return;
      done = true;
      resolve(result);
    }
    req.on("upgrade", function (res, socket) {
      var resHeaders = res.headers;
      var rawHeaders = res.rawHeaders;
      socket.destroy();
      finish({ upgraded: true, status: 101, headers: resHeaders, rawHeaders });
    });
    req.on("response", function (res) {
      res.resume();
      finish({ upgraded: false, status: res.statusCode, headers: res.headers });
    });
    req.on("error", function (err) {
      if (!done) reject(err);
    });
    req.end();
  });
}

function collectStream(stream, chunks) {
  return new Promise(function (resolve, reject) {
    var out = "";
    stream.on("data", function (c) {
      out += Buffer.isBuffer(c) ? c.toString("utf8") : String(c);
    });
    stream.on("error", reject);
    stream.on("end", function () {
      resolve(out);
    });
    chunks.forEach(function (c) {
      stream.write(c);
    });
    stream.end();
  });
}

function extractCookies(setCookieHeader) {
  var list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
    ? [setCookieHeader]
    : [];
  return list
    .map(function (c) {
      return String(c).split(";")[0];
    })
    .join("; ");
}

tap.test(
  "PROXY_CONTENT_ORIGIN blocks reserved shell/API routes even with Referer or __unblocker_origin and honors trusted X-Forwarded-Host",
  async function (t) {
    var inst = createApp({
      authRequired: false,
      adminPassword: ADMIN_SECRET,
      sessionSecret: "test-session-secret-0123456789abcdef",
      contentOrigin: CONTENT_ORIGIN,
      trustedProxies: "127.0.0.1",
      allowPrivateProxyTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    var port = await listen(server);
    t.teardown(async function () {
      await shutdownApp(inst);
      await close(server);
    });

    var reservedPaths = [
      "/",
      "/?locked=1",
      "/api/status",
      "/API/status",
      "/api/chat",
      "/api/auth/logout",
      "/sw.js",
      "/SW.JS",
      "/ui/app.js",
      "/manifest.webmanifest",
      "/emulator-sandbox",
      "/mgg-games/test/index.html",
      "/scram/scramjet.all.js",
      "/scramjet/https://example.com/",
      "/baremux/index.js",
      "/libcurl/index.mjs",
      "/epoxy/index.mjs",
      "/vendor/jszip/jszip.min.js",
    ];

    for (var i = 0; i < reservedPaths.length; i++) {
      var p = reservedPaths[i];
      var byRef = await httpReq(port, {
        path: p,
        headers: {
          Host: CONTENT_HOST,
          Referer: CONTENT_ORIGIN + "/proxy/https://upstream.test/page.html",
        },
      });
      t.equal(
        byRef.status,
        404,
        "content origin blocks " + p + " even with proxy Referer"
      );

      var byCookie = await httpReq(port, {
        path: p,
        headers: {
          Host: CONTENT_HOST,
          Cookie:
            "__unblocker_origin=" + encodeURIComponent("https://upstream.test"),
        },
      });
      t.equal(
        byCookie.status,
        404,
        "content origin blocks " + p + " even with __unblocker_origin cookie"
      );
    }

    // Trusted X-Forwarded-Host must also activate content-origin isolation.
    var viaXfh = await httpReq(port, {
      path: "/api/status",
      headers: {
        Host: "internal-backend:8080",
        "X-Forwarded-Host": CONTENT_HOST,
        "X-Forwarded-Proto": "https",
        Referer: CONTENT_ORIGIN + "/proxy/https://upstream.test/",
      },
    });
    t.equal(
      viaXfh.status,
      404,
      "isContentHostReq honors trusted X-Forwarded-Host"
    );

    // Arbitrary non-reserved root-relative upstream asset still recovers (307).
    var recovered = await httpReq(port, {
      path: "/static/chunk.js",
      headers: {
        Host: CONTENT_HOST,
        Cookie:
          "__unblocker_origin=" + encodeURIComponent("https://upstream.test"),
      },
    });
    t.equal(
      recovered.status,
      307,
      "non-reserved asset recovers via __unblocker_origin on content host"
    );
    t.match(
      recovered.headers.location || "",
      /\/proxy\/https:\/\/upstream\.test\/static\/chunk\.js$/
    );

    // Array query param on /__iboss_content does not crash or bypass check.
    var badTicket = await httpReq(port, {
      path: "/__iboss_content?ticket=a&ticket=b&next=//evil.example",
      headers: { Host: CONTENT_HOST },
    });
    t.equal(badTicket.status, 403, "array ticket rejected cleanly");
  }
);

tap.test(
  "onUpgrade enforces Origin / Sec-Fetch-Site to block cross-site WebSocket hijacking",
  async function (t) {
    var inst = createApp({
      authRequired: true,
      passcode: "unlock123",
      adminPassword: ADMIN_SECRET,
      sessionSecret: "ws-cswsh-session-secret-0123456789",
      contentOrigin: CONTENT_ORIGIN,
      allowPrivateProxyTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    inst.attachUpgrade(server);
    var port = await listen(server);
    t.teardown(async function () {
      await shutdownApp(inst);
      await close(server);
    });

    var appHost = "127.0.0.1:" + port;
    var appOrigin = "http://" + appHost;
    var loginRes = await httpReq(port, {
      path: "/api/auth/passcode",
      method: "POST",
      headers: {
        Host: appHost,
        Origin: appOrigin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ passcode: "unlock123" }),
    });
    t.equal(loginRes.status, 200);
    var sessCookie = extractCookies(loginRes.headers["set-cookie"]);

    // Sibling content origin tries to hijack /wisp/ with victim's cookie.
    var fromContent = await rawUpgrade(port, "/wisp/", {
      Host: appHost,
      Origin: CONTENT_ORIGIN,
      Cookie: sessCookie,
    });
    t.equal(fromContent.upgraded, false);
    t.equal(
      fromContent.status,
      403,
      "cross-origin Origin header rejected on /wisp/ upgrade"
    );

    // Sandboxed iframe "null" origin rejected.
    var fromNull = await rawUpgrade(port, "/wisp/", {
      Host: appHost,
      Origin: "null",
      Cookie: sessCookie,
    });
    t.equal(fromNull.status, 403, '"null" Origin rejected on /wisp/ upgrade');

    // Cross-site Sec-Fetch-Site rejected even without Origin.
    var crossSite = await rawUpgrade(port, "/wisp/", {
      Host: appHost,
      "Sec-Fetch-Site": "same-site",
      Cookie: sessCookie,
    });
    t.equal(
      crossSite.status,
      403,
      "same-site Sec-Fetch-Site rejected on /wisp/ upgrade"
    );

    // Same-origin upgrade passes the origin check.
    var sameOrigin = await rawUpgrade(port, "/wisp/", {
      Host: appHost,
      Origin: appOrigin,
      "Sec-Fetch-Site": "same-origin",
      Cookie: sessCookie,
    });
    t.equal(
      sameOrigin.upgraded,
      true,
      "same-origin browser upgrade to /wisp/ succeeds"
    );
  }
);

tap.test(
  "CORS ACAO reflects only proxy's own origin (never third-party or null) and sets Vary: Origin",
  async function (t) {
    var upstream = http.createServer(function (req, res) {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "https://upstream.example",
        "Access-Control-Allow-Credentials": "true",
      });
      res.end('{"secret":1}');
    });
    var upPort = await listen(upstream);

    var inst = createApp({
      authRequired: false,
      adminPassword: ADMIN_SECRET,
      sessionSecret: "cors-test-secret-0123456789abcdef",
      allowPrivateProxyTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    var port = await listen(server);
    t.teardown(async function () {
      await shutdownApp(inst);
      await close(server);
      await close(upstream);
    });

    var proxyHost = "127.0.0.1:" + port;
    var proxyOrigin = "http://" + proxyHost;
    var targetPath = "/proxy/http://127.0.0.1:" + upPort + "/data.json";

    var same = await httpReq(port, {
      path: targetPath,
      headers: { Host: proxyHost, Origin: proxyOrigin },
    });
    t.equal(same.status, 200);
    t.equal(same.headers["access-control-allow-origin"], proxyOrigin);
    t.match(String(same.headers["vary"] || ""), /\bOrigin\b/i);

    var evil = await httpReq(port, {
      path: targetPath,
      headers: { Host: proxyHost, Origin: "https://evil.attacker" },
    });
    t.equal(evil.status, 200);
    t.equal(
      evil.headers["access-control-allow-origin"],
      undefined,
      "third-party Origin is never reflected"
    );
    t.equal(evil.headers["access-control-allow-credentials"], undefined);
    t.match(String(evil.headers["vary"] || ""), /\bOrigin\b/i);

    var nullOrigin = await httpReq(port, {
      path: targetPath,
      headers: { Host: proxyHost, Origin: "null" },
    });
    t.equal(
      nullOrigin.headers["access-control-allow-origin"],
      undefined,
      '"null" Origin is never reflected'
    );
  }
);

tap.test(
  "__unblocker_origin keeps Path=/ + HttpOnly and upstream internal Set-Cookie names are dropped",
  async function (t) {
    var upstream = http.createServer(function (req, res) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": [
          "__ibossbad_admin=forged; Path=/",
          "__ibossbad_session=forged; Path=/",
          "__unblocker_origin=https%3A%2F%2Fevil.test; Path=/",
          "site_cookie=ok; Path=relative/path",
        ],
      });
      res.end("<!doctype html><html><head></head><body>hi</body></html>");
    });
    var upPort = await listen(upstream);

    var inst = createApp({
      authRequired: false,
      adminPassword: ADMIN_SECRET,
      sessionSecret: "cookie-test-secret-0123456789abcdef",
      allowPrivateProxyTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    var port = await listen(server);
    t.teardown(async function () {
      await shutdownApp(inst);
      await close(server);
      await close(upstream);
    });

    var res = await httpReq(port, {
      path: "/proxy/http://127.0.0.1:" + upPort + "/index.html",
      headers: { Host: "127.0.0.1:" + port },
    });
    t.equal(res.status, 200);
    var setCookies = res.headers["set-cookie"] || [];
    t.notOk(
      setCookies.some(function (c) {
        return /^__ibossbad_/.test(c);
      }),
      "upstream __ibossbad_* cookies are stripped"
    );
    var originCookies = setCookies.filter(function (c) {
      return /^__unblocker_origin=/.test(c);
    });
    t.equal(originCookies.length, 1, "only proxy's own __unblocker_origin set");
    t.match(originCookies[0], /Path=\/(?:;|$)/, "Path=/ preserved");
    t.match(originCookies[0], /HttpOnly/i, "HttpOnly set");
    t.notMatch(originCookies[0], /evil\.test/, "upstream spoof discarded");

    var siteCookie = setCookies.find(function (c) {
      return /^site_cookie=ok/.test(c);
    });
    t.ok(siteCookie, "normal upstream cookie preserved");
    t.match(
      siteCookie,
      new RegExp(
        "Path=/proxy/http://127\\.0\\.0\\.1:" + upPort + "/relative/path"
      ),
      "relative cookie Path gets leading slash"
    );

    // Direct unit check when all upstream cookies are internal -> header removed.
    var mw = cookies({ prefix: "/proxy/", processContentTypes: [] });
    var data = {
      url: "https://example.com/",
      contentType: "text/plain",
      headers: { "set-cookie": ["__ibossbad_session=evil; Path=/"] },
      clientRequest: { headers: {}, socket: {} },
    };
    mw.handleResponse(data);
    t.equal(data.headers["set-cookie"], undefined);
  }
);

tap.test(
  "WebSocket 101 strips HSTS/HPKP and internal Set-Cookie, scopes normal Set-Cookie, and returns 502 on connect failure",
  async function (t) {
    var wsUpstream = http.createServer();
    var wsSockets = [];
    wsUpstream.on("upgrade", function (req, socket) {
      wsSockets.push(socket);
      var accept = crypto
        .createHash("sha1")
        .update(
          req.headers["sec-websocket-key"] +
            "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        )
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          "Sec-WebSocket-Accept: " +
          accept +
          "\r\n" +
          "Strict-Transport-Security: max-age=31536000; includeSubDomains\r\n" +
          'Public-Key-Pins: pin-sha256="abc"; max-age=1000\r\n' +
          "Set-Cookie: __ibossbad_admin=pwned; Path=/\r\n" +
          "Set-Cookie: ws_session=abc123; Path=/chat; Domain=evil.test\r\n\r\n"
      );
      socket.on("error", function () {});
    });
    var upPort = await listen(wsUpstream);

    // Allocate and immediately close a port to get a deterministic ECONNREFUSED.
    var deadServer = http.createServer();
    var deadPort = await listen(deadServer);
    await close(deadServer);

    var inst = createApp({
      authRequired: false,
      adminPassword: ADMIN_SECRET,
      sessionSecret: "ws-hdr-secret-0123456789abcdef",
      allowPrivateProxyTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    inst.attachUpgrade(server);
    var port = await listen(server);
    t.teardown(async function () {
      wsSockets.forEach(function (s) {
        try {
          s.destroy();
        } catch (_e) {
          // ignore
        }
      });
      await shutdownApp(inst);
      await close(server);
      await close(wsUpstream);
    });

    var up = await rawUpgrade(
      port,
      "/proxy/http://127.0.0.1:" + upPort + "/ws",
      { Host: "127.0.0.1:" + port }
    );
    t.equal(up.upgraded, true);
    t.equal(up.headers["strict-transport-security"], undefined);
    t.equal(up.headers["public-key-pins"], undefined);
    var wsCookies = up.headers["set-cookie"] || [];
    t.equal(wsCookies.length, 1, "internal __ibossbad_admin stripped on 101");
    t.match(
      wsCookies[0],
      new RegExp(
        "ws_session=abc123; Path=/proxy/http://127\\.0\\.0\\.1:" +
          upPort +
          "/chat"
      )
    );
    t.notMatch(wsCookies[0], /Domain=/i);

    var dead = await rawUpgrade(
      port,
      "/proxy/http://127.0.0.1:" + deadPort + "/ws",
      { Host: "127.0.0.1:" + port }
    );
    t.equal(dead.upgraded, false);
    t.equal(dead.status, 502, "pre-upgrade upstream error returns HTTP 502");
  }
);

tap.test(
  "admin-manager fixes: trailing-dot FQDN, IPv4-mapped IPv6 CIDR, serialized rotateAdminPassword, session pruning, uid rules, poll null proto, blocked badge",
  function (t) {
    var pendingRpc = null;
    var mgr = createAdminManager({
      adminPassword: ADMIN_SECRET,
      trustedProxies: "::ffff:10.0.0.0/104",
      supabaseUrl: "https://proj.supabase.co",
      supabaseAnonKey: "anon-key",
      jsonRequest: function (url, opts, cb) {
        if (/rotate_admin_secret$/.test(url)) {
          pendingRpc = { opts: opts, cb: cb };
        } else {
          cb(null, { status: 200, data: { ok: true } });
        }
      },
    });
    t.teardown(function () {
      mgr.stopLogFlushTimer();
    });

    // Trailing-dot FQDN cannot bypass blacklist or whitelist.
    mgr.state.domainBlacklist = ["blocked.example", "dotted.example."];
    t.equal(
      mgr.extractDomain("https://blocked.example./path"),
      "blocked.example"
    );
    t.equal(
      mgr.checkDomainAllowed("https://blocked.example./", "1.2.3.4", null)
        .allowed,
      false
    );
    t.equal(
      mgr.checkDomainAllowed("https://sub.dotted.example../", "1.2.3.4", null)
        .allowed,
      false
    );

    // Per-target rule keyed by uid works for domain blocks and rate limits.
    mgr.state.perTargetRules["user-uid-99"] = {
      blockedDomains: ["games.example"],
      rateLimit: 1,
    };
    var uidSess = { uid: "user-uid-99", email: "a@b.test" };
    t.equal(
      mgr.checkDomainAllowed("https://games.example/", "5.5.5.5", uidSess)
        .allowed,
      false
    );
    t.equal(mgr.checkRateLimit("5.5.5.5", uidSess).allowed, true);
    t.equal(mgr.checkRateLimit("5.5.5.5", uidSess).allowed, false);

    // IPv4-mapped IPv6 CIDR matches both bare IPv4 and ::ffff: IPv6.
    mgr.banIp("::ffff:192.0.2.0/120", "mapped-cidr", 0);
    t.ok(mgr.findActiveBan("192.0.2.5"), "matches bare IPv4");
    t.ok(mgr.findActiveBan("::ffff:192.0.2.5"), "matches ::ffff:-prefixed IP");
    t.notOk(mgr.findActiveBan("192.0.3.5"), "does not over-match adjacent /24");
    // Unrelated IPv6 ::/0 must not match native IPv4.
    t.equal(mgr.ipMatchesRule("198.51.100.1", "::/0"), false);
    // TRUSTED_PROXIES also handles ::ffff: CIDR.
    t.equal(
      mgr.isTrustedPeer({ socket: { remoteAddress: "10.0.0.42" } }),
      true
    );
    t.equal(
      mgr.isTrustedPeer({ socket: { remoteAddress: "::ffff:10.0.0.42" } }),
      true
    );

    // rotateAdminPassword keeps old secret active until RPC commits & blocks concurrent calls.
    var firstDone = null;
    mgr.rotateAdminPassword(
      ADMIN_SECRET,
      "brand-new-secret-9876",
      function (err) {
        firstDone = err || "ok";
      }
    );
    t.ok(pendingRpc, "RPC started");
    t.equal(
      mgr.verifyAdminPassword(ADMIN_SECRET),
      true,
      "old password remains active while RPC is in flight"
    );
    t.equal(
      mgr.verifyAdminPassword("brand-new-secret-9876"),
      false,
      "unconfirmed new password rejected while RPC is in flight"
    );
    var secondErr = null;
    mgr.rotateAdminPassword(
      ADMIN_SECRET,
      "another-new-secret-5555",
      function (err) {
        secondErr = err;
      }
    );
    t.match(String(secondErr && secondErr.message), /already in progress/i);

    pendingRpc.cb(null, { status: 200, data: { ok: true } });
    t.equal(firstDone, "ok");
    t.equal(mgr.verifyAdminPassword("brand-new-secret-9876"), true);

    // activeSessions reported & pruned by pruneAuthState.
    t.equal(typeof mgr.debugStateSizes().activeSessions, "number");

    // Poll voting rejects __proto__ voter key and uses null-prototype counts.
    mgr.state.activePoll = {
      id: "p1",
      question: "Pick?",
      options: [{ id: "a", label: "A" }],
      closed: false,
    };
    t.equal(mgr.votePoll("a", "__proto__").ok, false);
    t.equal(mgr.votePoll("a", "voter1").ok, true);
    t.equal(mgr.getPublicPoll("toString").myVote, null);

    // renderBlockedHtml uses matching status badge and escapes > / " / '.
    var html503 = mgr.renderBlockedHtml("Lock>\"'", "Down", "1.2.3.4", 503);
    t.match(html503, /503 · SERVICE UNAVAILABLE/);
    t.match(html503, /Lock&gt;&quot;&#39;/);
    t.match(
      mgr.renderBlockedHtml("Slow", "Wait", "1.2.3.4", 429),
      /429 · RATE LIMITED/
    );
    t.end();
  }
);

tap.test(
  "HTTP proxy gate, LootLabs lockdown/enabled, /api/admin/roles validation, and /api/safe-download 3xx/filename handling",
  async function (t) {
    var upstream = http.createServer(function (req, res) {
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "http://127.0.0.1/other" });
        res.end("redirecting");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("file-bytes");
    });
    var upPort = await listen(upstream);

    var inst = createApp({
      authRequired: true,
      passcode: "pass999",
      adminPassword: ADMIN_SECRET,
      sessionSecret: "gate-test-secret-0123456789abcdef",
      allowPrivateProxyTargets: true,
      allowPrivateDownloadTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    var port = await listen(server);
    t.teardown(async function () {
      await shutdownApp(inst);
      await close(server);
      await close(upstream);
    });

    var host = "127.0.0.1:" + port;
    var origin = "http://" + host;

    // Unlock a normal session.
    var unlock = await httpReq(port, {
      path: "/api/auth/passcode",
      method: "POST",
      headers: {
        Host: host,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ passcode: "pass999" }),
    });
    t.equal(unlock.status, 200);
    var userCookie = extractCookies(unlock.headers["set-cookie"]);

    // Double-prefix, merged-slash, bare-hostname & trailing-dot forms cannot bypass domainBlacklist.
    inst.adminManager.state.domainBlacklist = ["blocked.example"];
    var doublePref = await httpReq(port, {
      path: "/proxy/http:///proxy/https://blocked.example/x",
      headers: { Host: host, Cookie: userCookie },
    });
    t.equal(doublePref.status, 403, "double-prefix blocked by policy");
    var mergedSlash = await httpReq(port, {
      path: "/proxy/https:/blocked.example/x",
      headers: { Host: host, Cookie: userCookie },
    });
    t.equal(mergedSlash.status, 403, "merged-slash blocked by policy");
    var bareHost = await httpReq(port, {
      path: "/proxy/blocked.example/x",
      headers: { Host: host, Cookie: userCookie },
    });
    t.equal(bareHost.status, 403, "bare hostname blocked by policy");
    var trailingDot = await httpReq(port, {
      path: "/proxy/https://blocked.example./x",
      headers: { Host: host, Cookie: userCookie },
    });
    t.equal(trailingDot.status, 403, "trailing-dot FQDN blocked by policy");

    // Unauthenticated __unblocker_origin recovery request is gated (401).
    var unauthRecovery = await httpReq(port, {
      path: "/some-asset.js",
      headers: {
        Host: host,
        Cookie:
          "__unblocker_origin=" + encodeURIComponent("https://example.com"),
      },
    });
    t.equal(unauthRecovery.status, 401);

    // LootLabs honors lockdown and enabled flag.
    inst.adminManager.state.lootlabs = {
      enabled: true,
      linkUrl: "https://lootlabs.example/go?cb={callback}",
      durationHours: 12,
    };
    var startOk = await httpReq(port, {
      path: "/api/keys/lootlabs-start",
      method: "POST",
      headers: { Host: host, Origin: origin },
    });
    t.equal(startOk.status, 200);
    var claimUrl = new URL(startOk.json.callbackUrl);

    inst.adminManager.state.lockdownEnabled = true;
    var startLockdown = await httpReq(port, {
      path: "/api/keys/lootlabs-start",
      method: "POST",
      headers: { Host: host, Origin: origin },
    });
    t.equal(
      startLockdown.status,
      503,
      "lootlabs-start blocked during lockdown"
    );
    var claimLockdown = await httpReq(port, {
      path: claimUrl.pathname + claimUrl.search,
      headers: { Host: host },
    });
    t.equal(claimLockdown.status, 302);
    t.equal(claimLockdown.headers.location, "/?key_error=lockdown");

    inst.adminManager.state.lockdownEnabled = false;
    inst.adminManager.state.lootlabs.enabled = false;
    var claimDisabled = await httpReq(port, {
      path: claimUrl.pathname + claimUrl.search,
      headers: { Host: host },
    });
    t.equal(claimDisabled.status, 302);
    t.equal(claimDisabled.headers.location, "/?key_error=disabled");

    // Admin login & invalid role rejection + custom game URL validation.
    var admLogin = await httpReq(port, {
      path: "/api/admin/login",
      method: "POST",
      headers: {
        Host: host,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ password: ADMIN_SECRET }),
    });
    var admCookie = extractCookies(admLogin.headers["set-cookie"]);

    // Cookie-only admin bypasses domainBlacklist on HTTP proxy route too.
    inst.adminManager.state.domainBlacklist = ["127.0.0.1"];
    var admProxy = await httpReq(port, {
      path: "/proxy/http://127.0.0.1:" + upPort + "/ok",
      headers: { Host: host, Cookie: admCookie },
    });
    t.equal(admProxy.status, 200, "cookie-only admin bypasses domainBlacklist");
    inst.adminManager.state.domainBlacklist = [];
    var badRole = await httpReq(port, {
      path: "/api/admin/roles",
      method: "PUT",
      headers: {
        Host: host,
        Origin: origin,
        Cookie: admCookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ identifier: "user@test", role: "SUPERUSER" }),
    });
    t.equal(badRole.status, 400, "invalid role returns 400");

    var badGame = await httpReq(port, {
      path: "/api/admin/games",
      method: "POST",
      headers: {
        Host: host,
        Origin: origin,
        Cookie: admCookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Bad", url: "https://has spaces.test" }),
    });
    t.equal(badGame.status, 400, "malformed custom game URL rejected");

    // /api/safe-download rejects 3xx redirects and sanitizes ".." filename.
    var dlRedir = await httpReq(port, {
      path:
        "/api/safe-download?url=" +
        encodeURIComponent("http://127.0.0.1:" + upPort + "/redirect"),
      headers: { Host: host, Cookie: userCookie },
    });
    t.equal(dlRedir.status, 502, "3xx redirect rejected instead of 200 OK");
    t.match(dlRedir.json.error, /redirected/i);

    var dlDots = await httpReq(port, {
      path:
        "/api/safe-download?url=" +
        encodeURIComponent("http://127.0.0.1:" + upPort + "/ok") +
        "&filename=..",
      headers: { Host: host, Cookie: userCookie },
    });
    t.equal(dlDots.status, 200);
    t.equal(
      dlDots.headers["content-disposition"],
      'attachment; filename="study-document.bin"'
    );
  }
);

tap.test(
  "rewriter & middleware fixes: unblocker trusted X-Forwarded-Proto, location-rewriter Turkish İ & </script >, client-scripts <header>, url-prefixer tail cap",
  async function (t) {
    // 1. unblocker.thisSite honors trusted X-Forwarded-Proto over req.protocol = "http"
    var u = new Unblocker({
      prefix: "/proxy/",
      isTrustedPeer: function () {
        return true;
      },
    });
    var fakeReq = {
      url: "/proxy/example.com",
      method: "GET",
      protocol: "http",
      headers: {
        host: "proxy.example",
        "x-forwarded-proto": "https, http",
      },
      socket: { encrypted: false, remoteAddress: "127.0.0.1" },
    };
    var redirLocation = null;
    var fakeRes = {
      writeHead: function (_status, headers) {
        redirLocation = headers.Location;
      },
      end: function () {},
    };
    u(fakeReq, fakeRes, function () {});
    t.equal(
      redirLocation,
      "https://proxy.example/proxy/https://example.com/",
      "trusted X-Forwarded-Proto overrides Express default req.protocol"
    );

    // 2. location-rewriter handles Turkish İ (U+0130) expansion & </script > whitespace
    var lr = locationRewriter({ rewriteLocation: true });
    var src = new PassThrough();
    var lrData = { contentType: "text/html", stream: src };
    lr(lrData);
    var htmlIn =
      "<script>var s = '" +
      "\u0130".repeat(12) +
      "';</script ><script>var x = window.location.href;</script\n>";
    var htmlOut = await collectStream(lrData.stream, [
      htmlIn.slice(0, 34),
      htmlIn.slice(34),
    ]);
    t.match(
      htmlOut,
      /__ibossLoc\$/,
      "second inline script after Turkish İ & </script > is rewritten"
    );

    // 3. client-scripts does not inject into <header>
    var cs = clientScripts({ prefix: "/proxy/" });
    var csSrc = new PassThrough();
    var csData = {
      url: "https://example.com/",
      contentType: "text/html",
      stream: csSrc,
    };
    cs.injector(csData);
    var csOut = await collectStream(csData.stream, [
      "<header>Title</header><body>Hello</body>",
    ]);
    t.ok(
      csOut.indexOf("<header>Title</header>") === 0,
      "does not inject inside <header>"
    );
    t.ok(
      csOut.indexOf("unblockerInit(") < csOut.indexOf("<body>"),
      "injects before <body>"
    );

    // 4. url-prefixer streams large whitespace-free minified content with bounded tail
    var up = urlPrefixer({
      prefix: "/proxy/",
      processContentTypes: ["text/css"],
    });
    var upSrc = new PassThrough();
    var upData = {
      url: "https://example.com/",
      contentType: "text/css",
      stream: upSrc,
    };
    up(upData);
    var emittedChunks = 0;
    var upOut = "";
    await new Promise(function (resolve, reject) {
      upData.stream.on("data", function (c) {
        if (c.length) emittedChunks++;
        upOut += c;
      });
      upData.stream.on("error", reject);
      upData.stream.on("end", resolve);
      upSrc.write("a " + "x".repeat(4000));
      upSrc.write("y".repeat(4000) + 'url("/img.png")');
      upSrc.end();
    });
    t.ok(
      emittedChunks >= 2,
      "flushes incrementally instead of buffering whole line"
    );
    t.match(upOut, /url\("\/proxy\/https:\/\/example\.com\/img\.png"\)/);
  }
);

tap.test(
  "client hardening static checks: zero new Function in public/app.js, rel=noopener, contentOrigin bridge, safe math parser",
  function (t) {
    var appJs = fs.readFileSync(
      path.join(__dirname, "..", "public", "app.js"),
      "utf8"
    );
    t.notMatch(
      appJs,
      /\bnew\s+Function\s*\(/,
      "public/app.js has no new Function"
    );
    t.match(
      appJs,
      /state\.contentOrigin\s*&&\s*ev\.origin\s*===\s*state\.contentOrigin/,
      "iframe message bridge accepts state.contentOrigin for tab events"
    );
    t.match(
      appJs,
      /\^https\?:\\\/\\\//,
      "ibossbad:navigation validates http(s):// URL scheme"
    );

    var adminPanelJs = fs.readFileSync(
      path.join(__dirname, "..", "public", "admin-panel.js"),
      "utf8"
    );
    t.notMatch(
      adminPanelJs,
      /target="_blank"(?![^>]*noopener)/,
      "all target=_blank links in admin-panel.js set rel=noopener"
    );

    var swJs = fs.readFileSync(
      path.join(__dirname, "..", "public", "sw.js"),
      "utf8"
    );
    t.match(
      swJs,
      /\.hostname\.toLowerCase\(\)\.replace\(\/\\\.\+\$\/, ""\)/,
      "service worker strips trailing dots in isBlockedTarget"
    );

    var schemaSql = fs.readFileSync(
      path.join(__dirname, "..", "supabase", "schema.sql"),
      "utf8"
    );
    t.match(
      schemaSql,
      /update public\.ibossbad_admin_state\s+set state = coalesce\(p_state, '\{\}'::jsonb\), updated_at = now\(\)\s+where id = 1 and secret_hash = v_hash;/i,
      "ibossbad_admin_save updates atomically with secret_hash check"
    );

    var pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")
    );
    t.match(
      pkg.repository,
      /^https:\/\//,
      "package.json uses https repository URL"
    );
    t.equal(pkg.dependencies.lodash, "^4.18.1");

    // Extract and exercise parseSafeMathAst / compileGraphExpression / evaluateSafeMath.
    var startIdx = appJs.indexOf("var GRAPH_MATH_NAMES = [");
    var endIdx = appJs.indexOf("function resolveInputToUrl(");
    t.ok(startIdx !== -1 && endIdx > startIdx);
    var mathBundle = appJs.slice(startIdx, endIdx);
    var vm = require("vm");
    var sandbox = { Math: Math, Number: Number, String: String };
    vm.runInNewContext(
      mathBundle +
        "\nthis.compile = compileGraphExpression; this.evalMath = evaluateSafeMath;",
      sandbox
    );

    var sinFn = sandbox.compile("Math.sin(x) * 2 + 1");
    t.equal(typeof sinFn, "function");
    t.ok(Math.abs(sinFn(0) - 1) < 1e-9);
    t.ok(Math.abs(sinFn(Math.PI / 2) - 3) < 1e-9);

    var powFn = sandbox.compile("-x^2 + max(x, 0)");
    t.equal(powFn(3), -6);
    t.equal(sandbox.compile("constructor.constructor('return 1')()"), null);
    t.equal(sandbox.compile("alert(1)"), null);
    t.equal(sandbox.compile("(".repeat(40) + "1" + ")".repeat(40)), null);

    t.equal(sandbox.evalMath("2 + 3 * 4"), 14);
    t.equal(sandbox.evalMath("1,000 + 250"), 1250);
    t.equal(sandbox.evalMath("2^-3"), 0.125);
    t.equal(sandbox.evalMath("9^9^9"), null, "chained exponentiation blocked");
    t.equal(sandbox.evalMath("42"), null, "plain literal returns null");
    t.end();
  }
);

tap.test(
  "MGG mirror failover resets sticky tier back to primary when primary recovers",
  async function (t) {
    var primaryUp = false;
    var fallbackUp = true;
    var primaryHits = 0;
    var fallbackHits = 0;

    var primary = http.createServer(function (req, res) {
      primaryHits++;
      if (!primaryUp) {
        res.writeHead(503);
        return res.end("down");
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("from-primary");
    });
    var fallback = http.createServer(function (req, res) {
      fallbackHits++;
      if (!fallbackUp) {
        res.writeHead(503);
        return res.end("down");
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("from-fallback");
    });
    var pPort = await listen(primary);
    var fPort = await listen(fallback);

    var inst = createApp({
      authRequired: false,
      adminPassword: ADMIN_SECRET,
      sessionSecret: "mgg-sticky-secret-0123456789abcdef",
      mggUpstreamBaseUrl: "http://127.0.0.1:" + pPort + "/games",
      mggFallbackBaseUrl: "http://127.0.0.1:" + fPort + "/games",
      allowPrivateProxyTargets: true,
      allowPrivateMggTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(inst.app);
    var port = await listen(server);
    t.teardown(async function () {
      await shutdownApp(inst);
      await close(server);
      await close(primary);
      await close(fallback);
    });

    // 1. Primary down -> fails over to fallback (tier 1 becomes sticky).
    var r1 = await httpReq(port, { path: "/mgg-games/demo/a.txt" });
    t.equal(r1.status, 200);
    t.equal(r1.body, "from-fallback");

    // 2. Fallback goes down, primary recovers -> returns primary AND resets stickiness.
    primaryUp = true;
    fallbackUp = false;
    var r2 = await httpReq(port, { path: "/mgg-games/demo/b.txt" });
    t.equal(r2.status, 200);
    t.equal(r2.body, "from-primary");

    // 3. Subsequent request must hit primary directly without probing broken fallback first.
    var fbBefore = fallbackHits;
    var pBefore = primaryHits;
    var r3 = await httpReq(port, { path: "/mgg-games/demo/c.txt" });
    t.equal(r3.status, 200);
    t.equal(r3.body, "from-primary");
    t.equal(primaryHits, pBefore + 1, "primary hit directly");
    t.equal(fallbackHits, fbBefore, "broken fallback not tried first");
  }
);
