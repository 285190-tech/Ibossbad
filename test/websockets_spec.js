"use strict";

var fs = require("fs"),
  net = require("net"),
  test = require("tap").test,
  getServers = require("./test_utils.js").getServers;
const WebSocket = require("ws");

var sourceContent = fs.readFileSync(__dirname + "/source/index.html");

// ws@8 delivers text-frame payloads and close reasons as Buffers; ws@7
// delivered strings. Normalize so assertions are version-agnostic.
const asText = (m) => (Buffer.isBuffer(m) ? m.toString("utf8") : m);

test("it should pass text messages over a websocket connection", function (t) {
  t.plan(3);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function connection(ws) {
      ws.on("message", function incoming(message) {
        t.equal(asText(message), "message from client");
      });

      ws.send("message from server");
    });

    const wsurl = new URL(servers.proxiedUrl);
    wsurl.protocol = "ws:";
    const ws = new WebSocket(wsurl.href);

    ws.on("open", function open() {
      ws.send("message from client");
    });

    ws.on("message", function incoming(message) {
      t.equal(asText(message), "message from server");
      ws.close();
      servers.kill(function () {
        t.end();
      });
    });
  });
});

test("it should pass binary messages over a websocket connection", function (t) {
  t.plan(3);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function connection(ws) {
      ws.on("message", function incoming(message) {
        t.same(Uint8Array.from(message), Uint8Array.from([1, 2, 3, 4, 5]));
      });

      ws.send(Uint8Array.from([5, 4, 3, 2, 1]));
    });

    const wsurl = new URL(servers.proxiedUrl);
    wsurl.protocol = "ws:";
    const ws = new WebSocket(wsurl.href);

    ws.on("open", function open() {
      ws.send(Uint8Array.from([1, 2, 3, 4, 5]));
    });

    ws.on("message", function incoming(message) {
      t.same(Uint8Array.from(message), Uint8Array.from([5, 4, 3, 2, 1]));
      ws.close();
      servers.kill(function () {
        t.end();
      });
    });
  });
});

test("it should forward the path in a websocket requests", function (t) {
  t.plan(2);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function connection(ws, req) {
      t.equal(req.url, "/websocket-path");
      ws.close();
      servers.kill(function () {
        t.end();
      });
    });

    const wsurl = new URL(servers.proxiedUrl + "websocket-path");
    wsurl.protocol = "ws:";
    new WebSocket(wsurl.href);
  });
});

test("it should forward the path in a websocket requests when the prefix is missing but a referer header is avaliable", function (t) {
  t.plan(2);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function connection(ws, req) {
      t.equal(req.url, "/websocket-path");
      ws.close();
      servers.kill(function () {
        t.end();
      });
    });

    const wsurl = new URL(servers.homeUrl + "websocket-path");
    wsurl.protocol = "ws:";
    new WebSocket(wsurl.href, { headers: { referer: servers.proxiedUrl } });
  });
});

test("it should close the connection when unable to determine the target url", function (t) {
  t.plan(2);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wsurl = new URL(servers.homeUrl + "websocket-path");
    wsurl.protocol = "ws:";
    const ws = new WebSocket(wsurl.href);
    ws.on("unexpected-response", (req, res) => {
      t.equal(res.statusCode, 400);
      servers.kill(function () {
        t.end();
      });
    });
  });
});

test("it should forward the close reason from the client to the remote server", function (t) {
  t.plan(5);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function connection(ws /*, req*/) {
      t.ok(ws, "server connection event");
      ws.on("close", function (code, reason) {
        t.equal(code, 1008);
        t.equal(asText(reason), "Policy Violation (sent from client)");
        servers.kill(function () {
          t.end();
        });
      });
    });

    const wsurl = new URL(servers.proxiedUrl + "websocket-path");
    wsurl.protocol = "ws:";
    const wsc = new WebSocket(wsurl.href);
    wsc.on("open", function () {
      t.ok(true, "client open event");
      wsc.close(1008, "Policy Violation (sent from client)");
    });
  });
});

test("it should forward the close reason from the remote server to the client", function (t) {
  t.plan(4);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function connection(ws /*, req*/) {
      t.ok(ws, "server connection event");
      ws.close(1008, "Policy Violation (sent from server)");
    });

    const wsurl = new URL(servers.proxiedUrl + "websocket-path");
    wsurl.protocol = "ws:";
    const wsc = new WebSocket(wsurl.href);
    wsc.on("close", function (code, reason) {
      t.equal(code, 1008);
      t.equal(asText(reason), "Policy Violation (sent from server)");
      servers.kill(function () {
        t.end();
      });
    });
  });
});
test("it should relay an upstream refusal instead of hanging", function (t) {
  t.plan(2);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    // The origin answers the upgrade request with a plain HTTP response.
    servers.remoteServer.on("upgrade", function (req, socket) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    });

    const wsurl = new URL(servers.proxiedUrl + "websocket-path");
    const sock = net.connect(servers.proxyPort, "127.0.0.1", function () {
      sock.write(
        "GET " +
          wsurl.pathname +
          " HTTP/1.1\r\n" +
          "Host: 127.0.0.1:" +
          servers.proxyPort +
          "\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n"
      );
    });

    let received = "";
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      t.match(received, /^HTTP\/1\.1 403/, "client sees the upstream status");
      servers.kill(function () {
        t.end();
      });
    }
    sock.on("data", function (chunk) {
      received += chunk.toString("utf8");
      finish();
    });
    sock.on("close", function () {
      finish();
    });
    sock.on("error", function () {
      finish();
    });
    // Without a relayed response the client socket would never close.
    var timer = setTimeout(function () {
      t.fail("client never received a response to the refused upgrade");
      sock.destroy();
      servers.kill(function () {
        t.end();
      });
    }, 3000);
  });
});

test("it should survive a client reset while the upstream handshake is pending", function (t) {
  t.plan(3);
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);

    let upstreamClosed = false;
    servers.remoteServer.on("upgrade", function (req, socket) {
      // Never answer; hold the handshake open. Either "end" (FIN from the
      // proxy) or "close" proves the half-open upstream request was torn down.
      socket.on("end", function () {
        upstreamClosed = true;
      });
      socket.on("close", function () {
        upstreamClosed = true;
      });
      socket.on("error", function () {});
    });

    const wsurl = new URL(servers.proxiedUrl + "websocket-path");
    const sock = net.connect(servers.proxyPort, "127.0.0.1", function () {
      sock.write(
        "GET " +
          wsurl.pathname +
          " HTTP/1.1\r\n" +
          "Host: 127.0.0.1:" +
          servers.proxyPort +
          "\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n"
      );
      setTimeout(function () {
        sock.resetAndDestroy();
      }, 100);
    });
    sock.on("error", function () {});

    // An unhandled socket 'error' in the proxy would crash this process; the
    // upstream half-open request must also be torn down.
    setTimeout(function () {
      t.ok(true, "proxy process is still alive after the client reset");
      t.ok(upstreamClosed, "the pending upstream handshake was aborted");
      servers.kill(function () {
        t.end();
      });
    }, 600);
  });
});

test("forwards bytes received with upgrade headers only after upstream accepts", function (t) {
  getServers({ sourceContent }, function (err, servers) {
    t.error(err);
    const wss = new WebSocket.Server({ server: servers.remoteServer });
    wss.on("connection", function (ws) {
      ws.on("message", function (message) {
        t.equal(asText(message), "early");
        ws.terminate();
        client.destroy();
        servers.kill(function () {
          t.end();
        });
      });
    });

    const target = new URL(servers.proxiedUrl);
    const client = net.connect(
      Number(target.port),
      target.hostname,
      function () {
        // Masked WebSocket text frame, deliberately sent in the same write as
        // the upgrade to exercise Node's upgrade `head` argument.
        const frame = Buffer.from([
          0x81,
          0x85,
          1,
          2,
          3,
          4,
          0x64,
          0x63,
          0x71,
          0x68,
          0x78,
        ]);
        const request =
          "GET " +
          target.pathname +
          " HTTP/1.1\r\nHost: " +
          target.host +
          "\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
          "Sec-WebSocket-Version: 13\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
        client.write(Buffer.concat([Buffer.from(request), frame]));
      }
    );
    client.on("error", function (socketErr) {
      t.fail(socketErr.message);
    });
  });
});
