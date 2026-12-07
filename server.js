"use strict";

// This is the process entry point: exiting on shutdown/fatal listen errors
// is the intended behavior here.
/* eslint-disable no-process-exit */

var http = require("http");
var createApp = require("./lib/app.js");
var resolvePort = require("./lib/resolve-port.js");

function startServer(options) {
  options = options || {};
  var port = resolvePort(
    options.port !== undefined ? options.port : process.env.PORT,
    options.defaultPort !== undefined ? options.defaultPort : 8080
  );
  var bindHost = options.bindHost || "0.0.0.0";

  var instance = createApp(options);
  var server = http.createServer(instance.app);
  instance.attachUpgrade(server);

  var listening = false;
  server.on("error", function (err) {
    console.error("[ibossbad] Server error:", err.message);
    process.exitCode = 1;
    // A listen failure (EADDRINUSE, EACCES) used to leave the process alive
    // with no server and no signal handlers' work to do. A failure after the
    // socket is up is logged but not fatal on its own.
    if (!listening && require.main === module) {
      console.error("[ibossbad] Could not start the HTTP server; exiting.");
      process.exit(1);
    }
  });

  var shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[ibossbad] " + signal + " received — draining connections...");
    // Stop accepting new connections first so nothing queues more work while
    // the instance drains, then wait for *both* the socket drain and the
    // instance flush (relay tunnels, background timers, queued cloud logs)
    // before exiting.
    var serverClosed = false;
    var instanceDrained = false;
    function maybeExit() {
      if (!serverClosed || !instanceDrained) return;
      console.log("[ibossbad] Shutdown complete.");
      process.exit(0);
    }
    server.close(function () {
      serverClosed = true;
      maybeExit();
    });
    instance.shutdown(function () {
      instanceDrained = true;
      // Idle keep-alive sockets would otherwise hold the close() callback
      // open until the forced-exit timer fires.
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
      maybeExit();
    });
    // Hard exit if connections refuse to drain (keep-alive clients, etc.).
    var force = setTimeout(function () {
      console.warn("[ibossbad] Forced exit after shutdown timeout.");
      process.exit(1);
    }, 10000);
    if (force.unref) force.unref();
  }
  var onSigterm = function () {
    shutdown("SIGTERM");
  };
  var onSigint = function () {
    shutdown("SIGINT");
  };
  process.on("SIGTERM", onSigterm);
  process.on("SIGINT", onSigint);
  server.on("close", function () {
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGINT", onSigint);
    if (!shuttingDown && instance.shutdown) {
      instance.shutdown();
    }
  });

  server.listen(port, bindHost, function () {
    listening = true;
    console.log(
      "Ibossbad proxy server live on http://" + bindHost + ":" + port
    );
    if (instance.startGameAvailabilitySchedule) {
      instance.startGameAvailabilitySchedule();
    }
  });

  return server;
}

if (require.main === module) {
  try {
    startServer();
  } catch (err) {
    console.error("[ibossbad] " + err.message);
    process.exit(1);
  }
}

module.exports = startServer;
module.exports.createApp = createApp;
