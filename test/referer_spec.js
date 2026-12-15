"use strict";

var referer = require("../lib/referer.js");
var test = require("tap").test;

test("should correctly rewrite referers", function (t) {
  var expected = "http://foobar.com/proxy/a";
  var data = {
    url: "http://foobar.com/b",
    headers: {
      referer: "http://localhost:8080/proxy/" + expected,
    },
  };
  referer({
    prefix: "/proxy/",
  })(data);
  t.equal(data.headers.referer, expected);
  t.end();
});

test("rewrites Sec-Fetch-Site to reflect the upstream request relationship", function (t) {
  var middleware = referer({ prefix: "/proxy/" });
  var proxiedPage = {
    url: "https://www.altgenator.com/cdn-cgi/challenge-platform/verify",
    headers: {
      referer:
        "https://proxy.example/proxy/https://www.altgenator.com/generator",
      origin: "https://proxy.example",
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    },
  };

  middleware(proxiedPage);
  t.equal(
    proxiedPage.headers["sec-fetch-site"],
    "same-origin",
    "same-origin proxied challenge requests remain same-origin upstream"
  );
  t.equal(
    proxiedPage.headers.origin,
    "https://www.altgenator.com",
    "Origin is still rewritten to the upstream origin"
  );
  t.equal(
    proxiedPage.headers["sec-fetch-mode"],
    "cors",
    "other Fetch Metadata headers are preserved"
  );

  var crossSiteFrame = {
    url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/frame",
    headers: {
      referer:
        "https://proxy.example/proxy/https://www.altgenator.com/generator",
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "iframe",
    },
  };
  middleware(crossSiteFrame);
  t.equal(
    crossSiteFrame.headers["sec-fetch-site"],
    "cross-site",
    "a proxied Cloudflare frame is not misreported as same-origin"
  );

  var siblingSubdomain = {
    url: "https://www.altgenator.com/asset.js",
    headers: {
      referer: "https://proxy.example/proxy/https://altgenator.com/",
      "sec-fetch-site": "same-origin",
    },
  };
  middleware(siblingSubdomain);
  t.equal(
    siblingSubdomain.headers["sec-fetch-site"],
    "same-site",
    "same-site upstream subdomains are distinguished from same-origin"
  );
  t.end();
});

test("does not forward a false same-origin fetch hint without an initiator", function (t) {
  var middleware = referer({ prefix: "/proxy/" });
  var navigation = {
    url: "https://www.altgenator.com/",
    headers: {
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "navigate",
      "sec-fetch-user": "?1",
    },
  };
  middleware(navigation);
  t.equal(navigation.headers["sec-fetch-site"], "none");

  var resource = {
    url: "https://www.altgenator.com/image.png",
    headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "no-cors" },
  };
  middleware(resource);
  t.notOk(
    resource.headers["sec-fetch-site"],
    "drops the proxy-origin relationship when upstream initiator is unknown"
  );
  t.end();
});
