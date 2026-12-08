"use strict";

// Regression tests for how the per-IP rate limiter spends its budget.
//
// The global limiter (admin panel → `rateLimitPerMin`, default 240/min) used to
// charge *every* request on an IP to one bucket: shell scripts, styles, vendor
// bundles, 207 game covers, the `/api/status` bootstrap, the 4.5 s presence
// heartbeat and the chat poll, plus all proxied traffic. One catalog visit or a
// few tabs behind a single school NAT therefore exhausted the window and the
// server answered 429 for the shell, for `/api/status`, and for the tunnel
// bootstrap — even though those requests are cheap and unavoidable.
//
// The limiter now supports a per-class bucket with a higher ceiling. This spec
// pins that behaviour: shell traffic must be paced separately (and generously),
// proxied/authenticated traffic must keep the strict budget, and the reported
// `Retry-After` must reflect the time actually left in the window.

var http = require("http");
var tap = require("tap");
var createApp = require("../lib/app.js");
var createAdminManager = require("../lib/admin-manager.js");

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

function request(port, method, path) {
  return new Promise(function (resolve, reject) {
    var req = http.request(
      {
        hostname: "127.0.0.1",
        port: port,
        path: path,
        method: method || "GET",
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
          resolve({ status: res.statusCode, headers: res.headers, json: json });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

tap.test("a shell bucket gets its own, higher ceiling", function (t) {
  var mgr = createAdminManager({ allowWeakAdminPassword: true });
  mgr.state.rateLimitPerMin = 3;
  var ip = "203.0.113.10";

  for (var i = 0; i < 3; i++) {
    t.equal(mgr.checkRateLimit(ip, null).allowed, true, "global budget " + i);
  }
  t.equal(
    mgr.checkRateLimit(ip, null).allowed,
    false,
    "the strict bucket blocks past its limit"
  );

  // The strict bucket being full must not starve the shell bucket.
  var allowed = 0;
  for (var j = 0; j < 60; j++) {
    if (
      mgr.checkRateLimit(ip, null, { bucket: "shell", limitMultiplier: 20 })
        .allowed
    ) {
      allowed++;
    }
  }
  t.equal(allowed, 60, "60 shell requests fit in a 3/min × 20 shell budget");
  t.end();
});

tap.test("a bucket multiplier cannot relax the strict budget", function (t) {
  var mgr = createAdminManager({ allowWeakAdminPassword: true });
  mgr.state.rateLimitPerMin = 2;
  var ip = "203.0.113.11";
  t.equal(
    mgr.checkRateLimit(ip, null, { bucket: "x", limitMultiplier: 0 }).allowed,
    true
  );
  t.equal(
    mgr.checkRateLimit(ip, null, { bucket: "x", limitMultiplier: 0 }).allowed,
    true
  );
  t.equal(
    mgr.checkRateLimit(ip, null, { bucket: "x", limitMultiplier: 0 }).allowed,
    false,
    "a zero or negative multiplier is clamped to 1, not treated as unlimited"
  );
  t.end();
});

tap.test(
  "Retry-After reports the remaining window, not a fixed 30s",
  function (t) {
    var mgr = createAdminManager({ allowWeakAdminPassword: true });
    mgr.state.rateLimitPerMin = 1;
    var ip = "203.0.113.12";
    t.equal(mgr.checkRateLimit(ip, null).allowed, true);
    var blocked = mgr.checkRateLimit(ip, null);
    t.equal(blocked.allowed, false);
    t.ok(
      blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= 60,
      "retryAfterSec stays inside the 60s window: " + blocked.retryAfterSec
    );
    t.end();
  }
);

tap.test(
  "shell assets and status polling cannot lock the session out",
  async function (t) {
    // Two requests per minute for proxied/authenticated traffic, which makes
    // any accidental sharing of the shell traffic trivially visible.
    var handle = await startApp({ passcode: "gate-pass-123" });
    handle.instance.adminManager.state.rateLimitPerMin = 2;
    t.teardown(function () {
      return stopApp(handle);
    });

    var assetStatuses = [];
    for (var i = 0; i < 30; i++) {
      var asset = await request(handle.port, "GET", "/ui/styles.css");
      assetStatuses.push(asset.status);
    }
    t.ok(
      assetStatuses.every(function (s) {
        return s === 200;
      }),
      "30 shell asset requests are all served (last: " +
        assetStatuses[assetStatuses.length - 1] +
        ")"
    );

    var status = await request(handle.port, "GET", "/api/status");
    t.equal(
      status.status,
      200,
      "/api/status still answers after a burst of shell assets"
    );
    t.equal(
      status.json && status.json.ok !== false,
      true,
      "status body is JSON"
    );

    var health = await request(handle.port, "GET", "/api/health");
    t.equal(health.status, 200, "/api/health keeps its full exemption");

    // Strict bucket: an authenticated endpoint, still limited to 2/min.
    var first = await request(handle.port, "GET", "/api/user-data");
    var second = await request(handle.port, "GET", "/api/user-data");
    var third = await request(handle.port, "GET", "/api/user-data");
    t.equal(first.status, 401, "first strict request is judged normally");
    t.equal(second.status, 401, "second strict request is judged normally");
    t.equal(third.status, 429, "third strict request is rate limited");
    t.ok(
      Number(third.headers["retry-after"]) >= 1 &&
        Number(third.headers["retry-after"]) <= 60,
      "Retry-After header carries the real remaining window"
    );
    t.equal(
      third.json && typeof third.json.retryAfterSec,
      "number",
      "JSON body exposes retryAfterSec for clients that do not read headers"
    );
    t.end();
  }
);
