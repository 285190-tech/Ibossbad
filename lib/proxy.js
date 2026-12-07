"use strict";

var parseUrl = require("./parse-url.js"),
  http = require("http"),
  https = require("https"),
  net = require("net"),
  _ = require("lodash"),
  contentTypes = require("./content-types.js"),
  publicIpPolicy = require("./public-ip-policy.js"),
  debug = require("debug")("unblocker:proxy");

var STRIP_REQUEST_HEADERS = [
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "cf-ew-via",
  "cf-worker",
  "cdn-loop",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-forwarded-protocol",
  "x-forwarded-ssl",
  "x-real-ip",
  "rndr-id",
  "x-render-origin-server",
  "true-client-ip",
  "via",
  "forwarded",
];

var INTERNAL_COOKIE_PREFIXES = ["__ibossbad_", "__unblocker_"];

var DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function sanitizeRequestHeaders(headers) {
  STRIP_REQUEST_HEADERS.forEach(function (header) {
    delete headers[header];
  });

  if (headers.cookie) {
    var filtered = headers.cookie
      .split(";")
      .map(function (part) {
        return part.trim();
      })
      .filter(function (part) {
        if (!part) return false;
        var eqIdx = part.indexOf("=");
        var name = eqIdx === -1 ? part : part.substr(0, eqIdx);
        return !INTERNAL_COOKIE_PREFIXES.some(function (prefix) {
          return name.indexOf(prefix) === 0;
        });
      });

    if (filtered.length) {
      headers.cookie = filtered.join("; ");
    } else {
      delete headers.cookie;
    }
  }

  if (!headers["user-agent"]) {
    headers["user-agent"] = DEFAULT_USER_AGENT;
  }
}

function proxy(config) {
  /**
   * Makes the outgoing request and relays it to the client, modifying it along the way if necessary
   */
  function proxyRequest(data, next) {
    debug("proxying %s %s", data.clientRequest.method, data.url);

    sanitizeRequestHeaders(data.headers);

    var middlewareHandledRequest = _.some(
      config.requestMiddleware,
      function (middleware) {
        middleware(data);
        return data.clientResponse.headersSent;
      }
    );

    if (!middlewareHandledRequest) {
      var uri = parseUrl(data.url);
      if (
        !uri ||
        !uri.hostname ||
        (uri.protocol !== "http:" && uri.protocol !== "https:") ||
        uri.auth
      ) {
        var invalidTarget = new Error(
          "Only HTTP/HTTPS URLs without credentials are supported."
        );
        invalidTarget.status = 400;
        return next(invalidTarget);
      }
      if (
        config.publicOnlyProxy &&
        uri &&
        net.isIP(uri.hostname) &&
        !publicIpPolicy.isPublicAddress(uri.hostname)
      ) {
        return next(publicIpPolicy.createAccessDeniedError(uri.hostname));
      }

      var options = {
        host: uri.hostname,
        port: uri.port,
        path: uri.path,
        method: data.clientRequest.method,
        headers: data.headers,
        maxHeaderSize: config.maxHeaderSize,
      };

      // set the agent for the request.
      if (uri.protocol == "http:" && config.httpAgent) {
        options.agent = config.httpAgent;
      }
      if (uri.protocol == "https:" && config.httpsAgent) {
        options.agent = config.httpsAgent;
      }

      // what protocol to use for outgoing connections.
      var proto = uri.protocol == "https:" ? https : http;

      debug("sending remote request: ", options);

      var nextCalled = false;
      var safeNext = function (err) {
        if (nextCalled) return;
        nextCalled = true;
        if (data.clientResponse.headersSent) {
          try {
            data.clientResponse.end();
          } catch (ex) {
            debug("error closing response stream: %s", ex.message);
          }
          return;
        }
        next(err);
      };

      // A client that goes away before the origin answers must not leave a
      // half-open upstream request behind: it would keep a socket (and the
      // target's bandwidth) occupied until the origin finally replied.
      data.clientResponse.on("close", function () {
        if (data.clientResponse.writableFinished) return;
        if (data.remoteRequest && !data.remoteResponse) {
          debug("client left before the origin responded; aborting upstream");
          try {
            data.remoteRequest.destroy();
          } catch (ex) {
            debug("error aborting upstream request: %s", ex.message);
          }
        }
      });

      if (
        data.clientRequest &&
        data.clientRequest.socket &&
        typeof data.clientRequest.socket.setNoDelay === "function"
      ) {
        data.clientRequest.socket.setNoDelay(true);
      }

      // Guard against origins that accept the connection and then never send
      // response headers: the socket (and the caller's request) would hang
      // forever. Only the time to the first byte is bounded - long-lived
      // streams (SSE, large downloads, long polling) are never cut off once
      // the response has started. Set PROXY_UPSTREAM_TIMEOUT_MS=0 to disable.
      var upstreamTimeoutMs = Number(config.upstreamTimeoutMs);
      if (!isFinite(upstreamTimeoutMs)) upstreamTimeoutMs = 120000;
      var upstreamTimer = null;
      var clearUpstreamTimer = function () {
        if (upstreamTimer) {
          clearTimeout(upstreamTimer);
          upstreamTimer = null;
        }
      };

      data.remoteRequest = proto.request(options, function (remoteResponse) {
        clearUpstreamTimer();
        data.remoteResponse = remoteResponse;
        data.remoteResponse.on("error", safeNext);
        proxyResponse(data);
      });

      if (typeof data.remoteRequest.setNoDelay === "function") {
        data.remoteRequest.setNoDelay(true);
      }
      data.remoteRequest.on("error", function (err) {
        clearUpstreamTimer();
        safeNext(err);
      });

      if (upstreamTimeoutMs > 0) {
        upstreamTimer = setTimeout(function () {
          upstreamTimer = null;
          if (data.remoteResponse) return;
          debug("upstream did not respond in time; aborting");
          try {
            data.remoteRequest.destroy(new Error("Upstream response timeout"));
          } catch (ex) {
            debug("error aborting timed-out upstream: %s", ex.message);
          }
        }, upstreamTimeoutMs);
        if (upstreamTimer.unref) upstreamTimer.unref();
      }

      data.clientRequest.on("aborted", function () {
        clearUpstreamTimer();
        if (data.remoteRequest) {
          data.remoteRequest.destroy();
        }
      });

      // pass along POST data & let the remote server know when we're done sending data
      data.stream.on("error", safeNext);
      data.stream.pipe(data.remoteRequest);
    }
  }

  function proxyResponse(data) {
    debug(
      "proxying %s response for %s",
      data.remoteResponse.statusCode,
      data.url
    );

    // make a copy of the headers to fiddle with
    data.headers = _.cloneDeep(data.remoteResponse.headers);

    debug("remote response headers", data.headers);

    // create a stream object for middleware to pipe from and overwrite
    data.stream = data.remoteResponse;

    data.contentType = contentTypes.getType(data);

    // Ensure same-origin CORS subresource requests through the proxy aren't
    // rejected by browser origin checks, without reflecting arbitrary
    // third-party or "null" origins into Access-Control-Allow-Origin.
    if (
      data.clientRequest.headers &&
      data.clientRequest.headers.origin !== undefined &&
      data.headers["access-control-allow-origin"] &&
      data.headers["access-control-allow-origin"] !== "*"
    ) {
      var reqOrigin = String(data.clientRequest.headers.origin || "").trim();
      var proxyOrigin = null;
      if (typeof data.clientRequest.thisSite === "function") {
        try {
          proxyOrigin = new global.URL(data.clientRequest.thisSite()).origin;
        } catch (_originErr) {
          proxyOrigin = null;
        }
      } else if (data.clientRequest.headers.host) {
        var reqIsTls = Boolean(
          data.clientRequest.protocol === "https" ||
            (data.clientRequest.socket && data.clientRequest.socket.encrypted)
        );
        proxyOrigin =
          (reqIsTls ? "https://" : "http://") + data.clientRequest.headers.host;
      }
      if (
        reqOrigin &&
        reqOrigin.toLowerCase() !== "null" &&
        proxyOrigin &&
        reqOrigin.toLowerCase() === proxyOrigin.toLowerCase()
      ) {
        data.headers["access-control-allow-origin"] = reqOrigin;
      } else {
        delete data.headers["access-control-allow-origin"];
        delete data.headers["access-control-allow-credentials"];
      }
      // The response header now depends on the request Origin, so caches must
      // key on it. Without Vary a shared cache could serve one origin's
      // allow-header to another origin and break (or wrongly permit) the fetch.
      var existingVary = data.headers["vary"];
      var varyParts = existingVary
        ? String(existingVary)
            .split(",")
            .map(function (part) {
              return part.trim();
            })
            .filter(Boolean)
        : [];
      if (
        !varyParts.some(function (part) {
          return part === "*" || part.toLowerCase() === "origin";
        })
      ) {
        varyParts.push("Origin");
      }
      data.headers["vary"] = varyParts.join(", ");
    }

    var middlewareHandledResponse = _.some(
      config.responseMiddleware,
      function (middleware) {
        middleware(data);
        return data.clientResponse.headersSent;
      }
    );

    // Emit __unblocker_origin AFTER responseMiddleware so cookies.js does not
    // rewrite its Path=/ to /proxy/<origin>/ (or strip it as an internal
    // cookie), keeping Referer-less root-relative asset recovery working.
    if (
      !middlewareHandledResponse &&
      config.enableOriginCookie &&
      contentTypes.html.includes(data.contentType) &&
      data.url
    ) {
      try {
        var pageOrigin = new global.URL(data.url).origin;
        var originCookieSecure = false;
        if (typeof data.clientRequest.thisSite === "function") {
          originCookieSecure =
            data.clientRequest.thisSite().indexOf("https://") === 0;
        } else {
          originCookieSecure = Boolean(
            data.clientRequest.protocol === "https" ||
              (data.clientRequest.socket && data.clientRequest.socket.encrypted)
          );
        }
        var originCookie =
          "__unblocker_origin=" +
          encodeURIComponent(pageOrigin) +
          "; Path=/; HttpOnly; SameSite=Lax" +
          (originCookieSecure ? "; Secure" : "");
        var existingSetCookie = data.headers["set-cookie"];
        if (Array.isArray(existingSetCookie)) {
          existingSetCookie.push(originCookie);
        } else if (existingSetCookie) {
          data.headers["set-cookie"] = [existingSetCookie, originCookie];
        } else {
          data.headers["set-cookie"] = [originCookie];
        }
      } catch (err) {
        debug("unable to set origin cookie: %s", err.message);
      }
    }

    // Once the response has started, a client disconnect must stop the
    // upstream transfer. pipe() only pauses the source when the destination
    // goes away, so without this an abandoned download keeps streaming (and
    // occupying its socket) until the origin finishes.
    data.clientResponse.on("close", function () {
      if (data.clientResponse.writableFinished) return;
      debug("client disconnected mid-response; aborting upstream transfer");
      try {
        data.remoteResponse.destroy();
      } catch (ex) {
        debug("error aborting upstream response: %s", ex.message);
      }
      if (data.stream && data.stream !== data.remoteResponse) {
        try {
          data.stream.destroy();
        } catch (ex) {
          // middleware transform already gone
        }
      }
    });

    if (!middlewareHandledResponse) {
      data.clientResponse.writeHead(
        data.remoteResponse.statusCode,
        data.headers
      );
      data.stream.on("error", function (err) {
        debug("response stream error: %s", err.message);
        try {
          data.clientResponse.end();
        } catch (ex) {
          // ignore
        }
      });
      data.stream.pipe(data.clientResponse);
    }
  }

  return proxyRequest;
}

proxy.sanitizeRequestHeaders = sanitizeRequestHeaders;
module.exports = proxy;
