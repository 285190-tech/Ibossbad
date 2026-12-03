"use strict";

var PassThrough = require("stream").PassThrough;
var zlib = require("zlib");
var contentTypes = require("./content-types.js");
var debug = require("debug")("unblocker:decompress");

function isZlibHeader(chunk) {
  if (!chunk || chunk.length < 2) {
    return false;
  }
  return (chunk[0] & 0x0f) === 8 && ((chunk[0] << 8) + chunk[1]) % 31 === 0;
}

// Decompressed output is capped so a hostile origin cannot exhaust CPU,
// memory, and bandwidth with a tiny compression bomb (e.g. gigabytes of
// zeros in a few hundred kilobytes of gzip).
var DEFAULT_MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024;

module.exports = function (config) {
  var maxDecompressedBytes =
    config && Number(config.maxDecompressedBytes) > 0
      ? Number(config.maxDecompressedBytes)
      : DEFAULT_MAX_DECOMPRESSED_BYTES;

  function acceptableCompression(data) {
    // Request gzip when supported; if upstream still responds with br or deflate we handle it below
    if (
      data.headers["accept-encoding"] &&
      data.headers["accept-encoding"].includes("gzip")
    ) {
      data.headers["accept-encoding"] = "gzip";
    } else {
      delete data.headers["accept-encoding"];
    }
  }

  function shouldProcess(data) {
    // no body to process on 204 No Content or 304 Not Modified
    if ([204, 304].includes(data.remoteResponse.statusCode)) {
      return false;
    }

    var headers = data.headers;

    // skip requests that declare a 0-length body
    if (parseInt(headers["content-length"], 10) === 0) {
      return false;
    }

    var encoding = (headers["content-encoding"] || "").trim().toLowerCase();

    // decompress gzip, x-gzip, deflate, or brotli (br)
    return (
      encoding === "gzip" ||
      encoding === "x-gzip" ||
      encoding === "deflate" ||
      (encoding === "br" && typeof zlib.createBrotliDecompress === "function")
    );
  }

  function decompressResponse(data) {
    var needsDecompress =
      contentTypes.shouldProcess(config, data) ||
      (config.rewriteLocation && contentTypes.js.includes(data.contentType));
    if (needsDecompress && shouldProcess(data)) {
      var encoding = (data.headers["content-encoding"] || "")
        .trim()
        .toLowerCase();

      debug(
        "decompressing %s encoding and deleting content-encoding header",
        encoding
      );

      var sourceStream = data.stream;
      var placeHolder = new PassThrough();
      data.stream = placeHolder;

      var handleData = function handleData() {
        var firstChunk = sourceStream.read();

        if (firstChunk === null) {
          placeHolder.end();
          return;
        }

        var decompressStream;
        if (encoding === "br") {
          decompressStream = zlib.createBrotliDecompress();
        } else if (encoding === "deflate") {
          decompressStream = isZlibHeader(firstChunk)
            ? zlib.createInflate()
            : zlib.createInflateRaw();
        } else {
          decompressStream = zlib.createUnzip();
        }

        decompressStream.on("error", function (err) {
          debug("decompression stream error (%s): %s", encoding, err.message);
          placeHolder.end();
        });

        var produced = 0;
        decompressStream.on("data", function (chunk) {
          produced += chunk.length;
          if (produced > maxDecompressedBytes) {
            debug(
              "decompressed output exceeded %s bytes; aborting response",
              maxDecompressedBytes
            );
            var limitErr = new Error(
              "Decompressed response exceeds the size limit."
            );
            limitErr.code = "DECOMPRESS_LIMIT";
            try {
              sourceStream.destroy();
            } catch (_e) {
              // already destroyed
            }
            try {
              decompressStream.destroy();
            } catch (_e) {
              // already destroyed
            }
            // Abort the client connection instead of delivering a silently
            // truncated page; pipe() does not forward stream errors.
            try {
              data.clientResponse.destroy(limitErr);
            } catch (_e) {
              // response already gone
            }
            placeHolder.end();
            return;
          }
          if (!placeHolder.write(chunk)) {
            decompressStream.pause();
            placeHolder.once("drain", function () {
              decompressStream.resume();
            });
          }
        });
        decompressStream.on("end", function () {
          placeHolder.end();
        });

        decompressStream.write(firstChunk);

        sourceStream.pipe(decompressStream);
      };

      sourceStream.once("readable", handleData);

      delete data.headers["content-encoding"];
    }
  }

  return {
    handleRequest: acceptableCompression,
    handleResponse: decompressResponse,
  };
};
