"use strict";

// Guards the API surface that operations depend on:
//   * `GET /api/health` is the Docker/Compose healthcheck target; it must stay
//     unauthenticated and reachable even for a banned or rate-limited client.
//   * Unknown `/api/*` paths must answer JSON, not the proxy's HTML 404 page.
//   * `PROXY_PASSCODE=""` / DISABLE_PASSCODE is documented as "disable the
//     gate". It used to leave the shell gated with no passcode tab, so every
//     /proxy/ request answered 401 and the app was unusable.
//
// The last block is the regression test for that gate bug.

var http = require("http");
var tap = require("tap");
var createApp = require("../lib/app.js");

function startApp(options) {
  var instance = createApp(
    Object.assign({ autoLoadSupabase: false, skipInternetProbe: true }, options)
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

function request(port, method, path, headers) {
  return new Promise(function (resolve, reject) {
    var req = http.request(
      {
        hostname: "127.0.0.1",
        port: port,
        path: path,
        method: method || "GET",
        headers: headers || {},
      },
      function (res) {
        var chunks = [];
        res.on("data", function (chunk) {
          chunks.push(chunk);
        });
        res.on("end", function () {
          var text = Buffer.concat(chunks).toString("utf8");
          var json = null;
          try {
            json = JSON.parse(text);
          } catch (_err) {
            json = null;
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
    req.end();
  });
}

tap.test("GET /api/health answers JSON without a session", async function (t) {
  var handle = await startApp({ passcode: "gate-pass-123" });
  t.teardown(function () {
    return stopApp(handle);
  });

  var res = await request(handle.port, "GET", "/api/health");
  t.equal(res.status, 200, "health is reachable while the passcode gate is on");
  t.match(
    res.headers["content-type"],
    /application\/json/,
    "health is served as JSON"
  );
  t.equal(res.json && res.json.ok, true, "health reports ok");
  t.equal(
    typeof (res.json && res.json.uptime),
    "number",
    "health reports process uptime"
  );
  t.notOk(
    res.json && "dnsCache" in res.json,
    "health does not leak internal cache counters"
  );
  t.end();
});

tap.test(
  "/api/health stays reachable for a banned client, other routes do not",
  async function (t) {
    var handle = await startApp({ passcode: "gate-pass-123" });
    t.teardown(function () {
      return stopApp(handle);
    });

    // Ban loopback, the address the test client uses.
    handle.instance.adminManager.banIp("127.0.0.1", "test ban", 60, false);

    var health = await request(handle.port, "GET", "/api/health");
    t.equal(
      health.status,
      200,
      "the healthcheck still answers for a banned IP"
    );

    var status = await request(handle.port, "GET", "/api/status");
    t.equal(status.status, 403, "banned clients are refused on other routes");
    t.equal(status.json && status.json.banned, true, "the refusal is JSON");
    t.end();
  }
);

tap.test("unknown /api routes answer JSON 404", async function (t) {
  var handle = await startApp({ passcode: "gate-pass-123" });
  t.teardown(function () {
    return stopApp(handle);
  });

  var res = await request(handle.port, "GET", "/api/definitely-not-a-route");
  t.equal(res.status, 404, "unmatched API paths are 404");
  t.match(res.headers["content-type"], /application\/json/, "and JSON");
  t.equal(res.json && res.json.ok, false, "with an ok:false body");
  t.match(res.json && res.json.error, /unknown api endpoint/i, "and a hint");

  // A prefix that merely starts with /api/health is not the healthcheck.
  var prefixed = await request(handle.port, "GET", "/api/healthz");
  t.equal(prefixed.status, 404, "/api/healthz is not the health endpoint");

  // The HTML catch-all still serves non-API paths.
  var page = await request(handle.port, "GET", "/nope-not-here", {
    accept: "text/html",
  });
  t.equal(page.status, 404, "non-API 404s are unchanged");
  t.match(page.headers["content-type"], /text\/html/, "and stay HTML");
  t.end();
});

tap.test(
  "an empty passcode opens the gate instead of locking the app",
  async function (t) {
    var handle = await startApp({ passcode: "" });
    t.teardown(function () {
      return stopApp(handle);
    });

    var status = await request(handle.port, "GET", "/api/status");
    t.equal(status.status, 200, "status answers");
    t.equal(
      status.json && status.json.passcodeEnabled,
      false,
      "status reports that no passcode is configured"
    );
    t.equal(
      status.json && status.json.authenticated,
      true,
      "the shell is told it is already unlocked"
    );

    // Gate-protected API routes must not demand a session that cannot exist.
    var chat = await request(handle.port, "GET", "/api/chat");
    t.equal(chat.status, 200, "chat is reachable on an open instance");

    var checkUrl = await request(
      handle.port,
      "GET",
      "/api/check-url?url=" + encodeURIComponent("https://example.com/")
    );
    t.equal(checkUrl.status, 200, "URL policy preflight is reachable");

    var proxy = await request(handle.port, "GET", "/proxy/", {
      accept: "text/html",
    });
    t.ok(
      proxy.status !== 401,
      "proxy routes are not locked behind an impossible session (got " +
        proxy.status +
        ")"
    );
    t.end();
  }
);

tap.test(
  "a configured passcode still locks the gate behind /api/auth/passcode",
  async function (t) {
    var handle = await startApp({ passcode: "gate-pass-123" });
    t.teardown(function () {
      return stopApp(handle);
    });

    var status = await request(handle.port, "GET", "/api/status");
    t.equal(
      status.json && status.json.authenticated,
      false,
      "a fresh visitor is gated"
    );
    t.equal(
      status.json && status.json.passcodeEnabled,
      true,
      "and the passcode tab is offered"
    );

    var chat = await request(handle.port, "GET", "/api/chat");
    t.equal(chat.status, 401, "gate-protected API routes require a session");

    var proxy = await request(handle.port, "GET", "/proxy/", {
      accept: "text/html",
    });
    t.equal(proxy.status, 302, "HTML proxy navigations redirect to the gate");
    t.match(
      proxy.headers.location || "",
      /locked=1/,
      "the redirect explains the lock"
    );

    // The passcode itself still works, which proves the lock is the real gate
    // and not just a blanket refusal.
    var login = await new Promise(function (resolve, reject) {
      var payload = JSON.stringify({ passcode: "gate-pass-123" });
      var req = http.request(
        {
          hostname: "127.0.0.1",
          port: handle.port,
          path: "/api/auth/passcode",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
          },
        },
        function (res) {
          res.resume();
          res.on("end", function () {
            resolve(res);
          });
        }
      );
      req.on("error", reject);
      req.end(payload);
    });
    t.equal(login.statusCode, 200, "the configured passcode unlocks the site");
    t.match(
      String(login.headers["set-cookie"]),
      /__ibossbad_session=/,
      "and mints a session cookie"
    );
    t.end();
  }
);
