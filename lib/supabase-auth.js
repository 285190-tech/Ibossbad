"use strict";

// Verifies Supabase-issued access tokens (JWTs) by signature.
//
// Supabase signs access tokens with RS256 and publishes the matching public
// keys at <project-url>/auth/v1/.well-known/jwks.json. Decoding the payload
// without verifying the signature lets anyone mint a token for any user id or
// email, so this module never trusts payload claims on their own: the
// signature is verified against cached JWKS keys first, and only then are
// issuer/expiry/subject sanity checks applied.

var crypto = require("crypto");

var JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
var KID_REFRESH_COOLDOWN_MS = 30 * 1000;
var CLOCK_SKEW_SEC = 5;
var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function base64UrlDecodeToString(segment) {
  var normalized = String(segment).replace(/-/g, "+").replace(/_/g, "/");
  while (normalized.length % 4 !== 0) {
    normalized += "=";
  }
  return Buffer.from(normalized, "base64").toString("utf8");
}

function base64UrlDecodeToBuffer(segment) {
  var normalized = String(segment).replace(/-/g, "+").replace(/_/g, "/");
  while (normalized.length % 4 !== 0) {
    normalized += "=";
  }
  return Buffer.from(normalized, "base64");
}

function decodeJwtStructure(token) {
  if (!token || typeof token !== "string") return null;
  var parts = token.split(".");
  if (parts.length !== 3) return null;
  if (!parts[0] || !parts[1] || !parts[2]) return null;
  try {
    var header = JSON.parse(base64UrlDecodeToString(parts[0]));
    var payload = JSON.parse(base64UrlDecodeToString(parts[1]));
    if (
      !header ||
      typeof header !== "object" ||
      Array.isArray(header) ||
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      return null;
    }
    return {
      header: header,
      payload: payload,
      signingInput: parts[0] + "." + parts[1],
      signature: parts[2],
    };
  } catch (_err) {
    return null;
  }
}

function toPlainKeyObject(jwk) {
  return crypto.createPublicKey({ format: "jwk", key: jwk });
}

/**
 * Creates an async token verifier: verifySupabaseAccessToken(token) -> claims|null
 *
 * @param {object} opts
 * @param {string} opts.supabaseUrl Project URL whose /auth/v1 issues the tokens.
 * @param {function(string):Promise<object>} opts.getJson Resolves parsed JSON for a URL.
 *        Used to fetch the JWKS document; must reject on transport/HTTP errors.
 */
function createJwksTokenVerifier(opts) {
  opts = opts || {};
  var getJson = opts.getJson;
  var issuerBase = String(opts.supabaseUrl || "").replace(/\/+$/, "");
  if (!issuerBase || typeof getJson !== "function") {
    throw new TypeError(
      "createJwksTokenVerifier requires supabaseUrl and a getJson function."
    );
  }
  var jwksUrl = issuerBase + "/auth/v1/.well-known/jwks.json";

  var cache = {
    keys: null,
    fetchedAt: 0,
    lastAttemptAt: 0,
    inflight: null,
  };

  function fetchKeys() {
    if (cache.inflight) return cache.inflight;
    cache.lastAttemptAt = Date.now();
    var reqPromise = Promise.resolve()
      .then(function () {
        return getJson(jwksUrl);
      })
      .then(function (doc) {
        var keys = doc && Array.isArray(doc.keys) ? doc.keys : null;
        if (!keys || !keys.length) {
          throw new Error("JWKS document contained no keys.");
        }
        cache.keys = keys;
        cache.fetchedAt = Date.now();
        return keys;
      })
      .catch(function (err) {
        // Tolerate a JWKS outage by reusing the last good key set; signature
        // verification still applies, so a stale cache is safe to keep using.
        if (cache.keys) return cache.keys;
        throw err;
      })
      .then(
        function (result) {
          if (cache.inflight === reqPromise) cache.inflight = null;
          return result;
        },
        function (err) {
          if (cache.inflight === reqPromise) cache.inflight = null;
          throw err;
        }
      );
    cache.inflight = reqPromise;
    return reqPromise;
  }

  function pickSigningKey(keys, header) {
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (!key || key.kty !== "RSA") continue;
      if (key.use && key.use !== "sig") continue;
      if (header.kid) {
        if (key.kid === header.kid) return key;
        continue;
      }
      return key;
    }
    return null;
  }

  function verifySignature(struct, key) {
    try {
      var publicKey = toPlainKeyObject(key);
      var verifier = crypto.createVerify("RSA-SHA256");
      verifier.update(struct.signingInput);
      return verifier.verify(
        publicKey,
        base64UrlDecodeToBuffer(struct.signature)
      );
    } catch (_err) {
      return false;
    }
  }

  return async function verifySupabaseAccessToken(token) {
    var struct = decodeJwtStructure(token);
    if (!struct) return null;
    // Only accept the algorithm Supabase actually issues. This rejects
    // "alg":"none" and HS256 downgrade forgeries in one place.
    if (String(struct.header.alg || "").toUpperCase() !== "RS256") return null;

    var keys;
    var usedCache = Boolean(
      cache.keys && Date.now() - cache.fetchedAt < JWKS_CACHE_TTL_MS
    );
    try {
      keys = usedCache ? cache.keys : await fetchKeys();
    } catch (_err) {
      return null;
    }
    var key = pickSigningKey(keys, struct.header);
    // Support routine JWKS key rotation by forcing one refresh on an unknown
    // kid, bounded by a cooldown so forged random-kid tokens cannot spam the
    // JWKS endpoint.
    if (
      !key &&
      usedCache &&
      struct.header.kid &&
      Date.now() - cache.lastAttemptAt >= KID_REFRESH_COOLDOWN_MS
    ) {
      try {
        keys = await fetchKeys();
        key = pickSigningKey(keys, struct.header);
      } catch (_err) {
        return null;
      }
    }
    if (!key) return null;
    if (!verifySignature(struct, key)) return null;

    var payload = struct.payload;
    if (!payload || typeof payload.sub !== "string") return null;
    var nowSec = Date.now() / 1000;
    if (typeof payload.exp !== "number" || nowSec > payload.exp) {
      return null;
    }
    // "nbf" (not before) is honored so a token that was issued for a future
    // window cannot be replayed early.
    if (
      typeof payload.nbf === "number" &&
      nowSec + CLOCK_SKEW_SEC < payload.nbf
    ) {
      return null;
    }
    // The issuer must be exactly the configured project's auth endpoint.
    // A prefix test accepted "https://project.supabase.co.evil.example" and
    // similar look-alike hosts.
    if (payload.iss !== undefined && payload.iss !== null) {
      var iss = String(payload.iss).replace(/\/+$/, "");
      if (iss !== issuerBase && iss !== issuerBase + "/auth/v1") return null;
    }
    // Supabase access tokens carry aud "authenticated" (or a list containing
    // it). Reject tokens minted for another audience.
    if (payload.aud !== undefined && payload.aud !== null) {
      var audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (
        !audiences.some(function (aud) {
          return String(aud) === "authenticated";
        })
      ) {
        return null;
      }
    }
    if (!UUID_RE.test(payload.sub)) return null;
    return payload;
  };
}

module.exports = {
  createJwksTokenVerifier: createJwksTokenVerifier,
  decodeJwtStructure: decodeJwtStructure,
};
