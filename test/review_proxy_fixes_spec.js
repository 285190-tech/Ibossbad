"use strict";

// Regression tests for the review-fix batch (proxy/transport surface):
//  - /proxy/ WebSocket upgrades enforce the admin domain blacklist
//  - the self-hosted Wisp relay enforces the admin domain blacklist per CONNECT
//  - bans, kicks, and lockdown destroy live tunnel sockets
//  - WebSocket upgrades are rate limited
//  - safe-download reports size-limit failures instead of truncating
//  - X-Forwarded-Host from untrusted peers cannot poison proxy redirects

var http = require("http");
var tap = require("tap");
var WebSocket = require("ws");
var createApp = require("../lib/app.js");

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
  return new Promise(function (resolve) {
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
            // non-JSON
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: text,
            json: json,
          });
        });
        res.on("error", function () {
          resolve({ status: 0, headers: res.headers, text: "", json: null });
        });
      }
    );
    req.on("error", function () {
      resolve({ status: 0, headers: {}, text: "", json: null });
    });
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

function startWsUpstream() {
  var wss = new WebSocket.Server({ port: 0, host: "127.0.0.1" });
  return new Promise(function (resolve) {
    wss.on("listening", function () {
      resolve({ wss: wss, port: wss.address().port });
    });
  });
}

function openWs(url, cookie) {
  return new Promise(function (resolve) {
    var ws = new WebSocket(url, {
      headers: cookie ? { Cookie: cookie } : {},
      handshakeTimeout: 4000,
    });
    var settled = false;
    ws.on("open", function () {
      if (!settled) {
        settled = true;
        resolve({ ok: true, ws: ws });
      }
    });
    ws.on("unexpected-response", function (_req, res) {
      if (!settled) {
        settled = true;
        resolve({ ok: false, status: res.statusCode });
      }
    });
    ws.on("error", function () {
      if (!settled) {
        settled = true;
        resolve({ ok: false, status: 0 });
      }
    });
  });
}

tap.test(
  "/proxy/ WebSocket upgrades enforce the domain blacklist",
  async function (t) {
    var upstream = await startWsUpstream();
    var app = await startApp({ allowPrivateProxyTargets: true });
    try {
      var cookie = await loginUser(app.port);
      var wsUrl =
        "ws://127.0.0.1:" +
        app.port +
        "/proxy/http://127.0.0.1:" +
        upstream.port +
        "/";

      var allowed = await openWs(wsUrl, cookie);
      t.ok(allowed.ok, "upgrade succeeds without a blacklist");
      if (allowed.ws) allowed.ws.close();

      var admin = await loginAdmin(app.port);
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        { domainBlacklist: ["127.0.0.1"] },
        { Cookie: admin }
      );

      var blocked = await openWs(wsUrl, cookie);
      t.notOk(blocked.ok, "blacklisted target is refused");
      t.equal(blocked.status, 403, "refusal is a 403, not an upstream dial");
    } finally {
      await stopApp(app);
      upstream.wss.close();
    }
  }
);

tap.test(
  "self-hosted Wisp relay enforces the domain blacklist per CONNECT",
  async function (t) {
    var app = await startApp();
    try {
      var cookie = await loginUser(app.port);
      var admin = await loginAdmin(app.port);
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        { domainBlacklist: ["8.8.8.8"] },
        { Cookie: admin }
      );

      var connectPacket = function (streamId, host, port) {
        var hostBuf = Buffer.from(host, "utf8");
        var buf = Buffer.alloc(5 + 3 + hostBuf.length);
        buf.writeUInt8(0x01, 0); // CONNECT
        buf.writeUInt32LE(streamId, 1);
        buf.writeUInt8(0x01, 5); // TCP
        buf.writeUInt16LE(port, 6);
        hostBuf.copy(buf, 8);
        return buf;
      };

      var wispConnectCloseReason = function (cookieHeader, host) {
        return new Promise(function (resolve) {
          var ws = new WebSocket("ws://127.0.0.1:" + app.port + "/wisp/", {
            headers: { Cookie: cookieHeader },
            handshakeTimeout: 4000,
          });
          var done = false;
          var finish = function (result) {
            if (done) return;
            done = true;
            try {
              ws.close();
            } catch (_e) {
              // ignore
            }
            resolve(result);
          };
          var timer = setTimeout(function () {
            finish({ timeout: true });
          }, 4000);
          ws.on("open", function () {
            ws.send(connectPacket(1, host, 443));
          });
          ws.on("message", function (data) {
            var buf = Buffer.from(data);
            if (buf.length < 6) return;
            var type = buf.readUInt8(0);
            var streamId = buf.readUInt32LE(1);
            if (type === 0x04 && streamId === 1) {
              clearTimeout(timer);
              finish({ reason: buf.readUInt8(5) });
            }
          });
          ws.on("error", function () {
            clearTimeout(timer);
            finish({ error: true });
          });
        });
      };

      var blocked = await wispConnectCloseReason(cookie, "8.8.8.8");
      t.equal(
        blocked.reason,
        0x48,
        "blacklisted CONNECT is closed with HostBlocked before dialing"
      );

      // Control: a non-blacklisted, resolvable host passes the domain
      // filter. github.com:443 is reachable from CI sandboxes; the stream
      // opens (no HostBlocked) and closes cleanly.
      var allowed = await wispConnectCloseReason(cookie, "github.com");
      t.ok(
        allowed.reason !== 0x48,
        "non-blacklisted CONNECT passes the domain filter"
      );

      // Blacklisting the hostname itself is also enforced.
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        { domainBlacklist: ["github.com"] },
        { Cookie: admin }
      );
      var hostBlocked = await wispConnectCloseReason(cookie, "github.com");
      t.equal(hostBlocked.reason, 0x48, "hostname blacklist enforced");
    } finally {
      await stopApp(app);
    }
  }
);

tap.test("banning an IP destroys its live tunnel sockets", async function (t) {
  var upstream = await startWsUpstream();
  var app = await startApp({ allowPrivateProxyTargets: true });
  try {
    var cookie = await loginUser(app.port);
    var wsUrl =
      "ws://127.0.0.1:" +
      app.port +
      "/proxy/http://127.0.0.1:" +
      upstream.port +
      "/";
    var conn = await openWs(wsUrl, cookie);
    t.ok(conn.ok, "tunnel established");

    var closed = new Promise(function (resolve) {
      conn.ws.on("close", function () {
        resolve(true);
      });
    });
    app.instance.adminManager.banIp("127.0.0.1", "spec ban", 5, false);
    var result = await Promise.race([
      closed,
      new Promise(function (resolve) {
        setTimeout(function () {
          resolve(false);
        }, 3000);
      }),
    ]);
    t.ok(result, "live socket was destroyed by the ban");
  } finally {
    await stopApp(app);
    upstream.wss.close();
  }
});

tap.test(
  "kicking a session and enabling lockdown destroy live tunnels",
  async function (t) {
    var upstream = await startWsUpstream();
    var app = await startApp({ allowPrivateProxyTargets: true });
    try {
      var cookie = await loginUser(app.port);
      var sessionCookie = cookie
        .split("; ")
        .find(function (c) {
          return c.indexOf("__ibossbad_session=") === 0;
        })
        .split("=")[1];
      var payload = JSON.parse(
        Buffer.from(
          sessionCookie.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"),
          "base64"
        ).toString("utf8")
      );
      var wsUrl =
        "ws://127.0.0.1:" +
        app.port +
        "/proxy/http://127.0.0.1:" +
        upstream.port +
        "/";

      var conn = await openWs(wsUrl, cookie);
      t.ok(conn.ok);
      var closed = new Promise(function (resolve) {
        conn.ws.on("close", function () {
          resolve(true);
        });
      });
      app.instance.adminManager.performSessionAction(payload.sid, "kick", {});
      var kickResult = await Promise.race([
        closed,
        new Promise(function (resolve) {
          setTimeout(function () {
            resolve(false);
          }, 3000);
        }),
      ]);
      t.ok(kickResult, "kick destroyed the session's live socket");

      // Lockdown: a fresh session's tunnel dies when lockdown activates.
      var cookie2 = await loginUser(app.port);
      var conn2 = await openWs(wsUrl, cookie2);
      t.ok(conn2.ok);
      var closed2 = new Promise(function (resolve) {
        conn2.ws.on("close", function () {
          resolve(true);
        });
      });
      var admin = await loginAdmin(app.port);
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        { lockdownEnabled: true },
        { Cookie: admin }
      );
      var lockdownResult = await Promise.race([
        closed2,
        new Promise(function (resolve) {
          setTimeout(function () {
            resolve(false);
          }, 3000);
        }),
      ]);
      t.ok(lockdownResult, "lockdown destroyed the non-admin live socket");
    } finally {
      await stopApp(app);
      upstream.wss.close();
    }
  }
);

tap.test(
  "WebSocket upgrades are rate limited for non-admin sessions",
  async function (t) {
    var upstream = await startWsUpstream();
    var app = await startApp({ allowPrivateProxyTargets: true });
    try {
      var cookie = await loginUser(app.port);
      var admin = await loginAdmin(app.port);
      await request(
        app.port,
        "PUT",
        "/api/admin/config",
        { rateLimitPerMin: 1 },
        { Cookie: admin }
      );
      var wsUrl =
        "ws://127.0.0.1:" +
        app.port +
        "/proxy/http://127.0.0.1:" +
        upstream.port +
        "/";
      var first = await openWs(wsUrl, cookie);
      if (first.ws) first.ws.close();
      var second = await openWs(wsUrl, cookie);
      t.notOk(second.ok, "second upgrade within the window is refused");
      t.equal(second.status, 429);
    } finally {
      await stopApp(app);
      upstream.wss.close();
    }
  }
);

tap.test(
  "safe-download reports size-limit failures instead of silent truncation",
  async function (t) {
    var bigBody = Buffer.alloc(8192, 0x41);
    var upstream = http.createServer(function (req, res) {
      if (req.url === "/declared") {
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", bigBody.length);
        res.end(bigBody);
      } else {
        // Chunked: no content-length, exceeds the cap mid-stream.
        res.setHeader("Content-Type", "application/octet-stream");
        res.write(bigBody.slice(0, 4096));
        setTimeout(function () {
          res.end(bigBody.slice(4096));
        }, 30);
      }
    });
    await new Promise(function (resolve) {
      upstream.listen(0, "127.0.0.1", resolve);
    });
    var upPort = upstream.address().port;
    var app = await startApp({
      allowPrivateDownloadTargets: true,
      downloadMaxBytes: 4096,
    });
    try {
      var cookie = await loginUser(app.port);

      var declared = await request(
        app.port,
        "GET",
        "/api/safe-download?url=" +
          encodeURIComponent("http://127.0.0.1:" + upPort + "/declared"),
        null,
        { Cookie: cookie }
      );
      t.equal(declared.status, 502, "declared oversize is rejected up front");
      t.match(declared.json.error, /limit/i);

      var chunked = await new Promise(function (resolve) {
        var req = http.get(
          {
            hostname: "127.0.0.1",
            port: app.port,
            path:
              "/api/safe-download?url=" +
              encodeURIComponent("http://127.0.0.1:" + upPort + "/chunked"),
            headers: { Cookie: cookie },
          },
          function (res) {
            var seen = 0;
            var aborted = false;
            res.on("data", function (c) {
              seen += c.length;
            });
            res.on("aborted", function () {
              aborted = true;
            });
            res.on("close", function () {
              resolve({
                complete: !aborted && res.complete,
                seen: seen,
                status: res.statusCode,
              });
            });
            res.on("error", function () {
              aborted = true;
            });
          }
        );
        req.on("error", function () {
          resolve({ complete: false, seen: 0, status: 0 });
        });
      });
      t.notOk(
        chunked.complete,
        "oversize chunked download is aborted, not completed"
      );
      t.ok(chunked.seen <= 4096 + 8192, "no unbounded streaming");

      var small = await request(
        app.port,
        "GET",
        "/api/safe-download?url=" +
          encodeURIComponent("http://127.0.0.1:" + upPort + "/declared") +
          "&filename=x.bin",
        null,
        { Cookie: cookie }
      );
      t.equal(small.status, 502, "still over the small cap");
    } finally {
      await stopApp(app);
      upstream.close();
    }
  }
);

tap.test(
  "X-Forwarded-Host from untrusted peers cannot poison proxy redirects",
  async function (t) {
    // Loopback is trusted by default (same-host reverse proxy); point the
    // trust list elsewhere so the test client counts as an untrusted peer.
    var app = await startApp({ trustedProxies: ["192.0.2.1"] });
    try {
      var cookie = await loginUser(app.port);
      var res = await request(
        app.port,
        "GET",
        "/proxy/http://example.com",
        null,
        { Cookie: cookie, "X-Forwarded-Host": "evil.example" }
      );
      t.equal(res.status, 307);
      t.notMatch(
        res.headers.location,
        /evil\.example/,
        "attacker host is not reflected into the redirect"
      );
      t.match(res.headers.location, /^http:\/\/127\.0\.0\.1:/);
    } finally {
      await stopApp(app);
    }
  }
);

// The Wisp control case opens a real upstream TCP stream (github.com:443).
// Upstream wisp-js closes relay sockets with a graceful end() (half-close);
// when the remote does not FIN back, a FIN_WAIT_2 socket can keep the test
// child's event loop alive after every assertion has passed. All tests above
// have completed and reported by this point, so exit the child explicitly.
tap.test("relay integration cleanup", function (t) {
  t.pass("all relay assertions completed");
  t.end();
  setTimeout(function () {
    // eslint-disable-next-line no-process-exit
    process.exit(0);
  }, 500);
});
