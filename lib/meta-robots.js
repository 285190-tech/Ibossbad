"use strict";

var Transform = require("stream").Transform;
var StringDecoder = require("string_decoder").StringDecoder;
var contentTypes = require("./content-types");

var HEAD_TAG = "</head>";
var HEAD_CLOSE_RE = /<\/head>/i;
var ROBOTS_META = '<meta name="ROBOTS" content="NOINDEX, NOFOLLOW"/>\n';
// A </head> tag can straddle two chunks; hold back at most this many
// trailing bytes (the longest proper prefix of the tag).
var MAX_TAIL = HEAD_TAG.length - 1;

// Length of the longest suffix of `text` that is a prefix of "</head>"
// (case-insensitive). Everything before it is safe to emit.
function safeCutIndex(text) {
  var lower = text.toLowerCase();
  var max = Math.min(MAX_TAIL, lower.length);
  for (var i = max; i > 0; i--) {
    if (HEAD_TAG.indexOf(lower.slice(lower.length - i)) === 0) {
      return text.length - i;
    }
  }
  return text.length;
}

// Inserts the NOINDEX meta before </head>, keeping the original tag's case.
function insertRobotsMeta(text) {
  return text.replace(HEAD_CLOSE_RE, function (match) {
    return ROBOTS_META + match;
  });
}

module.exports = function (/* config */) {
  function createStream() {
    // Buffer incomplete multi-byte UTF-8 sequences across chunk boundaries;
    // a bare chunk.toString() emits U+FFFD replacement characters there and
    // corrupts the page bytes.
    var decoder = new StringDecoder("utf8");
    var pending = "";
    var injected = false;

    return new Transform({
      decodeStrings: false,
      transform: function (chunk, encoding, next) {
        var text = typeof chunk === "string" ? chunk : decoder.write(chunk);
        if (injected) {
          this.push(text);
          return next();
        }
        var combined = pending + text;
        if (HEAD_CLOSE_RE.test(combined)) {
          // The full tag is here: inject once before the first </head> only.
          injected = true;
          this.push(insertRobotsMeta(combined));
          pending = "";
          return next();
        }
        var cut = safeCutIndex(combined);
        this.push(combined.slice(0, cut));
        pending = combined.slice(cut);
        next();
      },
      flush: function (next) {
        var combined = pending + decoder.end();
        if (!injected && combined) {
          combined = insertRobotsMeta(combined);
        }
        if (combined) this.push(combined);
        pending = "";
        next();
      },
    });
  }

  function metaRobots(data) {
    // intentionally ignoring config.processContentTypes and only processing HTML  - see #154
    if (contentTypes.html.indexOf(data.contentType) != -1) {
      data.stream = data.stream.pipe(createStream());
    }
  }

  metaRobots.createStream = createStream; // for testing

  return metaRobots;
};
