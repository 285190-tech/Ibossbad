"use strict";

var path = require("path");
var Transform = require("stream").Transform;
var send = require("send");
var contentTypes = require("./content-types");

module.exports = function (config) {
  config = config && typeof config === "object" ? config : {};
  const prefix =
    typeof config.prefix === "string" && config.prefix
      ? config.prefix
      : "/proxy/";
  const isolateStorage = Boolean(config.isolateStorage);
  const clientDir = "client";
  const clientScriptPathWeb = prefix + clientDir + "/unblocker-client.js";
  const clientScriptPathFs = path.join(
    __dirname,
    clientDir,
    "unblocker-client.js"
  );
  const isProduction = process.env.NODE_ENV === "production";
  const sendOpts = {
    acceptRanges: false,
    immutable: isProduction,
    index: false,
    maxAge: "10m",
  };

  // The bootstrap config is embedded in an inline <script>. JSON.stringify
  // leaves "<", ">" and "&" untouched, so a proxied URL containing
  // "</script>" would otherwise terminate the element early and inject
  // markup. Escape the HTML-significant characters (and the JS line
  // separators) so the payload can only ever be read as data.
  function jsonForInlineScript(value) {
    return JSON.stringify(value)
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e")
      .replace(/&/g, "\\u0026")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function server(req, res, next) {
    const cleanUrl = (req.url || "").split("?")[0];
    if (cleanUrl === clientScriptPathWeb) {
      send(req, clientScriptPathFs, sendOpts).pipe(res);
      return;
    }
    next();
  }

  function injector(data) {
    if (contentTypes.html.includes(data.contentType)) {
      let injected = false;
      const snippet = `\n<script src="${clientScriptPathWeb}?v=2"></script>\n<script>unblockerInit(${jsonForInlineScript(
        {
          prefix,
          url: data.url,
          isolateStorage: Boolean(isolateStorage),
        }
      )}, window);</script>\n`;

      data.stream = data.stream.pipe(
        new Transform({
          decodeStrings: false,
          transform: function (chunk, encoding, next) {
            let updated = chunk.toString();
            if (!injected) {
              if (/(<head[^>]*>)/i.test(updated)) {
                updated = updated.replace(/(<head[^>]*>)/i, `$1${snippet}`);
                injected = true;
              } else if (/(<body[^>]*>)/i.test(updated)) {
                updated = updated.replace(/(<body[^>]*>)/i, `${snippet}$1`);
                injected = true;
              }
            }
            this.push(updated, "utf8");
            next();
          },
        })
      );
    }
  }

  injector.jsonForInlineScript = jsonForInlineScript; // for testing

  return {
    server,
    injector,
  };
};
