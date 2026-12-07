"use strict";

var test = require("tap").test;
var createStaticCache = require("../lib/static-cache.js");

test("static cache bounds raw and compressed bytes while preserving LRU entries", function (t) {
  var cache = createStaticCache({ maxEntries: 2, maxBytes: 10 });
  var first = { raw: Buffer.alloc(4), br: null, gzip: null };
  var second = { raw: Buffer.alloc(3), br: null, gzip: null };

  t.ok(cache.set("first", first), "stores a raw entry within the byte limit");
  t.ok(
    cache.setVariant("first", first, "br", Buffer.alloc(3)),
    "counts a compressed variant against the same budget"
  );
  t.equal(cache.getStats().bytes, 7, "raw and compressed bytes are counted");
  t.ok(cache.set("second", second), "stores a second entry");
  t.equal(cache.getStats().bytes, 10, "cache stays at its configured byte cap");

  cache.get("first"); // refresh the first entry's LRU position
  t.ok(
    cache.setVariant("second", second, "gzip", Buffer.alloc(3)),
    "a new variant fits after evicting the least-recently-used entry"
  );
  t.notOk(cache.get("first"), "the least-recently-used entry was evicted");
  t.equal(cache.get("second"), second, "the active entry remains available");
  t.equal(cache.getStats().bytes, 6, "eviction subtracts all stored variants");

  var tooLarge = { raw: Buffer.alloc(11), br: null, gzip: null };
  t.notOk(
    cache.set("too-large", tooLarge),
    "does not retain one oversized file"
  );
  t.equal(
    cache.getStats().entries,
    1,
    "oversized entries do not replace good data"
  );
  t.equal(cache.getStats().bytes, 6, "oversized entries do not exceed the cap");
  t.end();
});
