"use strict";

// Regression tests for the second review-fix batch (security/robustness):
//  - client IP resolution uses the right-most untrusted X-Forwarded-For hop
//    and never accepts non-IP header values
//  - state-changing /api calls are rejected for cross-origin browsers (CSRF)
//  - malformed JSON on /api/* answers 400 JSON instead of the proxy's 502 page
//  - admin password rotation enforces a real minimum; production refuses to
//    boot with a short ADMIN_PASSWORD
//  - imported admin state cannot smuggle javascript:/data: URLs
//  - scheduled windows are evaluated in an explicit timezone
//  - ban lookups stay correct through the lookup index
//  - chat author labels no longer leak part of the poster's IP
//  - Supabase token verification checks issuer, nbf and audience
//  - inline-script bootstrap payloads escape "</script>"
//  - the service worker recovery page escapes the target URL
//  - proxy redirects do not treat look-alike schemes as absolute
//  - cookies are not copied between unrelated hosts without a public suffix
//  - a client that disappears mid-response aborts the upstream transfer
//  - If-None-Match lists revalidate correctly

var http = require("http");
var net = require("net");
var fs = require("fs");
var path = require("path");
var vm = require("vm");
var tap = require("tap");
var createApp = require("../lib/app.js");
var createAdminManager = require("../lib/admin-manager.js");
var createClientScripts = require("../lib/client-scripts.js");
var supabaseAuth = require("../lib/supabase-auth.js");
var redirects = require("../lib/redirects.js");
var cookies = require("../lib/cookies.js");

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

function request(port, method, reqPath, body, headers) {
  return new Promise(function (resolve, reject) {
    var payload = body === undefined || body === null ? null : body;
    if (payload !== null && typeof payload !== "string") {
      payload = JSON.stringify(payload);
    }
    var reqHeaders = Object.assign({}, headers || {});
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

async function loginAdmin(port) {
  var res = await request(port, "POST", "/api/admin/login", {
    password: "spec-admin-password",
  });
  return cookiesFrom(res);
}

function fakeRequest(headers, remoteAddress) {
  return {
    headers: headers || {},
    socket: { remoteAddress: remoteAddress || "127.0.0.1" },
    connection: { remoteAddress: remoteAddress || "127.0.0.1" },
  };
}

tap.test(
  "getClientIp uses the right-most untrusted forwarded hop",
  function (t) {
    var mgr = createAdminManager({
      trustedProxies: ["127.0.0.1", "10.0.0.0/8"],
    });

    t.equal(
      mgr.getClientIp(
        fakeRequest({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }, "127.0.0.1")
      ),
      "203.0.113.9",
      "a spoofed left-most entry is ignored"
    );
    t.equal(
      mgr.getClientIp(
        fakeRequest(
          { "x-forwarded-for": "1.2.3.4, 10.0.0.5, 203.0.113.9" },
          "127.0.0.1"
        )
      ),
      "203.0.113.9",
      "trusted proxy hops in the chain are skipped"
    );
    t.equal(
      mgr.getClientIp(
        fakeRequest({ "x-forwarded-for": "10.0.0.5, 10.0.0.6" }, "127.0.0.1")
      ),
      "10.0.0.5",
      "when every hop is a trusted proxy the left-most one is the client"
    );
    t.equal(
      mgr.getClientIp(
        fakeRequest({ "x-forwarded-for": "1.2.3.4" }, "127.0.0.1")
      ),
      "1.2.3.4",
      "a single forwarded entry is still honored"
    );
    t.equal(
      mgr.getClientIp(
        fakeRequest({ "x-forwarded-for": "203.0.113.9" }, "198.51.100.7")
      ),
      "198.51.100.7",
      "forwarded headers from untrusted peers are ignored"
    );
    t.equal(
      mgr.getClientIp(
        fakeRequest({ "x-forwarded-for": "__proto__" }, "127.0.0.1")
      ),
      "127.0.0.1",
      "a non-IP forwarded value falls back to the socket address"
    );
    t.equal(
      mgr.getClientIp(
        fakeRequest(
          { "x-forwarded-for": "garbage", "cf-connecting-ip": "203.0.113.9" },
          "127.0.0.1"
        )
      ),
      "203.0.113.9",
      "a malformed XFF does not hide a valid CF-Connecting-IP"
    );
    t.equal(
      mgr.getClientIp(fakeRequest({ "x-real-ip": "__proto__" }, "127.0.0.1")),
      "127.0.0.1",
      "a non-IP X-Real-IP is rejected"
    );
    t.end();
  }
);

tap.test("IP-keyed buckets cannot be poisoned via __proto__", function (t) {
  var mgr = createAdminManager({ rateLimitPerMin: 1 });
  // Must not throw or read Object.prototype members.
  var first = mgr.checkRateLimit("__proto__", null);
  t.ok(first.allowed, "a literal __proto__ key is treated like any other key");
  t.end();
});

tap.test("state-changing API calls are CSRF-protected", async function (t) {
  var handle = await startApp();
  t.teardown(function () {
    return stopApp(handle);
  });
  var adminCookie = await loginAdmin(handle.port);

  var crossOrigin = await request(
    handle.port,
    "POST",
    "/api/admin/ban-ip",
    { ip: "203.0.113.77", reason: "csrf" },
    { Cookie: adminCookie, Origin: "https://content.example.com" }
  );
  t.equal(crossOrigin.status, 403, "cross-origin admin POST is rejected");
  t.notOk(
    handle.instance.adminManager.findActiveBan("203.0.113.77"),
    "the ban was not applied"
  );

  var fetchSite = await request(
    handle.port,
    "POST",
    "/api/admin/ban-ip",
    { ip: "203.0.113.78", reason: "csrf" },
    { Cookie: adminCookie, "Sec-Fetch-Site": "same-site" }
  );
  t.equal(fetchSite.status, 403, "Sec-Fetch-Site: same-site is rejected");

  var nullOrigin = await request(
    handle.port,
    "POST",
    "/api/admin/ban-ip",
    { ip: "203.0.113.79", reason: "csrf" },
    { Cookie: adminCookie, Origin: "null" }
  );
  t.equal(nullOrigin.status, 403, 'Origin: "null" is rejected');

  var sameOrigin = await request(
    handle.port,
    "POST",
    "/api/admin/ban-ip",
    { ip: "203.0.113.80", reason: "legit" },
    {
      Cookie: adminCookie,
      Origin: "http://127.0.0.1:" + handle.port,
      "Sec-Fetch-Site": "same-origin",
    }
  );
  t.equal(sameOrigin.status, 200, "same-origin admin POST still works");

  var noBrowser = await request(
    handle.port,
    "POST",
    "/api/admin/ban-ip",
    { ip: "203.0.113.81", reason: "cli" },
    { Cookie: adminCookie }
  );
  t.equal(noBrowser.status, 200, "non-browser clients (no Origin) still work");

  var readOnly = await request(handle.port, "GET", "/api/status", null, {
    Cookie: adminCookie,
    Origin: "https://content.example.com",
  });
  t.equal(readOnly.status, 200, "safe methods are not blocked");
});

tap.test("malformed API bodies answer 400 JSON", async function (t) {
  var handle = await startApp();
  t.teardown(function () {
    return stopApp(handle);
  });

  var malformed = await request(
    handle.port,
    "POST",
    "/api/auth/passcode",
    "{not json",
    {}
  );
  t.equal(malformed.status, 400, "malformed JSON is a client error");
  t.match(
    malformed.headers["content-type"],
    /application\/json/,
    "the response is JSON"
  );
  t.match(malformed.text, /Malformed JSON/, "with an actionable message");

  var unknownRoute = await request(
    handle.port,
    "POST",
    "/api/does-not-exist",
    { a: 1 },
    {}
  );
  t.not(unknownRoute.status, 502, "unknown API routes are not 502");
});

tap.test("admin password policy", function (t) {
  var mgr = createAdminManager({ adminPassword: "correct-horse-battery" });
  var shortErr = null;
  mgr.rotateAdminPassword("correct-horse-battery", "short", function (err) {
    shortErr = err;
  });
  t.ok(shortErr, "rotating to a 5-character password is rejected");
  t.match(shortErr.message, /at least 12/);

  var sameErr = null;
  mgr.rotateAdminPassword(
    "correct-horse-battery",
    "ibossadmin",
    function (err) {
      sameErr = err;
    }
  );
  t.ok(sameErr, "the built-in default cannot be chosen again");

  var okErr = "unset";
  mgr.rotateAdminPassword(
    "correct-horse-battery",
    "another-strong-secret",
    function (err) {
      okErr = err || null;
    }
  );
  t.equal(okErr, null, "a 20-character password is accepted");
  t.ok(
    mgr.verifyAdminPassword("another-strong-secret"),
    "the new password is active"
  );

  var prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    t.throws(
      function () {
        createAdminManager({ adminPassword: "tooshort" });
      },
      /shorter than 12 characters/,
      "production refuses to boot with a short ADMIN_PASSWORD"
    );
    t.throws(
      function () {
        createAdminManager({ adminPassword: "ibossadmin" });
      },
      /built-in default/,
      "production refuses to boot with the publicly known default password"
    );
    t.doesNotThrow(function () {
      createAdminManager({ adminPassword: "production-grade-secret" });
    }, "a strong password boots in production");
    t.doesNotThrow(function () {
      createAdminManager({
        adminPassword: "tooshort",
        allowWeakAdminPassword: true,
      });
    }, "the explicit opt-out still works");
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
  t.end();
});

tap.test("imported admin state cannot smuggle dangerous URLs", function (t) {
  var mgr = createAdminManager({ adminPassword: "correct-horse-battery" });
  mgr.importPersistedState({
    lootlabs: {
      enabled: true,
      linkUrl: "javascript:alert(document.cookie)",
      durationHours: 12,
    },
    discordWebhookUrl: "data:text/html,<script>alert(1)</script>",
  });
  t.equal(
    mgr.state.lootlabs.linkUrl,
    "",
    "a javascript: unlock link is dropped"
  );
  t.equal(mgr.state.discordWebhookUrl, "", "a data: webhook URL is dropped");

  mgr.importPersistedState({
    lootlabs: { enabled: true, linkUrl: "https://loot.example/offer" },
    discordWebhookUrl: "https://discord.com/api/webhooks/1/abc",
  });
  t.equal(
    mgr.state.lootlabs.linkUrl,
    "https://loot.example/offer",
    "https URLs are kept"
  );
  t.equal(
    mgr.state.discordWebhookUrl,
    "https://discord.com/api/webhooks/1/abc",
    "https webhooks are kept"
  );
  t.equal(
    mgr.sanitizeExternalUrl("http://ok.example/path"),
    "http://ok.example/path",
    "http URLs are kept"
  );
  t.equal(mgr.sanitizeExternalUrl("not a url"), "", "garbage is dropped");
  t.end();
});

tap.test("scheduled windows honor an explicit timezone", function (t) {
  var mgr = createAdminManager({ adminPassword: "correct-horse-battery" });

  function hourIn(tz) {
    return Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour12: false,
        hour: "numeric",
      })
        .formatToParts(new Date())
        .find(function (p) {
          return p.type === "hour";
        }).value
    );
  }

  var tokyoHour = hourIn("Asia/Tokyo") % 24;
  var kiritimatiHour = hourIn("Pacific/Kiritimati") % 24;
  t.not(tokyoHour, kiritimatiHour, "the two zones differ right now");

  mgr.state.schedule = {
    enabled: true,
    startHour: tokyoHour,
    endHour: (tokyoHour + 1) % 24,
    action: "lockdown",
    timezone: "Asia/Tokyo",
  };
  t.ok(mgr.isLockdownActive(), "the window is active in Tokyo");

  mgr.state.schedule.timezone = "Pacific/Kiritimati";
  t.notOk(
    mgr.isLockdownActive(),
    "the same hours are inactive in a different zone"
  );

  mgr.state.schedule.timezone = "Not/AZone";
  t.doesNotThrow(function () {
    mgr.isLockdownActive();
  }, "an invalid zone falls back to the default instead of crashing");

  var snap = mgr.getAnalyticsSnapshot("");
  t.not(
    snap.config.scheduleTimeZone,
    "Not/AZone",
    "the snapshot never reports the invalid zone"
  );
  t.ok(
    snap.config.scheduleTimeZone,
    "the snapshot reports a resolved timezone"
  );
  t.equal(
    mgr.normalizeScheduleTimeZone("Europe/Berlin"),
    "Europe/Berlin",
    "valid IANA zones are accepted"
  );
  t.end();
});

tap.test("ban lookups stay correct with the lookup index", function (t) {
  var mgr = createAdminManager({ adminPassword: "correct-horse-battery" });

  mgr.banIp("203.0.113.9", "exact", 0);
  mgr.banIp("198.51.100.0/24", "range", 0);
  mgr.banIp("192.0.2.*", "wildcard", 0);
  mgr.banIp("2001:db8::1", "v6", 0);

  t.ok(mgr.findActiveBan("203.0.113.9"), "exact ban matches");
  t.ok(mgr.findActiveBan("198.51.100.77"), "CIDR ban matches");
  t.ok(mgr.findActiveBan("192.0.2.200"), "wildcard ban matches");
  t.ok(
    mgr.findActiveBan("2001:0db8:0000:0000:0000:0000:0000:0001"),
    "IPv6 ban matches in any form"
  );
  t.notOk(
    mgr.findActiveBan("203.0.113.10"),
    "neighbouring address is not banned"
  );
  t.notOk(
    mgr.findActiveBan("198.51.101.1"),
    "address outside the range is not banned"
  );

  t.equal(
    mgr.unbanIp("198.51.100.0/24"),
    1,
    "a range is removed by its rule text"
  );
  t.notOk(mgr.findActiveBan("198.51.100.77"), "the range no longer matches");
  t.equal(
    mgr.unbanIp("198.51.100.77"),
    0,
    "an address only covered by a range is not silently removed"
  );

  // Expired bans must not match, including right after a fresh ban.
  mgr.banIp("203.0.113.50", "short", 1);
  var realNow = Date.now;
  Date.now = function () {
    return realNow() + 2 * 60 * 1000;
  };
  try {
    t.notOk(mgr.findActiveBan("203.0.113.50"), "an expired ban stops matching");
    t.ok(mgr.findActiveBan("203.0.113.9"), "permanent bans still match");
  } finally {
    Date.now = realNow;
  }
  t.end();
});

tap.test("chat author labels do not leak the poster's IP", function (t) {
  var mgr = createAdminManager({ adminPassword: "correct-horse-battery" });
  mgr.state.chatEnabled = true;
  var res = mgr.postChatMessage(null, "203.0.113.42", "hello", false);
  t.ok(res.ok || res.message, "the message was accepted");
  var msg = mgr.state.chatMessages[mgr.state.chatMessages.length - 1];
  t.notMatch(
    msg.author,
    /42$/,
    "the label does not end with the last IP octet"
  );
  t.notMatch(msg.author, /203\.0\.113/, "the label does not contain the IP");
  t.match(msg.author, /^User-[0-9a-f]{6}$/, "a stable pseudonym is used");

  var again = mgr.postChatMessage(null, "203.0.113.42", "again", false);
  t.ok(again, "second message accepted");
  var msg2 = mgr.state.chatMessages[mgr.state.chatMessages.length - 1];
  t.equal(msg2.author, msg.author, "the pseudonym is stable for the same IP");
  t.end();
});

tap.test("cloud state persistence coalesces bursts", function (t) {
  var calls = [];
  var mgr = createAdminManager({
    adminPassword: "correct-horse-battery",
    supabaseUrl: "https://proj.test-supabase.local",
    supabaseAnonKey: "anon-key",
    persistDebounceMs: 50,
    jsonRequest: function (url, options, callback) {
      calls.push(url);
      if (callback) callback(null, { status: 200, data: {} });
    },
  });

  mgr.banIp("203.0.113.1", "first");
  t.equal(calls.length, 1, "the first change is written immediately");

  mgr.banIp("203.0.113.2", "second");
  mgr.banIp("203.0.113.3", "third");
  mgr.banIp("203.0.113.4", "fourth");
  t.equal(calls.length, 1, "bursts inside the window are coalesced");

  setTimeout(function () {
    t.equal(calls.length, 2, "one trailing write covers the burst");
    mgr.stopLogFlushTimer();
    t.end();
  }, 120);
});

tap.test(
  "Supabase token verification checks issuer, nbf and audience",
  async function (t) {
    var crypto = require("crypto");
    var keypair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    var jwk = keypair.publicKey.export({ format: "jwk" });
    jwk.kid = "test-key-1";
    jwk.use = "sig";
    jwk.alg = "RS256";
    var jwksDoc = { keys: [jwk] };
    var supabaseUrl = "https://proj.test-supabase.local";

    function b64urlJson(obj) {
      return Buffer.from(JSON.stringify(obj))
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    }
    function signToken(payload) {
      var signingInput =
        b64urlJson({ alg: "RS256", typ: "JWT", kid: "test-key-1" }) +
        "." +
        b64urlJson(payload);
      var signer = crypto.createSign("RSA-SHA256");
      signer.update(signingInput);
      var sig = signer
        .sign(keypair.privateKey)
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
      return signingInput + "." + sig;
    }

    var verify = supabaseAuth.createJwksTokenVerifier({
      supabaseUrl: supabaseUrl,
      getJson: async function () {
        return jwksDoc;
      },
    });

    var nowSec = Math.floor(Date.now() / 1000);
    var base = {
      iss: supabaseUrl + "/auth/v1",
      sub: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      exp: nowSec + 3600,
    };

    t.ok(await verify(signToken(base)), "a plain valid token is accepted");
    t.ok(
      await verify(
        signToken(Object.assign({}, base, { aud: "authenticated" }))
      ),
      "aud=authenticated is accepted"
    );
    t.equal(
      await verify(
        signToken(
          Object.assign({}, base, {
            iss: supabaseUrl + ".evil.example/auth/v1",
          })
        )
      ),
      null,
      "a look-alike issuer host is rejected"
    );
    t.equal(
      await verify(signToken(Object.assign({}, base, { nbf: nowSec + 600 }))),
      null,
      "a token that is not valid yet is rejected"
    );
    t.equal(
      await verify(
        signToken(Object.assign({}, base, { aud: "other-service" }))
      ),
      null,
      "a token for another audience is rejected"
    );
    t.end();
  }
);

tap.test(
  "inline-script bootstrap payload escapes script terminators",
  function (t) {
    var clientScripts = createClientScripts();
    var PassThrough = require("stream").PassThrough;
    var source = new PassThrough();
    var data = {
      contentType: "text/html",
      url: "https://target.example/?x=</script><script>window.PWNED=1</script>",
      stream: source,
    };
    clientScripts.injector(data);
    var chunks = [];
    data.stream.on("data", function (c) {
      chunks.push(Buffer.from(c));
    });
    data.stream.on("end", function () {
      var html = Buffer.concat(chunks).toString("utf8");
      t.notMatch(
        html,
        /<\/script><script>window\.PWNED/,
        "the payload cannot close the inline script element"
      );
      t.match(html, /\\u003c\/script\\u003e/, "angle brackets are escaped");
      t.end();
    });
    source.end("<html><head></head><body>ok</body></html>");
  }
);

tap.test(
  "service worker recovery page escapes the target URL",
  async function (t) {
    var swSrc = fs.readFileSync(
      path.join(__dirname, "..", "public", "sw.js"),
      "utf8"
    );

    function extract(name) {
      var start = swSrc.indexOf("function " + name + "(");
      if (start === -1) throw new Error(name + " not found");
      var depth = 0;
      var seenBody = false;
      for (var i = start; i < swSrc.length; i++) {
        var ch = swSrc.charAt(i);
        if (ch === "{") {
          depth++;
          seenBody = true;
        } else if (ch === "}") {
          depth--;
          if (seenBody && depth === 0) return swSrc.slice(start, i + 1);
        }
      }
      throw new Error("unbalanced " + name);
    }

    var code =
      extract("escapeRecoveryHtml") +
      "\n" +
      extract("jsonForInlineScript") +
      "\n" +
      extract("encodeStealthTokenSw") +
      "\n" +
      extract("buildSmartRecoveryResponse") +
      "\nthis.buildSmartRecoveryResponse = buildSmartRecoveryResponse;";
    var sandbox = {
      Response: global.Response,
      Headers: global.Headers,
      URL: URL,
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);

    var response = await sandbox.buildSmartRecoveryResponse(
      "https://nonexistent.invalid/?x=</script><script>window.__PWNED__=document.cookie</script>",
      "boom"
    );
    var html = await response.text();
    t.notMatch(
      html,
      /<\/script><script>window\.__PWNED__/,
      "a crafted target URL cannot break out of the inline script"
    );
    t.match(html, /\\u003c\/script\\u003e/, "angle brackets are escaped");
    t.equal(
      response.status,
      503,
      "a failed navigation is reported as a failure, not as a 200"
    );
    t.end();
  }
);

tap.test("redirects only treat real http(s) URLs as absolute", function (t) {
  var proxyRedirects = redirects({ prefix: "/proxy/" });
  function run(location) {
    var data = {
      headers: { location: location },
      url: "https://example.com/start",
      clientRequest: {
        thisSite: function () {
          return "https://proxy.example/proxy/";
        },
      },
    };
    proxyRedirects(data);
    return data.headers.location;
  }

  t.equal(
    run("http:example.com/path"),
    "https://proxy.example/proxy/http://example.com/path",
    "a scheme without slashes is normalized instead of passed through"
  );
  t.equal(
    run("https://example.com/next"),
    "https://proxy.example/proxy/https://example.com/next",
    "absolute http(s) redirects are proxied"
  );
  t.equal(
    run("/relative"),
    "https://proxy.example/proxy/https://example.com/relative",
    "relative redirects are resolved against the target"
  );
  t.end();
});

tap.test(
  "cookies are not copied between hosts without a public suffix",
  function (t) {
    var middleware = cookies({
      prefix: "/proxy/",
      processContentTypes: ["text/html"],
    });
    var PassThrough = require("stream").PassThrough;
    var stream = new PassThrough();
    var data = {
      url: "http://127.0.0.1:3000/a",
      redirectUrl: "http://192.168.1.5:8080/b",
      headers: {},
      contentType: "text/html",
      stream: stream,
      clientRequest: {
        headers: { cookie: "session=secret" },
        thisSite: function () {
          return "http://proxy.example/proxy/";
        },
      },
      clientResponse: {},
    };
    middleware.handleResponse(data);
    t.notOk(
      data.headers["set-cookie"],
      "no Set-Cookie headers are synthesized for unrelated private hosts"
    );

    var sameSite = {
      url: "https://example.com/a",
      redirectUrl: "https://www.example.com/b",
      headers: {},
      contentType: "text/html",
      stream: new PassThrough(),
      clientRequest: {
        headers: { cookie: "session=keep" },
        thisSite: function () {
          return "https://proxy.example/proxy/";
        },
      },
      clientResponse: {},
    };
    middleware.handleResponse(sameSite);
    t.ok(
      sameSite.headers["set-cookie"] &&
        sameSite.headers["set-cookie"].length > 0,
      "cookies are still copied across subdomains of one registrable domain"
    );
    t.end();
  }
);

tap.test("a client that disappears aborts the upstream transfer", function (t) {
  var upstreamClosed = false;
  var upstream = http.createServer(function (req, res) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("first chunk");
    req.on("close", function () {
      upstreamClosed = true;
    });
    // Keep producing data until the proxy goes away.
    var timer = setInterval(function () {
      res.write("more data\n");
    }, 20);
    res.on("close", function () {
      clearInterval(timer);
      upstreamClosed = true;
    });
  });

  upstream.listen(0, "127.0.0.1", function () {
    var upstreamPort = upstream.address().port;
    var instance = createApp({
      authRequired: false,
      allowPrivateProxyTargets: true,
      autoLoadSupabase: false,
      skipInternetProbe: true,
    });
    var server = http.createServer(instance.app);
    server.listen(0, "127.0.0.1", function () {
      var port = server.address().port;
      var req = http.request({
        hostname: "127.0.0.1",
        port: port,
        path: "/proxy/http://127.0.0.1:" + upstreamPort + "/stream",
        method: "GET",
      });
      req.on("error", function () {});
      req.end();
      req.on("response", function (res) {
        res.once("data", function () {
          res.destroy();
          req.destroy();
          setTimeout(function () {
            t.ok(
              upstreamClosed,
              "the upstream response was closed after the client left"
            );
            instance.shutdown(function () {
              server.close(function () {
                upstream.close(function () {
                  t.end();
                });
              });
            });
          }, 300);
        });
      });
    });
  });
});

tap.test("If-None-Match lists revalidate correctly", async function (t) {
  var handle = await startApp();
  t.teardown(function () {
    return stopApp(handle);
  });

  var first = await request(handle.port, "GET", "/ui/app.js");
  t.equal(first.status, 200, "first request serves the asset");
  var etag = first.headers.etag;
  t.ok(etag, "an ETag is returned");

  var exact = await request(handle.port, "GET", "/ui/app.js", null, {
    "If-None-Match": etag,
  });
  t.equal(exact.status, 304, "an exact match revalidates");

  var list = await request(handle.port, "GET", "/ui/app.js", null, {
    "If-None-Match": '"other", ' + etag,
  });
  t.equal(list.status, 304, "a list containing the ETag revalidates");

  var weak = await request(handle.port, "GET", "/ui/app.js", null, {
    "If-None-Match": "W/" + etag,
  });
  t.equal(weak.status, 304, "a weak validator revalidates");

  var other = await request(handle.port, "GET", "/ui/app.js", null, {
    "If-None-Match": '"nope"',
  });
  t.equal(other.status, 200, "an unrelated validator gets the full body");
});

tap.test(
  "unreachable auth service answers 502 with a fallback hint",
  async function (t) {
    var handle = await startApp({
      supabaseUrl: "https://127.0.0.1:1",
      supabaseAnonKey: "anon-key",
    });
    t.teardown(function () {
      return stopApp(handle);
    });

    var login = await request(handle.port, "POST", "/api/auth/login", {
      email: "student@example.com",
      password: "password123",
      passcode: "spec-pass",
    });
    t.equal(login.status, 502, "an upstream failure is not reported as 200");
    t.ok(
      login.json && login.json.fallbackDirect === true,
      "the browser is told it may fall back to a direct call"
    );
  }
);

tap.test("upgrade sockets survive client resets", function (t) {
  var instance = createApp({
    authRequired: false,
    allowPrivateProxyTargets: true,
    autoLoadSupabase: false,
    skipInternetProbe: true,
  });
  var server = http.createServer(instance.app);
  instance.attachUpgrade(server);
  server.listen(0, "127.0.0.1", function () {
    var port = server.address().port;
    var sock = net.connect(port, "127.0.0.1", function () {
      sock.write(
        "GET /wisp/ HTTP/1.1\r\n" +
          "Host: 127.0.0.1:" +
          port +
          "\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n"
      );
      setTimeout(function () {
        sock.resetAndDestroy();
      }, 100);
    });
    sock.on("error", function () {});
    setTimeout(function () {
      t.ok(
        true,
        "the process survived a client reset during the Wisp handshake"
      );
      instance.shutdown(function () {
        server.close(function () {
          t.end();
        });
      });
    }, 400);
  });
});
