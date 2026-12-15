"use strict";

var path = require("path");
var Transform = require("stream").Transform;
var StringDecoder = require("string_decoder").StringDecoder;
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
    // Cloudflare marks interstitial challenge responses with this header.
    // Do not inject the proxy's page bootstrap into the challenge document:
    // it wraps browser APIs and may interfere with Cloudflare's own browser
    // integrity checks. Keep normal URL rewriting so challenge assets still
    // travel through the proxy.
    if (
      data.headers &&
      String(data.headers["cf-mitigated"] || "").toLowerCase() === "challenge"
    ) {
      return;
    }
    if (contentTypes.html.includes(data.contentType)) {
      let injected = false;
      // For pages with neither a <head> nor a <body> marker there is nowhere
      // to inject; bound the pre-injection buffer so pathological input
      // cannot exhaust memory.
      const MAX_PRE_INJECT_BUFFER = 64 * 1024;
      // Chunks can split inside a multi-byte UTF-8 character or inside the
      // marker tag itself. Decode with StringDecoder and hold text back
      // until the marker is seen (bounded above), so non-ASCII pages are
      // never corrupted and the snippet is never silently dropped.
      const decoder = new StringDecoder("utf8");
      let buffered = "";
      const snippet = `\n<script src="${clientScriptPathWeb}?v=2"></script>\n<script>unblockerInit(${jsonForInlineScript(
        {
          prefix,
          url: data.url,
          isolateStorage: Boolean(isolateStorage),
        }
      )}, window);</script>\n`;

      var tryInject = function (text, isFlush) {
        if (injected) return text;
        buffered += text;
        const headMatch = /<head(?=[\s>/])[^>]*>/i.exec(buffered);
        const bodyMatch = /<body(?=[\s>/])[^>]*>/i.exec(buffered);
        if (headMatch && (!bodyMatch || headMatch.index < bodyMatch.index)) {
          injected = true;
          const insertAt = headMatch.index + headMatch[0].length;
          const out =
            buffered.slice(0, insertAt) + snippet + buffered.slice(insertAt);
          buffered = "";
          return out;
        }
        if (bodyMatch) {
          injected = true;
          const insertAt = bodyMatch.index;
          const out =
            buffered.slice(0, insertAt) + snippet + buffered.slice(insertAt);
          buffered = "";
          return out;
        }
        if (buffered.length > MAX_PRE_INJECT_BUFFER || isFlush) {
          // Give up on this document: forward everything as-is.
          injected = true;
          const out = buffered;
          buffered = "";
          return out;
        }
        return "";
      };

      data.stream = data.stream.pipe(
        new Transform({
          decodeStrings: false,
          transform: function (chunk, encoding, next) {
            const text =
              typeof chunk === "string" ? chunk : decoder.write(chunk);
            this.push(tryInject(text, false));
            next();
          },
          flush: function (next) {
            const tail = decoder.end();
            this.push(tryInject(tail, true));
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
