"use strict";

// Resolves the listen port from CLI/env input. `Number("abc")` is NaN and
// `server.listen(NaN)` throws a bare ERR_SOCKET_BAD_PORT stack trace at boot,
// so validate explicitly and fail with an actionable message instead.
//
// Returns the fallback when the input is undefined/null/empty; throws a
// RangeError for anything that is not a valid TCP port.

var DEFAULT_PORT = 8080;
var MIN_PORT = 1;
var MAX_PORT = 65535;

function resolvePort(value, fallback) {
  var defaultPort =
    fallback === undefined || fallback === null ? DEFAULT_PORT : fallback;

  if (value === undefined || value === null) return defaultPort;
  var raw = String(value).trim();
  if (raw === "") return defaultPort;

  // Accept decimal digits only: Number("0x50") is 80 and Number("1e4") is
  // 10000, which are technically valid TCP ports but never what an operator
  // meant when they typed PORT.
  if (!/^\d+$/.test(raw)) {
    throw new RangeError(
      'Invalid PORT "' + raw + '": expected a decimal integer.'
    );
  }
  var port = Number(raw);
  if (
    !Number.isFinite(port) ||
    Math.floor(port) !== port ||
    port < MIN_PORT ||
    port > MAX_PORT
  ) {
    throw new RangeError(
      'Invalid PORT "' +
        raw +
        '": expected an integer between ' +
        MIN_PORT +
        " and " +
        MAX_PORT +
        "."
    );
  }
  return port;
}

module.exports = resolvePort;
module.exports.DEFAULT_PORT = DEFAULT_PORT;
