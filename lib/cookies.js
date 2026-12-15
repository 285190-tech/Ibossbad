"use strict";

var parseUrl = require("./parse-url.js");
var libCookie = require("cookie");
var setCookie = require("set-cookie-parser");
var TLD = require("tld");
var Transform = require("stream").Transform;
var StringDecoder = require("string_decoder").StringDecoder;
var contentTypes = require("./content-types.js");
var debug = require("debug")("unblocker:cookies");
var _ = require("lodash");

/**
 * Forwards cookies on to client, rewriting domain and path to match site's "directory" on proxy server.
 *
 * Gets a bit hackey when switching protocols or subdomains - cookies are copied over to the new "directory" but flags such as httponly and expires are lost and path is reset to site root
 *
 * Todo: consider creating an extra cookie to hold flags for other cookies when switching protocols or subdomains
 *
 * @param config
 */

var INTERNAL_COOKIE_PREFIXES = ["__ibossbad_", "__unblocker_"];

function isInternalCookieName(name) {
  var trimmed = String(name || "").trim();
  return INTERNAL_COOKIE_PREFIXES.some(function (prefix) {
    return trimmed.indexOf(prefix) === 0;
  });
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isHttpTargetUri(uri) {
  return Boolean(
    uri &&
      (uri.protocol === "http:" || uri.protocol === "https:") &&
      uri.host &&
      uri.hostname
  );
}

function cookies(config) {
  var REDIRECT_QUERY_PARAM = "__proxy_cookies_to";
  var HANDOFF_MARKER_PARAM = "__unblocker_cookie_handoff";
  var HANDOFF_MARKER_VALUE = "ibossbad-cookie-handoff-v1";

  function markCookieHandoff(rawTarget) {
    try {
      var marked = new URL(rawTarget);
      marked.searchParams.set(HANDOFF_MARKER_PARAM, HANDOFF_MARKER_VALUE);
      return marked.href;
    } catch (_err) {
      return rawTarget;
    }
  }

  function getProxiedRefererTarget(data) {
    var request = data.clientRequest;
    var rawReferer = request && request.headers && request.headers.referer;
    if (!rawReferer || typeof request.thisHost !== "function") return null;
    try {
      var ref = new URL(rawReferer);
      if (ref.host.toLowerCase() !== String(request.thisHost()).toLowerCase()) {
        return null;
      }
      if (ref.pathname.indexOf(config.prefix + "http") !== 0) return null;
      var target =
        ref.pathname.substr(config.prefix.length) + (ref.search || "");
      target = target.replace(/^(https?:\/)([^/])/i, "$1/$2");
      var targetUrl = new URL(target);
      if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
        return null;
      }
      return targetUrl;
    } catch (_err) {
      return null;
    }
  }

  // normally we do nothing here, but when the user is switching protocols or subdomains, the handleResponse function
  // will rewrite the links to start with the old protocol & domain (so that we get sent the cookies), and then it
  // will copy the old cookies to the new path
  function redirectCookiesWith(data) {
    var uri = parseUrl(data.url, true); // true = parseQueryString
    var handoffMarker = uri.query && uri.query[HANDOFF_MARKER_PARAM];
    if (handoffMarker === HANDOFF_MARKER_VALUE) {
      try {
        var cleanTarget = new URL(data.url);
        cleanTarget.searchParams.delete(HANDOFF_MARKER_PARAM);
        data.url = cleanTarget.href;
        uri = parseUrl(data.url, true);
      } catch (_err) {
        // Leave an invalid URL for the proxy's normal URL validation.
      }
    }
    var rawTarget = uri.query && uri.query[REDIRECT_QUERY_PARAM];

    // Dynamic fetch/XHR/form navigations do not pass through the HTML link
    // rewriter. If one switches between proxied sibling hosts, first route it
    // through the source host so its path-scoped cookies can be copied using
    // the same-origin handoff already used for ordinary links.
    if (!rawTarget && handoffMarker !== HANDOFF_MARKER_VALUE) {
      var sourceTarget = getProxiedRefererTarget(data);
      var destination = parseUrl(data.url);
      var sourceSite = sourceTarget && TLD.registered(sourceTarget.hostname);
      var destinationSite = destination && TLD.registered(destination.hostname);
      // Only use a browser top-level safe navigation for this bridge. A 302
      // would turn POSTs into GETs and discard the login/form body, while
      // fetch/XHR callers cannot render an interstitial challenge page.
      var request = data.clientRequest;
      var isTopLevelGet = Boolean(
        request &&
          String(request.method || "").toUpperCase() === "GET" &&
          request.headers &&
          request.headers["sec-fetch-mode"] === "navigate"
      );
      if (
        isTopLevelGet &&
        sourceTarget &&
        isHttpTargetUri(sourceTarget) &&
        isHttpTargetUri(destination) &&
        sourceTarget.origin !== new URL(data.url).origin &&
        sourceSite &&
        sourceSite === destinationSite &&
        data.clientResponse &&
        typeof data.clientResponse.redirectTo === "function"
      ) {
        var finalTarget = markCookieHandoff(data.url);
        var bridge = new URL(
          destination.pathname + (destination.search || ""),
          sourceTarget.origin
        );
        bridge.searchParams.set(REDIRECT_QUERY_PARAM, finalTarget);
        if (
          data.clientRequest &&
          typeof data.clientRequest.resume === "function"
        ) {
          data.clientRequest.resume();
        }
        data.clientResponse.redirectTo(bridge.href);
        return;
      }
    }

    if (typeof rawTarget === "string" && rawTarget) {
      var nextUri = parseUrl(rawTarget);
      if (!isHttpTargetUri(uri) || !isHttpTargetUri(nextUri)) {
        return;
      }
      var currentTld = TLD.registered(uri.hostname);
      var nextTld = TLD.registered(nextUri.hostname);
      // Only copy cookies across the same registrable domain so a crafted
      // link cannot exfiltrate cookies to an unrelated site or open-redirect.
      if (!currentTld || !nextTld || currentTld !== nextTld) {
        return;
      }
      debug("copying cookies from %s to %s", data.url, rawTarget);
      var parsedCookies = libCookie.parse(
        (data.headers && data.headers.cookie) || ""
      );
      var secureProxy = isSecureClientRequest(data.clientRequest);
      var setCookieHeaders = Object.keys(parsedCookies)
        .filter(function (name) {
          return !isInternalCookieName(name);
        })
        .map(function (name) {
          var value = parsedCookies[name];
          return libCookie.serialize(name, value, {
            path: config.prefix + nextUri.protocol + "//" + nextUri.host + "/",
            secure: secureProxy && nextUri.protocol === "https:",
          });
        });
      if (
        data.clientRequest &&
        typeof data.clientRequest.resume === "function"
      ) {
        data.clientRequest.resume();
      }
      data.clientResponse.redirectTo(markCookieHandoff(rawTarget), {
        "set-cookie": setCookieHeaders,
      });
    }

    // todo: copy cookies over from clientRequest when the remote server sends a 3xx redirect to a differnet protocol / subdomain
  }

  // normally libCookie.serialize passes values through encodeURIComponent, but a custom encoder may be provided to prevent that
  // see https://www.npmjs.com/package/cookie#encode
  function noChange(value) {
    return value;
  }

  function isSecureClientRequest(request) {
    if (!request) return false;
    if (typeof request.thisSite === "function") {
      try {
        return /^https:/i.test(request.thisSite());
      } catch (_e) {
        // Fall back to the request headers/socket if this helper fails.
      }
    }

    // Forwarded headers are only honored from a configured trusted proxy;
    // otherwise a client could flip the Secure flag on its own cookies.
    var trustedPeer = Boolean(
      typeof config.isTrustedPeer === "function" &&
        config.isTrustedPeer(request)
    );
    if (trustedPeer) {
      var forwardedProto =
        request.headers &&
        (request.headers["x-forwarded-proto"] ||
          request.headers["x-forwarded-protocol"] ||
          request.headers["X-Forwarded-Protocol"]);
      if (forwardedProto) {
        return forwardedProto.split(",")[0].trim().toLowerCase() === "https";
      }
      if (
        request.headers &&
        String(request.headers["x-forwarded-ssl"] || "").toLowerCase() === "on"
      ) {
        return true;
      }
    }
    if (request.protocol) {
      return String(request.protocol).toLowerCase() === "https";
    }
    var socket = request.socket || request.connection;
    return Boolean(socket && socket.encrypted);
  }

  function rewriteCookiesAndLinks(data) {
    var uri = parseUrl(data.url);
    var nextUri;

    // this is set by the redirect middleware in the case of a 3xx redirect
    if (data.redirectUrl) {
      nextUri = parseUrl(data.redirectUrl);
    }

    // first update any set-cookie headers to ensure the path is prefixed with the site
    var secureProxy = isSecureClientRequest(data.clientRequest);
    var cookies = setCookie.parse(data, {
      decodeValues: false, // normally it calls decodeURIComponent on each value - but we want to just pass them along unchanged in this case.
    });
    if (cookies.length) {
      debug("remaping set-cookie headers");
      var targetUri = nextUri || uri;
      var rewritten = [];
      cookies.forEach(function (cookie) {
        // Never let an upstream origin set or shadow internal proxy auth or
        // origin-tracking cookies (e.g. __ibossbad_session, __ibossbad_admin,
        // __unblocker_origin) under a more specific path.
        if (isInternalCookieName(cookie.name)) {
          return;
        }
        var rawPath = cookie.path || "/";
        if (rawPath.charAt(0) !== "/") {
          rawPath = "/" + rawPath;
        }
        cookie.path =
          config.prefix + targetUri.protocol + "//" + targetUri.host + rawPath;
        delete cookie.domain;
        // Keep Secure only when both the proxy and target use HTTPS, so browser-
        // enforced __Secure- and SameSite=None cookies work without forwarding
        // secure cookies to an upstream HTTP connection.
        if (!secureProxy || targetUri.protocol !== "https:") {
          delete cookie.secure;
        }
        cookie.encode = noChange;
        rewritten.push(libCookie.serialize(cookie.name, cookie.value, cookie));
      });
      if (rewritten.length) {
        data.headers["set-cookie"] = rewritten;
      } else {
        delete data.headers["set-cookie"];
      }
    }

    if (data.redirectUrl && isHttpTargetUri(nextUri)) {
      var diffProto = nextUri.protocol != uri.protocol;
      var diffHost = nextUri.hostname != uri.hostname;
      var nextTld = TLD.registered(nextUri.hostname);
      var currentTld = TLD.registered(uri.hostname);
      // if protocol or hostname are changing, but the registered tld is the same, copy the cookies over to the new "path"
      // TLD.registered() returns null for IP literals, "localhost" and
      // unknown suffixes; null == null must not count as "same site",
      // otherwise a redirect between two unrelated private hosts would leak
      // the first host's cookies to the second.
      if (
        (diffProto || diffHost) &&
        nextTld &&
        currentTld &&
        nextTld == currentTld
      ) {
        debug("copying cookies from %s to %s", data.url, data.redirectUrl);

        // Read client cookies while stripping internal proxy auth/origin
        // cookies so HttpOnly __ibossbad_* session/admin tokens are never
        // re-emitted without HttpOnly into document.cookie on proxied paths.
        var rawCookieHeader =
          (data.clientRequest &&
            data.clientRequest.headers &&
            data.clientRequest.headers.cookie) ||
          "";
        var oldCookies = libCookie.parse(rawCookieHeader);
        var oldSetCookieHeaders = Object.create(null);
        Object.keys(oldCookies).forEach(function (name) {
          if (isInternalCookieName(name)) return;
          oldSetCookieHeaders[name] = libCookie.serialize(
            name,
            oldCookies[name],
            {
              path:
                config.prefix + nextUri.protocol + "//" + nextUri.host + "/",
              secure: secureProxy && nextUri.protocol === "https:",
            }
          );
        });

        // but, if we have a new cookie with the same name as an old one, delete the old one
        cookies.forEach(function (cookie) {
          delete oldSetCookieHeaders[cookie.name];
        });

        // finally, append the remaining old cookie headers to any existing set-cookie headers in the response
        var copiedHeaders = _.values(oldSetCookieHeaders);
        if (copiedHeaders.length) {
          data.headers["set-cookie"] = (
            data.headers["set-cookie"] || []
          ).concat(copiedHeaders);
        }
      }
    }

    // takes a link that switches protocol and/or subdomain and makes it first go through the cookie handler on the current protocol/sub and then redirect with the cookies coppied over
    function updateLink(proxiedUrl, url /*, subdomain*/) {
      var next_uri = parseUrl(url);
      if (next_uri.protocol != uri.protocol || next_uri.host != uri.host) {
        // rewrite the url - we want the old proto and domain, but the new path just in case there are any cookies that are limited to that sub-path (although they won't be on the new protodomain...)
        var cookieProxiedUrl =
          config.prefix +
          uri.protocol +
          "//" +
          uri.host +
          next_uri.pathname +
          "?" +
          REDIRECT_QUERY_PARAM +
          "=" +
          encodeURIComponent(url);
        debug(
          "rewriting link from %s to %s in order to allow cookies to be copied over to new path",
          proxiedUrl,
          cookieProxiedUrl
        );
        return cookieProxiedUrl;
      } else {
        // if neither the proto nor the host have changed, just replace it with the same string
        return proxiedUrl;
      }
    }

    // next scan the links for anything that switches subdomain or protocol (if this is a content-type that we want to process
    // Only possible for targets that have a registrable domain: for IP
    // literals / localhost / unknown suffixes TLD.registered() is null and
    // building the pattern from it would match any URL containing "null".
    var tld = TLD.registered(uri.hostname);
    if (contentTypes.shouldProcess(config, data) && tld) {
      var RE_PROTO_SUBDOMAIN_URL = new RegExp(
        escapeRegExp(config.prefix) +
          "(https?://(?:[a-z0-9-]+\\.)*" +
          escapeRegExp(tld) +
          "(?::\\d+)?(?=[/?#&'\") \\\\]|$)[^'\") \\\\]*)",
        "ig"
      );

      data.stream = data.stream.pipe(
        (function () {
          var decoder = new StringDecoder("utf8");
          return new Transform({
            decodeStrings: false,
            transform: function (chunk, encoding, next) {
              var text =
                typeof chunk === "string" ? chunk : decoder.write(chunk);
              this.push(text.replace(RE_PROTO_SUBDOMAIN_URL, updateLink));
              next();
            },
            flush: function (next) {
              var tail = decoder.end();
              if (tail) {
                this.push(tail.replace(RE_PROTO_SUBDOMAIN_URL, updateLink));
              }
              next();
            },
          });
        })()
      );
    }
  }

  return {
    handleRequest: redirectCookiesWith,
    handleResponse: rewriteCookiesAndLinks,
  };
}

cookies.isInternalCookieName = isInternalCookieName;
cookies.rewriteSetCookieHeader = function rewriteSetCookieHeader(
  rawHeader,
  prefix,
  targetUri,
  secureProxy
) {
  var parsed = setCookie.parse([rawHeader], { decodeValues: false });
  if (!parsed.length) return null;
  var cookie = parsed[0];
  if (!cookie || !cookie.name || isInternalCookieName(cookie.name)) {
    return null;
  }
  var rawPath = cookie.path || "/";
  if (rawPath.charAt(0) !== "/") {
    rawPath = "/" + rawPath;
  }
  cookie.path =
    (prefix || "/proxy/") +
    targetUri.protocol +
    "//" +
    targetUri.host +
    rawPath;
  delete cookie.domain;
  if (!secureProxy || targetUri.protocol !== "https:") {
    delete cookie.secure;
  }
  cookie.encode = function (val) {
    return val;
  };
  return libCookie.serialize(cookie.name, cookie.value, cookie);
};

module.exports = cookies;
