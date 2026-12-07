"use strict";

// Direct unit coverage for the small response-header middleware that used to
// be exercised only indirectly through full proxy round-trips:
//   lib/content-length.js, lib/host.js, lib/hpkp.js, lib/hsts.js and
//   lib/middleware-debugger.js.

var test = require("tap").test;
var PassThrough = require("stream").PassThrough;
var contentLength = require("../lib/content-length.js");
var host = require("../lib/host.js");
var hpkp = require("../lib/hpkp.js");
var hsts = require("../lib/hsts.js");
var middlewareDebugger = require("../lib/middleware-debugger.js");

test("content-length middleware drops the header only when the body may change", function (t) {
  var middleware = contentLength({});
  var remote = {};

  var untouched = {
    headers: { "content-length": "10" },
    stream: remote,
    remoteResponse: remote,
  };
  middleware(untouched);
  t.equal(
    untouched.headers["content-length"],
    "10",
    "the header is kept when the stream is the untouched remote response"
  );

  var rewritten = {
    headers: { "content-length": "10" },
    stream: new PassThrough(),
    remoteResponse: remote,
  };
  middleware(rewritten);
  t.notOk(
    "content-length" in rewritten.headers,
    "the header is removed once another middleware wrapped the stream"
  );
  t.end();
});

test("host middleware rewrites the Host header to the target", function (t) {
  var middleware = host({});

  var data = {
    url: "https://example.com:8443/path?x=1",
    headers: { host: "proxy.local" },
  };
  middleware(data);
  t.equal(
    data.headers.host,
    "example.com:8443",
    "host includes the non-default port"
  );

  var plain = { url: "http://example.com/", headers: {} };
  middleware(plain);
  t.equal(plain.headers.host, "example.com", "host is the target hostname");

  var ipv6 = { url: "http://[2001:db8::1]:8080/", headers: {} };
  middleware(ipv6);
  t.match(
    ipv6.headers.host,
    /^\[2001:db8::1\]:8080$/,
    "IPv6 targets keep their brackets"
  );
  t.end();
});

test("hpkp middleware removes Public-Key-Pins headers", function (t) {
  var middleware = hpkp({});

  var pinned = {
    headers: { "public-key-pins": 'pin-sha256="abc"; max-age=5184000' },
  };
  middleware(pinned);
  t.notOk("public-key-pins" in pinned.headers, "the header is deleted");

  var none = { headers: { "content-type": "text/html" } };
  middleware(none);
  t.same(
    none.headers,
    { "content-type": "text/html" },
    "other headers are untouched"
  );
  t.end();
});

test("hsts middleware removes Strict-Transport-Security headers", function (t) {
  var middleware = hsts({});

  var strict = {
    headers: {
      "strict-transport-security": "max-age=63072000; includeSubDomains",
    },
  };
  middleware(strict);
  t.notOk(
    "strict-transport-security" in strict.headers,
    "the header is deleted"
  );

  var none = { headers: {} };
  middleware(none);
  t.same(none.headers, {}, "a response without the header is left alone");
  t.end();
});

test("middleware debugger wraps every middleware and preserves the body", function (t) {
  var seen = [];
  function upper(data) {
    seen.push("upper");
    data.stream = data.stream.pipe(
      new (require("stream").Transform)({
        transform: function (chunk, _enc, next) {
          this.push(String(chunk).toUpperCase());
          next();
        },
      })
    );
  }
  function exclaim(data) {
    seen.push("exclaim");
    data.stream = data.stream.pipe(
      new (require("stream").Transform)({
        transform: function (chunk, _enc, next) {
          this.push(String(chunk) + "!");
          next();
        },
      })
    );
  }

  var stack = middlewareDebugger.debugMiddleware([upper, exclaim], "response");
  t.equal(
    stack.length,
    2 * 2 + 1,
    "each middleware is bracketed by a debug wrapper plus a trailing one"
  );
  stack.forEach(function (fn) {
    t.equal(typeof fn, "function", "every entry is callable");
  });

  var source = new PassThrough();
  var data = {
    url: "http://example.com/",
    contentType: "text/html",
    stream: source,
  };
  stack.forEach(function (fn) {
    fn(data);
  });
  t.not(data.stream, source, "the stack produced a new tail stream");

  var chunks = [];
  data.stream.on("data", function (c) {
    chunks.push(String(c));
  });
  data.stream.on("end", function () {
    t.same(
      seen,
      ["upper", "exclaim"],
      "the real middleware ran once, in order"
    );
    t.equal(
      chunks.join(""),
      "HELLO!",
      "the body still flows through unchanged"
    );
    t.end();
  });
  // Data is written at the head of the chain, not at its tail.
  source.end("hello");
});
