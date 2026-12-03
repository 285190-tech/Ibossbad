"use strict";

// This is the process entry point: exiting on shutdown/fatal listen errors
// is the intended behavior here.
/* eslint-disable no-process-exit */

var http = require("http");
var createApp = require("./lib/app.js");

function startServer(options) {
  options = options || {};
  var port = Number(options.port || process.env.PORT || 8080);
  var bindHost = options.bindHost || "0.0.0.0";

  var instance = createApp(options);
  var server = http.createServer(instance.app);
  instance.attachUpgrade(server);

  server.on("error", function (err) {
    console.error("[ibossbad] Server error:", err.message);
    process.exitCode = 1;
  });

  var shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[ibossbad] " + signal + " received — draining connections...");
    // Disconnect live relay tunnels, stop background timers, and flush
    // queued cloud logs first so deploys don't drop state silently.
    instance.shutdown(function () {
      server.close(function () {
        console.log("[ibossbad] Shutdown complete.");
        process.exit(0);
      });
      if (typeof server.closeIdleConnections === "function") {
        server.closeIdleConnections();
      }
    });
    // Hard exit if connections refuse to drain (keep-alive clients, etc.).
    var force = setTimeout(function () {
      console.warn("[ibossbad] Forced exit after shutdown timeout.");
      process.exit(1);
    }, 10000);
    if (force.unref) force.unref();
  }
  process.on("SIGTERM", function () {
    shutdown("SIGTERM");
  });
  process.on("SIGINT", function () {
    shutdown("SIGINT");
  });

  server.listen(port, bindHost, function () {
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
  startServer();
}

module.exports = startServer;
module.exports.createApp = createApp;
