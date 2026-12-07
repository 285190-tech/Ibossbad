"use strict";

var test = require("tap").test;
var fs = require("fs");
var path = require("path");

var publicDir = path.join(__dirname, "..", "public");

function read(file) {
  return fs.readFileSync(path.join(publicDir, file), "utf8");
}

// Pulls the literal relay array out of a browser script without executing it.
function extractRelayArray(file, varName) {
  var src = read(file);
  var start = src.indexOf("var " + varName + " = [");
  if (start === -1) throw new Error(file + ": " + varName + " not found");
  var open = src.indexOf("[", start);
  var depth = 0;
  var end = -1;
  for (var i = open; i < src.length; i++) {
    var ch = src.charAt(i);
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) throw new Error(file + ": unbalanced array literal");
  // eslint-disable-next-line no-new-func
  return new Function("return " + src.slice(open, end + 1) + ";")();
}

function normalizeUrl(raw) {
  var s = String(raw || "").trim();
  if (!s) return "";
  if (!/^wss?:\/\//i.test(s)) s = "wss://" + s;
  s = s.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
  if (s.charAt(s.length - 1) !== "/") s += "/";
  return s.toLowerCase();
}

test("built-in WISP relay lists are valid and consistent across engines", function (t) {
  var wisp = extractRelayArray("wisp-engine.js", "DEFAULT_PUBLIC_RELAYS");
  var scramjet = extractRelayArray(
    "scramjet-engine.js",
    "DEFAULT_PUBLIC_RELAYS"
  );
  var finder = extractRelayArray("server-finder.js", "BUILTIN_WISP_POOL");

  [wisp, scramjet, finder].forEach(function (list, idx) {
    var name = ["wisp-engine", "scramjet-engine", "server-finder"][idx];
    t.ok(list.length > 0, name + " ships a non-empty relay list");
    var seen = Object.create(null);
    list.forEach(function (relay) {
      t.match(
        relay.url,
        /^wss:\/\/[a-z0-9.-]+\/[^"'\s]*$/i,
        name + " relay URL is a wss:// endpoint: " + relay.url
      );
      t.ok(relay.label, name + " relay has a label: " + relay.url);
      var key = normalizeUrl(relay.url);
      t.notOk(seen[key], name + " relay is not duplicated: " + relay.url);
      seen[key] = true;
    });
  });

  // The Stream engine only speaks WISP v1, so its list must be exactly the
  // non-v2 entries of the Scramjet list.
  var scramjetV1 = scramjet
    .filter(function (r) {
      return !r.v2;
    })
    .map(function (r) {
      return normalizeUrl(r.url);
    });
  var wispKeys = wisp.map(function (r) {
    return normalizeUrl(r.url);
  });
  t.same(
    wispKeys.slice().sort(),
    scramjetV1.slice().sort(),
    "wisp-engine lists exactly the WISP v1 relays from scramjet-engine"
  );

  // Scramjet and the server finder must agree on the full pool, including the
  // v2 flags that decide which transport is used.
  var scramjetKeys = scramjet
    .map(function (r) {
      return normalizeUrl(r.url) + (r.v2 ? "#v2" : "#v1");
    })
    .sort();
  var finderKeys = finder
    .map(function (r) {
      return normalizeUrl(r.url) + (r.v2 ? "#v2" : "#v1");
    })
    .sort();
  t.same(
    scramjetKeys,
    finderKeys,
    "scramjet-engine and server-finder list the same relays with the same protocol"
  );
  t.end();
});
