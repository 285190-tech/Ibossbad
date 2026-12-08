"use strict";

// Minimal, dependency-free `.env` reader used by `npm start`.
//
// The server intentionally reads `process.env` directly (see readme.md), but
// `npm start` used to boot with an ignored `.env` unless the operator
// remembered `node --env-file=.env` (Node >= 20.6) or a shell `set -a`
// dance. That footgun produced a lot of "my passcode is ignored" reports, so
// the npm entry point now loads `.env` when the file exists.
//
// Behavior mirrors Node's `--env-file` closely enough for this repository:
//   * variables already present in the environment always win;
//   * blank lines and `#` comments are skipped, `export KEY=value` is accepted;
//   * single/double quotes are stripped and `\n`/`\r`/`\t`/`\\`/`\"` escapes
//     are honored inside double quotes;
//   * an unquoted `#` that follows whitespace starts a trailing comment;
//   * duplicate keys keep the last value;
//   * CRLF line endings and a UTF-8 BOM are tolerated.

var fs = require("fs");

var KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function unquote(rawValue, lineNumber, filePath) {
  var value = rawValue.trim();
  if (!value) return "";

  var quote = value.charAt(0);
  if (quote === '"' || quote === "'") {
    var end = -1;
    for (var i = 1; i < value.length; i++) {
      if (value.charAt(i) === "\\") {
        i++; // skip the escaped character
        continue;
      }
      if (value.charAt(i) === quote) {
        end = i;
        break;
      }
    }
    if (end === -1) {
      throw new Error(
        "[ibossbad] " +
          filePath +
          ":" +
          lineNumber +
          ": unterminated " +
          (quote === '"' ? "double" : "single") +
          " quoted value."
      );
    }
    var inner = value.slice(1, end);
    var rest = value.slice(end + 1).trim();
    if (rest && rest.charAt(0) !== "#") {
      throw new Error(
        "[ibossbad] " +
          filePath +
          ":" +
          lineNumber +
          ": unexpected characters after the closing quote."
      );
    }
    if (quote === "'") return inner; // single quotes are literal
    return inner.replace(/\\([nrt"\\])/g, function (_m, ch) {
      if (ch === "n") return "\n";
      if (ch === "r") return "\r";
      if (ch === "t") return "\t";
      return ch;
    });
  }

  // Unquoted: drop a trailing comment that is preceded by whitespace.
  var commentAt = value.search(/\s#/);
  if (commentAt !== -1) value = value.slice(0, commentAt);
  return value.trim();
}

function parseEnv(contents, options) {
  options = options || {};
  var filePath = options.filePath || ".env";
  var text = String(contents == null ? "" : contents);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  var result = {};
  var lines = text.split("\n");
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].replace(/\r$/, "");
    var trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === "#") continue;
    if (trimmed.indexOf("export ") === 0) {
      trimmed = trimmed.slice("export ".length).trim();
    }

    var eq = trimmed.indexOf("=");
    if (eq === -1) {
      throw new Error(
        "[ibossbad] " +
          filePath +
          ":" +
          (i + 1) +
          ': expected KEY=value, got "' +
          trimmed.slice(0, 40) +
          '".'
      );
    }

    var key = trimmed.slice(0, eq).trim();
    if (!KEY_RE.test(key)) {
      throw new Error(
        "[ibossbad] " +
          filePath +
          ":" +
          (i + 1) +
          ': invalid variable name "' +
          key.slice(0, 40) +
          '".'
      );
    }
    result[key] = unquote(trimmed.slice(eq + 1), i + 1, filePath);
  }
  return result;
}

// Loads `filePath` into `env` (defaults to process.env). Existing keys are
// never overwritten, matching `node --env-file`. Returns which keys were
// applied so a caller can log something useful.
function loadEnvFile(filePath, env) {
  env = env || process.env;
  var exists = false;
  try {
    exists = fs.existsSync(filePath);
  } catch (_err) {
    exists = false;
  }
  if (!exists) return { loaded: false, path: filePath, applied: [] };

  var parsed = parseEnv(fs.readFileSync(filePath, "utf8"), {
    filePath: filePath,
  });
  var applied = [];
  Object.keys(parsed).forEach(function (key) {
    if (env[key] !== undefined) return;
    env[key] = parsed[key];
    applied.push(key);
  });
  return { loaded: true, path: filePath, applied: applied };
}

module.exports = {
  parseEnv: parseEnv,
  loadEnvFile: loadEnvFile,
};
