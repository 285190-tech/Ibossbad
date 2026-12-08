"use strict";

var childProcess = require("child_process");
var fs = require("fs");
var vm = require("vm");
var path = require("path");
var test = require("tap").test;

var checkScript = path.join(
  __dirname,
  "..",
  "scripts",
  "check-game-catalog.js"
);

test("catalog includes additional existing games", function (t) {
  var catalogWindow = {};
  vm.runInNewContext(
    fs.readFileSync(
      path.join(__dirname, "..", "public", "games-catalog.js"),
      "utf8"
    ),
    { window: catalogWindow }
  );
  var games = catalogWindow.IbossGamesCatalog.builtin;
  var newOnlineGameTitles = [
    "Bonk.io",
    "Diep.io",
    "Fallen London",
    "Free Rider HD",
    "Gartic Phone",
    "Gartic.io",
    "Hole.io",
    "Isleward",
    "Lichess",
    "Little Alchemy 2",
    "Little Big Snake",
    "Minecraft Classic",
    "Minesweeper Online",
    "Pac-Man",
    "Paper.io 2",
    "PlayingCards.io",
    "Quick, Draw!",
    "Shell Shockers",
    "Skribbl.io",
    "Solitaired",
    "Sudoku.com",
    "TETR.IO",
    "Tetris",
    "TimeGuessr",
    "Wormate.io",
    "World's Hardest Game",
    "24/7 Checkers",
    "24/7 Mahjong",
    "AdventureQuest Worlds",
    "Antimatter Dimensions",
    "Backgammon",
    "BuildNow GG",
    "City Guesser",
    "Ev.io",
    "GeoFS",
    "GeoGuessr",
    "Grow Cube",
    "Grow Island",
    "HaxBall",
    "Hex FRVR",
    "Jstris",
    "Kittens Game",
    "Line Rider",
    "Little Alchemy",
    "Make It Meme",
    "Melvor Idle",
    "OpenFront.io",
    "Poptropica",
    "Red Ball 4",
    "Reversi",
    "Territorial.io",
    "World's Hardest Game 2",
    "Trimps",
    "Venge.io",
    "WorldGuessr",
    "ZombsRoyale.io",
  ];
  var catalogNewOnlineGames = games.filter(function (game) {
    return newOnlineGameTitles.indexOf(game.title) !== -1;
  });
  var availableCategories = catalogWindow.IbossGamesCatalog.categories.map(
    function (category) {
      return category.id;
    }
  );
  t.equal(
    games.length,
    266,
    "the catalog now has 266 real game and app entries"
  );
  t.same(
    catalogNewOnlineGames
      .map(function (game) {
        return game.title;
      })
      .sort(),
    newOnlineGameTitles.slice().sort(),
    "all 56 additional existing games are represented"
  );
  t.ok(
    catalogNewOnlineGames.every(function (game) {
      return (
        /^https:\/\//.test(game.url) &&
        availableCategories.indexOf(game.category) !== -1
      );
    }),
    "each new online game has a secure destination and visible category"
  );
  var entries = games.filter(function (game) {
    return (
      ["Agar.io", "Slither.io", "Where Is The Water?"].indexOf(game.title) !==
      -1
    );
  });

  t.same(
    entries.map(function (game) {
      return [game.title, game.url];
    }),
    [
      ["Agar.io", "https://agar.io/"],
      ["Slither.io", "https://slither.io/"],
      ["Where Is The Water?", "/mgg-games/where-is-the-water/"],
    ],
    "real games are linked to their live site or existing hosted build"
  );
  t.end();
});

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
