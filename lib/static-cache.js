"use strict";

// Byte-bounded LRU storage for static source and its compressed variants.
// Counting only entries makes a small number of large WASM bundles capable of
// retaining hundreds of megabytes in a long-running proxy process.
function createStaticCache(options) {
  options = options || {};
  var maxEntries = positiveInteger(options.maxEntries, 192);
  var maxBytes = positiveInteger(options.maxBytes, 32 * 1024 * 1024);
  var entries = new Map();
  var totalBytes = 0;

  function bufferSize(value) {
    return Buffer.isBuffer(value) ? value.length : 0;
  }

  function entrySize(entry) {
    return (
      bufferSize(entry && entry.raw) +
      bufferSize(entry && entry.br) +
      bufferSize(entry && entry.gzip)
    );
  }

  function remove(key) {
    var stored = entries.get(key);
    if (!stored) return false;
    entries.delete(key);
    totalBytes = Math.max(0, totalBytes - stored.bytes);
    return true;
  }

  function evictOldest(exceptKey) {
    var keys = entries.keys();
    var next = keys.next();
    while (!next.done) {
      if (next.value !== exceptKey) {
        return remove(next.value);
      }
      next = keys.next();
    }
    return false;
  }

  function positiveInteger(value, fallback) {
    var number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : fallback;
  }

  function get(key) {
    var stored = entries.get(key);
    if (!stored) return undefined;
    entries.delete(key);
    entries.set(key, stored);
    return stored.entry;
  }

  function set(key, entry) {
    if (entries.has(key)) remove(key);
    var bytes = entrySize(entry);
    if (!bytes || bytes > maxBytes) return false;

    while (entries.size >= maxEntries || totalBytes + bytes > maxBytes) {
      if (!evictOldest(key)) return false;
    }

    entries.set(key, { entry: entry, bytes: bytes });
    totalBytes += bytes;
    return true;
  }

  function setVariant(key, entry, encoding, buffer) {
    if (encoding !== "br" && encoding !== "gzip") return false;
    var stored = entries.get(key);
    if (!stored || stored.entry !== entry || !Buffer.isBuffer(buffer)) {
      return false;
    }
    if (entry[encoding]) return true;

    var bytes = buffer.length;
    // A single entry must fit by itself; otherwise retain its raw response but
    // leave the compressed result only with the request currently using it.
    if (stored.bytes + bytes > maxBytes) return false;
    while (totalBytes + bytes > maxBytes) {
      if (!evictOldest(key)) return false;
    }

    entry[encoding] = buffer;
    stored.bytes += bytes;
    totalBytes += bytes;
    entries.delete(key);
    entries.set(key, stored);
    return true;
  }

  function getStats() {
    return {
      entries: entries.size,
      bytes: totalBytes,
      maxEntries: maxEntries,
      maxBytes: maxBytes,
    };
  }

  function clear() {
    entries.clear();
    totalBytes = 0;
  }

  return {
    get: get,
    set: set,
    setVariant: setVariant,
    delete: remove,
    clear: clear,
    getStats: getStats,
  };
}

module.exports = createStaticCache;
