"use strict";

var parseUrl = require("./parse-url.js");
var TLD = require("tld");
var debug = require("debug")("proxyReferer");

function fetchSiteFor(targetUrl, initiatorUrl) {
  try {
    var target = new URL(targetUrl);
    var initiator = new URL(initiatorUrl);
    if (target.origin === initiator.origin) return "same-origin";
    if (target.protocol === initiator.protocol) {
      var targetSite = TLD.registered(target.hostname);
      var initiatorSite = TLD.registered(initiator.hostname);
      if (targetSite && targetSite === initiatorSite) return "same-site";
    }
    return "cross-site";
  } catch (_err) {
    return null;
  }
}

module.exports = function (config) {
  // Default the prefix when used standalone (redirects.js does the same);
  // dereferencing config.prefix unconditionally crashed on bare require.
  var prefix = (config && config.prefix) || "/proxy/";
  function proxyReferer(data) {
    // overwrite the referer with the correct referer
    if (data.headers.referer) {
      var uri = parseUrl(data.headers.referer);
      if (uri.path && uri.path.substr(0, prefix.length) == prefix) {
        var ref = uri.path.substr(prefix.length);
        ref = ref.replace(/^(https?:\/)([^/])/i, "$1/$2");
        debug("rewriting referer from %s to %s", data.headers.referer, ref);
        data.headers.referer = ref;
      }
    }

    // Browsers see every proxied page and resource as same-origin with the
    // proxy host. Forwarding that Sec-Fetch-Site value unchanged gives the
    // upstream an impossible combination (for example, same-origin metadata
    // with a Referer from another site), which can break anti-abuse checks and
    // challenge flows. Recompute it against the real upstream URL and the
    // rewritten Referer instead.
    if (data.headers["sec-fetch-site"] && data.url) {
      var fetchSite = data.headers.referer
        ? fetchSiteFor(data.url, data.headers.referer)
        : null;
      if (fetchSite) {
        data.headers["sec-fetch-site"] = fetchSite;
      } else if (
        !data.headers.referer &&
        data.headers["sec-fetch-mode"] === "navigate" &&
        data.headers["sec-fetch-user"] === "?1"
      ) {
        data.headers["sec-fetch-site"] = "none";
      } else if (!data.headers.referer) {
        // Without an initiator URL, the proxy-origin value cannot safely be
        // represented as an upstream relationship. Omit the misleading hint.
        delete data.headers["sec-fetch-site"];
      }
    }

    // rewrite Origin header to match target site so POST/fetch/WebSocket requests pass origin checks
    if (data.headers.origin && data.url) {
      try {
        var target = new global.URL(data.url);
        if (data.headers.origin !== "null") {
          data.headers.origin = target.origin;
        }
      } catch (err) {
        debug("unable to rewrite origin: %s", err.message);
      }
    }
  }

  return proxyReferer;
};
