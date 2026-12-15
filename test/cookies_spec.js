"use strict";

var test = require("tap").test,
  utils = require("./test_utils.js"),
  getData = utils.getData,
  cookies = require("../lib/cookies.js"),
  PassThrough = require("stream").PassThrough,
  concat = require("concat-stream");

test("dynamic same-site subdomain requests hand off proxy-scoped cookies", function (t) {
  var instance = cookies({ prefix: "/proxy/", processContentTypes: [] });
  var redirectedTo = null;
  var resumeCount = 0;
  var data = getData();
  data.url = "https://auth.altgenator.com/login?next=%2F";
  data.clientRequest = {
    method: "GET",
    headers: {
      referer:
        "https://proxy.example/proxy/https://www.altgenator.com/generator",
      "sec-fetch-mode": "navigate",
    },
    thisHost: function () {
      return "proxy.example";
    },
    resume: function () {
      resumeCount++;
    },
  };
  data.clientResponse = {
    redirectTo: function (target) {
      redirectedTo = target;
    },
  };

  instance.handleRequest(data);
  t.equal(
    resumeCount,
    1,
    "the original request body is drained before redirect"
  );
  var bridge = new URL(redirectedTo);
  t.equal(bridge.hostname, "www.altgenator.com");
  t.equal(bridge.pathname, "/login");
  var destination = new URL(bridge.searchParams.get("__proxy_cookies_to"));
  t.equal(destination.hostname, "auth.altgenator.com");
  t.equal(destination.searchParams.get("next"), "/");
  t.equal(
    destination.searchParams.get("__unblocker_cookie_handoff"),
    "ibossbad-cookie-handoff-v1",
    "the final request is marked so it cannot re-enter the bridge"
  );
  t.end();
});

test("sibling-host handoff never rewrites POST or fetch requests", function (t) {
  [
    { method: "POST", mode: "navigate" },
    { method: "GET", mode: "cors" },
  ].forEach(function (scenario) {
    var instance = cookies({ prefix: "/proxy/", processContentTypes: [] });
    var redirected = false;
    var data = getData();
    data.url = "https://auth.altgenator.com/login";
    data.clientRequest = {
      method: scenario.method,
      headers: {
        referer:
          "https://proxy.example/proxy/https://www.altgenator.com/generator",
        "sec-fetch-mode": scenario.mode,
      },
      thisHost: function () {
        return "proxy.example";
      },
      resume: function () {},
    };
    data.clientResponse = {
      redirectTo: function () {
        redirected = true;
      },
    };

    instance.handleRequest(data);
    t.notOk(
      redirected,
      scenario.method + " " + scenario.mode + " is not bridged"
    );
    t.equal(data.url, "https://auth.altgenator.com/login");
  });
  t.end();
});

test("same-site cookie handoff sets sibling-path cookies and strips its marker", function (t) {
  var instance = cookies({ prefix: "/proxy/", processContentTypes: [] });
  var redirectResult;
  var transfer = getData();
  transfer.url =
    "https://www.altgenator.com/login?__proxy_cookies_to=" +
    encodeURIComponent(
      "https://auth.altgenator.com/login?__unblocker_cookie_handoff=ibossbad-cookie-handoff-v1"
    );
  transfer.headers.cookie = "cf_clearance=challenge-token";
  transfer.clientRequest = {
    headers: {
      referer: "https://proxy.example/proxy/https://www.altgenator.com/",
    },
    protocol: "https",
    thisSite: function () {
      return "https://proxy.example/proxy/";
    },
    resume: function () {},
  };
  transfer.clientResponse = {
    redirectTo: function (target, headers) {
      redirectResult = { target: target, headers: headers };
    },
  };

  instance.handleRequest(transfer);
  var finalTarget = new URL(redirectResult.target);
  t.equal(finalTarget.hostname, "auth.altgenator.com");
  t.equal(
    finalTarget.searchParams.get("__unblocker_cookie_handoff"),
    "ibossbad-cookie-handoff-v1"
  );
  t.match(
    redirectResult.headers["set-cookie"][0],
    /cf_clearance=challenge-token; Path=\/proxy\/https:\/\/auth\.altgenator\.com\//,
    "the challenge cookie is scoped to the sibling's proxy path"
  );

  var finalRequest = getData();
  finalRequest.url = redirectResult.target;
  finalRequest.headers.cookie = "cf_clearance=challenge-token";
  finalRequest.clientRequest = {
    headers: {
      referer: "https://proxy.example/proxy/https://www.altgenator.com/",
    },
    thisHost: function () {
      return "proxy.example";
    },
  };
  var unexpectedRedirect = false;
  finalRequest.clientResponse = {
    redirectTo: function () {
      unexpectedRedirect = true;
    },
  };
  instance.handleRequest(finalRequest);
  t.equal(
    finalRequest.url,
    "https://auth.altgenator.com/login",
    "the internal handoff marker is removed before reaching the upstream"
  );
  t.notOk(unexpectedRedirect, "the marked final request does not loop");
  t.end();
});

test("should copy cookies and redirect in response to a __proxy_cookies_to query param", function (t) {
  t.plan(2);
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.url += "?__proxy_cookies_to=https%3A%2F%2Fexample.com%2F";
  data.headers.cookie = "one=1; two=2; three=3";
  data.clientResponse = {
    redirectTo: function (path, headers) {
      var expectedPath =
        "https://example.com/?__unblocker_cookie_handoff=ibossbad-cookie-handoff-v1";
      var expectedHeaders = {
        "set-cookie": [
          "one=1; Path=/proxy/https://example.com/",
          "two=2; Path=/proxy/https://example.com/",
          "three=3; Path=/proxy/https://example.com/",
        ],
      };
      t.equal(path, expectedPath);
      t.same(headers, expectedHeaders);
      t.end();
    },
  };
  instance.handleRequest(data);
});

test("should rewrite set-cookie paths", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.headers["set-cookie"] = ["one=1", "two=2; path=/", "three=3; path=/foo"];
  instance.handleResponse(data);
  var expected = [
    "one=1; Path=/proxy/http://example.com/",
    "two=2; Path=/proxy/http://example.com/",
    "three=3; Path=/proxy/http://example.com/foo",
  ];
  var actual = data.headers["set-cookie"];
  t.same(actual, expected);
  t.end();
});

test("should preserve Secure captcha cookies on HTTPS proxy pages", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.url = "https://www.google.com/recaptcha/api2/anchor";
  data.clientRequest.protocol = "https";
  data.headers["set-cookie"] = [
    "__Secure-3PAPISID=challenge-token; Domain=.google.com; Path=/; Secure; HttpOnly; SameSite=None",
  ];

  instance.handleResponse(data);
  var rewritten = data.headers["set-cookie"][0];
  t.match(rewritten, /Path=\/proxy\/https:\/\/www\.google\.com\//);
  t.match(rewritten, /; Secure(?:;|$)/i);
  t.match(rewritten, /; HttpOnly(?:;|$)/i);
  t.match(rewritten, /; SameSite=None(?:;|$)/i);
  t.end();
});

test("should keep copied challenge cookies Secure across HTTPS subdomain redirects", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.url = "https://www.google.com/recaptcha/";
  data.redirectUrl = "https://accounts.google.com/recaptcha/";
  data.clientRequest.protocol = "https";
  data.clientRequest.headers = { cookie: "__Secure-3PAPISID=challenge-token" };

  instance.handleResponse(data);
  t.match(
    data.headers["set-cookie"][0],
    /Path=\/proxy\/https:\/\/accounts\.google\.com\//
  );
  t.match(data.headers["set-cookie"][0], /; Secure(?:;|$)/i);
  t.end();
});

test("should not forward Secure challenge cookies to an HTTP target", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.url = "http://www.google.com/recaptcha/api2/anchor";
  data.clientRequest.protocol = "https";
  data.headers["set-cookie"] = [
    "__Secure-3PAPISID=challenge-token; Path=/; Secure; SameSite=None",
  ];

  instance.handleResponse(data);
  t.notMatch(data.headers["set-cookie"][0], /; Secure(?:;|$)/i);
  t.end();
});

test("should drop Secure from cookies when the proxy itself is HTTP", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.headers["set-cookie"] = ["__Secure-example=token; Path=/; Secure"];

  instance.handleResponse(data);
  t.notMatch(data.headers["set-cookie"][0], /; Secure(?:;|$)/i);
  t.end();
});

test("should rewrite the cookie that is percent-encoded correctly", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.headers["set-cookie"] = [
    "asdf=asdf%3Basdf%3Dtrue%3Basdf%3Dasdf%3Basdf%3Dtrue%40asdf",
  ];
  instance.handleResponse(data);
  var expected = [
    "asdf=asdf%3Basdf%3Dtrue%3Basdf%3Dasdf%3Basdf%3Dtrue%40asdf; Path=/proxy/http://example.com/",
  ];
  var actual = data.headers["set-cookie"];
  t.same(actual, expected);
  t.end();
});

test("should copy any missing cookies to a 3xx redirect", function (t) {
  t.plan(1);
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: ["text/html"],
  });
  var data = getData();
  data.clientRequest = {
    headers: {
      cookie: "one=oldvalue; two=2",
    },
  };
  data.headers = {
    "set-cookie": "one=1; Path=/; HttpOnly",
  };
  data.redirectUrl = "https://example.com/"; // this is normally set by the redirects middleware before it changes the location header
  instance.handleResponse(data);
  var expected = {
    "set-cookie": [
      "one=1; Path=/proxy/https://example.com/; HttpOnly",
      "two=2; Path=/proxy/https://example.com/",
    ],
  };
  t.same(data.headers, expected);
});

test("should rewrite urls that change subdomain or protocol (but not domain)", function (t) {
  t.plan(2);
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: ["text/html"],
  });
  var data = getData();
  var sourceStream = new PassThrough({
    encoding: "utf8",
  });
  data.stream = sourceStream;
  instance.handleResponse(data);
  t.not(
    data.stream,
    sourceStream,
    "cookies.handleResponse should create a new stream to process content"
  );
  var source = [
    '<a href="/proxy/http://example.com/">no change</a>',
    '<a href="/proxy/https://example.com/">new proto</a>',
    '<a href="/proxy/http://sub.example.com/">new subdomain</a>',
    '<a href="/proxy/http://othersite.com/">other site, same proto</a>',
    '<a href="/proxy/https://othersite.com/">other site, dif proto</a>',
    '<a href="javascript:void(0)" onclick="window.open(\'/proxy/http://sub.example.com/\')">new subdomain using inline JS</a>',
    '<img src="/proxy/http://example.com/img.jpg" alt="no change" />',
    '<img src="/proxy/https://example.com/img.jpg" alt="new proto">',
  ].join("\n");

  var expected = [
    '<a href="/proxy/http://example.com/">no change</a>',
    '<a href="/proxy/http://example.com/?__proxy_cookies_to=https%3A%2F%2Fexample.com%2F">new proto</a>',
    '<a href="/proxy/http://example.com/?__proxy_cookies_to=http%3A%2F%2Fsub.example.com%2F">new subdomain</a>',
    '<a href="/proxy/http://othersite.com/">other site, same proto</a>',
    '<a href="/proxy/https://othersite.com/">other site, dif proto</a>',
    '<a href="javascript:void(0)" onclick="window.open(\'/proxy/http://example.com/?__proxy_cookies_to=http%3A%2F%2Fsub.example.com%2F\')">new subdomain using inline JS</a>',
    '<img src="/proxy/http://example.com/img.jpg" alt="no change" />',
    '<img src="/proxy/http://example.com/img.jpg?__proxy_cookies_to=https%3A%2F%2Fexample.com%2Fimg.jpg" alt="new proto">',
  ].join("\n");

  data.stream.setEncoding("utf8");
  data.stream.pipe(
    concat(function (actual) {
      t.equal(actual, expected);
      t.end();
    })
  );

  sourceStream.end(source);
});

test("should work with SameSite attributes", function (t) {
  var instance = cookies({
    prefix: "/proxy/",
    processContentTypes: [],
  });
  var data = getData();
  data.headers["set-cookie"] = [
    "1P_JAR=2019-12-19-00; expires=Sat, 18-Jan-2020 00:42:02 GMT; path=/; domain=.google.com; SameSite=none",
  ];
  instance.handleResponse(data);
  var actual = data.headers["set-cookie"][0];
  console.log(actual);
  t.ok(actual.toLowerCase().indexOf("samesite=none") > -1);
  t.end();
});
