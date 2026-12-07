"use strict";
var http = require("http"),
  https = require("https"),
  net = require("net");
var debugWS = require("debug")("unblocker:websocket");
var sanitizeRequestHeaders = require("./proxy.js").sanitizeRequestHeaders;
var cookiesLib = require("./cookies.js");
var publicIpPolicy = require("./public-ip-policy.js");

var STRIPPED_WS_RESPONSE_HEADERS = {
  "strict-transport-security": true,
  "public-key-pins": true,
  "public-key-pins-report-only": true,
};

module.exports = function (config) {
  function isSecureClientRequest(request) {
    if (!request) return false;
    if (typeof request.thisSite === "function") {
      return request.thisSite().indexOf("https://") === 0;
    }
    if (request.protocol === "https") return true;
    var socket = request.socket || request.connection;
    return Boolean(socket && socket.encrypted);
  }

  function proxyWebsocket(data) {
    const { uri, clientSocket, clientHead } = data;

    var upgraded = false;

    var onError = function (err) {
      debugWS("websocket error", arguments);
      try {
        if (!upgraded && !data.remoteResponse) {
          if (config.publicOnlyProxy && err && err.code === "EACCES") {
            clientSocket.end(
              "HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"
            );
            return;
          }
          clientSocket.end(
            "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"
          );
          return;
        }
        clientSocket.end();
      } catch (ex) {
        // ignore
      }
    };

    if (
      !uri ||
      !uri.hostname ||
      (uri.protocol !== "http:" && uri.protocol !== "https:") ||
      uri.auth
    ) {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }

    sanitizeRequestHeaders(data.headers);

    config.requestMiddleware.forEach((middleware) => middleware(data));

    if (
      config.publicOnlyProxy &&
      net.isIP(uri.hostname) &&
      !publicIpPolicy.isPublicAddress(uri.hostname)
    ) {
      clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }

    var options = {
      host: uri.hostname,
      port: uri.port,
      path: uri.path,
      method: data.clientRequest.method,
      headers: data.headers,
      maxHeaderSize: config.maxHeaderSize,
    };

    if (uri.protocol == "http:" && config.httpAgent) {
      options.agent = config.httpAgent;
    }
    if (uri.protocol == "https:" && config.httpsAgent) {
      options.agent = config.httpsAgent;
    }

    var proto = uri.protocol == "https:" ? https : http;

    debugWS("sending remote request: ", options);

    // Bound the handshake: an origin that accepts the TCP connection but never
    // answers the upgrade would otherwise hold the client socket (and this
    // process's file descriptor) open indefinitely. The timer is cleared as
    // soon as the upgrade succeeds or fails; an established tunnel is never
    // timed out.
    var handshakeTimeoutMs = Number(config.websocketHandshakeTimeoutMs);
    if (!isFinite(handshakeTimeoutMs)) handshakeTimeoutMs = 30000;
    var handshakeTimer = null;
    function clearHandshakeTimer() {
      if (handshakeTimer) {
        clearTimeout(handshakeTimer);
        handshakeTimer = null;
      }
    }
    function failHandshake(reason) {
      debugWS("websocket handshake failed: %s", reason);
      clearHandshakeTimer();
      if (data.remoteRequest && !upgraded) {
        try {
          data.remoteRequest.destroy();
        } catch (ex) {
          // ignore
        }
      }
      try {
        clientSocket.end(
          "HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n"
        );
      } catch (ex) {
        // ignore
      }
    }
    if (handshakeTimeoutMs > 0) {
      handshakeTimer = setTimeout(function () {
        handshakeTimer = null;
        if (!upgraded) failHandshake("timeout");
      }, handshakeTimeoutMs);
      if (handshakeTimer.unref) handshakeTimer.unref();
    }

    // Until the tunnel is established nothing listens for client-side socket
    // errors, so a reset during the handshake would surface as an unhandled
    // 'error' event and crash the process. Handle it here and tear the
    // half-open upstream request down with it.
    clientSocket.on("error", function (err) {
      debugWS("error in client socket", err);
      if (upgraded) return; // the tunnel handlers below clean up
      clearHandshakeTimer();
      if (data.remoteRequest) {
        try {
          data.remoteRequest.destroy();
        } catch (ex) {
          // ignore
        }
      }
      try {
        clientSocket.destroy();
      } catch (ex) {
        // ignore
      }
    });
    clientSocket.on("close", function () {
      if (upgraded || !data.remoteRequest) return;
      clearHandshakeTimer();
      try {
        data.remoteRequest.destroy();
      } catch (ex) {
        // ignore
      }
    });

    data.remoteRequest = proto.request(options, function (remoteResponse) {
      debugWS("websocket remote response recieved");
      clearHandshakeTimer();
      data.remoteResponse = remoteResponse;
      data.remoteResponse.on("error", onError);

      // The origin answered with a normal HTTP response instead of a 101, so
      // the upgrade was refused (401/403/404/5xx ...). Previously nothing was
      // written back and the client socket hung until it timed out. Relay the
      // real status so the browser can report why the tunnel failed.
      var statusCode = remoteResponse.statusCode || 502;
      var statusMessage = (remoteResponse.statusMessage || "").replace(
        /[\r\n]+/g,
        " "
      );
      var reason = statusMessage ? " " + statusMessage : "";
      debugWS("upstream refused the upgrade: %s%s", statusCode, reason);
      try {
        remoteResponse.resume();
        clientSocket.end(
          "HTTP/1.1 " +
            statusCode +
            reason +
            "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
        );
      } catch (ex) {
        onError(ex);
      }
    });

    data.remoteRequest.on("error", function (err) {
      clearHandshakeTimer();
      onError(err);
    });

    data.remoteRequest.end();

    data.remoteRequest.on(
      "upgrade",
      function (remoteResponse, remoteSocket, remoteHead) {
        debugWS("websocket proxy established", remoteResponse.rawHeaders);
        clearHandshakeTimer();
        upgraded = true;

        if (clientSocket.destroyed || !clientSocket.writable) {
          remoteSocket.destroy();
          return;
        }

        var secureProxy = isSecureClientRequest(data.clientRequest);
        var headers = "HTTP/1.1 101 Web Socket Protocol Handshake\r\n";
        var rawHeaders = remoteResponse.rawHeaders || [];
        for (var i = 0; i + 1 < rawHeaders.length; i += 2) {
          var headerName = String(rawHeaders[i] || "").replace(/[\r\n]+/g, "");
          var headerVal = String(rawHeaders[i + 1] || "").replace(
            /[\r\n]+/g,
            ""
          );
          var lowerName = headerName.toLowerCase();
          if (!headerName || STRIPPED_WS_RESPONSE_HEADERS[lowerName]) {
            continue;
          }
          if (lowerName === "set-cookie") {
            var scopedCookie = cookiesLib.rewriteSetCookieHeader(
              headerVal,
              config.prefix,
              uri,
              secureProxy
            );
            if (!scopedCookie) continue;
            headerVal = scopedCookie.replace(/[\r\n]+/g, "");
          }
          headers += headerName + ": " + headerVal + "\r\n";
        }
        headers += "\r\n";

        debugWS("sending headers", headers);

        clientSocket.write(headers);

        data.remoteResponse = remoteResponse;

        if (remoteHead && remoteHead.length) {
          debugWS("sending remoteHead", remoteHead);
          clientSocket.write(remoteHead);
        }
        // Bytes received after the client upgrade headers are tunnel data,
        // not an HTTP request body. Forward them only after a successful 101.
        if (clientHead && clientHead.length) {
          remoteSocket.write(clientHead);
        }
        clientSocket.pipe(remoteSocket);
        remoteSocket.pipe(clientSocket);

        clientSocket.on("error", function (err) {
          debugWS("error in client socket", err);
          remoteSocket.end();
          clientSocket.end();
        });

        remoteSocket.on("error", function (err) {
          debugWS("error in remote socket", err);
          clientSocket.end();
          remoteSocket.end();
        });

        clientSocket.on("close", function () {
          if (!remoteSocket.destroyed) remoteSocket.destroy();
        });

        remoteSocket.on("close", function () {
          if (!clientSocket.destroyed) clientSocket.destroy();
        });

        if (debugWS.enabled) {
          clientSocket.on("data", function (chunk) {
            debugWS("from ws client: ", chunk.toString());
          });
          remoteSocket.on("data", function (chunk) {
            debugWS("from ws remote: ", chunk.toString());
          });
        }
      }
    );
  }

  return proxyWebsocket;
};
