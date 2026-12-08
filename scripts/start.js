"use strict";

// This module is a process entry point: exiting with a non-zero code on a
// configuration or listen failure is the intended behavior.
/* eslint-disable no-process-exit */

// `npm start` entry point.
//
// Loads `.env` from the repository root when it exists (existing environment
// variables always win) and then boots the server, so the documented
// `cp .env.example .env && npm start` flow actually uses the edited settings.
// `node server.js` remains the bare entry point for Docker, systemd and any
// orchestrator that injects the environment itself.

var path = require("path");
var loadEnvFile = require("../lib/load-env.js").loadEnvFile;

var envPath = path.join(__dirname, "..", ".env");
try {
  var result = loadEnvFile(envPath);
  if (result.loaded) {
    console.log(
      "[ibossbad] Loaded " +
        envPath +
        " (" +
        result.applied.length +
        " variable" +
        (result.applied.length === 1 ? "" : "s") +
        " applied; existing environment values kept)."
    );
  } else {
    console.log(
      "[ibossbad] No .env file at " +
        envPath +
        " — using the current environment."
    );
  }
} catch (err) {
  // A malformed .env used to be silently ignored; fail loudly with the file
  // and line number instead of booting with defaults.
  console.error("[ibossbad] " + err.message);
  process.exit(1);
}

var startServer = require("../server.js");
try {
  startServer();
} catch (err) {
  console.error("[ibossbad] " + err.message);
  process.exit(1);
}
