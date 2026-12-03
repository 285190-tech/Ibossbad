"use strict";

// Decompression-bomb guard: responses whose decompressed size exceeds
// maxDecompressedBytes are aborted instead of streamed without limit.

var http = require("http");
var zlib = require("zlib");
var tap = require("tap");
var Unblocker = require("../lib/unblocker.js");

function startPair(unblockerOpts, upstreamHandler) {
  var upstream = http.createServer(upstreamHandler);
  var unblocker = new Unblocker(
    Object.assign({ clientScripts: false }, unblockerOpts)
  );
  var proxy = http.createServer(function (req, res) {
    unblocker(req, res, function () {
      res.writeHead(404);
      res.end();
    });
  });
  return new Promise(function (resolve) {
    upstream.listen(0, "127.0.0.1", function () {
      proxy.listen(0, "127.0.0.1", function () {
        resolve({
          upstream: upstream,
          proxy: proxy,
          upPort: upstream.address().port,
          proxyPort: proxy.address().port,
        });
      });
    });
  });
}

function fetchThroughProxy(pair, path) {
  return new Promise(function (resolve) {
    var req = http.get(
      {
        hostname: "127.0.0.1",
        port: pair.proxyPort,
        path: path,
      },
      function (res) {
        var chunks = [];
        var aborted = false;
        res.on("data", function (c) {
          chunks.push(c);
        });
        res.on("aborted", function () {
          aborted = true;
        });
        res.on("error", function () {
          aborted = true;
        });
        res.on("close", function () {
          resolve({
            status: res.statusCode,
            complete: !aborted && res.complete,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on("error", function () {
      resolve({ status: 0, complete: false, body: Buffer.alloc(0) });
    });
  });
}

tap.test(
  "gzip bombs are aborted at the decompressed-size cap",
  async function (t) {
    var bomb = zlib.gzipSync(Buffer.alloc(4 * 1024 * 1024, 0x41));
    var small = zlib.gzipSync(
      Buffer.from(
        "<html><head><title>ok</title></head><body>small page</body></html>"
      )
    );
    var pair = await startPair(
      { maxDecompressedBytes: 64 * 1024 },
      function (req, res) {
        var payload = req.url === "/small" ? small : bomb;
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Content-Encoding": "gzip",
        });
        res.end(payload);
      }
    );
    try {
      var target = "http://127.0.0.1:" + pair.upPort;

      var bombed = await fetchThroughProxy(pair, "/proxy/" + target + "/bomb");
      t.notOk(
        bombed.complete,
        "the bomb response is aborted, not delivered in full"
      );
      t.ok(
        bombed.body.length < 4 * 1024 * 1024,
        "output stayed far below the decompressed bomb size"
      );

      // The proxy must remain healthy afterwards.
      var ok = await fetchThroughProxy(pair, "/proxy/" + target + "/small");
      t.ok(ok.complete, "small responses still complete");
      t.match(ok.body.toString(), /small page/);
    } finally {
      pair.proxy.close();
      pair.upstream.close();
    }
  }
);

tap.test(
  "brotli bombs are aborted at the decompressed-size cap",
  async function (t) {
    var bomb = zlib.brotliCompressSync(Buffer.alloc(4 * 1024 * 1024, 0x42));
    var pair = await startPair(
      { maxDecompressedBytes: 32 * 1024 },
      function (req, res) {
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Content-Encoding": "br",
        });
        res.end(bomb);
      }
    );
    try {
      var target = "http://127.0.0.1:" + pair.upPort;
      var bombed = await fetchThroughProxy(pair, "/proxy/" + target + "/");
      t.notOk(bombed.complete, "brotli bomb aborted");
      t.ok(bombed.body.length < 4 * 1024 * 1024);
    } finally {
      pair.proxy.close();
      pair.upstream.close();
    }
  }
);

tap.test(
  "the default cap allows normal pages through untouched",
  async function (t) {
    var page = zlib.gzipSync(
      Buffer.from(
        "<html><head><title>fine</title></head><body>" +
          Buffer.alloc(200 * 1024, 0x61).toString() +
          "</body></html>"
      )
    );
    var pair = await startPair({}, function (req, res) {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Encoding": "gzip",
      });
      res.end(page);
    });
    try {
      var target = "http://127.0.0.1:" + pair.upPort;
      var ok = await fetchThroughProxy(pair, "/proxy/" + target + "/");
      t.ok(ok.complete, "a 200KB page passes the default 50MB cap");
      t.match(ok.body.toString(), /fine/);
    } finally {
      pair.proxy.close();
      pair.upstream.close();
    }
  }
);
