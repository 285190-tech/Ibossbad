"use strict";

/**
 * This file creates a node.js Stream that re-writes chunks of HTML on-the-fly so that all
 * non-relative URLS are prefixed with the given string.
 */

var parseUrl = require("./parse-url.js");
var Transform = require("stream").Transform;
var StringDecoder = require("string_decoder").StringDecoder;
var contentTypes = require("./content-types.js");
var debug = require("debug")("unblocker:url-prefixer");

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function urlPrefixer(config) {
  var escapedPrefix = escapeRegExp(config.prefix);
  var re_abs_url = /("|'|=|url\(\s*)(https?:)/gi, // "http:, 'http:, =http:, or url( http:, also matches https versions
    re_rel_proto = /("|'|=|url\(\s*)(\/\/\w)/gi, // matches //site.com style urls where the protocol is auto-sensed
    re_rel_root = /((href=|src=|poster=|action=|url\(\s*)['"]?)(\/.)/gi, // matches root-relative urls like /foo/bar.html
    // partial's dont cause anything to get changed, they just cause last few characters to be buffered and checked with the next batch
    re_html_partial = /((url\(\s*)?\s[^\s]+\s*)$/, // capture the last two "words" and any space after them
    // things that shouldn't be proxied
    re_proxied_xmlns = new RegExp('(xmlns(:[a-z]+)?=")' + escapedPrefix, "ig"),
    re_proxied_doctype = new RegExp('(<!DOCTYPE[^>]+")' + escapedPrefix, "i"),
    re_integrity = /(\s)integrity=(['"])/gi;

  function rewriteUrls(chunk, uri, prefix) {
    // Every supported rewrite needs at least one of these ASCII characters.
    if (
      chunk.indexOf(":") === -1 &&
      chunk.indexOf("/") === -1 &&
      chunk.indexOf("=") === -1 &&
      chunk.indexOf("<") === -1
    ) {
      return chunk;
    }
    // first upgrade // links to regular http/https links because otherwise they look like root-relative (/whatever.html) links
    chunk = chunk.replace(re_rel_proto, "$1" + uri.protocol + "$2");
    // next replace urls that are relative to the root of the domain (/whatever.html) because this is how proxied urls look
    chunk = chunk.replace(
      re_rel_root,
      "$1" + uri.protocol + "//" + uri.host + "$3"
    );
    // last replace any complete urls
    chunk = chunk.replace(re_abs_url, "$1" + prefix + "$2");

    // fix xmlns & doctype attributes that were broken because they contained urls
    chunk = chunk.replace(re_proxied_xmlns, "$1");
    chunk = chunk.replace(re_proxied_doctype, "$1");

    // neutralize subresource integrity hashes that would block rewritten scripts/stylesheets
    chunk = chunk.replace(re_integrity, "$1data-unblocker-integrity=$2");

    return chunk;
  }

  var MAX_PARTIAL_TAIL = 256;

  function createStream(uri) {
    var decoder = new StringDecoder("utf8");
    var chunk_remainder;

    return new Transform({
      decodeStrings: false,

      transform: function (chunk, encoding, next) {
        chunk = typeof chunk === "string" ? chunk : decoder.write(chunk);
        if (chunk_remainder) {
          chunk = chunk_remainder + chunk;
          chunk_remainder = undefined;
        }

        var partial_hits = chunk.match(re_html_partial);
        if (partial_hits && partial_hits[1]) {
          var snip = partial_hits[1].length;
          if (snip > MAX_PARTIAL_TAIL) {
            // Bound tail retention so huge minified lines without whitespace
            // cannot force unbounded memory or quadratic re-concatenation.
            snip = MAX_PARTIAL_TAIL;
            var splitIdx = chunk.length - snip;
            if (
              splitIdx > 0 &&
              /[\uD800-\uDBFF]/.test(chunk.charAt(splitIdx - 1))
            ) {
              snip--;
            }
          }
          chunk_remainder = chunk.substr(-1 * snip);
          chunk = chunk.substr(0, chunk.length - snip);
        }

        chunk = rewriteUrls(chunk, uri, config.prefix);

        this.push(chunk);
        next();
      },

      flush: function (done) {
        var tail = (chunk_remainder || "") + decoder.end();
        chunk_remainder = undefined;
        if (tail) {
          this.push(rewriteUrls(tail, uri, config.prefix));
        }
        done();
      },
    });
  }

  function prefixUrls(data) {
    if (contentTypes.shouldProcess(config, data)) {
      var uri = parseUrl(data.url);
      debug("prefixing all urls with %s", config.prefix);
      data.stream = data.stream.pipe(createStream(uri));
    }
  }

  prefixUrls.rewriteUrls = rewriteUrls; // for testing
  prefixUrls.createStream = createStream;

  return prefixUrls;
}

module.exports = urlPrefixer;
