"use strict";

// The Scramjet transport patches are appended text, so they depend on upstream
// bundle internals. package.json used to allow caret updates of both packages
// and nothing validated the patch, which meant an `npm update` could ship a
// bundle whose patch throws on import (a browser-only failure). These tests
// pin the versions and assert the patch preconditions against what is
// actually installed, so an upgrade fails here with a clear message.

var tap = require("tap");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var vendorPatches = require("../lib/vendor-patches.js");

var root = path.join(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

var PINNED = [
  "@mercuryworkshop/libcurl-transport",
  "@mercuryworkshop/epoxy-transport",
];

tap.test("transport packages are pinned to exact versions", function (t) {
  var pkg = JSON.parse(read("package.json"));
  var lock = JSON.parse(read("package-lock.json"));

  PINNED.forEach(function (name) {
    var range = pkg.dependencies[name];
    var installed = lock.packages["node_modules/" + name] || {};
    t.equal(
      range,
      String(installed.version),
      name + " is pinned exactly in package.json"
    );
    t.notMatch(
      String(range),
      /[\^~><*]/,
      name + " has no range operator that could drift past the patch"
    );
    t.equal(
      lock.packages[""].dependencies[name],
      range,
      "package-lock.json agrees with package.json for " + name
    );
  });
  t.end();
});

tap.test(
  "the installed bundles still satisfy the patch preconditions",
  function (t) {
    var bundles = vendorPatches.createVendorBundles();
    vendorPatches.TRANSPORTS.forEach(function (entry) {
      var dir = require(entry.packageName)[entry.pathExport];
      var source = fs.readFileSync(path.join(dir, "index.mjs"), "utf8");
      t.doesNotThrow(function () {
        vendorPatches.assertPatchPreconditions({
          packageName: entry.packageName,
          version: "installed",
          source: source,
          requires: entry.requires,
          requiresMethods: entry.requiresMethods,
        });
      }, entry.packageName + " still exposes the symbols the patch uses");

      var built = bundles[entry.key];
      t.equal(
        built.buffer.length,
        Buffer.byteLength(source + entry.patch),
        entry.key + " bundle is the upstream module plus the patch"
      );
      t.equal(
        built.buffer.toString("utf8").slice(-entry.patch.length),
        entry.patch,
        entry.key + " patch is appended verbatim"
      );
      t.match(
        built.etag,
        /^"[0-9a-f]{10}"$/,
        entry.key + " exposes a short immutable ETag"
      );
      t.equal(
        built.hash,
        crypto
          .createHash("sha1")
          .update(built.buffer)
          .digest("hex")
          .slice(0, 10),
        entry.key + " hash matches the served bytes"
      );
    });
    t.end();
  }
);

tap.test(
  "a renamed upstream symbol fails loudly instead of silently",
  function (t) {
    var renameErr = null;
    try {
      vendorPatches.assertPatchPreconditions({
        packageName: "@mercuryworkshop/libcurl-transport",
        version: "9.9.9",
        source: "var SomethingElse = class {};",
        requires: ["LibcurlClient"],
      });
    } catch (err) {
      renameErr = err;
    }
    t.ok(renameErr, "a renamed symbol throws");
    t.match(
      renameErr && renameErr.message,
      /libcurl-transport@9\.9\.9/,
      "the error names the package and version"
    );
    t.match(
      renameErr && renameErr.message,
      /LibcurlClient/,
      "the error names the missing symbol"
    );
    t.match(
      renameErr && renameErr.message,
      /vendor-patches\.js/,
      "the error says where to fix the patch"
    );

    t.throws(
      function () {
        vendorPatches.assertPatchPreconditions({
          packageName: "@mercuryworkshop/epoxy-transport",
          version: "9.9.9",
          source: "var EpoxyTransport = class { start() {} };",
          requires: [],
          requiresMethods: [{ className: "EpoxyTransport", method: "init" }],
        });
      },
      /EpoxyTransport\.prototype\.init/,
      "a missing prototype method is reported with its class"
    );

    t.throws(
      function () {
        vendorPatches.assertPatchPreconditions({
          packageName: "@mercuryworkshop/epoxy-transport",
          version: "9.9.9",
          source: "",
        });
      },
      /cannot be applied/,
      "an empty or unreadable bundle is rejected"
    );
    t.end();
  }
);

tap.test("declaresIdentifier ignores mere references", function (t) {
  t.equal(
    vendorPatches.declaresIdentifier(
      "var LibcurlClient = class {}",
      "LibcurlClient"
    ),
    true,
    "var declarations count"
  );
  t.equal(
    vendorPatches.declaresIdentifier(
      "const EpoxyTransport = class {}",
      "EpoxyTransport"
    ),
    true,
    "const declarations count"
  );
  t.equal(
    vendorPatches.declaresIdentifier("class LibcurlClient {}", "LibcurlClient"),
    true,
    "class declarations count"
  );
  t.equal(
    vendorPatches.declaresIdentifier(
      "new LibcurlClient(); foo.LibcurlClient = 1",
      "LibcurlClient"
    ),
    false,
    "references do not count as declarations"
  );
  t.end();
});
