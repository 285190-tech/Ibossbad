"use strict";

importScripts("/scram/scramjet.all.js");

const { ScramjetServiceWorker } = $scramjetLoadWorker();
const scramjet = new ScramjetServiceWorker();

const CORE_PRECACHE_NAME = "ibossbad-core-v1";
const ASSET_CACHE_NAME = "ibossbad-scramjet-v1";
const MAX_SINGLE_ASSET_BYTES = 30 * 1024 * 1024; // 30 MB per asset ceiling
const MAX_TOTAL_CACHE_BYTES = 120 * 1024 * 1024; // 120 MB total Chromebook ceiling

const CORE_PRECACHE_URLS = [
  "/scram/scramjet.wasm.wasm",
  "/scram/scramjet.all.js",
  "/scram/scramjet.sync.js",
  "/baremux/index.js",
];

// O(1) domain suffix Set covering 230+ ad, tracker, telemetry & crash-reporting hosts.
// Entries are matched against the lower-cased request hostname by suffix, so
// the list must stay free of duplicates, of paths (a hostname never contains
// "/") and of subdomains that a listed parent already covers.
const AD_BLOCK_DOMAINS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "google-analytics.com",
  "googletagmanager.com",
  "googletagservices.com",
  "adservice.google.com",
  "2mdn.net",
  "adnxs.com",
  "adsrvr.org",
  "criteo.net",
  "taboola.com",
  "outbrain.com",
  "scorecardresearch.com",
  "rubiconproject.com",
  "pubmatic.com",
  "openx.net",
  "casalemedia.com",
  "moatads.com",
  "quantserve.com",
  "adform.net",
  "smartadserver.com",
  "popads.net",
  "popcash.net",
  "propellerads.com",
  "adsterra.com",
  "exoclick.com",
  "juicyads.com",
  "trafficjunky.net",
  "revcontent.com",
  "mgid.com",
  "teads.tv",
  "sharethrough.com",
  "triplelift.com",
  "indexexchange.com",
  "33across.com",
  "sovrn.com",
  "lijit.com",
  "bidswitch.net",
  "contextweb.com",
  "advertising.com",
  "adtechus.com",
  "amazon-adsystem.com",
  "media.net",
  "yieldmo.com",
  "spotxchange.com",
  "spotx.tv",
  "springserve.com",
  "innovid.com",
  "flashtalking.com",
  "sizmek.com",
  "serving-sys.com",
  "celtra.com",
  "iasds01.com",
  "adsafeprotected.com",
  "doubleverify.com",
  "demdex.net",
  "omtrdc.net",
  "everesttech.net",
  "krxd.net",
  "bluekai.com",
  "bkrtx.com",
  "exelator.com",
  "rlcdn.com",
  "pippio.com",
  "liveintent.com",
  "tapad.com",
  "agkn.com",
  "mathtag.com",
  "turn.com",
  "eyeota.net",
  "lotame.com",
  "crwdcntrl.net",
  "zeotap.com",
  "id5-sync.com",
  "uidapi.com",
  "adsymptotic.com",
  "adition.com",
  "admixer.net",
  "adotmob.com",
  "adriver.ru",
  "adscale.de",
  "adspeed.net",
  "adspirit.de",
  "adtelligent.com",
  "adthrive.com",
  "mediavine.com",
  "ezoic.net",
  "ezodn.com",
  "freestar.io",
  "pub.network",
  "snigelweb.com",
  "playwire.com",
  "intergi.com",
  "venatusmedia.com",
  "nitropay.com",
  "adinplay.com",
  "poki-analytics.com",
  "gameanalytics.com",
  "unityads.unity3d.com",
  "applovin.com",
  "applvn.com",
  "vungle.com",
  "chartboost.com",
  "ironsrc.com",
  "ironsource.mobi",
  "inmobi.com",
  "fyber.com",
  "smaato.net",
  "startappservice.com",
  "adcolony.com",
  "tapjoy.com",
  "adjust.com",
  "appsflyer.com",
  "branch.io",
  "app.link",
  "kochava.com",
  "singular.net",
  "hotjar.com",
  "hotjar.io",
  "mouseflow.com",
  "fullstory.com",
  "luckyorange.com",
  "crazyegg.com",
  "inspectlet.com",
  "smartlook.com",
  "clarity.ms",
  "logrocket.io",
  "logrocket.com",
  "lr-ingest.io",
  "mixpanel.com",
  "mxpnl.com",
  "amplitude.com",
  "segment.io",
  "segment.com",
  "heapanalytics.com",
  "kissmetrics.com",
  "posthog.com",
  "rudderlabs.com",
  "snowplowanalytics.com",
  "statcounter.com",
  "histats.com",
  "newrelic.com",
  "nr-data.net",
  "datadoghq-browser-agent.com",
  "browser-intake-datadoghq.com",
  "bugsnag.com",
  "raygun.io",
  "rollbar.com",
  "trackjs.com",
  "sentry-cdn.com",
  "ingest.sentry.io",
  "braze.com",
  "clevertap.com",
  "onesignal.com",
  "leanplum.com",
  "iterable.com",
  "klaviyo.com",
  "hubspot.com",
  "hs-analytics.net",
  "hsadspixel.net",
  "pardot.com",
  "marketo.net",
  "mktoresp.com",
  "intercom.io",
  "driftt.com",
  "connect.facebook.net",
  "analytics.tiktok.com",
  "ads-twitter.com",
  "t.co",
  "tr.snapchat.com",
  "sc-static.net",
  "ct.pinterest.com",
  "px.ads.linkedin.com",
  "snap.licdn.com",
  "bat.bing.com",
  "clarity.bing.com",
  "mc.yandex.ru",
  "hm.baidu.com",
  "cnzz.com",
  "umeng.com",
  "cookiebot.com",
  "onetrust.com",
  "cookielaw.org",
  "trustarc.com",
  "consensu.org",
  "quantcast.com",
  "chartbeat.com",
  "chartbeat.net",
  "parsely.com",
  "permutive.com",
  "piano.io",
  "tinypass.com",
  "cxense.com",
  "sail-horizon.com",
  "liadm.com",
  "intentiq.com",
  "rtbhouse.com",
  "creativecdn.com",
  "adroll.com",
  "perfectaudience.com",
  "steelhousemedia.com",
  "simpli.fi",
  "bidr.io",
  "beeswax.com",
  "undertone.com",
  "conversantmedia.com",
  "dotomi.com",
  "emxdgt.com",
  "brealtime.com",
  "districtm.io",
  "sonobi.com",
  "unrulymedia.com",
  "tremorhub.com",
  "telaria.com",
  "freewheel.tv",
  "fwmrm.net",
  "2o7.net",
  "omnitagjs.com",
  "ay.delivery",
  "vidoomy.com",
  "richaudience.com",
  "seedtag.com",
  "missena.io",
  "optad360.io",
  "clickagy.com",
  "pushcrew.com",
  "pushengage.com",
  "izooto.com",
  "subscribers.com",
  "notix.io",
  "rollerads.com",
  "hilltopads.net",
  "clickadu.com",
  "galaksion.com",
  "monetag.com",
];

const AD_BLOCK_SET = new Set(AD_BLOCK_DOMAINS);

const STATIC_ASSET_EXT_RE = /\.(wasm|data|pck|unityweb|mem|swf|woff2|woff|ttf|otf|png|jpg|jpeg|webp|avif|gif|svg|ico|mp3|ogg|wav|m4a|glb|gltf|bin|atlas|fnt)$/i;

const VOLATILE_QUERY_KEYS = new Set([
  "_",
  "t",
  "ts",
  "cb",
  "cachebust",
  "cachebuster",
  "rnd",
  "rand",
  "random",
  "timestamp",
  "nocache",
  "nc",
  "fbclid",
  "gclid",
  "msclkid",
]);

let shieldEnabled = true;
let configLoadPromise = null;
let configGeneration = 0;
let initializedConfigGeneration = -1;

// In-memory LRU byte ledger for ibossbad-scramjet-v1
const lruByteMap = new Map(); // cacheKey -> byteLength
let totalCachedBytes = 0;
let cacheHydratePromise = null;
let assetCacheOpenPromise = null;
let assetCacheHits = 0;
let assetCacheMisses = 0;

// 250ms coalesced telemetry batching to avoid main-thread IPC storms
const pendingTelemetry = [];
let telemetryFlushTimer = null;

const telemetryChannel =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("ibossbad-sw-channel")
    : null;

function flushTelemetry() {
  telemetryFlushTimer = null;
  if (!pendingTelemetry.length || !telemetryChannel) {
    pendingTelemetry.length = 0;
    return;
  }
  const batch = pendingTelemetry.splice(0, pendingTelemetry.length);
  try {
    telemetryChannel.postMessage({
      type: "request-batch",
      entries: batch,
    });
  } catch (_e) {}
}

function queueRequestTelemetry(entry) {
  if (!telemetryChannel) return;
  pendingTelemetry.push(entry);
  if (pendingTelemetry.length >= 48) {
    if (telemetryFlushTimer) {
      clearTimeout(telemetryFlushTimer);
      telemetryFlushTimer = null;
    }
    flushTelemetry();
    return;
  }
  if (!telemetryFlushTimer) {
    telemetryFlushTimer = setTimeout(flushTelemetry, 250);
  }
}

function isValidScramjetConfig(config) {
  return Boolean(
    config &&
      typeof config === "object" &&
      typeof config.prefix === "string" &&
      config.prefix.charAt(0) === "/" &&
      config.prefix.length > 0 &&
      config.files &&
      typeof config.files === "object" &&
      typeof config.files.wasm === "string" &&
      config.files.wasm.length > 0
  );
}

function ensureScramjetConfig() {
  if (configLoadPromise) return configLoadPromise;
  if (
    initializedConfigGeneration === configGeneration &&
    isValidScramjetConfig(scramjet.config)
  ) {
    return Promise.resolve();
  }

  // In Scramjet 1.1, a loadConfig message only assigns scramjet.config. It
  // does not initialize the module-wide config/codecs/WASM used by fetch().
  // loadConfig() returns early if that property is truthy, so force the real
  // IndexedDB initialization even when a seemingly valid message arrived.
  var trackedConfigLoad = (async function () {
    for (;;) {
      var generation = configGeneration;
      scramjet.config = undefined;
      await scramjet.loadConfig();
      if (generation !== configGeneration) continue;
      if (!isValidScramjetConfig(scramjet.config)) {
        scramjet.config = undefined;
        throw new Error("Scramjet configuration is missing or invalid");
      }
      initializedConfigGeneration = generation;
      return;
    }
  })().finally(function () {
    if (configLoadPromise === trackedConfigLoad) configLoadPromise = null;
  });
  configLoadPromise = trackedConfigLoad;
  return trackedConfigLoad;
}

// CacheStorage.open can require browser IPC. Coalesce simultaneous opens,
// but do not retain the handle after it settles or across cache deletion.
function openAssetCache() {
  if (assetCacheOpenPromise) return assetCacheOpenPromise;
  const job = Promise.resolve()
    .then(function () {
      return caches.open(ASSET_CACHE_NAME);
    })
    .finally(function () {
      if (assetCacheOpenPromise === job) assetCacheOpenPromise = null;
    });
  assetCacheOpenPromise = job;
  return job;
}

let cacheLedgerGeneration = 0;

async function hydrateAssetCacheLedger() {
  if (typeof caches === "undefined") return;
  if (cacheHydratePromise) return cacheHydratePromise;
  const myGen = cacheLedgerGeneration;
  const job = (async function () {
    try {
      const cache = await openAssetCache();
      if (myGen !== cacheLedgerGeneration) return;
      const keys = await cache.keys();
      if (myGen !== cacheLedgerGeneration) return;
      let sum = 0;
      const nextEntries = [];
      // CacheStorage lookups may involve disk/IPC. Batch them instead of
      // serializing every entry while keeping memory and I/O concurrency bounded.
      const batchSize = 16;
      for (let i = 0; i < keys.length; i += batchSize) {
        if (myGen !== cacheLedgerGeneration) return;
        const batch = keys.slice(i, i + batchSize);
        const responses = await Promise.all(
          batch.map(function (req) {
            return cache.match(req).catch(function () {
              return null;
            });
          })
        );
        if (myGen !== cacheLedgerGeneration) return;
        for (let j = 0; j < batch.length; j++) {
          const res = responses[j];
          if (!res) continue;
          const recorded = Number(
            res.headers.get("x-iboss-bytes") ||
              res.headers.get("content-length") ||
              0
          );
          const sz = recorded > 0 ? recorded : 0;
          nextEntries.push([batch[j].url, sz]);
          sum += sz;
        }
      }
      if (myGen !== cacheLedgerGeneration) return;
      for (let k = 0; k < nextEntries.length; k++) {
        lruByteMap.set(nextEntries[k][0], nextEntries[k][1]);
      }
      totalCachedBytes = sum;
    } catch (_e) {}
  })();
  cacheHydratePromise = job;
  return job;
}

function getAssetCacheStats() {
  return {
    entries: lruByteMap.size,
    totalBytes: totalCachedBytes,
    maxBytes: MAX_TOTAL_CACHE_BYTES,
    maxSingleBytes: MAX_SINGLE_ASSET_BYTES,
    hits: assetCacheHits,
    misses: assetCacheMisses,
  };
}

async function clearAssetCache() {
  cacheLedgerGeneration++;
  cacheHydratePromise = null;
  assetCacheOpenPromise = null;
  lruByteMap.clear();
  totalCachedBytes = 0;
  assetCacheHits = 0;
  assetCacheMisses = 0;
  if (typeof caches !== "undefined") {
    try {
      await caches.delete(ASSET_CACHE_NAME);
    } catch (_e) {}
  }
  return getAssetCacheStats();
}

function handleControlMessage(data, replyFn) {
  if (!data || typeof data !== "object") return;
  if (data.type === "shield") {
    shieldEnabled = Boolean(data.enabled);
  } else if (data.type === "reload-config") {
    configGeneration++;
  } else if (data.type === "ping") {
    if (replyFn) replyFn({ type: "pong", ts: Date.now() });
  } else if (data.type === "cache-stats") {
    hydrateAssetCacheLedger().then(function () {
      const payload = {
        type: "cache-stats-result",
        stats: getAssetCacheStats(),
      };
      if (replyFn) replyFn(payload);
      if (telemetryChannel) telemetryChannel.postMessage(payload);
    });
  } else if (data.type === "cache-clear") {
    clearAssetCache().then(function (stats) {
      const payload = {
        type: "cache-stats-result",
        stats: stats,
      };
      if (replyFn) replyFn(payload);
      if (telemetryChannel) telemetryChannel.postMessage(payload);
    });
  }
}

// Control commands that change worker state (ad shield, cache eviction,
// config reload). A BroadcastChannel message carries no verifiable sender, so
// any script running on this origin - including a proxied page when
// PROXY_CONTENT_ORIGIN is not configured - could post to it. These commands
// are therefore only accepted through postMessage, where ev.source identifies
// the sending client and can be checked against the shell's URL space.
const CONTROL_MESSAGE_TYPES = new Set([
  "shield",
  "reload-config",
  "cache-stats",
  "cache-clear",
]);

function isShellClient(client) {
  if (!client || typeof client.url !== "string") return false;
  try {
    const u = new URL(client.url);
    if (u.origin !== self.location.origin) return false;
    const p = u.pathname;
    return p === "/" || p === "/index.html" || p.indexOf("/ui/") === 0;
  } catch (_e) {
    return false;
  }
}

if (telemetryChannel) {
  telemetryChannel.addEventListener("message", function (ev) {
    // Read-only keep-alive pings only; see CONTROL_MESSAGE_TYPES above.
    if (ev.data && ev.data.type === "ping") {
      handleControlMessage(ev.data, function (msg) {
        telemetryChannel.postMessage(msg);
      });
    }
  });
}

self.addEventListener("message", function (ev) {
  if (
    ev.data &&
    ev.data.scramjet$type === "loadConfig" &&
    isShellClient(ev.source)
  ) {
    configGeneration++;
  }
  if (
    ev.data &&
    CONTROL_MESSAGE_TYPES.has(ev.data.type) &&
    !isShellClient(ev.source)
  ) {
    // Ignore: the sender is not the shell document.
    return;
  }
  handleControlMessage(ev.data, function (msg) {
    if (ev.source && typeof ev.source.postMessage === "function") {
      ev.source.postMessage(msg);
    }
  });
});

function isShellBypassPath(pathname) {
  if (
    pathname === "/" ||
    pathname === "/sw.js" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/emulator-sandbox" ||
    pathname === "/favicon.ico"
  ) {
    return true;
  }
  return (
    pathname.indexOf("/ui/") === 0 ||
    pathname.indexOf("/api/") === 0 ||
    pathname.indexOf("/lesson-media/") === 0 ||
    pathname.indexOf("/proxy/") === 0 ||
    pathname.indexOf("/mgg-games/") === 0 ||
    pathname === "/mgg-games" ||
    pathname.indexOf("/vendor/") === 0 ||
    pathname.indexOf("/scram/") === 0 ||
    pathname.indexOf("/baremux/") === 0 ||
    pathname.indexOf("/libcurl/") === 0 ||
    pathname.indexOf("/epoxy/") === 0
  );
}

function encodeStealthTokenSw(str) {
  if (!str) return "";
  const B64 =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const key = [90, 51, 113, 25];
  const esc = encodeURIComponent(String(str));
  const bytes = [];
  for (let i = 0; i < esc.length; i++) {
    if (esc.charAt(i) === "%") {
      bytes.push(parseInt(esc.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(esc.charCodeAt(i));
    }
  }
  for (let j = 0; j < bytes.length; j++) {
    bytes[j] = bytes[j] ^ key[j & 3];
  }
  let out = "u1_";
  for (let k = 0; k < bytes.length; k += 3) {
    const b0 = bytes[k];
    const b1 = k + 1 < bytes.length ? bytes[k + 1] : 0;
    const b2 = k + 2 < bytes.length ? bytes[k + 2] : 0;
    out += B64.charAt(b0 >> 2);
    out += B64.charAt(((b0 & 3) << 4) | (b1 >> 4));
    if (k + 1 < bytes.length) out += B64.charAt(((b1 & 15) << 2) | (b2 >> 6));
    if (k + 2 < bytes.length) out += B64.charAt(b2 & 63);
  }
  return out;
}

function decodeScramjetTarget(requestUrl) {
  try {
    const parsed = new URL(requestUrl);
    const prefix = (scramjet.config && scramjet.config.prefix) || "/scramjet/";
    if (parsed.pathname.indexOf(prefix) !== 0) return null;
    const rawRest = parsed.pathname.slice(prefix.length) + parsed.search;
    if (rawRest.indexOf("u1_") === 0) {
      const B64 =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const qIdx = rawRest.indexOf("?");
      const tok = qIdx === -1 ? rawRest.slice(3) : rawRest.slice(3, qIdx);
      const extraQ = qIdx === -1 ? "" : rawRest.slice(qIdx);
      const bytes = [];
      for (let i = 0; i < tok.length; i += 4) {
        const c0 = B64.indexOf(tok.charAt(i));
        const c1 = B64.indexOf(tok.charAt(i + 1));
        const c2 = i + 2 < tok.length ? B64.indexOf(tok.charAt(i + 2)) : -1;
        const c3 = i + 3 < tok.length ? B64.indexOf(tok.charAt(i + 3)) : -1;
        if (c0 < 0 || c1 < 0) break;
        bytes.push((c0 << 2) | (c1 >> 4));
        if (c2 >= 0) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
        if (c3 >= 0) bytes.push(((c2 & 3) << 6) | c3);
      }
      const key = [90, 51, 113, 25];
      let pct = "";
      for (let j = 0; j < bytes.length; j++) {
        const v = (bytes[j] ^ key[j & 3]) & 255;
        pct += "%" + (v < 16 ? "0" : "") + v.toString(16);
      }
      let decodedU1 = decodeURIComponent(pct);
      if (extraQ) {
        decodedU1 +=
          (decodedU1.indexOf("?") === -1 ? "?" : "&") + extraQ.slice(1);
      }
      if (/^https?:\/\//i.test(decodedU1)) {
        return decodedU1;
      }
    }
    const decoded = decodeURIComponent(rawRest);
    if (/^https?:\/\//i.test(decoded)) {
      return decoded;
    }
  } catch (_e) {}
  return null;
}

// O(1) suffix walk across domain labels without allocating arrays
function isBlockedTarget(targetUrl) {
  if (!shieldEnabled || !targetUrl) return false;
  try {
    const h = new URL(targetUrl).hostname.toLowerCase().replace(/\.+$/, "");
    if (!h) return false;
    if (AD_BLOCK_SET.has(h)) return true;
    let dot = h.indexOf(".");
    while (dot !== -1) {
      const suffix = h.slice(dot + 1);
      if (AD_BLOCK_SET.has(suffix)) return true;
      dot = h.indexOf(".", dot + 1);
    }
  } catch (_e) {}
  return false;
}

function normalizeAssetCacheKey(targetUrl) {
  try {
    const u = new URL(targetUrl);
    if (!STATIC_ASSET_EXT_RE.test(u.pathname)) return null;
    const kept = [];
    u.searchParams.forEach(function (val, rawKey) {
      const k = rawKey.toLowerCase();
      if (VOLATILE_QUERY_KEYS.has(k) || k.indexOf("utm_") === 0) {
        return;
      }
      kept.push([rawKey, val]);
    });
    kept.sort(function (a, b) {
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
    const cleanSearch = kept.length
      ? "?" +
        kept
          .map(function (p) {
            return encodeURIComponent(p[0]) + "=" + encodeURIComponent(p[1]);
          })
          .join("&")
      : "";
    const normalized = u.origin + u.pathname + cleanSearch;
    return "https://iboss-asset.cache/v1/" + encodeURIComponent(normalized);
  } catch (_e) {
    return null;
  }
}

async function storeInAssetCache(cacheKey, respClone) {
  try {
    await hydrateAssetCacheLedger();
    const declaredLen = Number(respClone.headers.get("content-length") || 0);
    if (declaredLen > MAX_SINGLE_ASSET_BYTES) return;

    const cache = await openAssetCache();

    // Reserve room in the LRU ledger before writing. For declared lengths
    // this is exact; for chunked responses the size is only known after the
    // body has been read, so the buffered path below corrects the ledger.
    if (lruByteMap.has(cacheKey)) {
      totalCachedBytes -= lruByteMap.get(cacheKey) || 0;
      lruByteMap.delete(cacheKey);
    }

    const evictFor = async function (neededBytes) {
      while (
        totalCachedBytes + neededBytes > MAX_TOTAL_CACHE_BYTES &&
        lruByteMap.size > 0
      ) {
        const oldestKey = lruByteMap.keys().next().value;
        if (!oldestKey) break;
        const removedBytes = lruByteMap.get(oldestKey) || 0;
        lruByteMap.delete(oldestKey);
        totalCachedBytes = Math.max(0, totalCachedBytes - removedBytes);
        await cache.delete(oldestKey);
      }
    };

    if (declaredLen > 0) {
      await evictFor(declaredLen);
    }

    const headers = new Headers(respClone.headers);
    let byteLen = declaredLen;
    let body;
    let sourceReader = null;
    let streamedBytes = 0;
    let usedStream = false;

    if (
      declaredLen > 0 &&
      respClone.body &&
      typeof self.TransformStream === "function"
    ) {
      usedStream = true;
      // Stream the body straight into the Cache Storage entry instead of
      // materializing a 30 MB ArrayBuffer per asset: several game downloads
      // in flight used to add up to hundreds of megabytes of worker memory.
      const counter = new self.TransformStream({
        transform: function (chunk, controller) {
          streamedBytes += chunk.byteLength;
          if (streamedBytes > MAX_SINGLE_ASSET_BYTES) {
            controller.error(new Error("asset exceeds the per-asset limit"));
            return;
          }
          controller.enqueue(chunk);
        },
      });
      // Pump by hand rather than with pipeTo(): the reader is kept so the
      // source can be cancelled when the cache write fails. Otherwise the
      // unconsumed clone branch keeps buffering the rest of the body in
      // memory, which is the very thing this path exists to avoid.
      const writer = counter.writable.getWriter();
      sourceReader = respClone.body.getReader();
      const reader = sourceReader;
      (async function pump() {
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            await writer.write(next.value);
          }
          await writer.close();
        } catch (err) {
          try {
            await reader.cancel(err);
          } catch (_e) {}
          try {
            await writer.abort(err);
          } catch (_e) {}
        }
      })();
      body = counter.readable;
    } else if (
      respClone.body &&
      typeof respClone.body.getReader === "function"
    ) {
      // Bound chunked responses incrementally so a huge transfer without
      // Content-Length cancels immediately instead of buffering unbounded RAM.
      const reader = respClone.body.getReader();
      sourceReader = reader;
      const chunks = [];
      let total = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        const part = next.value;
        total += part.byteLength;
        if (total > MAX_SINGLE_ASSET_BYTES) {
          try {
            await reader.cancel();
          } catch (_e) {}
          return;
        }
        chunks.push(part);
      }
      sourceReader = null;
      if (total === 0) return;
      const merged = new Uint8Array(total);
      let offset = 0;
      for (let i = 0; i < chunks.length; i++) {
        merged.set(chunks[i], offset);
        offset += chunks[i].byteLength;
      }
      byteLen = total;
      await evictFor(byteLen);
      body = merged;
    } else {
      const buf = await respClone.arrayBuffer();
      byteLen = buf.byteLength;
      if (byteLen === 0 || byteLen > MAX_SINGLE_ASSET_BYTES) return;
      // Chunked responses lack a reliable Content-Length beforehand; evict
      // older entries now that the true size is known so the cap holds.
      await evictFor(byteLen);
      body = buf;
    }

    headers.set("x-iboss-bytes", String(byteLen));
    const storedResponse = new Response(body, {
      status: respClone.status,
      statusText: respClone.statusText,
      headers: headers,
    });

    try {
      await cache.put(cacheKey, storedResponse);
      const recordedBytes =
        usedStream && streamedBytes > 0 ? streamedBytes : byteLen;
      if (recordedBytes > declaredLen && usedStream) {
        await evictFor(recordedBytes);
      }
      lruByteMap.set(cacheKey, recordedBytes);
      totalCachedBytes += recordedBytes;
    } finally {
      // Cancelling a reader that already reached the end is a no-op; on a
      // failed write it stops the download instead of buffering it.
      if (sourceReader) {
        try {
          sourceReader.cancel();
        } catch (_e) {}
      }
    }
  } catch (_e) {}
}

self.addEventListener("install", function (event) {
  self.skipWaiting();
  if (typeof caches !== "undefined") {
    event.waitUntil(
      caches
        .open(CORE_PRECACHE_NAME)
        .then(function (cache) {
          return cache.addAll(CORE_PRECACHE_URLS).catch(function () {});
        })
        .catch(function () {})
    );
  }
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      hydrateAssetCacheLedger().catch(function () {}),
    ])
  );
});

function escapeRecoveryHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// JSON.stringify does not escape "<", ">" or "&", so embedding its output in
// an inline <script> lets a crafted target URL (decoded from the /scramjet/
// path) close the script element and inject arbitrary markup into the app
// origin. Escape the characters that matter for HTML script-data parsing and
// for JS line/paragraph separators.
function jsonForInlineScript(value) {
  return JSON.stringify(
    String(value === undefined || value === null ? "" : value)
  )
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// Scramjet 1.1 puts its error trace in a URL-encoded data script, not in a
// literal "Message:" field. Read the JSON string only; never execute the page.
function extractScramjetError(page) {
  const legacy = page.match(/Message:\s*([^\n<]+)/i);
  if (legacy) return legacy[1].trim().slice(0, 500);
  const script = page.match(
    /<script\b[^>]*\bsrc\s*=\s*"data:application\/javascript,([^"]{1,131072})"/i
  );
  if (!script) return "Scramjet did not provide error details";
  try {
    const code = decodeURIComponent(script[1]);
    const assignment = code.match(
      /\berrorTrace\.value\s*=\s*("(?:\\.|[^"\\])*")\s*;/
    );
    if (!assignment) return "Scramjet did not provide error details";
    const trace = JSON.parse(assignment[1]);
    if (typeof trace !== "string" || !trace.trim()) {
      return "Scramjet did not provide error details";
    }
    return trace.split(/\r?\n/, 1)[0].trim().slice(0, 500);
  } catch (_e) {
    return "Scramjet did not provide error details";
  }
}

function buildSmartRecoveryResponse(targetUrl, rawError) {
  const safeUrl = targetUrl || "";
  const httpsCandidate = /^http:\/\//i.test(safeUrl)
    ? safeUrl.replace(/^http:\/\//i, "https://")
    : "";
  const isYoutube = /(^|\.)(youtube\.com|youtu\.be)$/i.test(
    (function () {
      try {
        return new URL(safeUrl).hostname;
      } catch (_e) {
        return "";
      }
    })()
  );
  const streamFallbackUrl = !safeUrl
    ? "/"
    : /retrogames\.cc\/embed\/8843-jojos-bizarre-adventure/i.test(safeUrl)
    ? "/lesson-media/unit-8843"
    : "/proxy/" + encodeStealthTokenSw(safeUrl);
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />' +
    '<meta name="viewport" content="width=device-width,initial-scale=1" />' +
    "<title>Connection Interrupted</title>" +
    "<style>" +
    "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 0%,#1e1b4b 0%,#090d16 70%);color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;padding:24px;box-sizing:border-box}" +
    ".card{max-width:520px;width:100%;background:rgba(17,24,39,0.88);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,0.12);border-radius:20px;padding:28px;box-shadow:0 24px 56px rgba(0,0,0,0.55)}" +
    ".badge{display:inline-flex;align-items:center;gap:8px;padding:5px 12px;border-radius:999px;background:rgba(99,102,241,0.2);border:1px solid rgba(129,140,248,0.35);color:#c7d2fe;font-size:12px;font-weight:700;margin-bottom:14px}" +
    "h1{margin:0 0 8px;font-size:21px;font-weight:800;letter-spacing:-0.01em}" +
    "p{margin:0 0 14px;color:#94a3b8;font-size:13.5px;line-height:1.55}" +
    "code{display:block;background:#070b14;border:1px solid rgba(255,255,255,0.08);border-radius:10px;padding:10px 12px;color:#fca5a5;font-size:12px;word-break:break-all;margin-bottom:18px}" +
    ".actions{display:flex;flex-wrap:wrap;gap:10px}" +
    ".btn{padding:10px 16px;border-radius:10px;border:1px solid rgba(255,255,255,0.14);background:#1e293b;color:#f8fafc;font-size:13px;font-weight:700;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}" +
    ".btn-primary{background:#6366f1;border-color:#818cf8;color:#fff}" +
    ".btn:hover{filter:brightness(1.1)}" +
    "</style></head><body><div class='card'>" +
    "<div class='badge'>⚠️ Proxy Connection Error</div>" +
    "<h1>Could not reach target page</h1>" +
    "<p>The proxy could not load this page. Retry below, switch WISP servers, or open via the direct Stream engine.</p>" +
    "<code>" +
    escapeRecoveryHtml(
      (safeUrl ? safeUrl + " — " : "") +
        (rawError || "Upstream connection reset")
    ) +
    "</code>" +
    "<div class='actions'>" +
    "<button class='btn btn-primary' id='btnSimpleRetry' type='button'>🔄 Retry Page</button>" +
    "<button class='btn' id='btnSwitchRetry' type='button'>⚡ Switch Server &amp; Retry</button>" +
    "<a class='btn' href='" +
    escapeRecoveryHtml(streamFallbackUrl) +
    "'>🌐 Open via Stream (/proxy/)</a>" +
    (httpsCandidate
      ? "<button class='btn' id='btnHttpsRetry' type='button'>🔒 Retry with HTTPS</button>"
      : "") +
    (isYoutube
      ? "<button class='btn' id='btnYtMedia' type='button'>🎬 Ad-Free YouTube Hub</button>"
      : "") +
    "</div></div><script>" +
    "(function(){" +
    "var target=" +
    jsonForInlineScript(safeUrl) +
    ";" +
    "var httpsUrl=" +
    jsonForInlineScript(httpsCandidate) +
    ";" +
    "var shellOrigin=window.location.origin;" +
    "document.getElementById('btnSimpleRetry').onclick=function(){location.reload();};" +
    "document.getElementById('btnSwitchRetry').onclick=function(){" +
    "var b=this;b.disabled=true;b.textContent='⏳ Switching server...';" +
    "if(window.parent&&window.parent!==window){window.parent.postMessage({type:'iboss:failover-retry',url:target},shellOrigin);}" +
    "else{location.reload();}" +
    "};" +
    "var hb=document.getElementById('btnHttpsRetry');" +
    "if(hb){hb.onclick=function(){if(window.parent&&window.parent!==window){window.parent.postMessage({type:'iboss:navigate-active',url:httpsUrl},shellOrigin);}else{location.href='/proxy/'+httpsUrl;}};}" +
    "var yb=document.getElementById('btnYtMedia');" +
    "if(yb){yb.onclick=function(){if(window.parent&&window.parent!==window){window.parent.postMessage({type:'iboss:navigate-active',url:'iboss://media'},shellOrigin);}};}" +
    "})();" +
    "</script></body></html>";

  return new Response(html, {
    // A real failure status: browsers still render the body of a 5xx
    // navigation, but nothing downstream (caches, page scripts, monitoring)
    // can mistake a recovery page for a successful load. The body is the
    // actionable part, so 503 + Retry-After is the closest honest answer.
    status: 503,
    statusText: "Upstream Unavailable",
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "5",
    },
  });
}

function isNavigationFetch(req) {
  if (!req) return false;
  if (req.mode === "navigate") return true;
  const dest = req.destination || "";
  return dest === "document" || dest === "iframe";
}

async function handleScramjetFetch(event) {
  try {
    await ensureScramjetConfig();
    if (!scramjet.route(event)) {
      return await fetch(event.request);
    }

    const targetUrl = decodeScramjetTarget(event.request.url);

    // Auto-heal legacy MonkeyGG2 & broken pijgalk.desarrollos-lowcost.com CNAME redirects
    if (targetUrl) {
      const mggMatch = targetUrl.match(
        /^https?:\/\/(?:monkeygg2\.github\.io|pijgalk\.desarrollos-lowcost\.com)\/games\/(.*)$/i
      );
      if (mggMatch) {
        const mggRel = mggMatch[1];
        const hasTraversal =
          mggRel.indexOf("\\") !== -1 ||
          /(?:^|\/)\.\.(?:\/|[?#]|$)/.test(mggRel);
        if (!hasTraversal) {
          return Response.redirect(
            self.location.origin + "/mgg-games/" + mggRel,
            302
          );
        }
      }
    }

    if (targetUrl && isBlockedTarget(targetUrl)) {
      if (telemetryChannel) {
        telemetryChannel.postMessage({ type: "blocked", url: targetUrl });
      }
      if (event.request && event.request.destination === "script") {
        return new Response("/* blocked by ibossbad shield */", {
          status: 200,
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      return new Response("", {
        status: 204,
        statusText: "Blocked by Shield",
        headers: { "Access-Control-Allow-Origin": "*" },
      });
    }

    // Never intercept or cache Byte-Range requests (protects .mp3/.ogg/.mp4 seeking)
    const isGetWithoutRange =
      (event.request.method || "GET") === "GET" &&
      (!event.request.headers || !event.request.headers.has("range"));
    const assetCacheKey =
      isGetWithoutRange && targetUrl && typeof caches !== "undefined"
        ? normalizeAssetCacheKey(targetUrl)
        : null;

    if (assetCacheKey) {
      try {
        const cache = await openAssetCache();
        const cachedResp = await cache.match(assetCacheKey);
        if (cachedResp) {
          assetCacheHits++;
          if (lruByteMap.has(assetCacheKey)) {
            const sz = lruByteMap.get(assetCacheKey);
            lruByteMap.delete(assetCacheKey);
            lruByteMap.set(assetCacheKey, sz);
          }
          queueRequestTelemetry({
            method: "GET",
            url: targetUrl,
            status: cachedResp.status || 200,
            bytes: Number(cachedResp.headers.get("x-iboss-bytes") || 0),
            ms: 1,
            cached: true,
          });
          return cachedResp;
        }
        assetCacheMisses++;
      } catch (_e) {}
    }

    const t0 = Date.now();
    const resp = await scramjet.fetch(event);

    // Intercept Scramjet's raw 500 "Uh oh! Request failed with error code 52" page on document navigations
    if (
      resp &&
      resp.status >= 500 &&
      isNavigationFetch(event.request) &&
      targetUrl
    ) {
      let errSnippet = "HTTP " + resp.status;
      try {
        const peekText = await resp.clone().text();
        if (
          peekText.indexOf("There was an error loading") !== -1 ||
          peekText.indexOf("Request failed with error code") !== -1
        ) {
          errSnippet = extractScramjetError(peekText);
          return buildSmartRecoveryResponse(targetUrl, errSnippet);
        }
      } catch (_e2) {}
    }

    const declaredRespBytes = Number(
      (resp && resp.headers && resp.headers.get("content-length")) || 0
    );
    if (
      assetCacheKey &&
      resp &&
      resp.status === 200 &&
      declaredRespBytes <= MAX_SINGLE_ASSET_BYTES &&
      !resp.headers.has("content-range") &&
      !/\b(no-store|private)\b/i.test(resp.headers.get("cache-control") || "")
    ) {
      try {
        const cloned = resp.clone();
        event.waitUntil(storeInAssetCache(assetCacheKey, cloned));
      } catch (_e) {}
    }

    if (targetUrl) {
      queueRequestTelemetry({
        method: event.request.method || "GET",
        url: targetUrl,
        status: (resp && resp.status) || 200,
        bytes: Number(
          (resp && resp.headers && resp.headers.get("content-length")) || 0
        ),
        ms: Math.max(1, Date.now() - t0),
        cached: false,
      });
    }
    return resp;
  } catch (err) {
    const failedUrl = decodeScramjetTarget(
      (event.request && event.request.url) || ""
    );
    const errMsg =
      (err && err.message) || String(err || "Scramjet fetch error");
    if (isNavigationFetch(event.request)) {
      return buildSmartRecoveryResponse(failedUrl, errMsg);
    }
    return new Response("", {
      status: 502,
      statusText: "Upstream Proxy Fetch Error",
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }
}

self.addEventListener("fetch", function (event) {
  try {
    const reqUrl = new URL(event.request.url);
    if (
      reqUrl.origin === self.location.origin &&
      isShellBypassPath(reqUrl.pathname)
    ) {
      return;
    }
  } catch (_e) {}
  event.respondWith(handleScramjetFetch(event));
});
