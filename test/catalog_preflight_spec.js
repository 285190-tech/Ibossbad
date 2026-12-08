"use strict";

var childProcess = require("child_process");
var path = require("path");
var test = require("tap").test;

var checkScript = path.join(
  __dirname,
  "..",
  "scripts",
  "check-game-catalog.js"
);

test("catalog preflight validates local game covers and reports provenance gaps", function (t) {
  var output = childProcess.execFileSync(
    process.execPath,
    [checkScript, "--json"],
    { encoding: "utf8" }
  );
  var report = JSON.parse(output);

  t.equal(report.ok, true, "catalog structure and local WebP covers are valid");
  t.ok(report.catalogEntries > 0, "preflight reads the built-in catalog");
  t.equal(
    report.webpCovers,
    report.catalogEntries,
    "each catalog item has a corresponding cover"
  );
  t.ok(
    Number.isInteger(report.missingCoverSources),
    "unrecorded image provenance is visible"
  );
  t.equal(
    report.missingCoverSourceFiles.length,
    report.missingCoverSources,
    "the report names every cover without a source record"
  );
  t.ok(
    Number.isInteger(report.sourceRightsUnverified),
    "unverified rights are not presented as cleared"
  );
  t.equal(
    report.sourceRightsUnverifiedFiles.length,
    report.sourceRightsUnverified,
    "the report names every source record without verified rights"
  );
  t.same(report.errors, [], "valid catalog produces no preflight errors");

  var strict = childProcess.spawnSync(
    process.execPath,
    [checkScript, "--json", "--strict-provenance"],
    { encoding: "utf8" }
  );
  t.equal(strict.status, 1, "strict provenance mode fails while gaps remain");
  var strictReport = JSON.parse(strict.stdout);
  t.equal(strictReport.strictProvenance, true, "strict mode is reported");
  t.ok(
    strictReport.errors.some(function (error) {
      return error.indexOf("Missing source record for cover: ") === 0;
    }),
    "strict mode explains missing source records"
  );
  t.ok(
    strictReport.errors.some(function (error) {
      return error.indexOf("Rights status is not verified: ") === 0;
    }),
    "strict mode explains unverified rights statuses"
  );
  t.end();
});
