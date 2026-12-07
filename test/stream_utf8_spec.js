"use strict";

// Regression coverage for the streaming HTML rewriters that used to call
// chunk.toString() on raw buffers: a multi-byte UTF-8 character split across
// two chunks became U+FFFD replacement bytes and corrupted the page that the
// proxy rewrote. All of these streams must now carry StringDecoder.

var test = require("tap").test;
var concat = require("concat-stream");
var PassThrough = require("stream").PassThrough;
var metaRobots = require("../lib/meta-robots.js");
var clientScripts = require("../lib/client-scripts.js");
var cookies = require("../lib/cookies.js");
var resolvePort = require("../lib/resolve-port.js");

var MULTI = "中文测试🙂"; // multi-byte characters, including a 4-byte emoji

function collect(stream, done) {
  stream.pipe(
    concat(function (actual) {
      done(actual.toString("utf8"));
    })
  );
}

function writeSplitChunks(stream, text, pieces) {
  var bytes = Buffer.from(text, "utf8");
  var offset = 0;
  pieces.forEach(function (piece) {
    stream.write(bytes.subarray(offset, offset + piece));
    offset += piece;
  });
  stream.end(bytes.subarray(offset));
}

test("meta-robots injects NOINDEX meta with </head> and keeps split multi-byte characters intact", function (t) {
  var html =
    "<html><head><title>" +
    MULTI +
    "</title></head><body><p>" +
    MULTI +
    "</p></body></html>";
  var stream = metaRobots().createStream();
  collect(stream, function (actual) {
    t.equal(
      actual,
      "<html><head><title>" +
        MULTI +
        '</title><meta name="ROBOTS" content="NOINDEX, NOFOLLOW"/>\n</head><body><p>' +
        MULTI +
        "</p></body></html>",
      "the tag is injected once and the page bytes survive a 1-byte split"
    );
    t.end();
  });
  writeSplitChunks(stream, html, [1, 1]);
});

test("meta-robots matches a case-insensitive </HEAD> tag", function (t) {
  var stream = metaRobots().createStream();
  collect(stream, function (actual) {
    t.match(
      actual,
      /<meta name="ROBOTS" content="NOINDEX, NOFOLLOW"\/>\n<\/HEAD>/,
      "uppercase closing tags still get the meta"
    );
    t.end();
  });
  stream.end("<HTML><HEAD><TITLE>x</TITLE></HEAD><BODY></BODY></HTML>");
});

test("meta-robots survives a </head> tag split across chunks", function (t) {
  var stream = metaRobots().createStream();
  collect(stream, function (actual) {
    t.match(
      actual,
      /<meta name="ROBOTS" content="NOINDEX, NOFOLLOW"\/>\n<\/head>/,
      "the split tag is still recognized"
    );
    t.end();
  });
  // "</head>" with the tag split after 3 bytes
  var bytes = Buffer.from("<html><head></head><body>ok</body></html>", "utf8");
  var splitAt = bytes.indexOf("</head>") + 3;
  stream.write(bytes.subarray(0, splitAt));
  stream.end(bytes.subarray(splitAt));
});

test("client-scripts injector emits unblockerInit and tolerates a split multi-byte character", function (t) {
  var injector = clientScripts({ prefix: "/proxy/" }).injector;
  var data = {
    url: "https://example.com/%E4%B8%AD",
    contentType: "text/html",
    headers: {},
    stream: new PassThrough(),
  };
  injector(data);
  var html =
    "<html><head><title>" + MULTI + "</title></head><body>ok</body></html>";
  collect(data.stream, function (actual) {
    t.match(actual, /unblockerInit\(/, "the bootstrap snippet is injected");
    t.match(
      actual,
      /<script src="\/proxy\/client\/unblocker-client\.js\?v=2"><\/script>/,
      "the script tag is present"
    );
    t.match(actual, new RegExp(MULTI), "multi-byte characters survive");
    t.notMatch(actual, /\uFFFD/, "no replacement bytes were introduced");
    t.end();
  });
  writeSplitChunks(data.stream, html, [3, 2]);
});

test("client-scripts injector handles a marker tag split across chunks", function (t) {
  var injector = clientScripts({ prefix: "/proxy/" }).injector;
  var data = {
    url: "https://example.com/",
    contentType: "text/html",
    headers: {},
    stream: new PassThrough(),
  };
  injector(data);
  collect(data.stream, function (actual) {
    t.match(
      actual,
      /unblockerInit\(/,
      "the snippet is injected despite the split marker"
    );
    t.match(actual, /中文/, "content before the marker is forwarded intact");
    t.end();
  });
  // split inside the <head ...> marker itself
  data.stream.write(Buffer.from("中文<he", "utf8"));
  data.stream.write(Buffer.from('ad lang="zh">rest</head>', "utf8"));
  data.stream.end();
});

test("cookies link rewriter keeps multi-byte content intact", function (t) {
  var config = { prefix: "/proxy/", processContentTypes: ["text/html"] };
  var handler = cookies(config).handleResponse;
  var data = {
    url: "http://example.com/",
    contentType: "text/html",
    headers: {},
    redirectUrl: null,
    stream: new PassThrough(),
    clientRequest: {},
    clientResponse: {},
  };
  handler(data);
  var html =
    MULTI + '<a href="/proxy/https://www.example.com/page">x</a>' + MULTI;
  collect(data.stream, function (actual) {
    t.match(actual, new RegExp(MULTI), "multi-byte characters survive");
    t.notMatch(actual, /\uFFFD/, "no replacement bytes were introduced");
    t.end();
  });
  writeSplitChunks(data.stream, html, [1, 2]);
});

test("charset rewriter emits UTF-8 meta tags without mangling split multi-byte characters", function (t) {
  var decodeCharset = require("../lib/charsets.js")({
    processContentTypes: ["text/html"],
  });
  var data = {
    contentType: "text/html",
    headers: { "content-type": "text/html; charset=utf-8" },
    charset: null,
    stream: new PassThrough(),
  };
  decodeCharset(data);
  var html =
    '<html><head><meta charset="windows-1252"><title>' +
    MULTI +
    "</title></head><body>ok</body></html>";
  collect(data.stream, function (actual) {
    t.match(
      actual,
      /charset="UTF-8"/,
      "the declared charset is rewritten to UTF-8"
    );
    t.match(actual, new RegExp(MULTI), "multi-byte characters survive");
    t.notMatch(actual, /\uFFFD/, "no replacement bytes were introduced");
    t.end();
  });
  writeSplitChunks(data.stream, html, [2, 1]);
});

test("referer middleware can be built without config and does not throw", function (t) {
  var proxyReferer = require("../lib/referer.js")();
  var data = {
    url: "https://example.com/",
    headers: {
      referer: "http://127.0.0.1:8080/proxy/https://example.com/page",
    },
  };
  t.doesNotThrow(function () {
    proxyReferer(data);
  }, "the default prefix is used");
  t.equal(
    data.headers.referer,
    "https://example.com/page",
    "the referer was rewritten via the default prefix"
  );
  t.end();
});

test("resolvePort falls back only on unset/empty input", function (t) {
  t.equal(resolvePort(undefined), 8080, "undefined uses the default");
  t.equal(resolvePort(null), 8080, "null uses the default");
  t.equal(resolvePort(""), 8080, "empty string uses the default");
  t.equal(resolvePort("   "), 8080, "whitespace uses the default");
  t.equal(resolvePort("3000"), 3000, "a valid port is accepted");
  t.equal(resolvePort(443), 443, "a numeric port is accepted");
  t.equal(resolvePort("00080"), 80, "leading zeros are fine");
  t.equal(resolvePort(undefined, 1234), 1234, "a custom fallback is honored");
  t.end();
});

test("resolvePort rejects values that are not TCP ports", function (t) {
  [
    "abc",
    "0x50",
    "1e4",
    "3.5",
    "0",
    "65536",
    "99999999999999999999",
    "-1",
  ].forEach(function (input) {
    t.throws(
      function () {
        resolvePort(input);
      },
      RangeError,
      "rejects " + JSON.stringify(input)
    );
  });
  t.end();
});
