"use strict";

// Origin isolation for the Stream engine (PROXY_CONTENT_ORIGIN):
//  - the app origin hands /proxy/ navigations to the content origin with a
//    short-lived signed ticket
//  - the content origin serves proxy content but never the shell/API/admin
//  - admin credentials grant nothing on the content origin
//  - tickets are verified, sessions revoked, and `next` is constrained
//  - Wisp stays on the app origin; Stream tunnels move to content origin

var http = require("http");
var tap = require("tap");
var createApp = require("../lib/app.js");

// Non-default port so WHATWG URL origin normalization keeps it explicit.
var CONTENT_HOST = "content.iboss.test:8443";
var CONTENT_ORIGIN = "https://" + CONTENT_HOST;

function startApp(options) {
  var instance = createApp(
    Object.assign(
      {
        autoLoadSupabase: false,
        skipInternetProbe: true,
        passcode: "spec-pass",
        adminPassword: "spec-admin-password",
        sessionSecret: "spec-session-secret",
        contentOrigin: CONTENT_ORIGIN,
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
        // Node lets us override Host to simulate the two origins on one port.
        setHost: false,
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

tap.test("status advertises the content origin", async function (t) {
  var app = await startApp();
  try {
    var res = await request(app.port, "GET", "/api/status", null, {
      Host: "127.0.0.1:" + app.port,
    });
    t.equal(res.json.contentOrigin, CONTENT_ORIGIN);
  } finally {
    await stopApp(app);
  }
});

tap.test(
  "app-origin /proxy/ navigation redirects to a ticket handoff",
  async function (t) {
    var app = await startApp();
    try {
      var login = await request(
        app.port,
        "POST",
        "/api/auth/passcode",
        { passcode: "spec-pass" },
        { Host: "127.0.0.1:" + app.port }
      );
      var cookie = cookiesFrom(login);
      var res = await request(
        app.port,
        "GET",
        "/proxy/https://example.com/",
        null,
        { Host: "127.0.0.1:" + app.port, Cookie: cookie, Accept: "text/html" }
      );
      t.equal(res.status, 302);
      t.match(
        res.headers.location,
        /^https:\/\/content\.iboss\.test:8443\/__iboss_content\?ticket=/
      );
      t.match(res.headers.location, /next=%2Fproxy%2Fhttps/);
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "handoff establishes a content session and enforces ticket/next validation",
  async function (t) {
    var upstream = http.createServer(function (req, res) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<html><head><title>upstream</title></head><body>hi</body></html>"
      );
    });
    await new Promise(function (resolve) {
      upstream.listen(0, "127.0.0.1", resolve);
    });
    var upPort = upstream.address().port;
    var app = await startApp({ allowPrivateProxyTargets: true });
    try {
      var login = await request(
        app.port,
        "POST",
        "/api/auth/passcode",
        { passcode: "spec-pass" },
        { Host: "127.0.0.1:" + app.port }
      );
      var cookie = cookiesFrom(login);

      var ticketRes = await request(
        app.port,
        "POST",
        "/api/content-ticket",
        {},
        { Host: "127.0.0.1:" + app.port, Cookie: cookie }
      );
      t.equal(ticketRes.status, 200);
      var ticket = ticketRes.json.ticket;
      t.ok(ticket);

      var nextPath = "/proxy/http://127.0.0.1:" + upPort + "/";
      var handoff = await request(
        app.port,
        "GET",
        "/__iboss_content?ticket=" +
          encodeURIComponent(ticket) +
          "&next=" +
          encodeURIComponent(nextPath),
        null,
        { Host: CONTENT_HOST }
      );
      t.equal(handoff.status, 302);
      t.equal(handoff.headers.location, nextPath);
      var contentCookie = cookiesFrom(handoff);
      t.match(contentCookie, /__ibossbad_session=/);

      // The content session authenticates proxy requests on the content host.
      var proxied = await request(app.port, "GET", nextPath, null, {
        Host: CONTENT_HOST,
        Cookie: contentCookie,
        Accept: "text/html",
      });
      t.equal(proxied.status, 200, "proxy content is served on content host");
      t.match(proxied.text, /hi/);

      // Bad ticket → 403.
      var bad = await request(
        app.port,
        "GET",
        "/__iboss_content?ticket=garbage&next=" + encodeURIComponent(nextPath),
        null,
        { Host: CONTENT_HOST }
      );
      t.equal(bad.status, 403);

      // Open-redirect via next is constrained to proxy paths.
      var evilNext = await request(
        app.port,
        "GET",
        "/__iboss_content?ticket=" +
          encodeURIComponent(ticket) +
          "&next=" +
          encodeURIComponent("https://evil.example/"),
        null,
        { Host: CONTENT_HOST }
      );
      t.equal(evilNext.status, 302);
      t.equal(evilNext.headers.location, "/proxy/");

      // Unauthenticated ticket endpoint.
      var anon = await request(
        app.port,
        "POST",
        "/api/content-ticket",
        {},
        { Host: "127.0.0.1:" + app.port }
      );
      t.equal(anon.status, 401);
    } finally {
      await stopApp(app);
      upstream.close();
    }
  }
);

tap.test(
  "the content origin never serves the shell, API, or admin surface",
  async function (t) {
    var app = await startApp();
    try {
      var adminLogin = await request(
        app.port,
        "POST",
        "/api/admin/login",
        { password: "spec-admin-password" },
        { Host: "127.0.0.1:" + app.port }
      );
      var adminCookie = cookiesFrom(adminLogin);

      var blockedPaths = [
        "/",
        "/api/status",
        "/api/admin/dashboard",
        "/ui/app.js",
        "/sw.js",
        "/manifest.webmanifest",
      ];
      for (var i = 0; i < blockedPaths.length; i++) {
        var res = await request(app.port, "GET", blockedPaths[i], null, {
          Host: CONTENT_HOST,
          Cookie: adminCookie,
          Accept: "text/html",
        });
        t.equal(
          res.status,
          404,
          blockedPaths[i] + " is not served on the content origin"
        );
      }

      // Even with the admin password header, no admin identity exists there.
      var dash = await request(app.port, "GET", "/api/admin/dashboard", null, {
        Host: CONTENT_HOST,
        "x-admin-password": "spec-admin-password",
      });
      t.equal(dash.status, 404);
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "Wisp upgrades are refused on the content origin; Stream tunnels move there",
  async function (t) {
    var app = await startApp();
    try {
      var login = await request(
        app.port,
        "POST",
        "/api/auth/passcode",
        { passcode: "spec-pass" },
        { Host: "127.0.0.1:" + app.port }
      );
      var cookie = cookiesFrom(login);

      var upgrade = function (hostHeader, path) {
        return new Promise(function (resolve) {
          var req = http.request({
            hostname: "127.0.0.1",
            port: app.port,
            path: path,
            setHost: false,
            headers: {
              Host: hostHeader,
              Cookie: cookie,
              Connection: "Upgrade",
              Upgrade: "websocket",
              "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
              "Sec-WebSocket-Version": "13",
            },
          });
          var settled = false;
          var done = function (v) {
            if (!settled) {
              settled = true;
              resolve(v);
            }
          };
          req.on("upgrade", function (res, socket) {
            socket.destroy();
            done({ upgraded: true });
          });
          req.on("response", function (res) {
            res.resume();
            done({ status: res.statusCode });
          });
          req.on("error", function () {
            done({ status: 0 });
          });
          setTimeout(function () {
            done({ status: -1 });
          }, 3000);
          req.end();
        });
      };

      var wispOnContent = await upgrade(CONTENT_HOST, "/wisp/");
      t.equal(wispOnContent.status, 403, "no Wisp relay on the content host");

      var streamOnApp = await upgrade(
        "127.0.0.1:" + app.port,
        "/proxy/http://example.com/"
      );
      t.equal(
        streamOnApp.status,
        403,
        "Stream tunnels are refused on the app host when isolation is on"
      );
    } finally {
      await stopApp(app);
    }
  }
);

tap.test(
  "invalid PROXY_CONTENT_ORIGIN values are rejected at creation",
  function (t) {
    t.throws(function () {
      createApp({
        autoLoadSupabase: false,
        skipInternetProbe: true,
        contentOrigin: "ftp://nope.example",
      });
    });
    t.throws(function () {
      createApp({
        autoLoadSupabase: false,
        skipInternetProbe: true,
        contentOrigin: "https://user:pass@nope.example",
      });
    });
    t.throws(function () {
      createApp({
        autoLoadSupabase: false,
        skipInternetProbe: true,
        contentOrigin: "not a url",
      });
    });
    t.end();
  }
);
