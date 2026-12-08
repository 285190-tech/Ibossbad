"use strict";

// Runtime patches for the vendored Scramjet transports.
//
// `@mercuryworkshop/libcurl-transport` and `@mercuryworkshop/epoxy-transport`
// ship pre-bundled browser modules. Ibossbad appends a small patch to each
// bundle so WASM readiness is awaited before an HTTPSession is constructed and
// concurrent `init()` calls share a single in-flight promise.
//
// The patch is text, so it depends on upstream implementation details:
//   * the bundle must still declare module-scope `LibcurlClient` / `EpoxyTransport`
//   * `EpoxyTransport.prototype.init` must still exist (the patch wraps it)
//
// Nothing enforced that before, and `package.json` used caret ranges, so an
// ordinary `npm update` could install a bundle whose patch silently throws at
// import time (the browser then loses its transport with a console error the
// operator never sees on the server). Both packages are now pinned to exact
// versions, and `createVendorBundles()` fails fast with an actionable message
// when a precondition no longer holds.

var fs = require("fs");
var path = require("path");
var crypto = require("crypto");

var LIBCURL_INIT_PATCH =
  "\n;(function () {\n" +
  "  let wasmInitPromise = null;\n" +
  "  LibcurlClient.prototype.init = async function init() {\n" +
  "    if (this.ready && this.session) return;\n" +
  "    if (this._initPromise) return this._initPromise;\n" +
  "    this._initPromise = (async () => {\n" +
  "      if (!libcurl.ready) {\n" +
  "        if (!wasmInitPromise) {\n" +
  "          wasmInitPromise = libcurl.load_wasm();\n" +
  "        }\n" +
  "        await wasmInitPromise;\n" +
  "      }\n" +
  "      if (this.transport) {\n" +
  "        libcurl.transport = this.transport;\n" +
  "      }\n" +
  "      libcurl.set_websocket(this.wisp);\n" +
  "      if (!this.session) {\n" +
  "        this.session = new libcurl.HTTPSession({ proxy: this.proxy });\n" +
  "        if (this.connections) {\n" +
  "          this.session.set_connections(...this.connections);\n" +
  "        }\n" +
  "      }\n" +
  "      this.ready = true;\n" +
  "    })().catch((err) => {\n" +
  "      this._initPromise = null;\n" +
  "      throw err;\n" +
  "    });\n" +
  "    return this._initPromise;\n" +
  "  };\n" +
  "})();\n";

var EPOXY_INIT_PATCH =
  "\n;(function () {\n" +
  "  const origInit = EpoxyTransport.prototype.init;\n" +
  "  EpoxyTransport.prototype.init = async function init() {\n" +
  "    if (this.ready && this.client) return;\n" +
  "    if (this._initPromise) return this._initPromise;\n" +
  "    this._initPromise = origInit.call(this).catch((err) => {\n" +
  "      this._initPromise = null;\n" +
  "      throw err;\n" +
  "    });\n" +
  "    return this._initPromise;\n" +
  "  };\n" +
  "})();\n";

// `requires` entries are the module-scope identifiers the appended patch
// references; `requiresMethods` are prototype methods it wraps.
var TRANSPORTS = [
  {
    key: "libcurl",
    label: "libcurl-transport",
    packageName: "@mercuryworkshop/libcurl-transport",
    pathExport: "libcurlPath",
    patch: LIBCURL_INIT_PATCH,
    requires: ["LibcurlClient", "libcurl"],
    requiresMethods: [],
  },
  {
    key: "epoxy",
    label: "epoxy-transport",
    packageName: "@mercuryworkshop/epoxy-transport",
    pathExport: "epoxyPath",
    patch: EPOXY_INIT_PATCH,
    requires: ["EpoxyTransport"],
    requiresMethods: [{ className: "EpoxyTransport", method: "init" }],
  },
];

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Matches `var LibcurlClient = ...`, `const LibcurlClient=`, `let ...` and a
// plain `class LibcurlClient` declaration, while ignoring references such as
// `new LibcurlClient()` or a property named the same.
function declaresIdentifier(source, identifier) {
  var name = escapeRegExp(identifier);
  return new RegExp(
    "(?:^|[^\\w$.])(?:var|let|const|class)\\s+" + name + "\\b",
    "m"
  ).test(source);
}

function declaresMethod(source, className, method) {
  if (!declaresIdentifier(source, className)) return false;
  var methodRe = new RegExp(
    "(?:^|[^\\w$.])" + escapeRegExp(method) + "\\s*\\(",
    "m"
  );
  return methodRe.test(source);
}

function readPinnedVersion(packageName) {
  try {
    return require(packageName + "/package.json").version || "unknown";
  } catch (_err) {
    return "unknown";
  }
}

// Validates the preconditions the appended patch depends on. Exported for the
// unit spec so a future upstream rename fails there instead of in a browser.
function assertPatchPreconditions(options) {
  options = options || {};
  var packageName = options.packageName || "unknown package";
  var version = options.version || "unknown version";
  var source = options.source;
  var hint =
    "Pin the dependency to the version the patch was written against, or " +
    "update the patch in lib/vendor-patches.js.";

  if (typeof source !== "string" || !source) {
    throw new Error(
      "[ibossbad] " +
        packageName +
        "@" +
        version +
        " does not expose a readable index.mjs; the Scramjet transport " +
        "patch cannot be applied. " +
        hint
    );
  }

  var missing = (options.requires || []).filter(function (identifier) {
    return !declaresIdentifier(source, identifier);
  });
  (options.requiresMethods || []).forEach(function (entry) {
    if (!declaresMethod(source, entry.className, entry.method)) {
      missing.push(entry.className + ".prototype." + entry.method);
    }
  });

  if (missing.length) {
    throw new Error(
      "[ibossbad] " +
        packageName +
        "@" +
        version +
        " changed shape: " +
        missing.join(", ") +
        " not found in the bundled index.mjs, so the transport patch would " +
        "throw when the browser imports it. " +
        hint
    );
  }

  return true;
}

function buildPatchedBundle(options) {
  var source = fs.readFileSync(options.sourcePath, "utf8");
  assertPatchPreconditions({
    packageName: options.packageName,
    version: options.version,
    source: source,
    requires: options.requires,
    requiresMethods: options.requiresMethods,
  });
  var patched = Buffer.from(source + options.patch, "utf8");
  var hash = crypto
    .createHash("sha1")
    .update(patched)
    .digest("hex")
    .slice(0, 10);
  return {
    buffer: patched,
    hash: hash,
    etag: '"' + hash + '"',
  };
}

function resolveTransportDir(entry) {
  var pkg = require(entry.packageName);
  var dir = pkg[entry.pathExport];
  if (!dir) {
    throw new Error(
      "[ibossbad] " +
        entry.packageName +
        " no longer exports `" +
        entry.pathExport +
        "`; update lib/vendor-patches.js."
    );
  }
  return dir;
}

// Returns `{ libcurl: { buffer, etag, dir }, epoxy: { ... } }`.
function createVendorBundles(options) {
  options = options || {};
  var bundles = {};
  TRANSPORTS.forEach(function (entry) {
    var dir = options.dir ? options.dir(entry) : resolveTransportDir(entry);
    var built = buildPatchedBundle({
      sourcePath: path.join(dir, "index.mjs"),
      packageName: entry.packageName,
      version: readPinnedVersion(entry.packageName),
      requires: entry.requires,
      requiresMethods: entry.requiresMethods,
      patch: entry.patch,
    });
    bundles[entry.key] = {
      buffer: built.buffer,
      hash: built.hash,
      etag: built.etag,
      dir: dir,
    };
  });
  return bundles;
}

module.exports = {
  createVendorBundles: createVendorBundles,
  assertPatchPreconditions: assertPatchPreconditions,
  declaresIdentifier: declaresIdentifier,
  LIBCURL_INIT_PATCH: LIBCURL_INIT_PATCH,
  EPOXY_INIT_PATCH: EPOXY_INIT_PATCH,
  TRANSPORTS: TRANSPORTS,
};
