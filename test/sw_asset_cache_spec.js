"use strict";

// Regression coverage for the service worker's asset-cache writer
// (storeInAssetCache in public/sw.js). Declared-length bodies are streamed
// into Cache Storage instead of being buffered as a 30 MB ArrayBuffer, and a
// failed write must cancel the download rather than leave the unconsumed
// clone branch buffering the rest of the body in memory.

var tap = require("tap");
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var swSrc = fs.readFileSync(
  path.join(__dirname, "..", "public", "sw.js"),
  "utf8"
);

// Brace-matched extraction of one top-level function from the worker source.
function extractFunction(name) {
  var head = "async function " + name + "(";
  var start = swSrc.indexOf(head);
  if (start === -1) throw new Error(name + " not found");
  var depth = 0;
  var seenBody = false;
  for (var i = start; i < swSrc.length; i++) {
    var ch = swSrc.charAt(i);
    if (ch === "{") {
      depth++;
      seenBody = true;
    } else if (ch === "}") {
      depth--;
      if (seenBody && depth === 0) return swSrc.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced " + name);
}

function makeWorker(options) {
  var maxSingle = options.maxSingleBytes || 30 * 1024 * 1024;
  var store = {
    stored: [],
    put: async function (key, resp) {
      if (options.putFails) throw new Error("quota exceeded");
      var buf = await resp.arrayBuffer();
      store.stored.push({ key: key, bytes: buf.byteLength });
    },
    delete: async function () {
      return false;
    },
  };
  var sandbox = {
    Response: global.Response,
    Headers: global.Headers,
    self: { TransformStream: global.TransformStream },
    caches: {
      open: async function () {
        return store;
      },
    },
    ASSET_CACHE_NAME: "ibossbad-test",
    MAX_SINGLE_ASSET_BYTES: maxSingle,
    MAX_TOTAL_CACHE_BYTES: 120 * 1024 * 1024,
    lruByteMap: new Map(),
    totalCachedBytes: 0,
    hydrateAssetCacheLedger: async function () {},
    openAssetCache: async function () {
      return store;
    },
  };
  var code =
    extractFunction("storeInAssetCache") +
    "\nthis.storeInAssetCache = storeInAssetCache;" +
    "\nthis.getTotal = function () { return totalCachedBytes; };" +
    "\nthis.getLedger = function () { return Array.from(lruByteMap.entries()); };";
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { sandbox: sandbox, store: store };
}

function makeSource(totalBytes, chunkSize, tracker) {
  var sent = 0;
  return new global.ReadableStream({
    pull: function (controller) {
      if (sent >= totalBytes) return controller.close();
      var n = Math.min(chunkSize, totalBytes - sent);
      sent += n;
      tracker.pulled += n;
      controller.enqueue(new Uint8Array(n));
    },
    cancel: function () {
      tracker.cancelled = true;
    },
  });
}

function tick() {
  return new Promise(function (resolve) {
    setTimeout(resolve, 20);
  });
}

tap.test("declared-length bodies stream into the cache", async function (t) {
  var worker = makeWorker({});
  var tracker = { pulled: 0, cancelled: false };
  var resp = new global.Response(makeSource(8192, 4096, tracker), {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": "8192",
    },
  });

  await worker.sandbox.storeInAssetCache("k", resp);
  await tick();

  t.same(
    worker.store.stored,
    [{ key: "k", bytes: 8192 }],
    "the full body reached the cache entry"
  );
  t.same(
    worker.sandbox.getLedger(),
    [["k", 8192]],
    "the LRU ledger records the declared size"
  );
  t.equal(worker.sandbox.getTotal(), 8192, "the byte total is updated");
  t.equal(tracker.cancelled, false, "a completed download is not cancelled");
  t.end();
});

tap.test("a failed cache write cancels the download", async function (t) {
  var worker = makeWorker({ putFails: true });
  var tracker = { pulled: 0, cancelled: false };
  var resp = new global.Response(
    makeSource(8 * 1024 * 1024, 64 * 1024, tracker),
    {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(8 * 1024 * 1024),
      },
    }
  );

  await worker.sandbox.storeInAssetCache("k", resp);
  await tick();

  t.same(worker.store.stored, [], "nothing is recorded as stored");
  t.equal(
    tracker.cancelled,
    true,
    "the source is cancelled so the clone stops buffering"
  );
  t.ok(
    tracker.pulled < 8 * 1024 * 1024,
    "the whole body was not pulled into memory"
  );
  t.same(worker.sandbox.getLedger(), [], "the ledger is left untouched");
  t.equal(worker.sandbox.getTotal(), 0, "the byte total is unchanged");
  t.end();
});

tap.test(
  "a body that exceeds the per-asset cap mid-stream is dropped",
  async function (t) {
    var worker = makeWorker({ maxSingleBytes: 4096 });
    var tracker = { pulled: 0, cancelled: false };
    var resp = new global.Response(makeSource(4 * 1024 * 1024, 4096, tracker), {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        // A lying origin: the declared length fits, the stream does not.
        "content-length": "4096",
      },
    });

    await worker.sandbox.storeInAssetCache("k", resp);
    await tick();

    t.same(worker.store.stored, [], "the oversized asset is not cached");
    t.equal(tracker.cancelled, true, "the download is cancelled");
    t.same(worker.sandbox.getLedger(), [], "the ledger is left untouched");
    t.end();
  }
);

tap.test(
  "chunked bodies still buffer and are size-checked",
  async function (t) {
    var worker = makeWorker({});
    var tracker = { pulled: 0, cancelled: false };
    var resp = new global.Response(makeSource(6000, 1024, tracker), {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });

    await worker.sandbox.storeInAssetCache("k", resp);
    await tick();

    t.same(
      worker.store.stored,
      [{ key: "k", bytes: 6000 }],
      "the buffered path stores the body"
    );
    t.same(
      worker.sandbox.getLedger(),
      [["k", 6000]],
      "the ledger uses the measured size"
    );

    var oversized = makeWorker({ maxSingleBytes: 4096 });
    var tracker2 = { pulled: 0, cancelled: false };
    await oversized.sandbox.storeInAssetCache(
      "k2",
      new global.Response(makeSource(8192, 1024, tracker2), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      })
    );
    await tick();
    t.same(
      oversized.store.stored,
      [],
      "an oversized chunked body is not cached"
    );
    t.same(oversized.sandbox.getLedger(), [], "and never enters the ledger");
    t.end();
  }
);

tap.test(
  "a declared length over the cap is skipped without reading",
  async function (t) {
    var worker = makeWorker({ maxSingleBytes: 4096 });
    var tracker = { pulled: 0, cancelled: false };
    var total = 1024 * 1024;
    var resp = new global.Response(makeSource(total, 4096, tracker), {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": "5000",
      },
    });

    await worker.sandbox.storeInAssetCache("k", resp);
    await tick();

    t.same(worker.store.stored, [], "nothing is cached");
    t.ok(
      tracker.pulled < total,
      "only the stream's own eager pull ran; the body was not consumed"
    );
    t.equal(
      tracker.cancelled,
      false,
      "the response is left intact for the page"
    );
    t.end();
  }
);
