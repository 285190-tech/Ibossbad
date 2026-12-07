"use strict";

// Regression tests for the auth-hardening fixes:
//  - Supabase access tokens are signature-verified (JWKS), never decoded raw
//  - Session signing secret is never derived from the passcode
//  - Client IP ignores forwarded headers unless the peer is a trusted proxy
//  - IP ban rules match IPv6/CIDR correctly
//  - The cloud admin store is not synced while the default admin password is active
//  - IP-keyed rate-limit maps are pruned instead of growing without bound

var crypto = require("crypto");
var http = require("http");
var tap = require("tap");
var createApp = require("../lib/app.js");
var createAdminManager = require("../lib/admin-manager.js");
var supabaseAuth = require("../lib/supabase-auth.js");

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function forgeJwt(header, payload) {
  // Deliberately unsigned/garbage-signature token, like an attacker would send.
  return b64urlJson(header) + "." + b64urlJson(payload) + ".forgedSignature";
}

function startApp(options) {
  var instance = createApp(
    Object.assign(
      { autoLoadSupabase: false, skipInternetProbe: true },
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
    handle.server.close(resolve);
  });
}

function httpRequest(port, method, path, body, headers) {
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

function getCookie(res, name) {
  var list = res.headers["set-cookie"] || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].indexOf(name + "=") === 0) {
      return list[i].split(";")[0];
    }
  }
  return null;
}

tap.test(
  "JWKS verifier accepts properly signed tokens and rejects forgeries",
  async function (t) {
    var keypair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    var publicJwk = keypair.publicKey.export({ format: "jwk" });
    var jwksDoc = {
      keys: [
        {
          kty: "RSA",
          use: "sig",
          alg: "RS256",
          kid: "test-key-1",
          n: publicJwk.n,
          e: publicJwk.e,
        },
      ],
    };
    var fetches = [];
    var getJson = async function (url) {
      fetches.push(url);
      return jwksDoc;
    };
    var supabaseUrl = "https://proj.test-supabase.local";
    var verify = supabaseAuth.createJwksTokenVerifier({
      supabaseUrl: supabaseUrl,
      getJson: getJson,
    });

    function signToken(header, payload) {
      var signingInput = b64urlJson(header) + "." + b64urlJson(payload);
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

    var validPayload = {
      iss: supabaseUrl + "/auth/v1",
      sub: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      email: "user@example.com",
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    var validToken = signToken(
      { alg: "RS256", typ: "JWT", kid: "test-key-1" },
      validPayload
    );

    var claims = await verify(validToken);
    t.ok(claims, "properly signed RS256 token is accepted");
    t.equal(claims.sub, validPayload.sub, "verified claims carry the subject");
    t.equal(fetches.length, 1, "JWKS document is fetched once");
    t.equal(
      fetches[0],
      supabaseUrl + "/auth/v1/.well-known/jwks.json",
      "JWKS is fetched from the project auth endpoint"
    );

    await verify(validToken);
    t.equal(fetches.length, 1, "cached JWKS keys are reused within the TTL");

    var tamperedPayload = Object.assign({}, validPayload, {
      email: "attacker@example.com",
    });
    var tampered =
      b64urlJson({ alg: "RS256", typ: "JWT", kid: "test-key-1" }) +
      "." +
      b64urlJson(tamperedPayload) +
      "." +
      validToken.split(".")[2];
    t.equal(
      await verify(tampered),
      null,
      "payload tampering breaks the signature"
    );

    var algNone = forgeJwt({ alg: "none", typ: "JWT" }, validPayload);
    t.equal(await verify(algNone), null, "alg=none tokens are rejected");

    var hs256 = forgeJwt({ alg: "HS256", typ: "JWT" }, validPayload);
    t.equal(
      await verify(hs256),
      null,
      "HS256 downgrade forgeries are rejected"
    );

    var expired = signToken(
      { alg: "RS256", kid: "test-key-1" },
      {
        iss: supabaseUrl + "/auth/v1",
        sub: validPayload.sub,
        exp: Math.floor(Date.now() / 1000) - 10,
      }
    );
    t.equal(await verify(expired), null, "expired tokens are rejected");

    var wrongIss = signToken(
      { alg: "RS256", kid: "test-key-1" },
      {
        iss: "https://evil.example.test/auth/v1",
        sub: validPayload.sub,
        exp: Math.floor(Date.now() / 1000) + 3600,
      }
    );
    t.equal(
      await verify(wrongIss),
      null,
      "tokens from another issuer are rejected"
    );

    var badSub = signToken(
      { alg: "RS256", kid: "test-key-1" },
      {
        iss: supabaseUrl + "/auth/v1",
        sub: "not-a-uuid",
        exp: Math.floor(Date.now() / 1000) + 3600,
      }
    );
    t.equal(await verify(badSub), null, "non-UUID subjects are rejected");

    var noKeysVerify = supabaseAuth.createJwksTokenVerifier({
      supabaseUrl: "https://unreachable.test-supabase.local",
      getJson: async function () {
        throw new Error("network down");
      },
    });
    t.equal(
      await noKeysVerify(validToken),
      null,
      "tokens are rejected when JWKS cannot be fetched and no cache exists"
    );
  }
);

tap.test(
  "token-session and user-data reject forged Supabase JWTs by default",
  async function (t) {
    var handle = await startApp({
      passcode: "gate-pass",
      supabaseUrl: "https://jwks-unreachable.invalid",
    });
    t.teardown(function () {
      return stopApp(handle);
    });

    var forged = forgeJwt(
      { alg: "HS256", typ: "JWT" },
      {
        iss: "https://jwks-unreachable.invalid/auth/v1",
        sub: "11111111-2222-3333-4444-555555555555",
        email: "victim@example.com",
        exp: Math.floor(Date.now() / 1000) + 3600,
      }
    );

    var mint = await httpRequest(
      handle.port,
      "POST",
      "/api/auth/token-session",
      { access_token: forged }
    );
    t.equal(mint.status, 401, "forged unsigned JWT cannot mint a session");
    t.notOk(
      getCookie(mint, "__ibossbad_session"),
      "no session cookie is issued for a forged token"
    );

    var userData = await httpRequest(
      handle.port,
      "GET",
      "/api/user-data",
      null,
      { "x-supabase-token": forged }
    );
    t.equal(userData.status, 401, "forged unsigned JWT cannot read cloud data");
  }
);

tap.test(
  "session secret is random per process and not derivable from the passcode",
  async function (t) {
    var passcode = "some-real-passcode";
    var handleA = await startApp({ passcode: passcode });
    var handleB = await startApp({ passcode: passcode });
    t.teardown(function () {
      return Promise.all([stopApp(handleA), stopApp(handleB)]);
    });

    // The legacy fallback secret was "ibossbad-session-key-v1-<passcode>".
    var legacySecret = "ibossbad-session-key-v1-" + passcode;
    var legacyBody = b64urlJson({
      sid: "s-forged",
      uid: "passcode-user",
      mode: "passcode",
      exp: Date.now() + 3600e3,
    });
    var legacySig = crypto
      .createHmac("sha256", legacySecret)
      .update(legacyBody)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    var legacyRes = await httpRequest(
      handleA.port,
      "GET",
      "/api/status",
      null,
      { Cookie: "__ibossbad_session=" + legacyBody + "." + legacySig }
    );
    t.notOk(
      legacyRes.json.authenticated,
      "cookies signed with the old derivable secret are rejected"
    );

    var adminLegacyBody = b64urlJson({
      admin: true,
      sid: "adm-forged",
      exp: Date.now() + 3600e3,
    });
    var adminLegacySig = crypto
      .createHmac("sha256", legacySecret)
      .update(adminLegacyBody)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    var adminRes = await httpRequest(
      handleA.port,
      "GET",
      "/api/admin/dashboard",
      null,
      { Cookie: "__ibossbad_admin=" + adminLegacyBody + "." + adminLegacySig }
    );
    t.equal(
      adminRes.status,
      401,
      "forged admin cookie with derivable secret is rejected"
    );

    // A real login still works, and its cookie does not cross instances.
    var login = await httpRequest(handleA.port, "POST", "/api/auth/passcode", {
      passcode: passcode,
    });
    t.equal(login.status, 200, "legitimate passcode login still works");
    var sessionCookie = getCookie(login, "__ibossbad_session");
    t.ok(sessionCookie, "session cookie is issued");

    var statusA = await httpRequest(handleA.port, "GET", "/api/status", null, {
      Cookie: sessionCookie,
    });
    t.ok(
      statusA.json.authenticated,
      "real cookie authenticates on its own instance"
    );
    var statusB = await httpRequest(handleB.port, "GET", "/api/status", null, {
      Cookie: sessionCookie,
    });
    t.notOk(
      statusB.json.authenticated,
      "cookies do not authenticate on a different instance (random secret)"
    );
  }
);

tap.test(
  "client IP ignores forwarded headers unless the peer is a trusted proxy",
  function (t) {
    var defaultMgr = createAdminManager({});
    var remoteReq = {
      socket: { remoteAddress: "203.0.113.5" },
      headers: {
        "x-forwarded-for": "1.2.3.4",
        "cf-connecting-ip": "5.6.7.8",
        "x-real-ip": "9.9.9.9",
      },
    };
    t.equal(
      defaultMgr.getClientIp(remoteReq),
      "203.0.113.5",
      "spoofed XFF/CF/X-Real-IP from a non-proxy peer is ignored"
    );

    var proxyMgr = createAdminManager({ trustedProxies: ["203.0.113.5"] });
    t.equal(
      proxyMgr.getClientIp(remoteReq),
      "1.2.3.4",
      "XFF is honored when the immediate peer is a configured proxy"
    );
    t.equal(
      proxyMgr.getClientIp({
        socket: { remoteAddress: "203.0.113.5" },
        headers: { "cf-connecting-ip": "5.6.7.8" },
      }),
      "5.6.7.8",
      "CF-Connecting-IP is honored from trusted proxies"
    );

    var loopbackMgr = createAdminManager({});
    t.equal(
      loopbackMgr.getClientIp({
        socket: { remoteAddress: "::1" },
        headers: { "x-forwarded-for": "1.2.3.4" },
      }),
      "1.2.3.4",
      "loopback peers are trusted proxies by default"
    );

    var cidrMgr = createAdminManager({ trustedProxies: ["10.0.0.0/8"] });
    t.equal(
      cidrMgr.getClientIp({
        socket: { remoteAddress: "10.9.8.7" },
        headers: { "x-forwarded-for": "1.2.3.4" },
      }),
      "1.2.3.4",
      "trusted proxy CIDR ranges are supported"
    );
    t.end();
  }
);

tap.test("IP ban rules match IPv6 and CIDR correctly", function (t) {
  var mgr = createAdminManager({});
  var match = mgr.ipMatchesRule;

  t.ok(match("9.9.9.9", "9.9.9.9"), "exact IPv4 match");
  t.ok(
    match("::ffff:9.9.9.9", "9.9.9.9"),
    "IPv4-mapped IPv6 form matches the IPv4 address"
  );
  t.ok(match("203.0.113.42", "203.0.113.0/24"), "/24 CIDR match");
  t.notOk(
    match("203.0.114.42", "203.0.113.0/24"),
    "/24 CIDR rejects other subnets"
  );
  t.ok(match("10.1.2.3", "10.0.0.0/8"), "/8 CIDR match");
  t.ok(match("2001:db8::dead:beef", "2001:db8::/32"), "IPv6 CIDR match");
  t.notOk(
    match("2001:db9::1", "2001:db8::/32"),
    "IPv6 CIDR rejects other prefixes"
  );
  t.ok(match("2001:db8::1", "2001:db8::1"), "exact IPv6 match");
  t.ok(match("10.0.5.5", "10.0.*.*"), "wildcard glob matches within octets");
  t.notOk(
    match("10.0.1.2", "10.0.0.*"),
    "wildcard glob does not cross octet boundaries"
  );
  t.notOk(
    match("100.0.0.1", "10.0.0.*"),
    "wildcard glob does not match longer octets"
  );
  t.notOk(
    match("203.0.113.5", "2001:db8::/32"),
    "IPv6 rule does not match IPv4 client"
  );
  t.notOk(match("garbage", "9.9.9.9"), "non-IP input never matches");
  t.end();
});

tap.test(
  "cloud admin store is not synced while the default admin password is active",
  function (t) {
    var calls = [];
    function spyJsonRequest(url, options, callback) {
      calls.push({ url: url, body: options && options.body });
      if (callback) callback(null, { status: 200, data: {} });
    }
    var baseOpts = {
      supabaseUrl: "https://proj.test-supabase.local",
      supabaseAnonKey: "anon-key",
      jsonRequest: spyJsonRequest,
    };

    var defaultMgr = createAdminManager(
      Object.assign({ adminPassword: "ibossadmin" }, baseOpts)
    );
    defaultMgr.loadFromSupabase(function (err, loaded) {
      t.notOk(err, "loadFromSupabase does not error with the default secret");
      t.notOk(
        loaded,
        "loadFromSupabase refuses to sync with the default secret"
      );
    });
    defaultMgr.banIp("4.4.3.2", "test");
    t.equal(
      calls.length,
      0,
      "no Supabase RPC fires while the default password is active"
    );

    var customMgr = createAdminManager(
      Object.assign({ adminPassword: "a-real-secret-password" }, baseOpts)
    );
    customMgr.loadFromSupabase(function () {});
    t.equal(
      calls.length,
      1,
      "custom admin password enables cloud state loading"
    );
    t.ok(
      calls[0].url.indexOf("/rest/v1/rpc/ibossbad_admin_load") !== -1,
      "loading uses the admin_load RPC"
    );

    calls.length = 0;
    customMgr.banIp("4.4.3.2", "test");
    t.equal(
      calls.length,
      1,
      "state changes persist to Supabase with a custom password"
    );
    t.ok(
      calls[0].url.indexOf("/rest/v1/rpc/ibossbad_admin_save") !== -1,
      "persistence uses the admin_save RPC"
    );
    t.end();
  }
);

tap.test(
  "IP-keyed rate-limit state is pruned instead of growing without bound",
  function (t) {
    var mgr = createAdminManager({});
    var realNow = Date.now;

    mgr.checkRateLimit("1.1.1.1", null);
    t.equal(mgr.debugStateSizes().rateBuckets, 1, "rate bucket created");

    Date.now = function () {
      return realNow() + 200000;
    };
    try {
      mgr.state.revokedSessionIds["stale-sid"] =
        realNow() - 9 * 24 * 60 * 60 * 1000;
      mgr.state.revokedSessionIds["fresh-sid"] = realNow();
      mgr.checkRateLimit("2.2.2.2", null);
      var sizes = mgr.debugStateSizes();
      t.equal(
        sizes.rateBuckets,
        1,
        "stale rate buckets are pruned while fresh ones survive"
      );
      t.ok(
        !mgr.state.revokedSessionIds["stale-sid"],
        "revoked session entries older than the session TTL are pruned"
      );
      t.ok(
        mgr.state.revokedSessionIds["fresh-sid"],
        "recently revoked sessions are kept"
      );
    } finally {
      Date.now = realNow;
    }
    t.end();
  }
);

tap.test(
  "emulator sandbox only boots ROMs from same-origin messages",
  async function (t) {
    var handle = await startApp({ authRequired: false });
    t.teardown(function () {
      return stopApp(handle);
    });
    var res = await httpRequest(
      handle.port,
      "GET",
      "/emulator-sandbox",
      null,
      null
    );
    t.equal(res.status, 200, "sandbox page is served");
    t.ok(
      res.text.indexOf("ev.origin!==window.location.origin") !== -1,
      "message handler checks the sender origin"
    );
    t.ok(
      res.text.indexOf("window.location.origin);}catch") !== -1,
      "ready message is posted to the same origin instead of '*'"
    );
  }
);

tap.test(
  "static compression honors Accept-Encoding q=0 declines",
  async function (t) {
    var handle = await startApp({ authRequired: false });
    t.teardown(function () {
      return stopApp(handle);
    });

    var brotliDeclined = await httpRequest(
      handle.port,
      "GET",
      "/ui/app.js",
      null,
      {
        "Accept-Encoding": "br;q=0, gzip",
      }
    );
    t.equal(
      brotliDeclined.headers["content-encoding"],
      "gzip",
      "brotli is not used when the client declines it with q=0"
    );

    var gzipOnly = await httpRequest(handle.port, "GET", "/ui/app.js", null, {
      "Accept-Encoding": "gzip",
    });
    t.equal(gzipOnly.headers["content-encoding"], "gzip", "gzip still works");

    var brPreferred = await httpRequest(
      handle.port,
      "GET",
      "/ui/app.js",
      null,
      {
        "Accept-Encoding": "br, gzip",
      }
    );
    t.equal(
      brPreferred.headers["content-encoding"],
      "br",
      "brotli preferred when accepted equally"
    );

    var gzipPreferred = await httpRequest(
      handle.port,
      "GET",
      "/ui/app.js",
      null,
      { "Accept-Encoding": "br;q=0.4, gzip;q=0.9" }
    );
    t.equal(
      gzipPreferred.headers["content-encoding"],
      "gzip",
      "chooses the representation with the higher q-value"
    );

    var wildcard = await httpRequest(handle.port, "GET", "/ui/app.js", null, {
      "Accept-Encoding": "*;q=0.7",
    });
    t.equal(
      wildcard.headers["content-encoding"],
      "br",
      "uses Brotli when the wildcard accepts supported encodings"
    );

    var wildcardOverride = await httpRequest(
      handle.port,
      "GET",
      "/ui/app.js",
      null,
      { "Accept-Encoding": "*;q=0.7, br;q=0" }
    );
    t.equal(
      wildcardOverride.headers["content-encoding"],
      "gzip",
      "an explicit q=0 overrides wildcard acceptance for Brotli"
    );
  }
);

tap.test(
  "/api/status only exposes Supabase credentials to authenticated callers",
  async function (t) {
    var handle = await startApp({
      passcode: "testpass",
      supabaseUrl: "https://example.supabase.co",
      supabaseAnonKey: "test-anon-key",
    });
    t.teardown(function () {
      return stopApp(handle);
    });

    // Anonymous callers get the enabled flag but no project credentials.
    var anon = await httpRequest(handle.port, "GET", "/api/status", null, null);
    t.equal(anon.status, 200, "status is reachable anonymously");
    t.ok(anon.json.supabase, "status includes the supabase section");
    t.equal(
      anon.json.supabase.enabled,
      true,
      "enabled reflects that the instance is configured"
    );
    t.equal(
      anon.json.supabase.url,
      "",
      "unauthenticated response does not leak the project URL"
    );
    t.equal(
      anon.json.supabase.anonKey,
      "",
      "unauthenticated response does not leak the anon key"
    );

    // After a real passcode login the browser fallback flows get the values.
    var login = await httpRequest(handle.port, "POST", "/api/auth/passcode", {
      passcode: "testpass",
    });
    t.equal(login.status, 200, "real passcode login succeeds");
    var cookie = getCookie(login, "__ibossbad_session");
    t.ok(cookie, "login sets a session cookie");
    var authed = await httpRequest(handle.port, "GET", "/api/status", null, {
      cookie: cookie,
    });
    t.equal(authed.status, 200, "status works for authenticated callers");
    t.equal(
      authed.json.supabase.url,
      "https://example.supabase.co",
      "authenticated response includes the project URL"
    );
    t.equal(
      authed.json.supabase.anonKey,
      "test-anon-key",
      "authenticated response includes the anon key"
    );
  }
);
