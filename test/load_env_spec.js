"use strict";

// Unit coverage for lib/load-env.js, the `.env` reader `npm start` uses.
// The server deliberately reads process.env directly, so this shim is the only
// place a malformed or quoted value can be misinterpreted.

var fs = require("fs");
var os = require("os");
var path = require("path");
var tap = require("tap");
var loadEnv = require("../lib/load-env.js");

function tempEnvFile(contents) {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), "ibossbad-env-"));
  var file = path.join(dir, ".env");
  fs.writeFileSync(file, contents);
  return file;
}

tap.test("parseEnv reads the shapes .env.example uses", function (t) {
  var parsed = loadEnv.parseEnv(
    [
      "# Ibossbad configuration",
      "",
      "PORT=8080",
      "PROXY_PASSCODE=change-me",
      "SESSION_SECRET=",
      "  SPACED  =  value with spaces  ",
      "export EXPORTED=yes",
      "DUP=first",
      "DUP=second",
    ].join("\n")
  );

  t.equal(parsed.PORT, "8080", "plain values");
  t.equal(parsed.PROXY_PASSCODE, "change-me", "values with dashes");
  t.equal(parsed.SESSION_SECRET, "", "empty values stay empty");
  t.equal(parsed.SPACED, "value with spaces", "surrounding whitespace trimmed");
  t.equal(parsed.EXPORTED, "yes", "`export KEY=value` is accepted");
  t.equal(parsed.DUP, "second", "the last duplicate wins");
  t.notOk("PORT # comment" in parsed, "comments do not create keys");
  t.end();
});

tap.test(
  "parseEnv handles quoting, escapes and trailing comments",
  function (t) {
    var parsed = loadEnv.parseEnv(
      [
        'DOUBLE="line\\nbreak"',
        "SINGLE='literal \\n stays'",
        'HASH="value # not a comment"',
        "TRAILING=value # comment",
        "TRAILING_NOSPACE=value#kept",
        'QUOTED_THEN_COMMENT="v" # done',
      ].join("\n")
    );

    t.equal(parsed.DOUBLE, "line\nbreak", "double quotes expand escapes");
    t.equal(parsed.SINGLE, "literal \\n stays", "single quotes are literal");
    t.equal(parsed.HASH, "value # not a comment", "quotes protect #");
    t.equal(
      parsed.TRAILING,
      "value",
      "an unquoted trailing comment is dropped"
    );
    t.equal(
      parsed.TRAILING_NOSPACE,
      "value#kept",
      "# without whitespace stays"
    );
    t.equal(parsed.QUOTED_THEN_COMMENT, "v", "a comment may follow a quote");
    t.end();
  }
);

tap.test("parseEnv tolerates CRLF and a BOM", function (t) {
  var parsed = loadEnv.parseEnv("\uFEFFA=1\r\nB=2\r\n");
  t.same(parsed, { A: "1", B: "2" }, "CRLF line endings and a BOM are fine");
  t.end();
});

tap.test("parseEnv rejects malformed lines with file and line", function (t) {
  t.throws(
    function () {
      loadEnv.parseEnv("GOOD=1\nNOT_AN_ASSIGNMENT\n", { filePath: "x.env" });
    },
    /x\.env:2: expected KEY=value/,
    "a line without '=' fails with its location"
  );

  t.throws(
    function () {
      loadEnv.parseEnv("1BAD=value\n", { filePath: "x.env" });
    },
    /x\.env:1: invalid variable name/,
    "an invalid name fails with its location"
  );

  t.throws(
    function () {
      loadEnv.parseEnv('OPEN="unterminated\n', { filePath: "x.env" });
    },
    /x\.env:1: unterminated double quoted value/,
    "an unterminated quote fails with its location"
  );

  t.throws(
    function () {
      loadEnv.parseEnv('TRAILING="v" junk\n', { filePath: "x.env" });
    },
    /x\.env:1: unexpected characters/,
    "junk after a closing quote is rejected"
  );
  t.end();
});

tap.test("loadEnvFile never overrides the existing environment", function (t) {
  var file = tempEnvFile(
    "PROXY_PASSCODE=from-file\nSESSION_SECRET=from-file\n"
  );
  var env = { PROXY_PASSCODE: "from-shell" };
  var result = loadEnv.loadEnvFile(file, env);

  t.equal(result.loaded, true, "the file was read");
  t.equal(env.PROXY_PASSCODE, "from-shell", "existing values win");
  t.equal(env.SESSION_SECRET, "from-file", "missing values are applied");
  t.same(
    result.applied,
    ["SESSION_SECRET"],
    "only the applied keys are reported (used for the startup log)"
  );
  t.end();
});

tap.test("loadEnvFile reports a missing file without throwing", function (t) {
  var result = loadEnv.loadEnvFile(
    path.join(os.tmpdir(), "ibossbad-env-does-not-exist", ".env"),
    {}
  );
  t.equal(result.loaded, false, "a missing .env is not an error");
  t.same(result.applied, [], "and nothing is applied");
  t.end();
});

tap.test("npm start uses the env-loading entry point", function (t) {
  var pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")
  );
  t.match(
    pkg.scripts.start,
    /scripts\/start\.js$/,
    "`npm start` loads .env before booting"
  );
  t.match(
    pkg.scripts["start:env"],
    /scripts\/start\.js$/,
    "`npm run start:env` is an alias, not a --env-file-only flag"
  );
  t.match(
    pkg.engines.node,
    />=20\.6\.0/,
    "engines matches the documented floor"
  );
  t.ok(
    fs.existsSync(path.join(__dirname, "..", "scripts", "start.js")),
    "the entry point exists"
  );
  t.end();
});
