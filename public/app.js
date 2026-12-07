"use strict";

(function () {
  const STORAGE_KEYS = {
    BOOKMARKS: "ibossbad_bookmarks_v1",
    SETTINGS: "ibossbad_settings_v1",
    SUPABASE_SESSION: "ibossbad_supabase_session_v1",
    OPEN_TABS: "ibossbad_open_tabs_v1",
  };

  const SEARCH_ENGINES = {
    ddg: {
      name: "DuckDuckGo",
      buildUrl: (q) => "https://duckduckgo.com/?q=" + encodeURIComponent(q),
    },
    brave: {
      name: "Brave",
      buildUrl: (q) =>
        "https://search.brave.com/search?q=" + encodeURIComponent(q),
    },
    wikipedia: {
      name: "Wikipedia",
      buildUrl: (q) =>
        "https://en.wikipedia.org/w/index.php?search=" + encodeURIComponent(q),
    },
    google: {
      name: "Google",
      buildUrl: (q) =>
        "https://www.google.com/search?q=" + encodeURIComponent(q),
    },
  };

  const THEME_PRESETS = {
    strawberry: {
      bgBase: "#100708",
      bgSurface: "#211112",
      bgElevated: "#31191b",
      accent: "#ff1638",
      textPrimary: "#f7edef",
    },
    midnight: {
      bgBase: "#090d16",
      bgSurface: "#111827",
      bgElevated: "#1a2336",
      accent: "#6366f1",
      textPrimary: "#f1f5f9",
    },
    oled: {
      bgBase: "#000000",
      bgSurface: "#0a0a0c",
      bgElevated: "#141418",
      accent: "#0ea5e9",
      textPrimary: "#f8fafc",
    },
    catppuccin: {
      bgBase: "#1e1e2e",
      bgSurface: "#181825",
      bgElevated: "#313244",
      accent: "#cba6f7",
      textPrimary: "#cdd6f4",
    },
    tokyonight: {
      bgBase: "#1a1b26",
      bgSurface: "#16161e",
      bgElevated: "#24283b",
      accent: "#7aa2f7",
      textPrimary: "#c0caf5",
    },
    rosepine: {
      bgBase: "#191724",
      bgSurface: "#1f1d2e",
      bgElevated: "#26233a",
      accent: "#ebbcba",
      textPrimary: "#e0def4",
    },
    emerald: {
      bgBase: "#04120c",
      bgSurface: "#081f15",
      bgElevated: "#0f2e20",
      accent: "#10b981",
      textPrimary: "#ecfdf5",
    },
    cyberpunk: {
      bgBase: "#0b0716",
      bgSurface: "#160d29",
      bgElevated: "#241442",
      accent: "#f43f5e",
      textPrimary: "#fdf2f8",
    },
    nord: {
      bgBase: "#242933",
      bgSurface: "#2e3440",
      bgElevated: "#3b4252",
      accent: "#88c0d0",
      textPrimary: "#eceff4",
    },
    aurora: {
      bgBase: "#041019",
      bgSurface: "#081c2b",
      bgElevated: "#0f2d42",
      accent: "#2dd4bf",
      textPrimary: "#f0fdfa",
    },
    sakura: {
      bgBase: "#140b16",
      bgSurface: "#221226",
      bgElevated: "#331b39",
      accent: "#f472b6",
      textPrimary: "#fdf2f8",
    },
    solarflare: {
      bgBase: "#140e06",
      bgSurface: "#24190a",
      bgElevated: "#362510",
      accent: "#f59e0b",
      textPrimary: "#fffbeb",
    },
  };

  function svgDataUri(svg) {
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }

  const CLOAK_PRESETS = {
    none: {
      label: "Default",
      title: "Ibossbad",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0ea5e9"/><path d="M9 16.5L14 21.5L23 11.5" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>'
      ),
    },
    gdocs: {
      label: "Google Docs",
      title: "Untitled document - Google Docs",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="5" y="2" width="22" height="28" rx="3" fill="#4285F4"/><path d="M20 2l7 7h-7z" fill="#A1C2FA"/><rect x="9" y="13" width="14" height="2" fill="#fff"/><rect x="9" y="18" width="14" height="2" fill="#fff"/><rect x="9" y="23" width="10" height="2" fill="#fff"/></svg>'
      ),
    },
    classroom: {
      label: "Classroom",
      title: "Classes",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="2" y="4" width="28" height="24" rx="3" fill="#0F9D58"/><rect x="5" y="7" width="22" height="18" rx="1" fill="#137333"/><circle cx="16" cy="14" r="3" fill="#fff"/><path d="M10 22c0-3 3-4.5 6-4.5s6 1.5 6 4.5" fill="#fff"/></svg>'
      ),
    },
    gdrive: {
      label: "Google Drive",
      title: "My Drive - Google Drive",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><polygon points="11,4 21,4 30,20 20,20" fill="#FBBC04"/><polygon points="11,4 2,20 7,28 16,12" fill="#0F9D58"/><polygon points="7,28 25,28 30,20 12,20" fill="#4285F4"/></svg>'
      ),
    },
    canvas: {
      label: "Canvas",
      title: "Dashboard",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#E13F2B"/><circle cx="16" cy="16" r="6" fill="#fff"/></svg>'
      ),
    },
    schoology: {
      label: "Schoology",
      title: "Home | Schoology",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#0277BD"/><text x="16" y="22" text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold" font-size="18" fill="#fff">S</text></svg>'
      ),
    },
    clever: {
      label: "Clever",
      title: "Clever | Portal",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1D63DC"/><text x="16" y="23" text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold" font-size="20" fill="#fff">C</text></svg>'
      ),
    },
    khan: {
      label: "Khan Academy",
      title: "Dashboard | Khan Academy",
      icon: svgDataUri(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#14BF96"/><circle cx="16" cy="12" r="4" fill="#fff"/><path d="M8 18c0 5 4 8 8 8s8-3 8-8c-4 0-7 2-8 4-1-2-4-4-8-4z" fill="#fff"/></svg>'
      ),
    },
    custom: {
      label: "Custom",
      title: "Google Docs",
      icon: "",
    },
  };

  const JOJO_HFTF_UPSTREAM_URL =
    "https://www.retrogames.cc/embed/8843-jojos-bizarre-adventure%3A-heritage-for-the-future-jojo-no-kimyou-na-bouken%3A-mirai-e-no-isan-japan-990927-no-cd.html";

  const QUICK_LINKS = [
    { title: "200+ Games Hub", url: "iboss://games", badge: "GM" },
    { title: "YouTube", url: "https://www.youtube.com/", badge: "YT" },
    { title: "Discord", url: "https://discord.com/app", badge: "DC" },
    {
      title: "EaglerCraft 1.8",
      url: "/mgg-games/eaglercraft/",
      badge: "MC",
    },
    {
      title: "Slope",
      url: "/mgg-games/slope/",
      badge: "SL",
    },
    { title: "JoJo: HFTF Arcade", url: "iboss://jojo", badge: "JJ" },
    { title: "Cine-Cloud PC", url: "iboss://cinecloud", badge: "CC" },
    { title: "Focus Launchpad", url: "iboss://launchpad", badge: "FP" },
    { title: "Unblocked Servers", url: "iboss://servers", badge: "SV" },
    { title: "Media & Radio", url: "iboss://media", badge: "MD" },
  ];

  const DEFAULT_SETTINGS = {
    cloak: "none",
    customTitle: "",
    customIcon: "",
    panicKey: "`",
    panicUrl: "https://classroom.google.com",
    decoyTemplate: "gdocs",
    searchEngine: "ddg",
    proxyEngine: "scramjet",
    bareTransport: "libcurl",
    wispPreset: "auto",
    customWispUrl: "",
    shieldEnabled: true,
    themePreset: "strawberry",
    customColors: {
      bgBase: "#100708",
      bgSurface: "#211112",
      accent: "#ff1638",
      textPrimary: "#f7edef",
    },
    particlesEnabled: true,
    autoCloakBlur: false,
    antiClose: false,
    ramSaver: true,
    hkGames: "Alt+G",
    hkSplit: "Alt+S",
  };

  const state = {
    prefix: "/proxy/",
    authenticated: false,
    authRequired: true,
    passcodeEnabled: true,
    camouflageServerEnabled: false,
    camoRevealed: false,
    lockdownEnabled: false,
    lockdownMessage: "",
    lootlabs: { enabled: false, durationHours: 12 },
    motd: null,
    chatEnabled: true,
    isAdmin: false,
    user: null,
    supabase: { enabled: false, url: "", anonKey: "" },
    authMode: "login",
    gateForceOpen: false,
    recordingPanicKey: false,
    decoyActive: false,
    lastPanicTapTs: 0,
    splitMode: false,
    customGames: [],
    gameAvailability: {},
    gameMirrors: [],
    dismissedBroadcastTs: 0,
    settings: loadJson(STORAGE_KEYS.SETTINGS, DEFAULT_SETTINGS),
    bookmarks: loadJson(STORAGE_KEYS.BOOKMARKS, []),
    tabs: [],
    closedTabs: [],
    activeTabId: null,
    nextTabNum: 1,
    wispStatus: { label: "Ready", latency: null, blockedCount: 0 },
    requestLogs: [],
  };

  state.settings = Object.assign({}, DEFAULT_SETTINGS, state.settings || {});
  if (!state.settings.wispHealedV82) {
    state.settings.wispHealedV82 = true;
    if (
      state.settings.wispPreset === "custom" &&
      /(northstreetumc|vipersfutbol|pcesc|kcchallengevbc|slcbmooc|topstargym|goaplytexas|clearfieldswimming|richardacademy|athollcottage|kidsprepnest)/i.test(
        state.settings.customWispUrl || ""
      )
    ) {
      state.settings.wispPreset = "auto";
      state.settings.customWispUrl = "";
    }
    try {
      localStorage.setItem(
        STORAGE_KEYS.SETTINGS,
        JSON.stringify(state.settings)
      );
    } catch (_e) {}
  }

  let scramjetEngine = null;
  let wispEngine = null;
  let mediaEmulator = null;
  let diagnosticsTools = null;
  let internalPages = null;
  let adminPanel = null;
  let particlesActive = false;
  let ctxMenuTabId = null;
  let cmdSelectedIdx = 0;
  let cmdFilteredItems = [];
  let customGamesLoadPromise = null;
  let internalPagesLoadPromise = null;
  let adminPanelLoadPromise = null;
  let scramjetEngineLoadPromise = null;
  let wispEngineLoadPromise = null;
  const dynamicScriptPromises = Object.create(null);
  const preconnectedRelayHosts = Object.create(null);

  function preconnectWispRelays() {
    [
      "https://definitelyscience.com",
      "https://wisp.mercurywork.shop",
      "https://anura.pro",
    ].forEach((href) => {
      if (preconnectedRelayHosts[href]) return;
      preconnectedRelayHosts[href] = true;
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = href;
      link.crossOrigin = "anonymous";
      document.head.appendChild(link);
    });
  }

  function loadScriptOnce(src, ordered) {
    if (dynamicScriptPromises[src]) return dynamicScriptPromises[src];
    dynamicScriptPromises[src] = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.async = !ordered;
      script.src = src;
      // A request that hangs (captive portal, blocked CDN) must not leave the
      // feature that awaits this module stuck forever.
      const timer = setTimeout(() => {
        fail(new Error("Timed out loading browser module: " + src));
      }, 30000);
      function fail(err) {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        delete dynamicScriptPromises[src];
        script.remove();
        reject(err);
      }
      script.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      script.onerror = () => {
        fail(new Error("Unable to load browser module: " + src));
      };
      document.head.appendChild(script);
    });
    return dynamicScriptPromises[src];
  }

  function ensureServerFinder() {
    if (window.IbossServerFinder)
      return Promise.resolve(window.IbossServerFinder);
    return loadScriptOnce("/ui/server-finder.js?v=17").then(() => {
      if (!window.IbossServerFinder)
        throw new Error("Server finder is unavailable.");
      return window.IbossServerFinder;
    });
  }

  function createInternalPagesController() {
    if (!window.IbossInternalPages) {
      throw new Error("Internal pages are unavailable.");
    }
    return window.IbossInternalPages.create({
      navigate: (url) => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, url, true);
      },
      openUrl: (url, newTab) => {
        if (newTab) {
          createTab(url, true);
        } else {
          const tab = getActiveTab() || createTab("", true);
          navigateTab(tab, url, true);
        }
      },
      openInNewTab: (url) => createTab(url, true),
      openMiniPlayer: openMiniPlayer,
      openPip: openMiniPlayer,
      buildProxyFrameUrl: (url) => buildProxiedPath(url),
      mountStealthEmbed: (frameEl, targetUrl, preferredMode, onReady) => {
        const wantScramjet =
          preferredMode !== "stream" &&
          state.settings.proxyEngine === "scramjet" &&
          scramjetEngine &&
          typeof scramjetEngine.navigateTabFrame === "function";
        if (wantScramjet) {
          const perceived = "/scramjet/" + encodeStealthToken(targetUrl);
          scramjetEngine
            .navigateTabFrame("stealth-embed-" + Date.now(), frameEl, targetUrl)
            .then(() => {
              if (typeof onReady === "function") {
                onReady(perceived, "scramjet");
              }
            })
            .catch(() => {
              const streamPath = buildProxiedPath(targetUrl);
              frameEl.src = streamPath;
              if (typeof onReady === "function") {
                onReady(streamPath, "stream");
              }
            });
          return;
        }
        const streamPath = buildProxiedPath(targetUrl);
        frameEl.src = streamPath;
        if (typeof onReady === "function") {
          onReady(streamPath, "stream");
        }
      },
      getPublicConfig: () => ({ wispRelays: state.publicWispRelays || [] }),
      getActiveWispUrl: () => {
        if (scramjetEngine && scramjetEngine.getActiveWispUrl) {
          const url = scramjetEngine.getActiveWispUrl();
          if (url) return url;
        }
        return (state.wispStatus && state.wispStatus.wispUrl) || "";
      },
      onSelectWispServer: async (wispUrl, label, latency) => {
        state.settings.wispPreset = "custom";
        state.settings.customWispUrl = wispUrl;
        saveJson(STORAGE_KEYS.SETTINGS, state.settings);
        if (scramjetEngine && scramjetEngine.setDirectWispServer) {
          try {
            await scramjetEngine.setDirectWispServer(wispUrl, label, latency);
          } catch (_e) {}
        }
        applyWispConfiguration();
        pushToCloud();
        showToast(
          "⚡ Switched to " +
            label +
            (typeof latency === "number" ? " (" + latency + "ms)" : "")
        );
      },
      getCustomGames: () => state.customGames,
      getGameAvailability: () => state.gameAvailability,
      getGameMirrors: () => state.gameMirrors,
      checkGameAvailability: checkGamesAvailability,
      pushGameSavesToCloud: (savesObj) => pushToCloud(savesObj),
      pullGameSavesFromCloud: () => syncFromCloud(true),
      mediaEmulator: mediaEmulator,
      diagnosticsTools: diagnosticsTools,
      loadScript: loadScriptOnce,
      initParticleEngine: () => {
        if (
          window.IbossCineCloud &&
          typeof window.IbossCineCloud.initGlobalParticleEngine === "function"
        ) {
          window.IbossCineCloud.initGlobalParticleEngine(
            () => particlesActive && state.settings.particlesEnabled !== false
          );
        }
      },
      runScriptInOtherTab: (code, modName) => {
        const target = state.tabs.find(
          (tab) => tab.iframe && tab.url && !isInternalUrl(tab.url)
        );
        if (!target || !target.iframe || !target.iframe.contentWindow) {
          showToast("Open a website or game tab first, then click Run!");
          return;
        }
        try {
          target.iframe.contentWindow.eval(code);
          switchTab(target.id);
          showToast("Launched " + modName + "!");
        } catch (err) {
          showToast("Failed to inject: " + (err.message || err));
        }
      },
      toast: showToast,
    });
  }

  function ensureInternalPages() {
    if (internalPages) return Promise.resolve(internalPages);
    if (!internalPagesLoadPromise) {
      internalPagesLoadPromise = loadScriptOnce("/ui/internal-pages.js?v=20")
        .then(() => {
          internalPages = createInternalPagesController();
          return internalPages;
        })
        .catch((err) => {
          internalPagesLoadPromise = null;
          throw err;
        });
    }
    return internalPagesLoadPromise;
  }

  function createAdminPanelController() {
    if (!window.IbossAdminPanel) {
      throw new Error("Admin panel is unavailable.");
    }
    return window.IbossAdminPanel.create({
      getSupabaseConfig: () => state.supabase,
      getCurrentUserEmail: () =>
        state.user && state.user.email ? state.user.email : "",
      onAdminAuthenticated: () => {
        state.isAdmin = true;
        updateAdminCrownPill();
        showToast("Admin Command Center unlocked");
      },
      reloadCustomGames: reloadCustomGames,
      toast: showToast,
    });
  }

  function ensureAdminPanel() {
    if (adminPanel) return Promise.resolve(adminPanel);
    if (!adminPanelLoadPromise) {
      adminPanelLoadPromise = loadScriptOnce("/ui/admin-panel.js?v=15")
        .then(() => {
          adminPanel = createAdminPanelController();
          return adminPanel;
        })
        .catch((err) => {
          adminPanelLoadPromise = null;
          throw err;
        });
    }
    return adminPanelLoadPromise;
  }

  function createScramjetEngine() {
    if (!window.IbossScramjetEngine) {
      throw new Error("Scramjet is unavailable.");
    }
    scramjetEngine = window.IbossScramjetEngine.create({
      ensureServerFinder: ensureServerFinder,
      onStatus: (status) => {
        if (state.settings.proxyEngine === "scramjet") {
          state.wispStatus = status;
          updateTransportPill();
        }
      },
      onRequestLog: (entry) => appendInspectorLog(entry),
      onPopup: (_tabId, popupUrl) => {
        createTab(popupUrl, true);
        showToast("Opened popup in new tab");
      },
      onPageUpdate: (tabId, url, title) => {
        const targetTab = state.tabs.find((tab) => tab.id === tabId);
        if (!targetTab) return;
        if (url && /^https?:\/\//i.test(url)) targetTab.url = url;
        if (title) targetTab.title = title;
        else if (url && !targetTab.title) targetTab.title = getDomain(url);
        renderTabs();
        if (targetTab.id === state.activeTabId) updateOmniboxForTab(targetTab);
      },
      onSubframeKeydown: (key) => {
        if (state.settings.panicKey && key === state.settings.panicKey) {
          handleBossKeyActivation();
        }
      },
    });
    applyWispConfiguration();
    return scramjetEngine;
  }

  function ensureScramjetEngine() {
    if (scramjetEngine) return Promise.resolve(scramjetEngine);
    preconnectWispRelays();
    if (!scramjetEngineLoadPromise) {
      // Start the scanner in parallel, but do not delay controller setup on it.
      ensureServerFinder().catch(() => {});
      scramjetEngineLoadPromise = Promise.all([
        loadScriptOnce("/scram/scramjet.all.js"),
        loadScriptOnce("/baremux/index.js"),
        loadScriptOnce("/ui/scramjet-engine.js?v=21"),
      ])
        .then(createScramjetEngine)
        .catch((err) => {
          scramjetEngineLoadPromise = null;
          throw err;
        });
    }
    return scramjetEngineLoadPromise;
  }

  function createWispEngine() {
    if (!window.IbossWispEngine) {
      throw new Error("WISP engine is unavailable.");
    }
    wispEngine = window.IbossWispEngine.create({
      loadLibcurl: () => loadScriptOnce("/vendor/libcurl/libcurl.js"),
      isTabMessageSource: (tabId, source, origin) => {
        const tab = state.tabs.find((item) => item.id === tabId);
        try {
          return Boolean(
            tab &&
              tab.iframe &&
              tab.blobUrl &&
              tab.iframe.src === tab.blobUrl &&
              tab.iframe.contentWindow === source &&
              tab.iframe.contentWindow.location.href === tab.blobUrl &&
              origin === window.location.origin
          );
        } catch (_e) {
          return false;
        }
      },
      buildProxyFrameUrl: (url) => buildProxiedPath(url),
      onStatus: (status) => {
        if (state.settings.proxyEngine === "wisp") {
          state.wispStatus = status;
          updateTransportPill();
        }
      },
      onRequestLog: (entry) => appendInspectorLog(entry),
      onNavigate: (tabId, url, newTab) => {
        if (newTab) {
          createTab(url, true);
        } else {
          const targetTab =
            state.tabs.find((tab) => tab.id === tabId) || getActiveTab();
          if (targetTab) navigateTab(targetTab, url, true);
        }
      },
      onReload: (tabId) => {
        const targetTab =
          state.tabs.find((tab) => tab.id === tabId) || getActiveTab();
        if (targetTab && targetTab.url) {
          navigateTab(targetTab, targetTab.url, false);
        }
      },
      onPageUpdate: (tabId, url, title) => {
        const targetTab = state.tabs.find((tab) => tab.id === tabId);
        if (!targetTab) return;
        if (url) targetTab.url = url;
        if (title) targetTab.title = title;
        renderTabs();
        if (targetTab.id === state.activeTabId) updateOmniboxForTab(targetTab);
      },
    });
    applyWispConfiguration();
    return wispEngine;
  }

  function ensureWispEngine() {
    if (wispEngine) return Promise.resolve(wispEngine);
    preconnectWispRelays();
    if (!wispEngineLoadPromise) {
      wispEngineLoadPromise = loadScriptOnce("/ui/wisp-engine.js?v=27")
        .then(createWispEngine)
        .catch((err) => {
          wispEngineLoadPromise = null;
          throw err;
        });
    }
    return wispEngineLoadPromise;
  }

  async function ensureWispSyntaxTools() {
    const parser = "/vendor/acorn/acorn.js";
    const walker = "/vendor/acorn-walk/walk.js";
    // Both files download together; ordered dynamic scripts ensure Acorn
    // initializes its global before the walker attaches to it. Wait for both
    // results so a later retry can safely re-run the pair in order.
    const results = await Promise.all(
      [parser, walker].map((src) =>
        loadScriptOnce(src, true).then(
          () => true,
          () => false
        )
      )
    );
    if (!results[0] || !results[1]) {
      delete dynamicScriptPromises[parser];
      delete dynamicScriptPromises[walker];
      // WISP can still use its non-AST fallback if either helper fails.
    }
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_e) {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_e) {}
  }

  function showToast(msg) {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3000);
  }

  function setLoadingProgress(active, stageMessage) {
    const bar = document.getElementById("pageProgressBar");
    const chip = document.getElementById("loadingStageChip");
    const text = document.getElementById("loadingStageText");
    if (bar) bar.classList.toggle("hidden", !active);
    if (chip) chip.classList.toggle("hidden", !active || !stageMessage);
    if (text && stageMessage) text.textContent = stageMessage;
  }

  function updateClock() {
    const clockEl = document.getElementById("heroClock");
    const dateEl = document.getElementById("heroDate");
    if (!clockEl || !dateEl) return;
    const now = new Date();
    clockEl.textContent = now.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    dateEl.textContent = now.toLocaleDateString([], {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
  }

  function encodeStealthToken(str) {
    if (!str) return "";
    if (
      window.IbossScramjetEngine &&
      typeof window.IbossScramjetEngine.encodeStealthToken === "function"
    ) {
      return window.IbossScramjetEngine.encodeStealthToken(str);
    }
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

  function decodeStealthToken(str) {
    if (!str) return "";
    if (
      window.IbossScramjetEngine &&
      typeof window.IbossScramjetEngine.decodeStealthToken === "function"
    ) {
      return window.IbossScramjetEngine.decodeStealthToken(str);
    }
    const raw = String(str);
    if (raw.indexOf("u1_") === 0) {
      const B64 =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const qIdx = raw.indexOf("?");
      const tok = qIdx === -1 ? raw.slice(3) : raw.slice(3, qIdx);
      const extraQ = qIdx === -1 ? "" : raw.slice(qIdx);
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
      let res = decodeURIComponent(pct);
      if (extraQ) {
        res += (res.indexOf("?") === -1 ? "?" : "&") + extraQ.slice(1);
      }
      return res;
    }
    return raw;
  }

  function healLegacyUrl(rawStr) {
    if (!rawStr || typeof rawStr !== "string") return rawStr;
    let cleaned = rawStr.trim();
    const iframeMatch = cleaned.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (iframeMatch && iframeMatch[1]) {
      cleaned = iframeMatch[1].trim();
    }
    if (
      /retrogames\.cc\/embed\/8843-jojos-bizarre-adventure/i.test(cleaned) ||
      /^\/lesson-media\/(unit-8843|jojo-hftf)\/?$/i.test(cleaned)
    ) {
      return "iboss://jojo";
    }
    const m = cleaned.match(
      /^https?:\/\/(?:monkeygg2\.github\.io|pijgalk\.desarrollos-lowcost\.com)\/games\/(.*)$/i
    );
    if (m) {
      return "/mgg-games/" + m[1];
    }
    return cleaned;
  }

  function getDomain(urlStr) {
    if (!urlStr) return "";
    if (/^iboss:\/\//i.test(urlStr)) {
      return urlStr.toLowerCase();
    }
    if (urlStr.indexOf("/mgg-games/") === 0) {
      const slug = urlStr
        .replace(/^\/mgg-games\/+/, "")
        .split("/")[0]
        .split("?")[0]
        .replace(/-/g, " ");
      return slug ? "Arcade · " + slug : "Arcade Game";
    }
    try {
      return new URL(urlStr).hostname.replace(/^www\./, "");
    } catch (_e) {
      return urlStr;
    }
  }

  function isInternalUrl(urlStr) {
    return /^iboss:\/\//i.test(String(urlStr || "").trim());
  }

  const BANG_ROUTES = {
    "!yt": (q) =>
      q
        ? "https://www.youtube.com/results?search_query=" +
          encodeURIComponent(q)
        : "iboss://media",
    "!wiki": (q) =>
      q
        ? "https://en.wikipedia.org/wiki/Special:Search?search=" +
          encodeURIComponent(q)
        : "https://en.wikipedia.org/",
    "!gh": (q) =>
      q
        ? "https://github.com/search?q=" + encodeURIComponent(q)
        : "https://github.com/",
    "!reddit": (q) =>
      q
        ? "https://www.reddit.com/search/?q=" + encodeURIComponent(q)
        : "https://www.reddit.com/",
    "!brave": (q) =>
      "https://search.brave.com/search?q=" + encodeURIComponent(q || ""),
    "!ddg": (q) => "https://duckduckgo.com/?q=" + encodeURIComponent(q || ""),
    "!g": (q) =>
      "https://www.google.com/search?q=" + encodeURIComponent(q || ""),
    "!jojo": () => "iboss://jojo",
    "!jjba": () => "iboss://jojo",
    "!hftf": () => "iboss://jojo",
  };

  // Compiles a graph expression ("Math.sin(x)*2") into a function of x.
  // Only x, numeric literals, arithmetic operators and a fixed set of Math.*
  // names are allowed, so the decoy graph cannot be turned into arbitrary
  // script execution in the shell origin.
  var GRAPH_MATH_NAMES = [
    "sin",
    "cos",
    "tan",
    "asin",
    "acos",
    "atan",
    "atan2",
    "abs",
    "sqrt",
    "cbrt",
    "exp",
    "log",
    "log10",
    "log2",
    "pow",
    "min",
    "max",
    "floor",
    "ceil",
    "round",
    "sign",
    "hypot",
    "sinh",
    "cosh",
    "tanh",
    "PI",
    "E",
    "LN2",
    "LN10",
    "LOG2E",
    "LOG10E",
    "SQRT2",
    "SQRT1_2",
  ];
  function parseSafeMathAst(raw, opts) {
    const src = String(raw || "").trim();
    const allowX = Boolean(opts && opts.allowX);
    const allowMath = Boolean(opts && opts.allowMath);
    const maxPow = opts && typeof opts.maxPow === "number" ? opts.maxPow : 4;
    if (!src) return null;

    const tokens = [];
    let i = 0;
    while (i < src.length) {
      const ch = src.charAt(i);
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === "*" && src.charAt(i + 1) === "*") {
        tokens.push({ type: "op", value: "^" });
        i += 2;
        continue;
      }
      if ("+-*/%^(),".indexOf(ch) !== -1) {
        tokens.push({ type: "op", value: ch });
        i++;
        continue;
      }
      const numMatch = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(
        src.slice(i)
      );
      if (numMatch) {
        const val = Number(numMatch[0]);
        if (!Number.isFinite(val)) return null;
        tokens.push({ type: "num", value: val });
        i += numMatch[0].length;
        continue;
      }
      if (allowX || allowMath) {
        const idMatch = /^(?:Math\.)?([A-Za-z_][A-Za-z0-9_]*)/.exec(
          src.slice(i)
        );
        if (idMatch) {
          tokens.push({ type: "id", value: idMatch[1], raw: idMatch[0] });
          i += idMatch[0].length;
          continue;
        }
      }
      return null;
    }
    if (!tokens.length || tokens.length > 160) return null;

    let pos = 0;
    let depth = 0;
    let powCount = 0;
    function peek() {
      return tokens[pos] || null;
    }
    function consumeOp(op) {
      const t = peek();
      if (t && t.type === "op" && t.value === op) {
        pos++;
        return true;
      }
      return false;
    }
    function parseAdd() {
      let left = parseMul();
      if (!left) return null;
      let t = peek();
      while (t && t.type === "op" && (t.value === "+" || t.value === "-")) {
        pos++;
        const right = parseMul();
        if (!right) return null;
        const prev = left;
        const op = t.value;
        left =
          op === "+"
            ? function (x) {
                return prev(x) + right(x);
              }
            : function (x) {
                return prev(x) - right(x);
              };
        t = peek();
      }
      return left;
    }
    function parseMul() {
      let left = parseUnary();
      if (!left) return null;
      let t = peek();
      while (
        t &&
        t.type === "op" &&
        (t.value === "*" || t.value === "/" || t.value === "%")
      ) {
        pos++;
        const right = parseUnary();
        if (!right) return null;
        const prev = left;
        const op = t.value;
        left =
          op === "*"
            ? function (x) {
                return prev(x) * right(x);
              }
            : op === "/"
            ? function (x) {
                return prev(x) / right(x);
              }
            : function (x) {
                return prev(x) % right(x);
              };
        t = peek();
      }
      return left;
    }
    function parseUnary() {
      if (++depth > 32) return null;
      let node;
      if (consumeOp("+")) {
        const inner = parseUnary();
        node = inner
          ? function (x) {
              return +inner(x);
            }
          : null;
      } else if (consumeOp("-")) {
        const inner = parseUnary();
        node = inner
          ? function (x) {
              return -inner(x);
            }
          : null;
      } else {
        node = parsePow();
      }
      depth--;
      return node;
    }
    function parsePow() {
      const base = parsePrimary();
      if (!base) return null;
      if (consumeOp("^")) {
        if (++powCount > maxPow) return null;
        const exp = parseUnary();
        if (!exp) return null;
        return function (x) {
          return Math.pow(base(x), exp(x));
        };
      }
      return base;
    }
    function parsePrimary() {
      const t = peek();
      if (!t) return null;
      if (t.type === "num") {
        pos++;
        const n = t.value;
        return function () {
          return n;
        };
      }
      if (t.type === "id") {
        pos++;
        if (allowX && t.raw === "x") {
          return function (x) {
            return x;
          };
        }
        if (allowMath && GRAPH_MATH_NAMES.indexOf(t.value) !== -1) {
          const member = Math[t.value];
          if (typeof member === "number") {
            return function () {
              return member;
            };
          }
          if (typeof member === "function" && consumeOp("(")) {
            const args = [];
            if (!consumeOp(")")) {
              let moreArgs = true;
              while (moreArgs) {
                if (args.length >= 16) return null;
                const arg = parseAdd();
                if (!arg) return null;
                args.push(arg);
                if (consumeOp(")")) {
                  moreArgs = false;
                } else if (!consumeOp(",")) {
                  return null;
                }
              }
            }
            return function (x) {
              const vals = args.map(function (fn) {
                return fn(x);
              });
              return member.apply(Math, vals);
            };
          }
        }
        return null;
      }
      if (consumeOp("(")) {
        if (++depth > 32) return null;
        const expr = parseAdd();
        depth--;
        if (!expr || !consumeOp(")")) return null;
        return expr;
      }
      return null;
    }

    const root = parseAdd();
    if (!root || pos !== tokens.length) return null;
    return root;
  }

  function compileGraphExpression(raw) {
    const src = String(raw || "")
      .trim()
      .slice(0, 160);
    if (!src) return null;
    return parseSafeMathAst(src, { allowX: true, allowMath: true, maxPow: 8 });
  }

  function evaluateSafeMath(raw) {
    const s = String(raw || "").trim();
    if (!s || s.length > 80) return null;
    if (!/[0-9]/.test(s) || !/[+\-*/%^()]/.test(s)) return null;
    if (!/^[0-9+\-*/%^().,\s]+$/.test(s)) return null;
    try {
      const normalized = s.replace(/,/g, "");
      const fn = parseSafeMathAst(normalized, {
        allowX: false,
        allowMath: false,
        maxPow: 1,
      });
      if (!fn) return null;
      const val = fn(0);
      if (typeof val === "number" && Number.isFinite(val)) {
        const rounded = Math.round(val * 1e10) / 1e10;
        if (String(rounded) === s.replace(/\s+/g, "")) return null;
        return rounded;
      }
    } catch (_e) {}
    return null;
  }

  function resolveInputToUrl(rawInput) {
    const input = healLegacyUrl((rawInput || "").trim());
    if (!input) return null;

    if (input.charAt(0) === "!") {
      const spaceIdx = input.indexOf(" ");
      const bangKey = (spaceIdx === -1
        ? input
        : input.slice(0, spaceIdx)
      ).toLowerCase();
      const bangRest = spaceIdx === -1 ? "" : input.slice(spaceIdx + 1).trim();
      if (BANG_ROUTES[bangKey]) {
        return BANG_ROUTES[bangKey](bangRest);
      }
    }

    if (/^iboss:\/\//i.test(input)) {
      return input.toLowerCase();
    }

    if (input.indexOf("/mgg-games/") === 0 || input === "/mgg-games") {
      return input;
    }

    if (/^javascript:/i.test(input)) {
      return input;
    }

    if (input.indexOf(state.prefix) === 0) {
      return healLegacyUrl(input.substr(state.prefix.length));
    }

    if (/^https?:\/\//i.test(input)) {
      return input;
    }

    const hasNoSpaces = !/\s/.test(input);
    const looksLikeHost =
      /^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(input) ||
      /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/.*)?$/i.test(input);

    if (hasNoSpaces && looksLikeHost) {
      const isLocal = /^(localhost|127\.0\.0\.1)/i.test(input);
      return (isLocal ? "http://" : "https://") + input;
    }

    const engine =
      SEARCH_ENGINES[state.settings.searchEngine] || SEARCH_ENGINES.ddg;
    return engine.buildUrl(input);
  }

  // Origin isolation: when the server advertises a dedicated content
  // origin, Stream-engine frames load there via a signed ticket handoff so
  // proxied site JavaScript can never touch the shell/API origin.
  let contentTicketCache = { ticket: "", expiresAt: 0 };
  async function getContentOriginHandoff(pathAndQuery) {
    const now = Date.now();
    if (!contentTicketCache.ticket || contentTicketCache.expiresAt < now) {
      const res = await fetch("/api/content-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.ticket) {
        throw new Error((data && data.error) || "Content ticket unavailable.");
      }
      // Tickets live 120s server-side; refresh a little early.
      contentTicketCache = { ticket: data.ticket, expiresAt: now + 100000 };
    }
    return (
      state.contentOrigin +
      "/__iboss_content?ticket=" +
      encodeURIComponent(contentTicketCache.ticket) +
      "&next=" +
      encodeURIComponent(pathAndQuery)
    );
  }

  function buildProxiedPath(targetUrl) {
    if (!targetUrl) return state.prefix;
    if (
      targetUrl === JOJO_HFTF_UPSTREAM_URL ||
      /retrogames\.cc\/embed\/8843-jojos-bizarre-adventure/i.test(targetUrl)
    ) {
      return "/lesson-media/unit-8843";
    }
    if (/^https?:\/\//i.test(targetUrl) && state.prefix === "/proxy/") {
      return "/proxy/" + encodeStealthToken(targetUrl);
    }
    return state.prefix + targetUrl;
  }

  // --- Theme & Particle Starfield ---
  function applyTheme() {
    const requestedPreset = state.settings.themePreset || "strawberry";
    const presetName =
      requestedPreset === "custom" || THEME_PRESETS[requestedPreset]
        ? requestedPreset
        : "strawberry";
    const colors =
      presetName === "custom"
        ? Object.assign(
            {},
            THEME_PRESETS.strawberry,
            state.settings.customColors || {}
          )
        : THEME_PRESETS[presetName];
    const root = document.documentElement;
    const elevated = colors.bgElevated || colors.bgSurface;

    root.dataset.theme = presetName;
    root.style.setProperty("--bg-base", colors.bgBase);
    root.style.setProperty("--bg-surface", colors.bgSurface);
    root.style.setProperty("--bg-elevated", elevated);
    root.style.setProperty(
      "--bg-hover",
      "color-mix(in srgb, " + elevated + " 80%, " + colors.accent + " 20%)"
    );
    root.style.setProperty(
      "--border-subtle",
      "color-mix(in srgb, " +
        colors.bgSurface +
        " 76%, " +
        colors.accent +
        " 24%)"
    );
    root.style.setProperty(
      "--border-strong",
      "color-mix(in srgb, " +
        colors.bgSurface +
        " 58%, " +
        colors.accent +
        " 42%)"
    );
    root.style.setProperty("--border-focus", colors.accent);
    root.style.setProperty("--accent", colors.accent);
    root.style.setProperty(
      "--accent-hover",
      "color-mix(in srgb, " + colors.accent + " 86%, white)"
    );
    root.style.setProperty(
      "--accent-soft",
      "color-mix(in srgb, " + colors.accent + " 16%, transparent)"
    );
    root.style.setProperty("--text-primary", colors.textPrimary);
    root.style.setProperty(
      "--text-secondary",
      "color-mix(in srgb, " +
        colors.textPrimary +
        " 68%, " +
        colors.bgBase +
        ")"
    );
    root.style.setProperty(
      "--text-muted",
      "color-mix(in srgb, " +
        colors.textPrimary +
        " 45%, " +
        colors.bgBase +
        ")"
    );
  }

  function initParticleStarfield() {
    if (
      window.IbossCineCloud &&
      typeof window.IbossCineCloud.initGlobalParticleEngine === "function"
    ) {
      window.IbossCineCloud.initGlobalParticleEngine(
        () => particlesActive && state.settings.particlesEnabled !== false
      );
      return;
    }
    const canvas = document.getElementById("particleCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const stars = [];
    for (let i = 0; i < 45; i++) {
      stars.push({
        x: Math.random() * 1400,
        y: Math.random() * 900,
        r: Math.random() * 1.6 + 0.5,
        vy: Math.random() * 0.35 + 0.1,
      });
    }
    function resize() {
      canvas.width = canvas.clientWidth || window.innerWidth;
      canvas.height = canvas.clientHeight || window.innerHeight;
    }
    window.addEventListener("resize", resize);
    resize();

    function frame() {
      if (
        particlesActive &&
        state.settings.particlesEnabled !== false &&
        !document.hidden
      ) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "rgba(148, 163, 184, 0.35)";
        for (let i = 0; i < stars.length; i++) {
          const s = stars[i];
          s.y -= s.vy;
          if (s.y < 0) {
            s.y = canvas.height;
            s.x = Math.random() * canvas.width;
          }
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function applyWispConfiguration() {
    const preset = state.settings.wispPreset || "auto";
    let customUrl = "";
    let allowPool = true;
    if (preset === "self") {
      const proto = window.location.protocol === "https:" ? "wss://" : "ws://";
      customUrl = proto + window.location.host + "/wisp/";
      allowPool = false;
    } else if (preset === "custom") {
      customUrl = (state.settings.customWispUrl || "").trim();
      allowPool = false;
    } else if (/^wss?:\/\//i.test(preset)) {
      customUrl = preset;
      allowPool = false;
    }

    if (scramjetEngine) {
      scramjetEngine.configure({
        customWispUrl: customUrl,
        allowPoolFailover: allowPool,
        bareTransport: state.settings.bareTransport || "libcurl",
        shieldEnabled: state.settings.shieldEnabled !== false,
      });
    }
    if (wispEngine) {
      wispEngine.configure({
        customWispUrl: customUrl,
        allowPoolFailover: allowPool,
        adblockEnabled: state.settings.shieldEnabled !== false,
        blockWebrtc: state.settings.shieldEnabled !== false,
      });
    }
    updateTransportPill();
  }

  function updateTransportPill() {
    const label = document.getElementById("transportLabel");
    const shieldBtn = document.getElementById("shieldBtn");
    const shieldCount = document.getElementById("shieldCountLabel");
    const relayBadge = document.getElementById("inspectorRelayBadge");

    if (label) {
      if (state.settings.proxyEngine === "stream") {
        label.textContent = "Stream (/proxy/)";
      } else if (state.settings.proxyEngine === "wisp") {
        const ms = state.wispStatus.latency
          ? " · " + state.wispStatus.latency + "ms"
          : "";
        label.textContent = "GUST WISP" + ms;
      } else {
        const ms = state.wispStatus.latency
          ? " · " + state.wispStatus.latency + "ms"
          : "";
        label.textContent = "Scramjet" + ms;
      }
    }
    if (relayBadge) {
      relayBadge.textContent =
        state.settings.proxyEngine === "stream"
          ? "Server /proxy/"
          : state.wispStatus.label || "WISP";
    }
    if (shieldBtn) {
      shieldBtn.classList.toggle(
        "active",
        state.settings.shieldEnabled !== false
      );
    }
    if (shieldCount) {
      shieldCount.textContent =
        state.settings.shieldEnabled === false
          ? "Off"
          : String(state.wispStatus.blockedCount || 0);
    }

    const sfLabel = document.getElementById("serverFinderLabel");
    const sfDot = document.getElementById("serverFinderDot");
    if (sfLabel) {
      if (state.wispStatus && typeof state.wispStatus.latency === "number") {
        sfLabel.textContent = "ping: " + state.wispStatus.latency + "ms";
        if (sfDot) sfDot.classList.add("synced");
      } else {
        sfLabel.textContent = "ping: --";
      }
    }
  }

  function appendInspectorLog(entry) {
    state.requestLogs.unshift(entry);
    if (state.requestLogs.length > 100) {
      state.requestLogs.pop();
    }
    const list = document.getElementById("inspectorList");
    if (!list) return;
    if (list.querySelector(".empty-bookmarks")) {
      list.innerHTML = "";
    }
    const row = document.createElement("div");
    row.className = "log-row";

    const st = document.createElement("span");
    st.className = "log-status " + (entry.status >= 400 ? "err" : "ok");
    st.textContent = String(entry.status || 200);

    const u = document.createElement("span");
    u.className = "log-url";
    u.title = entry.url;
    u.textContent = entry.url.replace(/^https?:\/\//i, "");

    const meta = document.createElement("span");
    meta.className = "log-meta";
    const kb = ((entry.bytes || 0) / 1024).toFixed(1);
    meta.textContent = kb + "KB · " + entry.ms + "ms";

    row.appendChild(st);
    row.appendChild(u);
    row.appendChild(meta);
    list.insertBefore(row, list.firstChild);
    while (list.children.length > 100) {
      list.removeChild(list.lastChild);
    }
  }

  // --- Stealth: Cloak, Decoy Overlay, about:blank, blob: & Panic ---
  function getEffectiveCloak() {
    if (state.decoyActive) {
      return {
        label: "Google Docs",
        title: CLOAK_PRESETS.gdocs.title,
        icon: CLOAK_PRESETS.gdocs.icon,
        presetKey: "gdocs",
      };
    }
    const presetKey = state.settings.cloak || "none";
    const preset = CLOAK_PRESETS[presetKey] || CLOAK_PRESETS.none;
    const title =
      presetKey === "custom"
        ? state.settings.customTitle || "Google Docs"
        : preset.title;
    const icon =
      presetKey === "custom"
        ? state.settings.customIcon || CLOAK_PRESETS.gdocs.icon
        : preset.icon;
    return { label: preset.label, title, icon, presetKey };
  }

  function applyCloak(forceBlurDocs) {
    const c = forceBlurDocs
      ? {
          label: "Google Docs",
          title: CLOAK_PRESETS.gdocs.title,
          icon: CLOAK_PRESETS.gdocs.icon,
        }
      : getEffectiveCloak();
    document.title = c.title;
    let link = document.getElementById("pageFavicon");
    if (!link) {
      link = document.createElement("link");
      link.id = "pageFavicon";
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = c.icon;

    const panicKeyBadge = document.getElementById("panicKeyBadge");
    if (panicKeyBadge) {
      panicKeyBadge.textContent = state.settings.panicKey || "`";
    }
    const statusText = document.getElementById("stealthStatusText");
    if (statusText) {
      const engLabel =
        state.settings.proxyEngine === "stream"
          ? "Server Stream"
          : state.settings.proxyEngine === "wisp"
          ? "GUST Blob WISP"
          : "Scramjet + WISP";
      statusText.textContent = engLabel + " · " + c.label;
    }
  }

  function setTabAudioMuted(tab, muted) {
    tab.muted = Boolean(muted);
    if (tab.iframe) {
      tab.iframe.dataset.muted = tab.muted ? "true" : "false";
      try {
        const doc = tab.iframe.contentDocument;
        if (doc) {
          doc.querySelectorAll("video, audio").forEach((m) => {
            m.muted = tab.muted;
          });
        }
      } catch (_e) {}
    }
    updateMuteButtonUI();
  }

  function drawDesmosDecoyCanvas() {
    const canvas = document.getElementById("desmosCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const scale = 38;
    const ox = w / 2;
    const oy = h / 2;

    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    for (let x = ox % scale; x < w; x += scale) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = oy % scale; y < h; y += scale) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, oy);
    ctx.lineTo(w, oy);
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, h);
    ctx.stroke();

    const expr1 =
      (document.getElementById("desmosFn1") &&
        document.getElementById("desmosFn1").value) ||
      "Math.sin(x)*2";
    const expr2 =
      (document.getElementById("desmosFn2") &&
        document.getElementById("desmosFn2").value) ||
      "0.25*x*x-3";

    [
      { expr: expr1, color: "#c74440" },
      { expr: expr2, color: "#2d70b3" },
    ].forEach((fn) => {
      try {
        const evaluator = compileGraphExpression(fn.expr);
        if (!evaluator) {
          showToast(
            "Graph expression rejected: use x, numbers, operators and Math.* functions only."
          );
          return;
        }
        ctx.strokeStyle = fn.color;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        let started = false;
        for (let px = 0; px < w; px += 2) {
          const x = (px - ox) / scale;
          const y = Number(evaluator(x));
          if (!Number.isFinite(y)) {
            started = false;
            continue;
          }
          const py = oy - y * scale;
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
      } catch (_e) {}
    });
  }

  function syncDecoyTemplateView() {
    const activeTpl = state.settings.decoyTemplate || "gdocs";
    document.querySelectorAll("[data-decoy-view]").forEach((el) => {
      el.classList.toggle(
        "hidden",
        el.getAttribute("data-decoy-view") !== activeTpl
      );
    });
    document.querySelectorAll(".decoy-switcher").forEach((sel) => {
      sel.value = activeTpl;
    });
    if (activeTpl === "desmos") {
      drawDesmosDecoyCanvas();
    }
  }

  function setDecoyOverlay(active) {
    state.decoyActive = Boolean(active);
    const el = document.getElementById("decoyOverlay");
    if (el) {
      el.classList.toggle("hidden", !state.decoyActive);
    }
    if (state.decoyActive) {
      syncDecoyTemplateView();
      state.tabs.forEach((t) => setTabAudioMuted(t, true));
      if (mediaEmulator) {
        mediaEmulator.pauseRadioForBossKey();
      }
    }
    applyCloak();
  }

  function triggerPanicRedirect() {
    const dest =
      (state.settings.panicUrl || "").trim() || "https://classroom.google.com";
    try {
      window.top.location.replace(dest);
    } catch (_e) {
      window.location.replace(dest);
    }
  }

  function handleBossKeyActivation() {
    const now = Date.now();
    if (now - state.lastPanicTapTs < 450) {
      triggerPanicRedirect();
      return;
    }
    state.lastPanicTapTs = now;
    setDecoyOverlay(!state.decoyActive);
  }

  function openInAboutBlank(targetHref) {
    const urlToEmbed = targetHref || window.location.href;
    const win = window.open("about:blank", "_blank");
    if (!win || !win.document) {
      showToast("Popup blocked — allow popups to use about:blank stealth.");
      return;
    }

    const c = getEffectiveCloak();
    const cloakTitle =
      c.presetKey === "none" ? CLOAK_PRESETS.gdocs.title : c.title;
    const cloakIcon =
      c.presetKey === "none" ? CLOAK_PRESETS.gdocs.icon : c.icon;

    const doc = win.document;
    doc.open();
    doc.write(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title></title>' +
        '<link id="icon" rel="icon">' +
        "<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#090d16}</style>" +
        '</head><body><iframe allow="fullscreen; autoplay; clipboard-read; clipboard-write; gamepad"></iframe></body></html>'
    );
    doc.close();
    doc.title = cloakTitle;
    const iconEl = doc.getElementById("icon");
    if (iconEl) iconEl.href = cloakIcon;
    doc.querySelector("iframe").src = urlToEmbed;
  }

  function openInBlobTab(targetHref) {
    const urlToEmbed = targetHref || window.location.href;
    const c = getEffectiveCloak();
    const cloakTitle =
      c.presetKey === "none" ? CLOAK_PRESETS.gdocs.title : c.title;
    const cloakIcon =
      c.presetKey === "none" ? CLOAK_PRESETS.gdocs.icon : c.icon;

    const html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' +
      cloakTitle.replace(/</g, "&lt;") +
      '</title><link rel="icon" href="' +
      cloakIcon.replace(/"/g, "&quot;") +
      '"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#090d16}</style></head>' +
      '<body><iframe src="' +
      urlToEmbed.replace(/"/g, "&quot;") +
      '" allow="fullscreen; autoplay; clipboard-read; clipboard-write; gamepad"></iframe></body></html>';
    const bUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const win = window.open(bUrl, "_blank");
    if (!win) {
      showToast("Popup blocked — allow popups to launch blob: tab.");
    }
  }

  // --- Supabase Cloud Sync (Bookmarks + Settings + Game Saves) ---
  function getStoredSupabaseTokens() {
    return loadJson(STORAGE_KEYS.SUPABASE_SESSION, null);
  }

  function setStoredSupabaseTokens(tokens) {
    if (!tokens) {
      localStorage.removeItem(STORAGE_KEYS.SUPABASE_SESSION);
      return;
    }
    saveJson(STORAGE_KEYS.SUPABASE_SESSION, tokens);
  }

  async function syncFromCloud(restoreSavesToo) {
    const tokens = getStoredSupabaseTokens();
    if (!tokens || !tokens.access_token || !state.supabase.url) return;

    try {
      const res = await fetch("/api/user-data", {
        headers: { "X-Supabase-Token": tokens.access_token },
      });
      const payload = await res.json();

      let cloudRow = null;
      if (payload.ok && payload.data) {
        cloudRow = payload.data;
      } else if (payload.fallbackDirect && tokens.user && tokens.user.id) {
        const directRes = await fetch(
          state.supabase.url +
            "/rest/v1/ibossbad_user_data?user_id=eq." +
            encodeURIComponent(tokens.user.id) +
            "&select=bookmarks,settings,game_saves,updated_at&limit=1",
          {
            headers: {
              apikey: state.supabase.anonKey,
              Authorization: "Bearer " + tokens.access_token,
            },
          }
        );
        if (directRes.ok) {
          const rows = await directRes.json();
          cloudRow = Array.isArray(rows) ? rows[0] : null;
        }
      }

      if (cloudRow) {
        if (Array.isArray(cloudRow.bookmarks) && cloudRow.bookmarks.length) {
          state.bookmarks = cloudRow.bookmarks;
          saveJson(STORAGE_KEYS.BOOKMARKS, state.bookmarks);
        }
        if (
          cloudRow.settings &&
          typeof cloudRow.settings === "object" &&
          Object.keys(cloudRow.settings).length
        ) {
          state.settings = Object.assign(
            {},
            DEFAULT_SETTINGS,
            cloudRow.settings
          );
          saveJson(STORAGE_KEYS.SETTINGS, state.settings);
        }
        if (
          restoreSavesToo &&
          cloudRow.game_saves &&
          typeof cloudRow.game_saves === "object"
        ) {
          Object.keys(cloudRow.game_saves).forEach((k) => {
            if (
              k !== STORAGE_KEYS.SUPABASE_SESSION &&
              typeof cloudRow.game_saves[k] === "string"
            ) {
              localStorage.setItem(k, cloudRow.game_saves[k]);
            }
          });
          showToast("Game saves restored from Cloud!");
        }
        applyTheme();
        applyCloak();
        applyWispConfiguration();
        syncToolbarSettings();
        renderBookmarks();
      }
    } catch (_e) {}
  }

  async function pushToCloud(optionalGameSaves) {
    const tokens = getStoredSupabaseTokens();
    if (!tokens || !tokens.access_token || !state.supabase.url) {
      if (optionalGameSaves) {
        showToast("Sign in with Cloud Account first to sync game saves.");
      }
      return;
    }

    const bodyPayload = {
      bookmarks: state.bookmarks,
      settings: state.settings,
    };
    if (optionalGameSaves) {
      bodyPayload.game_saves = optionalGameSaves;
    }

    try {
      const res = await fetch("/api/user-data", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Supabase-Token": tokens.access_token,
        },
        body: JSON.stringify(bodyPayload),
      });
      const payload = await res.json();

      if (payload.fallbackDirect && tokens.user && tokens.user.id) {
        const directBody = {
          user_id: tokens.user.id,
          bookmarks: state.bookmarks,
          settings: state.settings,
          updated_at: new Date().toISOString(),
        };
        if (optionalGameSaves) {
          directBody.game_saves = optionalGameSaves;
        }
        await fetch(
          state.supabase.url +
            "/rest/v1/ibossbad_user_data?on_conflict=user_id",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: state.supabase.anonKey,
              Authorization: "Bearer " + tokens.access_token,
              Prefer: "resolution=merge-duplicates,return=minimal",
            },
            body: JSON.stringify(directBody),
          }
        );
      }
      if (optionalGameSaves) {
        showToast("Synced game saves to Cloud!");
      }
    } catch (_e) {}
  }

  // --- Tabs, Split-Screen, PiP & RAM Saver ---
  function getActiveTab() {
    return state.tabs.find((t) => t.id === state.activeTabId) || null;
  }

  function sortTabsPinnedFirst() {
    state.tabs.sort(
      (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    );
  }

  function persistOpenTabs() {
    if (state.settings.ramSaver === false) return;
    const saved = state.tabs
      .filter((t) => t.url && !/^javascript:/i.test(t.url))
      .map((t) => ({ url: t.url, pinned: Boolean(t.pinned) }));
    saveJson(STORAGE_KEYS.OPEN_TABS, saved.slice(0, 14));
  }

  function tearDownAllTabs() {
    state.tabs.forEach((t) => {
      if (scramjetEngine) scramjetEngine.destroyTabFrame(t.id);
      if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
      if (t.iframe) t.iframe.remove();
    });
    state.tabs = [];
    state.activeTabId = null;
    localStorage.removeItem(STORAGE_KEYS.OPEN_TABS);
    createTab("", true);
  }

  function createTab(initialUrl, switchImmediately, isPinned) {
    const id = "tab-" + state.nextTabNum++;
    const tab = {
      id: id,
      title: "New Tab",
      url: "",
      pinned: Boolean(isPinned),
      iframe: null,
      blobUrl: null,
      history: [],
      historyIdx: -1,
      navToken: 0,
      muted: false,
      sleeping: false,
      lastActiveTs: Date.now(),
    };
    state.tabs.push(tab);
    sortTabsPinnedFirst();

    if (switchImmediately !== false) {
      state.activeTabId = id;
    }

    if (initialUrl) {
      navigateTab(tab, initialUrl, true);
    } else {
      renderTabs();
      updateViewportForActiveTab();
    }

    return tab;
  }

  function ensureIframeForTab(tab) {
    if (tab.iframe) return tab.iframe;
    const stage = document.getElementById("iframesContainer");
    const iframe = document.createElement("iframe");
    iframe.className = "proxy-iframe tab-iframe";
    iframe.dataset.tabId = tab.id;
    iframe.dataset.muted = tab.muted ? "true" : "false";
    iframe.allowFullscreen = true;
    iframe.setAttribute(
      "allow",
      "fullscreen; autoplay; clipboard-read; clipboard-write; gamepad; cross-origin-isolated"
    );
    iframe.addEventListener("load", () => {
      try {
        const docTitle = iframe.contentDocument && iframe.contentDocument.title;
        if (docTitle) {
          tab.title = docTitle;
        }
        const loc = iframe.contentWindow && iframe.contentWindow.location;
        if (loc && loc.pathname) {
          if (
            /^\/lesson-media\/(unit-8843|jojo-hftf)\/?$/i.test(loc.pathname)
          ) {
            tab.url = "iboss://jojo";
          } else if (loc.pathname.indexOf(state.prefix) === 0) {
            const rawRest =
              loc.pathname.substr(state.prefix.length) + (loc.search || "");
            const unmasked =
              rawRest.indexOf("u1_") === 0
                ? decodeStealthToken(rawRest)
                : rawRest;
            const decoded = unmasked + (loc.hash || "");
            tab.url = decoded.replace(/^(https?:\/)([^/])/i, "$1/$2");
          }
        }
        if (window.IbossExtensions && iframe.contentWindow) {
          window.IbossExtensions.applyModsAndExtensionsToWindow(
            iframe.contentWindow
          );
        }
      } catch (_e) {}
      renderTabs();
      if (tab.id === state.activeTabId) {
        updateOmniboxForTab(tab);
      }
    });
    stage.appendChild(iframe);
    tab.iframe = iframe;
    return iframe;
  }

  function buildErrorBlobUrl(targetUrl, errMsg, tabId) {
    const safeUrl = String(targetUrl)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");
    const safeErr = String(errMsg || "Unable to connect")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;");
    const html =
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Blocked / Error</title>' +
      "<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0b0f19;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}" +
      ".card{max-width:490px;width:100%;background:#131a2b;border:1px solid #1e293b;border-radius:16px;padding:28px;box-shadow:0 20px 40px rgba(0,0,0,.45)}" +
      "h1{margin:0 0 10px;font-size:20px;color:#f8fafc}p{margin:0 0 14px;color:#94a3b8;line-height:1.5;font-size:14px}" +
      "code{display:block;background:#090d16;border:1px solid #1e293b;padding:10px 12px;border-radius:8px;color:#f87171;font-size:12px;word-break:break-all;margin-bottom:18px}" +
      ".btns{display:flex;gap:10px;flex-wrap:wrap}button{background:#0ea5e9;color:#fff;border:0;border-radius:8px;padding:9px 16px;font-weight:600;cursor:pointer;font-size:13px}</style></head>" +
      '<body><div class="card"><h1>Unable to open site</h1>' +
      "<p>Target: <strong>" +
      safeUrl +
      "</strong></p>" +
      "<code>" +
      safeErr +
      "</code>" +
      '<div class="btns">' +
      '<button id="ibossRetryBtn">Retry</button>' +
      "</div></div>" +
      "<script>" +
      "document.getElementById('ibossRetryBtn').addEventListener('click',function(){" +
      "window.top.postMessage({__ibossWisp:true,tabId:" +
      JSON.stringify(String(tabId || "")).replace(/</g, "\\u003c") +
      ",action:'reload'}," +
      JSON.stringify(String(window.location.origin || "")).replace(
        /</g,
        "\\u003c"
      ) +
      ");});" +
      "</script></body></html>";
    return URL.createObjectURL(new Blob([html], { type: "text/html" }));
  }

  function executeJavascriptInActiveTab(jsUriOrCode) {
    const code = String(jsUriOrCode).replace(/^javascript:\s*/i, "");
    let decoded = code;
    try {
      decoded = decodeURIComponent(code);
    } catch (_e) {}
    const tab = getActiveTab();
    try {
      const targetWin =
        tab && tab.iframe && tab.iframe.contentWindow
          ? tab.iframe.contentWindow
          : null;
      if (!targetWin) throw new Error("No active tab");
      const result = targetWin.eval(decoded);
      appendConsoleLine("> " + decoded, result);
      showToast("Executed javascript: snippet");
    } catch (err) {
      appendConsoleLine("Error: " + (err && err.message ? err.message : err));
      showToast("Script error: " + (err.message || err));
    }
  }

  async function navigateTab(tab, rawOrResolvedUrl, pushToHistory) {
    const resolved = resolveInputToUrl(rawOrResolvedUrl);
    if (!resolved) return;

    // Never execute omnibox input as code, including URLs sent by frames.
    if (/^javascript:/i.test(resolved)) {
      showToast("JavaScript URLs are not supported.");
      return;
    }

    tab.sleeping = false;
    tab.lastActiveTs = Date.now();
    const myToken = ++tab.navToken;

    // 2) iboss:// internal protocol pages
    if (isInternalUrl(resolved)) {
      if (resolved === "iboss://settings") {
        openSettingsModal();
        return;
      }
      if (resolved === "iboss://newtab") {
        tab.url = "";
        tab.title = "New Tab";
        if (tab.iframe) {
          tab.iframe.remove();
          tab.iframe = null;
        }
        renderTabs();
        updateViewportForActiveTab();
        persistOpenTabs();
        return;
      }
      tab.url = resolved;
      tab.title = resolved.replace(/^iboss:\/\//i, "").toUpperCase();
      if (window.IbossDiagnosticsTools) {
        window.IbossDiagnosticsTools.recordLocalHistory(resolved, tab.title);
      }
      if (pushToHistory !== false && tab.history[tab.historyIdx] !== resolved) {
        tab.history = tab.history.slice(0, tab.historyIdx + 1);
        tab.history.push(resolved);
        tab.historyIdx = tab.history.length - 1;
      }
      renderTabs();
      updateViewportForActiveTab();
      persistOpenTabs();
      return;
    }

    tab.url = resolved;
    tab.title = getDomain(resolved);
    if (window.IbossDiagnosticsTools) {
      window.IbossDiagnosticsTools.recordLocalHistory(resolved, tab.title);
    }

    if (pushToHistory !== false) {
      if (tab.history[tab.historyIdx] !== resolved) {
        tab.history = tab.history.slice(0, tab.historyIdx + 1);
        tab.history.push(resolved);
        tab.historyIdx = tab.history.length - 1;
      }
    }

    const iframe = ensureIframeForTab(tab);
    renderTabs();
    updateViewportForActiveTab();
    persistOpenTabs();

    // Direct self-hosted /mgg-games/ mirror (zero Scramjet/WISP overhead, immune to CNAME redirects)
    if (resolved.indexOf("/mgg-games/") === 0 || resolved === "/mgg-games") {
      if (tab.blobUrl) {
        URL.revokeObjectURL(tab.blobUrl);
        tab.blobUrl = null;
      }
      if (tab.id === state.activeTabId) {
        setLoadingProgress(true, "Loading Arcade Mirror...");
      }
      const onGameLoad = () => {
        iframe.removeEventListener("load", onGameLoad);
        if (tab.id === state.activeTabId && tab.navToken === myToken) {
          setLoadingProgress(false, "");
        }
      };
      iframe.addEventListener("load", onGameLoad);
      iframe.src = resolved;
      return;
    }

    // Policy check + Access Log recording across all engines
    try {
      const checkRes = await fetch(
        "/api/check-url?url=" +
          encodeURIComponent(resolved) +
          "&engine=" +
          encodeURIComponent(state.settings.proxyEngine)
      );
      if (tab.navToken !== myToken) return;
      if (checkRes.status === 403 || checkRes.status === 503) {
        const checkData = await checkRes.json();
        if (tab.navToken !== myToken) return;
        tab.blobUrl = buildErrorBlobUrl(
          resolved,
          (checkData && checkData.reason) || "Blocked by instance policy.",
          tab.id
        );
        iframe.src = tab.blobUrl;
        return;
      }
    } catch (_e) {}
    if (tab.navToken !== myToken) return;

    // Classic Server Stream (/proxy/) engine
    if (state.settings.proxyEngine === "stream") {
      if (tab.blobUrl) {
        URL.revokeObjectURL(tab.blobUrl);
        tab.blobUrl = null;
      }
      const streamPath = buildProxiedPath(resolved);
      if (state.contentOrigin) {
        try {
          iframe.src = await getContentOriginHandoff(streamPath);
        } catch (_e) {
          // Fall back to the app origin; the server will redirect with a
          // fresh ticket itself when isolation is enforced.
          iframe.src = streamPath;
        }
      } else {
        iframe.src = streamPath;
      }
      return;
    }

    // Syntax helpers and engine can load in parallel without contacting the
    // destination before the policy check has completed.
    let syntaxReady =
      state.settings.proxyEngine === "wisp" ? ensureWispSyntaxTools() : null;

    // Load proxy code only when a site is actually opened. Authenticated users
    // start this work in the background during bootstrap; guest/stream sessions
    // avoid downloading the Scramjet runtime entirely.
    if (state.settings.proxyEngine === "scramjet" && !scramjetEngine) {
      try {
        await ensureScramjetEngine();
      } catch (_e) {}
    }

    if (tab.navToken !== myToken) return;

    // Flagship Scramjet Service Worker + BareMux WISP engine
    if (state.settings.proxyEngine === "scramjet" && scramjetEngine) {
      if (tab.id === state.activeTabId) {
        setLoadingProgress(true, "Starting Scramjet...");
      }
      try {
        if (tab.blobUrl) {
          URL.revokeObjectURL(tab.blobUrl);
          tab.blobUrl = null;
        }
        await scramjetEngine.navigateTabFrame(
          tab.id,
          iframe,
          resolved,
          (stage) => {
            if (tab.id === state.activeTabId && tab.navToken === myToken) {
              setLoadingProgress(true, stage);
            }
          }
        );
        const onLoadedOnce = () => {
          iframe.removeEventListener("load", onLoadedOnce);
          if (tab.id === state.activeTabId && tab.navToken === myToken) {
            setLoadingProgress(false, "");
          }
        };
        iframe.addEventListener("load", onLoadedOnce);
        return;
      } catch (sjErr) {
        if (!wispEngine) {
          try {
            await ensureWispEngine();
          } catch (_wispErr) {
            if (tab.id === state.activeTabId && tab.navToken === myToken) {
              setLoadingProgress(false, "");
            }
            tab.blobUrl = buildErrorBlobUrl(
              resolved,
              (sjErr && sjErr.message) || "Scramjet initialization failed",
              tab.id
            );
            iframe.src = tab.blobUrl;
            return;
          }
        }
        showToast(
          "Service Worker restricted — switched to SW-free GUST WISP fallback"
        );
      }
    }

    // SW-Free GUST Blob WISP fallback
    if (!wispEngine) {
      try {
        await ensureWispEngine();
      } catch (_e) {
        const fallbackPath = buildProxiedPath(resolved);
        if (state.contentOrigin) {
          try {
            iframe.src = await getContentOriginHandoff(fallbackPath);
          } catch (_e2) {
            iframe.src = fallbackPath;
          }
        } else {
          iframe.src = fallbackPath;
        }
        return;
      }
    }

    if (tab.navToken !== myToken) return;
    if (tab.id === state.activeTabId) {
      setLoadingProgress(true, "Connecting via WISP...");
    }

    try {
      if (!syntaxReady) syntaxReady = ensureWispSyntaxTools();
      await syntaxReady;
      if (tab.navToken !== myToken) return;
      const res = await wispEngine.loadPage(resolved, tab.id, (stage) => {
        if (tab.id === state.activeTabId && tab.navToken === myToken) {
          setLoadingProgress(true, stage);
        }
      });

      if (tab.navToken !== myToken) {
        URL.revokeObjectURL(res.blobUrl);
        return;
      }

      if (tab.blobUrl) {
        URL.revokeObjectURL(tab.blobUrl);
      }
      tab.blobUrl = res.blobUrl;
      tab.url = res.finalUrl || resolved;
      tab.title = res.title || getDomain(tab.url);
      tab.history[tab.historyIdx] = tab.url;
      iframe.src = res.blobUrl;
      renderTabs();
      if (tab.id === state.activeTabId) {
        updateOmniboxForTab(tab);
      }
    } catch (err) {
      if (tab.navToken !== myToken) return;
      if (tab.blobUrl) URL.revokeObjectURL(tab.blobUrl);
      tab.blobUrl = buildErrorBlobUrl(
        resolved,
        (err && err.message) || "WISP connection failed",
        tab.id
      );
      iframe.src = tab.blobUrl;
    } finally {
      if (tab.id === state.activeTabId && tab.navToken === myToken) {
        setLoadingProgress(false, "");
      }
    }
  }

  function closeTab(tabId) {
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    if (state.tabs[idx].pinned) {
      showToast("Unpin tab first before closing.");
      return;
    }
    const [removed] = state.tabs.splice(idx, 1);
    removed.navToken++;
    if (removed.url) {
      state.closedTabs.unshift({ url: removed.url, title: removed.title });
      if (state.closedTabs.length > 15) state.closedTabs.length = 15;
    }
    if (scramjetEngine) {
      scramjetEngine.destroyTabFrame(tabId);
    }
    if (removed.blobUrl) {
      URL.revokeObjectURL(removed.blobUrl);
    }
    if (removed.iframe) {
      removed.iframe.remove();
    }

    if (state.tabs.length === 0) {
      createTab("", true);
      return;
    }

    if (state.activeTabId === tabId) {
      const nextIdx = Math.min(idx, state.tabs.length - 1);
      state.activeTabId = state.tabs[nextIdx].id;
    }

    renderTabs();
    updateViewportForActiveTab();
    persistOpenTabs();
  }

  function reopenClosedTab() {
    const entry = state.closedTabs.shift();
    if (!entry || !entry.url) {
      showToast("No recently closed tabs to reopen.");
      return;
    }
    createTab(entry.url, true);
    showToast("Reopened: " + (entry.title || entry.url));
  }

  function togglePinTab(tabId) {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.pinned = !tab.pinned;
    sortTabsPinnedFirst();
    renderTabs();
    persistOpenTabs();
    showToast(tab.pinned ? "Pinned tab" : "Unpinned tab");
  }

  function switchTab(tabId) {
    state.activeTabId = tabId;
    const tab = getActiveTab();
    if (tab) {
      tab.lastActiveTs = Date.now();
      if (tab.sleeping && tab.url) {
        tab.sleeping = false;
        navigateTab(tab, tab.url, false);
        return;
      }
    }
    setLoadingProgress(false, "");
    renderTabs();
    updateViewportForActiveTab();
  }

  function updateMuteButtonUI() {
    const btn = document.getElementById("muteTabBtn");
    const tab = getActiveTab();
    if (!btn) return;
    btn.style.color = tab && tab.muted ? "var(--danger)" : "";
  }

  function updateOmniboxForTab(tab) {
    const input = document.getElementById("omniboxInput");
    const bmBtn = document.getElementById("bookmarkToggleBtn");
    const starIcon = document.getElementById("bookmarkStarIcon");
    updateMuteButtonUI();
    if (!tab || !tab.url) {
      input.value = "";
      bmBtn.classList.add("hidden");
      return;
    }
    input.value = tab.url;
    bmBtn.classList.remove("hidden");
    const isSaved = state.bookmarks.some((b) => b.url === tab.url);
    bmBtn.classList.toggle("bookmarked", isSaved);
    starIcon.setAttribute("fill", isSaved ? "currentColor" : "none");
  }

  function updateViewportForActiveTab() {
    const activeTab = getActiveTab();
    const newTabView = document.getElementById("newTabView");
    const internalView = document.getElementById("internalPageView");
    const iframesStage = document.getElementById("iframesContainer");

    const url = (activeTab && activeTab.url) || "";
    const internal = isInternalUrl(url);

    // Pause background particles whenever an active external game/site is showing.
    particlesActive = !url;
    if (
      window.IbossCineCloud &&
      typeof window.IbossCineCloud.wakeGlobalParticleEngine === "function"
    ) {
      window.IbossCineCloud.wakeGlobalParticleEngine();
    }

    // Determine secondary tab if Split-Screen mode is active
    let secondaryTabId = null;
    if (state.splitMode) {
      const other = state.tabs.find(
        (t) =>
          t.id !== (activeTab && activeTab.id) &&
          t.url &&
          !isInternalUrl(t.url) &&
          t.iframe
      );
      if (other) secondaryTabId = other.id;
    }

    iframesStage.classList.toggle(
      "split-active",
      Boolean(state.splitMode && secondaryTabId)
    );

    state.tabs.forEach((t) => {
      if (t.iframe) {
        const isPrimary = Boolean(
          activeTab && t.id === activeTab.id && t.url && !internal
        );
        const isSecondary = Boolean(secondaryTabId && t.id === secondaryTabId);
        const isVisible = isPrimary || isSecondary;
        t.iframe.classList.toggle("active", isPrimary);
        t.iframe.classList.toggle("split-visible", isVisible);
        if (scramjetEngine && scramjetEngine.setTabBackgroundThrottled) {
          scramjetEngine.setTabBackgroundThrottled(t.id, !isVisible);
        }
      }
    });

    if (!url) {
      newTabView.classList.remove("hidden");
      internalView.classList.add("hidden");
      iframesStage.classList.add("hidden");
    } else if (internal) {
      newTabView.classList.add("hidden");
      iframesStage.classList.add("hidden");
      internalView.classList.remove("hidden");
      const requestedTabId = activeTab && activeTab.id;
      if (url === "iboss://admin") {
        if (adminPanel) {
          adminPanel.open(internalView);
        } else {
          internalView.innerHTML =
            '<div class="internal-wrap"><div class="internal-panel" role="status">Loading administrative tools…</div></div>';
          ensureAdminPanel()
            .then((panel) => {
              const currentTab = getActiveTab();
              if (
                currentTab &&
                currentTab.id === requestedTabId &&
                currentTab.url === url &&
                !internalView.classList.contains("hidden")
              ) {
                panel.open(internalView);
              }
            })
            .catch(() => {
              const currentTab = getActiveTab();
              if (
                currentTab &&
                currentTab.id === requestedTabId &&
                currentTab.url === url
              ) {
                internalView.innerHTML =
                  '<div class="internal-wrap"><div class="internal-panel" role="alert">Unable to load administrative tools. Please retry.</div></div>';
              }
            });
        }
      } else if (
        url.toLowerCase().trim() === "iboss://games" &&
        customGamesLoadPromise
      ) {
        internalView.innerHTML =
          '<div class="internal-wrap"><div class="internal-panel" role="status">Loading games…</div></div>';
        customGamesLoadPromise.then(() => {
          const currentTab = getActiveTab();
          if (
            currentTab &&
            currentTab.id === requestedTabId &&
            currentTab.url === url &&
            !internalView.classList.contains("hidden")
          ) {
            updateViewportForActiveTab();
          }
        });
      } else if (
        /^(iboss:\/\/servers|iboss:\/\/finder)$/i.test(url.trim()) &&
        !window.IbossServerFinder
      ) {
        internalView.innerHTML =
          '<div class="internal-wrap"><div class="internal-panel" role="status">Loading server finder…</div></div>';
        Promise.all([ensureServerFinder(), ensureInternalPages()])
          .then(([finder, pages]) => {
            const currentTab = getActiveTab();
            if (
              finder &&
              currentTab &&
              currentTab.id === requestedTabId &&
              currentTab.url === url &&
              !internalView.classList.contains("hidden")
            ) {
              pages.render(url, internalView);
            }
          })
          .catch(() => {
            const currentTab = getActiveTab();
            if (
              currentTab &&
              currentTab.id === requestedTabId &&
              currentTab.url === url
            ) {
              internalView.innerHTML =
                '<div class="internal-wrap"><div class="internal-panel" role="alert">Unable to load server finder. Please retry.</div></div>';
            }
          });
      } else if (internalPages) {
        internalPages.render(url, internalView);
      } else {
        internalView.innerHTML =
          '<div class="internal-wrap"><div class="internal-panel" role="status">Loading internal page…</div></div>';
        ensureInternalPages()
          .then((pages) => {
            const currentTab = getActiveTab();
            if (
              currentTab &&
              currentTab.id === requestedTabId &&
              currentTab.url === url &&
              !internalView.classList.contains("hidden")
            ) {
              pages.render(url, internalView);
            }
          })
          .catch(() => {
            const currentTab = getActiveTab();
            if (
              currentTab &&
              currentTab.id === requestedTabId &&
              currentTab.url === url
            ) {
              internalView.innerHTML =
                '<div class="internal-wrap"><div class="internal-panel" role="alert">Unable to load this internal page. Please retry.</div></div>';
            }
          });
      }
    } else {
      newTabView.classList.add("hidden");
      internalView.classList.add("hidden");
      iframesStage.classList.remove("hidden");
    }

    updateOmniboxForTab(activeTab);
  }

  function renderTabs() {
    const container = document.getElementById("tabsContainer");
    container.innerHTML = "";

    state.tabs.forEach((tab) => {
      const el = document.createElement("div");
      el.className =
        "browser-tab tab-item" +
        (tab.id === state.activeTabId ? " active" : "") +
        (tab.pinned ? " pinned" : "");
      el.setAttribute("role", "tab");
      el.title = (tab.title || "New Tab") + " (Right-click to Pin/Unpin)";

      const badge = document.createElement("span");
      badge.className = "tab-favicon";
      if (tab.muted) {
        badge.textContent = "🔇";
      } else if (tab.sleeping) {
        badge.textContent = "💤";
      } else if (
        tab.url &&
        window.IbossVisualArt &&
        window.IbossVisualArt.getSiteIconHtml
      ) {
        badge.classList.add("tab-favicon-rich");
        badge.innerHTML = window.IbossVisualArt.getSiteIconHtml(
          tab.url,
          tab.title || getDomain(tab.url)
        );
      } else {
        badge.textContent = tab.url
          ? getDomain(tab.url)
              .replace(/^iboss:\/\//, "")
              .charAt(0)
              .toUpperCase()
          : "✦";
      }

      const title = document.createElement("span");
      title.className = "tab-title";
      title.textContent = tab.title || "New Tab";

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "tab-pin-btn";
      pinBtn.title = tab.pinned ? "Unpin Tab" : "Pin Tab";
      pinBtn.textContent = "📌";
      pinBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        togglePinTab(tab.id);
      });

      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        openTabContextMenu(tab.id, ev.clientX, ev.clientY);
      });
      el.addEventListener("auxclick", (ev) => {
        if (ev.button === 1) {
          ev.preventDefault();
          closeTab(tab.id);
        }
      });
      el.addEventListener("click", () => switchTab(tab.id));
      el.appendChild(badge);
      el.appendChild(title);
      el.appendChild(pinBtn);

      if (!tab.pinned) {
        const close = document.createElement("button");
        close.type = "button";
        close.className = "tab-close";
        close.title = "Close Tab";
        close.textContent = "×";
        close.addEventListener("click", (ev) => {
          ev.stopPropagation();
          closeTab(tab.id);
        });
        el.appendChild(close);
      }

      container.appendChild(el);
    });
  }

  // Only an explicitly opened extension popup may use the extension bridge.
  let extensionPopupUrl = "";

  // --- Floating Mini-Window (PiP) ---
  function openMiniPlayer(targetUrl, titleText, isRawBlob) {
    const winEl = document.getElementById("miniPlayerWindow");
    const frameEl = document.getElementById("miniPlayerFrame");
    const titleEl = document.getElementById("miniPlayerTitle");
    if (!winEl || !frameEl) return;
    titleEl.textContent = titleText || "Mini Window";
    winEl.classList.remove("hidden");

    extensionPopupUrl = isRawBlob && /^blob:/i.test(targetUrl) ? targetUrl : "";
    if (isRawBlob) {
      frameEl.src = targetUrl;
      return;
    }
    const effectiveTarget = /^iboss:\/\/(jojo|hftf|jjba)$/i.test(
      String(targetUrl || "").trim()
    )
      ? JOJO_HFTF_UPSTREAM_URL
      : targetUrl;
    if (state.settings.proxyEngine === "scramjet") {
      ensureScramjetEngine()
        .then((engine) =>
          engine.navigateTabFrame("mini-pip", frameEl, effectiveTarget)
        )
        .catch(() => {
          frameEl.src = buildProxiedPath(effectiveTarget);
        });
    } else {
      frameEl.src = buildProxiedPath(effectiveTarget);
    }
  }

  function initDraggableMiniPlayer() {
    const winEl = document.getElementById("miniPlayerWindow");
    const headerEl = document.getElementById("miniPlayerHeader");
    const closeBtn = document.getElementById("closeMiniPlayerBtn");
    if (!winEl || !headerEl || !closeBtn) return;

    closeBtn.addEventListener("click", () => {
      winEl.classList.add("hidden");
      extensionPopupUrl = "";
      document.getElementById("miniPlayerFrame").src = "about:blank";
    });

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    headerEl.addEventListener("mousedown", (ev) => {
      if (ev.target === closeBtn) return;
      dragging = true;
      const rect = winEl.getBoundingClientRect();
      startX = ev.clientX;
      startY = ev.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      winEl.style.right = "auto";
      winEl.style.bottom = "auto";
      winEl.style.left = origLeft + "px";
      winEl.style.top = origTop + "px";
    });

    window.addEventListener("mousemove", (ev) => {
      if (!dragging) return;
      winEl.style.left = Math.max(0, origLeft + (ev.clientX - startX)) + "px";
      winEl.style.top = Math.max(0, origTop + (ev.clientY - startY)) + "px";
    });
    window.addEventListener("mouseup", () => {
      dragging = false;
    });
  }

  // --- Unblocked DevTools Console Drawer ---
  function appendConsoleLine(label, value) {
    const out = document.getElementById("devtoolsOutput");
    if (!out) return;
    if (out.querySelector(".empty-bookmarks")) out.innerHTML = "";
    const row = document.createElement("div");
    row.className = "log-row";
    let formatted = label;
    if (arguments.length > 1) {
      try {
        formatted +=
          " -> " +
          (typeof value === "object" ? JSON.stringify(value) : String(value));
      } catch (_e) {
        formatted += " -> [Object]";
      }
    }
    row.textContent = formatted;
    out.appendChild(row);
    out.scrollTop = out.scrollHeight;
  }

  // --- Quick Links, Bookmarks & Debounced Hover Pre-Warmer ---
  let hoverPrewarmTimer = null;
  let hoverPrewarmEl = null;

  document.addEventListener(
    "pointerover",
    (ev) => {
      if (
        !state.authenticated ||
        state.settings.proxyEngine !== "scramjet" ||
        !scramjetEngine ||
        typeof scramjetEngine.prewarmOrigin !== "function"
      ) {
        return;
      }
      const target =
        ev.target && ev.target.closest
          ? ev.target.closest(
              "[data-prewarm-url], [data-play-url], [data-media-open]"
            )
          : null;
      if (!target || target === hoverPrewarmEl) return;
      const rawUrl =
        target.getAttribute("data-prewarm-url") ||
        target.getAttribute("data-play-url") ||
        target.getAttribute("data-media-open");
      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return;

      if (hoverPrewarmTimer) {
        clearTimeout(hoverPrewarmTimer);
        hoverPrewarmTimer = null;
      }
      hoverPrewarmEl = target;
      hoverPrewarmTimer = setTimeout(() => {
        hoverPrewarmTimer = null;
        scramjetEngine.prewarmOrigin(rawUrl).catch(() => {});
      }, 130);
    },
    { passive: true }
  );

  document.addEventListener(
    "pointerout",
    (ev) => {
      if (!hoverPrewarmEl) return;
      const rel = ev.relatedTarget;
      if (rel && hoverPrewarmEl.contains && hoverPrewarmEl.contains(rel)) {
        return;
      }
      if (hoverPrewarmTimer) {
        clearTimeout(hoverPrewarmTimer);
        hoverPrewarmTimer = null;
      }
      hoverPrewarmEl = null;
    },
    { passive: true }
  );

  function renderQuickLinks() {
    const grid = document.getElementById("quickLinksGrid");
    grid.innerHTML = "";

    QUICK_LINKS.forEach((item) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "site-card";
      card.setAttribute("data-prewarm-url", item.url);
      card.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, item.url, true);
      });

      const icon = document.createElement("div");
      icon.className = "card-icon";
      if (window.IbossVisualArt && window.IbossVisualArt.getSiteIconHtml) {
        icon.classList.add("card-icon-rich");
        icon.innerHTML = window.IbossVisualArt.getSiteIconHtml(
          item.url,
          item.title
        );
      } else {
        icon.textContent = item.badge;
      }

      const meta = document.createElement("div");
      meta.className = "card-meta";
      const t = document.createElement("div");
      t.className = "card-title";
      t.textContent = item.title;
      const d = document.createElement("div");
      d.className = "card-domain";
      d.textContent = getDomain(item.url);
      meta.appendChild(t);
      meta.appendChild(d);

      card.appendChild(icon);
      card.appendChild(meta);
      grid.appendChild(card);
    });
  }

  function renderBookmarksBar() {
    const bar = document.getElementById("bookmarksBar");
    if (!bar) return;
    bar.innerHTML = "";
    const items = state.bookmarks.length
      ? state.bookmarks
      : QUICK_LINKS.slice(0, 6);

    items.forEach((bm) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "bm-chip";
      chip.title = bm.url;
      chip.setAttribute("data-prewarm-url", bm.url);
      chip.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, bm.url, true);
      });

      const dot = document.createElement("span");
      if (window.IbossVisualArt && window.IbossVisualArt.getSiteIconHtml) {
        dot.className = "bm-chip-icon";
        dot.innerHTML = window.IbossVisualArt.getSiteIconHtml(
          bm.url,
          bm.title || getDomain(bm.url)
        );
      } else {
        dot.className = "bm-chip-dot";
      }
      const label = document.createElement("span");
      label.textContent = bm.title || getDomain(bm.url);
      chip.appendChild(dot);
      chip.appendChild(label);
      bar.appendChild(chip);
    });
  }

  function syncNewTabWallpaper() {
    if (!window.IbossVisualArt) return;
    const wp = window.IbossVisualArt.getActiveWallpaper();
    const layer = document.getElementById("newTabWallpaperLayer");
    const labelEl = document.getElementById("wallpaperLabelText");
    if (layer) {
      layer.style.backgroundImage = wp.src ? "url('" + wp.src + "')" : "none";
      layer.classList.toggle("wallpaper-minimal", !wp.src);
    }
    if (labelEl) {
      labelEl.textContent = wp.label;
    }
  }

  function renderBookmarks() {
    renderBookmarksBar();
    const grid = document.getElementById("bookmarksGrid");
    grid.innerHTML = "";

    if (!state.bookmarks.length) {
      const empty = document.createElement("div");
      empty.className = "empty-bookmarks";
      empty.textContent =
        "No saved bookmarks yet. Click the star in the address bar or '+ Add Bookmark' to pin your favorite sites.";
      grid.appendChild(empty);
      return;
    }

    state.bookmarks.forEach((bm, idx) => {
      const card = document.createElement("div");
      card.className = "site-card";
      card.setAttribute("data-prewarm-url", bm.url);
      card.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, bm.url, true);
      });

      const icon = document.createElement("div");
      icon.className = "card-icon";
      if (window.IbossVisualArt && window.IbossVisualArt.getSiteIconHtml) {
        icon.classList.add("card-icon-rich");
        icon.innerHTML = window.IbossVisualArt.getSiteIconHtml(
          bm.url,
          bm.title || getDomain(bm.url)
        );
      } else {
        icon.textContent = (bm.title || getDomain(bm.url) || "B")
          .charAt(0)
          .toUpperCase();
      }

      const meta = document.createElement("div");
      meta.className = "card-meta";
      const t = document.createElement("div");
      t.className = "card-title";
      t.textContent = bm.title || getDomain(bm.url);
      const d = document.createElement("div");
      d.className = "card-domain";
      d.textContent = getDomain(bm.url);
      meta.appendChild(t);
      meta.appendChild(d);

      const del = document.createElement("button");
      del.type = "button";
      del.className = "card-delete";
      del.title = "Remove bookmark";
      del.textContent = "×";
      del.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.bookmarks.splice(idx, 1);
        saveJson(STORAGE_KEYS.BOOKMARKS, state.bookmarks);
        renderBookmarks();
        updateOmniboxForTab(getActiveTab());
        pushToCloud();
      });

      card.appendChild(icon);
      card.appendChild(meta);
      card.appendChild(del);
      grid.appendChild(card);
    });
  }

  function toggleBookmarkForActiveTab() {
    const tab = getActiveTab();
    if (!tab || !tab.url) return;
    const existingIdx = state.bookmarks.findIndex((b) => b.url === tab.url);
    if (existingIdx !== -1) {
      state.bookmarks.splice(existingIdx, 1);
      showToast("Removed bookmark");
    } else {
      state.bookmarks.unshift({
        title: tab.title || getDomain(tab.url),
        url: tab.url,
      });
      showToast("Saved bookmark");
    }
    saveJson(STORAGE_KEYS.BOOKMARKS, state.bookmarks);
    renderBookmarks();
    updateOmniboxForTab(tab);
    pushToCloud();
  }

  // --- Camouflage Front Door + Auth Gate + Passcode-Locked Account ---
  function initCamouflageSuite() {
    let timerSecs = 25 * 60;
    let timerId = null;
    const disp = document.getElementById("camoTimerDisplay");
    function drawTimer() {
      const m = String(Math.floor(timerSecs / 60)).padStart(2, "0");
      const s = String(timerSecs % 60).padStart(2, "0");
      if (disp) disp.textContent = m + ":" + s;
    }
    document
      .getElementById("camoStartTimerBtn")
      .addEventListener("click", (ev) => {
        if (timerId) {
          clearInterval(timerId);
          timerId = null;
          ev.target.textContent = "Start Focus";
        } else {
          ev.target.textContent = "Pause";
          timerId = setInterval(() => {
            if (timerSecs > 0) timerSecs--;
            drawTimer();
          }, 1000);
        }
      });
    document
      .getElementById("camoResetTimerBtn")
      .addEventListener("click", () => {
        timerSecs = 25 * 60;
        drawTimer();
      });
    document
      .getElementById("camoBreakTimerBtn")
      .addEventListener("click", () => {
        timerSecs = 5 * 60;
        drawTimer();
      });

    document.getElementById("camoCalcEvalBtn").addEventListener("click", () => {
      const raw = document.getElementById("camoCalcInput").value;
      const out = document.getElementById("camoCalcResult");
      if (!/^[0-9+\-*/().%\s]+$/.test(raw)) {
        out.textContent = "= Invalid";
        return;
      }
      try {
        // eslint-disable-next-line no-new-func
        const val = Function('"use strict"; return (' + raw + ");")();
        out.textContent = "= " + Number(val.toFixed(6));
      } catch (_e) {
        out.textContent = "= Error";
      }
    });

    // Secret Unlock Trigger 1: Join Study Room Form
    document
      .getElementById("camoRoomForm")
      .addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const code = document.getElementById("camoCodeInput").value.trim();
        if (!code) {
          state.camoRevealed = true;
          refreshGateVisibility();
          return;
        }
        const res = await fetch("/api/auth/passcode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ passcode: code }),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          state.authenticated = true;
          state.camoRevealed = true;
          state.user = data.user;
          if (data.isAdmin) {
            state.isAdmin = true;
            updateAdminCrownPill();
          }
          document.getElementById("camoCodeInput").value = "";
          refreshGateVisibility();
          if (data.isAdmin && state.lockdownEnabled) {
            const tab = getActiveTab() || createTab("", true);
            navigateTab(tab, "iboss://admin", true);
          }
          showToast(
            data.isAdmin ? "Admin session unlocked" : "Browser unlocked"
          );
        } else {
          state.camoRevealed = true;
          refreshGateVisibility();
          if (data && data.lockdown) {
            switchGateTab("admin");
          }
          setGateAlert(data.error || "Enter valid passcode or 12h key.");
        }
      });

    // Secret Unlock Trigger 2: Triple-click footer version
    let footerClicks = 0;
    document
      .getElementById("camoVersionTrigger")
      .addEventListener("click", () => {
        footerClicks++;
        if (footerClicks >= 3) {
          footerClicks = 0;
          state.camoRevealed = true;
          refreshGateVisibility();
        }
      });
  }

  function setGateAlert(msg) {
    const alertBox = document.getElementById("gateAlert");
    if (!msg) {
      alertBox.classList.add("hidden");
      alertBox.textContent = "";
      return;
    }
    alertBox.textContent = msg;
    alertBox.classList.remove("hidden");
  }

  function switchGateTab(which) {
    const passTab = document.getElementById("gateTabPasscode");
    const accTab = document.getElementById("gateTabAccount");
    const admTab = document.getElementById("gateTabAdmin");
    const passForm = document.getElementById("passcodeForm");
    const accForm = document.getElementById("accountForm");
    const admForm = document.getElementById("adminGateForm");
    setGateAlert("");

    if (passTab) passTab.classList.toggle("active", which === "passcode");
    if (accTab) accTab.classList.toggle("active", which === "account");
    if (admTab) admTab.classList.toggle("active", which === "admin");

    if (passForm) passForm.classList.toggle("hidden", which !== "passcode");
    if (accForm) accForm.classList.toggle("hidden", which !== "account");
    if (admForm) admForm.classList.toggle("hidden", which !== "admin");
  }

  function updateAccountBadge() {
    const dot = document.getElementById("syncDot");
    const label = document.getElementById("accountBadgeLabel");
    if (state.user && state.user.mode === "supabase") {
      dot.classList.add("synced");
      const roleTag =
        state.user.role && state.user.role !== "USER"
          ? " [" + state.user.role + "]"
          : "";
      label.textContent =
        (state.user.email ? state.user.email.split("@")[0] : "Synced") +
        roleTag;
    } else {
      dot.classList.remove("synced");
      label.textContent = "Sign In / Sync";
    }
  }

  function refreshGateVisibility() {
    const camoGate = document.getElementById("camoGate");
    const gate = document.getElementById("authGate");
    const passTab = document.getElementById("gateTabPasscode");
    const gateCodeRow = document.getElementById("accountGateCodeRow");
    const gateCodeInput = document.getElementById("accountGateCode");
    const llBtn = document.getElementById("lootlabsClaimBtn");
    const disableLockRow = document.getElementById("adminDisableLockdownRow");

    if (disableLockRow) {
      disableLockRow.classList.toggle("hidden", !state.lockdownEnabled);
    }

    if (llBtn) {
      llBtn.classList.toggle(
        "hidden",
        !(state.lootlabs && state.lootlabs.enabled)
      );
    }

    if (!state.passcodeEnabled) {
      passTab.classList.add("hidden");
      if (state.lockdownEnabled && !state.authenticated) {
        switchGateTab("admin");
      } else {
        switchGateTab("account");
      }
    } else {
      passTab.classList.remove("hidden");
      if (state.lockdownEnabled && !state.authenticated) {
        switchGateTab("admin");
      }
    }

    if (state.lockdownEnabled && !state.authenticated) {
      setGateAlert(
        "🛠️ " +
          (state.lockdownMessage || "Maintenance mode is currently active.") +
          " Admins can sign in below to turn off Maintenance Mode."
      );
    }

    // Require site passcode on Cloud Account form whenever not yet unlocked (except during lockdown so Admin accounts can sign in directly)
    const needPasscodeOnAccount =
      state.passcodeEnabled && !state.authenticated && !state.lockdownEnabled;
    if (gateCodeRow && gateCodeInput) {
      gateCodeRow.classList.toggle("hidden", !needPasscodeOnAccount);
      gateCodeInput.required = needPasscodeOnAccount;
    }

    if (
      !state.authenticated &&
      state.camouflageServerEnabled &&
      !state.camoRevealed
    ) {
      camoGate.classList.remove("hidden");
      gate.classList.add("hidden");
    } else if (!state.authenticated || state.gateForceOpen) {
      camoGate.classList.add("hidden");
      gate.classList.remove("hidden");
    } else {
      camoGate.classList.add("hidden");
      gate.classList.add("hidden");
    }
    updateAccountBadge();
  }

  function maybeShowMotdModal() {
    if (
      !state.authenticated ||
      !state.motd ||
      !state.motd.enabled ||
      !state.motd.body
    ) {
      return;
    }
    const seenId = localStorage.getItem("ibossbad_ack_motd_v1");
    if (seenId === String(state.motd.id)) return;
    const modal = document.getElementById("motdModal");
    if (!modal) return;
    document.getElementById("motdModalTitle").textContent =
      state.motd.title || "Announcement";
    document.getElementById("motdModalBody").textContent = state.motd.body;
    modal.dataset.kind = "motd";
    modal.classList.remove("hidden");
  }

  function handlePostUnlockRedirect() {
    maybeShowMotdModal();
    const params = new URLSearchParams(window.location.search);
    const pendingUrl = params.get("url");
    if (params.get("key_claimed") === "1") {
      window.history.replaceState({}, "", "/");
      showToast("12-Hour Access Key activated!");
    }
    if (pendingUrl) {
      window.history.replaceState({}, "", "/");
      const tab = getActiveTab() || createTab("", true);
      navigateTab(tab, pendingUrl, true);
    }
  }

  async function handlePasscodeSubmit(ev) {
    ev.preventDefault();
    setGateAlert("");
    const code = document.getElementById("passcodeInput").value;
    const btn = document.getElementById("passcodeSubmitBtn");
    btn.disabled = true;
    try {
      const res = await fetch("/api/auth/passcode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: code }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data && data.lockdown) {
          state.lockdownEnabled = true;
          switchGateTab("admin");
        }
        setGateAlert(data.error || "Incorrect passcode or key.");
        return;
      }
      state.authenticated = true;
      state.gateForceOpen = false;
      state.user = data.user;
      if (data.isAdmin) {
        state.isAdmin = true;
        updateAdminCrownPill();
      }
      document.getElementById("passcodeInput").value = "";
      refreshGateVisibility();
      if (scramjetEngine) scramjetEngine.reconnect().catch(() => {});
      if (wispEngine) wispEngine.reconnect().catch(() => {});
      if (data.isAdmin && state.lockdownEnabled) {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://admin", true);
      } else {
        handlePostUnlockRedirect();
      }
      showToast(data.isAdmin ? "Admin session unlocked" : "Browser unlocked");
    } catch (_err) {
      setGateAlert("Network error verifying passcode.");
    } finally {
      btn.disabled = false;
    }
  }

  async function handleAccountSubmit(ev) {
    ev.preventDefault();
    setGateAlert("");
    if (!state.supabase || !state.supabase.enabled) {
      setGateAlert(
        "Cloud accounts are not configured on this instance. Use the site passcode instead."
      );
      return;
    }
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    const gateCode = document.getElementById("accountGateCode").value;

    if (!email || !password || password.length < 6) {
      setGateAlert("Enter a valid email and password (at least 6 characters).");
      return;
    }
    if (
      state.passcodeEnabled &&
      !state.authenticated &&
      !state.lockdownEnabled &&
      !gateCode
    ) {
      setGateAlert("Site Passcode or 12h Key is required.");
      return;
    }

    const btn = document.getElementById("accountSubmitBtn");
    btn.disabled = true;

    const isSignup = state.authMode === "signup";
    const endpoint = isSignup ? "/api/auth/signup" : "/api/auth/login";

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, passcode: gateCode }),
      });
      const payload = await res.json();

      // If passcode was wrong (401/429), block immediately before any fallback!
      if (res.status === 401 || res.status === 429) {
        setGateAlert(payload.error || "Invalid site passcode.");
        return;
      }

      let sessionObj = payload.ok ? payload.session : null;

      if (payload.fallbackDirect && state.supabase.url) {
        const supaUrl = isSignup
          ? state.supabase.url + "/auth/v1/signup"
          : state.supabase.url + "/auth/v1/token?grant_type=password";

        const directRes = await fetch(supaUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: state.supabase.anonKey,
            Authorization: "Bearer " + state.supabase.anonKey,
          },
          body: JSON.stringify({ email, password }),
        });
        const directData = await directRes.json();
        const directUser =
          directData &&
          (directData.user || (directData.id ? directData : null));

        if (!directRes.ok || !directUser || !directData.access_token) {
          setGateAlert(
            (directData &&
              (directData.error_description ||
                directData.msg ||
                directData.message)) ||
              "Authentication failed (check email confirmation or credentials)."
          );
          return;
        }

        const tokenRes = await fetch("/api/auth/token-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            access_token: directData.access_token,
            passcode: gateCode,
          }),
        });
        const tokenPayload = await tokenRes.json();
        if (!tokenRes.ok || !tokenPayload.ok) {
          setGateAlert(tokenPayload.error || "Unable to establish session.");
          return;
        }

        sessionObj = {
          access_token: directData.access_token,
          refresh_token: directData.refresh_token || null,
          user: tokenPayload.user || {
            id: directUser.id,
            email: directUser.email,
            mode: "supabase",
          },
        };
      } else if (!res.ok || !payload.ok) {
        setGateAlert(payload.error || "Authentication failed.");
        return;
      }

      if (sessionObj && sessionObj.access_token) {
        setStoredSupabaseTokens(sessionObj);
      }

      state.authenticated = true;
      state.gateForceOpen = false;
      state.user = sessionObj.user;
      if (
        payload.isAdmin ||
        (sessionObj.user && sessionObj.user.role === "ADMIN")
      ) {
        state.isAdmin = true;
        updateAdminCrownPill();
      }
      document.getElementById("authPassword").value = "";
      document.getElementById("accountGateCode").value = "";
      refreshGateVisibility();
      if (scramjetEngine) scramjetEngine.reconnect().catch(() => {});
      if (wispEngine) wispEngine.reconnect().catch(() => {});
      await syncFromCloud(false);
      await pushToCloud();
      handlePostUnlockRedirect();
      showToast(isSignup ? "Account created & synced!" : "Signed in & synced!");
    } catch (_err) {
      setGateAlert("Unable to reach authentication service.");
    } finally {
      btn.disabled = false;
    }
  }

  async function handleAdminGateSubmit(ev) {
    ev.preventDefault();
    setGateAlert("");
    const pwdInput = document.getElementById("adminGatePassword");
    const disableLockChk = document.getElementById("adminDisableLockdownChk");
    const btn = document.getElementById("adminGateSubmitBtn");
    const pwd = pwdInput ? pwdInput.value : "";
    const shouldDisableLockdown = Boolean(
      state.lockdownEnabled && (!disableLockChk || disableLockChk.checked)
    );

    if (!pwd) {
      setGateAlert("Enter the Administrator Password.");
      return;
    }

    if (btn) btn.disabled = true;
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: pwd,
          disableLockdown: shouldDisableLockdown,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setGateAlert(data.error || "Incorrect Admin password.");
        return;
      }

      state.authenticated = true;
      state.isAdmin = true;
      state.gateForceOpen = false;
      state.camoRevealed = true;
      if (shouldDisableLockdown) {
        state.lockdownEnabled = false;
      }
      state.user = data.user || {
        id: "admin",
        email: null,
        mode: "admin",
        role: "ADMIN",
      };
      if (pwdInput) pwdInput.value = "";
      updateAdminCrownPill();
      refreshGateVisibility();
      if (scramjetEngine) scramjetEngine.reconnect().catch(() => {});
      if (wispEngine) wispEngine.reconnect().catch(() => {});

      const tab = getActiveTab() || createTab("", true);
      navigateTab(tab, "iboss://admin", true);
      showToast(
        shouldDisableLockdown
          ? "👑 Maintenance Mode turned OFF & Admin Console unlocked!"
          : "👑 Signed in as Administrator!"
      );
    } catch (_err) {
      setGateAlert("Network error signing in as Admin.");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function logoutSession() {
    await fetch("/api/auth/logout", { method: "POST" });
    setStoredSupabaseTokens(null);
    state.user = null;
    state.authenticated = !state.authRequired;
    tearDownAllTabs();
    document.getElementById("settingsModal").classList.add("hidden");
    refreshGateVisibility();
    showToast("Locked & signed out");
  }

  // --- Live Presence Heartbeat, 12h Key Timer & Instance Chat ---
  function updateKeyCountdownPill() {
    const pill = document.getElementById("keyTimerPill");
    if (!pill) return;
    const exp = state.user && state.user.keyExpiresAt;
    if (!exp || (state.user && state.user.role === "VIP")) {
      pill.classList.add("hidden");
      return;
    }
    const diff = exp - Date.now();
    if (diff <= 0) {
      pill.classList.add("hidden");
      logoutSession();
      setGateAlert("Your temporary access key has expired.");
      return;
    }
    const h = Math.floor(diff / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    const s = Math.floor((diff % 60000) / 1000);
    pill.textContent =
      "Key: " +
      h +
      "h " +
      String(m).padStart(2, "0") +
      "m " +
      String(s).padStart(2, "0") +
      "s";
    pill.classList.remove("hidden");
  }

  // Admin "popup" command. Rendered as a non-blocking modal instead of
  // window.alert(): alert() freezes the whole shell (including the 4.5 s
  // heartbeat that delivers further commands) until the student clicks OK,
  // so a burst of messages could lock the UI for minutes.
  function showAdminMessageModal(message) {
    const modal = document.getElementById("motdModal");
    const body = document.getElementById("motdModalBody");
    const title = document.getElementById("motdModalTitle");
    if (!modal || !body || !title) {
      showToast("Message from Admin: " + String(message).slice(0, 200));
      return;
    }
    title.textContent = "Message from Admin";
    body.textContent = String(message);
    // Distinguish from the MOTD so closing this dialog does not mark the
    // MOTD as acknowledged.
    modal.dataset.kind = "admin";
    modal.classList.remove("hidden");
  }

  async function sendPresenceHeartbeat() {
    if (!state.authenticated) return;
    const tab = getActiveTab();
    try {
      const res = await fetch("/api/presence/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: (tab && tab.url) || "iboss://newtab",
          title: (tab && tab.title) || "New Tab",
          engine: state.settings.proxyEngine,
        }),
      });
      if (res.status === 401 || res.status === 403) {
        logoutSession();
        return;
      }
      const data = await res.json();
      if (data.revoked) {
        logoutSession();
        return;
      }
      if (data.isAdmin !== undefined) {
        state.isAdmin = Boolean(data.isAdmin);
        updateAdminCrownPill(data.onlineCount);
      }

      // Broadcast Banner
      const banner = document.getElementById("broadcastBanner");
      const bText = document.getElementById("broadcastText");
      if (
        data.broadcast &&
        data.broadcast.text &&
        data.broadcast.createdAt !== state.dismissedBroadcastTs
      ) {
        banner.className =
          "broadcast-banner " + (data.broadcast.level || "info");
        bText.textContent = "📢 " + data.broadcast.text;
        banner.dataset.ts = String(data.broadcast.createdAt || 0);
      } else {
        banner.classList.add("hidden");
      }

      // Freeze Screen
      const freezeEl = document.getElementById("freezeOverlay");
      if (data.frozen) {
        document.getElementById("freezeMessageText").textContent =
          data.freezeMessage || "Paused by Administrator.";
        freezeEl.classList.remove("hidden");
      } else {
        freezeEl.classList.add("hidden");
      }

      // Remote Admin Commands
      if (Array.isArray(data.commands)) {
        data.commands.forEach((cmd) => {
          if (cmd.type === "cloak") {
            setDecoyOverlay(true);
          } else if (cmd.type === "redirect" && cmd.data && cmd.data.url) {
            const cur = getActiveTab() || createTab("", true);
            navigateTab(cur, cmd.data.url, true);
          } else if (cmd.type === "popup" && cmd.data && cmd.data.message) {
            showAdminMessageModal(cmd.data.message);
          }
        });
      }
    } catch (_e) {}
  }

  function escapeChatHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function refreshChatMessages() {
    const drawer = document.getElementById("chatDrawer");
    if (!drawer || drawer.classList.contains("hidden")) return;
    try {
      const r = await fetch("/api/chat");
      const d = await r.json();
      const list = document.getElementById("chatMessagesList");
      const pollBox = document.getElementById("chatPollBox");

      if (pollBox) {
        if (d.poll && d.poll.options) {
          const safeQ = escapeChatHtml(d.poll.question || "");
          pollBox.innerHTML =
            "<div><strong>📊 " +
            safeQ +
            '</strong> <span class="relay-mini-badge">' +
            escapeChatHtml(d.poll.totalVotes) +
            " votes</span></div>" +
            d.poll.options
              .map(
                (o) =>
                  '<button type="button" class="poll-opt-btn" data-vote-opt="' +
                  escapeChatHtml(o.id) +
                  '"><span>' +
                  escapeChatHtml(o.label) +
                  "</span><strong>" +
                  escapeChatHtml(o.votes) +
                  "</strong></button>"
              )
              .join("");
          pollBox.classList.remove("hidden");
          pollBox.querySelectorAll("[data-vote-opt]").forEach((b) => {
            b.addEventListener("click", async () => {
              await fetch("/api/chat/vote", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  optionId: b.getAttribute("data-vote-opt"),
                }),
              });
              refreshChatMessages();
            });
          });
        } else {
          pollBox.classList.add("hidden");
          pollBox.innerHTML = "";
        }
      }

      if (!d.enabled) {
        list.innerHTML =
          '<div class="empty-bookmarks">Chat is currently disabled by Admin.</div>';
        return;
      }
      if (!d.messages || !d.messages.length) {
        list.innerHTML =
          '<div class="empty-bookmarks">No messages yet — say hi!</div>';
        return;
      }
      list.innerHTML = d.messages
        .map((m) => {
          const badge =
            m.role && m.role !== "USER"
              ? '<span class="chat-badge-' +
                escapeChatHtml(m.role) +
                '">' +
                escapeChatHtml(m.role) +
                "</span> "
              : "";
          const safeAuthor = escapeChatHtml(m.author || "user");
          const safeText = escapeChatHtml(m.text || "");
          return (
            '<div class="log-row" style="flex-wrap:wrap">' +
            badge +
            "<strong>" +
            safeAuthor +
            ":</strong> <span>" +
            safeText +
            "</span></div>"
          );
        })
        .join("");
      list.scrollTop = list.scrollHeight;
    } catch (_e) {}
  }

  async function reloadCustomGames() {
    try {
      const r = await fetch("/api/games");
      const d = await r.json();
      if (d && Array.isArray(d.customGames)) {
        state.customGames = d.customGames;
      }
      if (d && d.availability && typeof d.availability === "object") {
        state.gameAvailability = d.availability;
      }
      if (d && Array.isArray(d.mirrors)) {
        state.gameMirrors = d.mirrors;
      }
    } catch (_e) {}
  }

  async function checkGamesAvailability(urls) {
    try {
      const response = await fetch("/api/games/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls }),
      });
      const data = await response.json();
      if (response.ok && data && data.availability) {
        state.gameAvailability = Object.assign(
          {},
          state.gameAvailability,
          data.availability
        );
      }
      if (response.ok && data && Array.isArray(data.mirrors)) {
        state.gameMirrors = data.mirrors;
      }
      return {
        ok: response.ok && !(data && data.ok === false),
        error: (data && data.error) || "Availability check failed.",
      };
    } catch (_err) {
      return { ok: false, error: "Unable to reach the availability service." };
    }
  }

  // --- Settings Modal ---
  function syncToolbarSettings() {
    const engineSelect = document.getElementById("engineSelect");
    if (engineSelect) {
      engineSelect.value = state.settings.searchEngine || "ddg";
    }
    updateTransportPill();
  }

  function openSettingsModal() {
    const modal = document.getElementById("settingsModal");
    const grid = document.getElementById("cloakPresetsGrid");
    grid.innerHTML = "";

    Object.keys(CLOAK_PRESETS).forEach((key) => {
      const preset = CLOAK_PRESETS[key];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "cloak-option" + (state.settings.cloak === key ? " active" : "");
      if (preset.icon) {
        const img = document.createElement("img");
        img.src = preset.icon;
        img.alt = "";
        btn.appendChild(img);
      }
      const span = document.createElement("span");
      span.textContent = preset.label;
      btn.appendChild(span);

      btn.addEventListener("click", () => {
        state.settings.cloak = key;
        openSettingsModal();
      });
      grid.appendChild(btn);
    });

    document.getElementById("proxyEngineSelect").value =
      state.settings.proxyEngine || "scramjet";
    document.getElementById("bareTransportSelect").value =
      state.settings.bareTransport || "libcurl";
    document.getElementById("wispPresetSelect").value =
      state.settings.wispPreset || "auto";
    document
      .getElementById("customWispBox")
      .classList.toggle("hidden", state.settings.wispPreset !== "custom");
    document.getElementById("customWispInput").value =
      state.settings.customWispUrl || "";
    document.getElementById("shieldModeSelect").value =
      state.settings.shieldEnabled === false ? "off" : "on";

    document.getElementById("themePresetSelect").value =
      state.settings.themePreset || "strawberry";
    document
      .getElementById("customThemePickers")
      .classList.toggle("hidden", state.settings.themePreset !== "custom");
    const cc = state.settings.customColors || DEFAULT_SETTINGS.customColors;
    document.getElementById("colBgPrimary").value = cc.bgBase || "#100708";
    document.getElementById("colBgSurface").value = cc.bgSurface || "#211112";
    document.getElementById("colAccent").value = cc.accent || "#ff1638";
    document.getElementById("colText").value = cc.textPrimary || "#f7edef";
    document.getElementById("particlesSelect").value =
      state.settings.particlesEnabled === false ? "off" : "on";

    const customFields = document.getElementById("customCloakFields");
    customFields.classList.toggle("hidden", state.settings.cloak !== "custom");
    document.getElementById("customCloakTitle").value =
      state.settings.customTitle || "";
    document.getElementById("customCloakIcon").value =
      state.settings.customIcon || "";

    document.getElementById("autoCloakBlurSelect").value = state.settings
      .autoCloakBlur
      ? "on"
      : "off";
    document.getElementById("antiCloseSelect").value = state.settings.antiClose
      ? "on"
      : "off";
    document.getElementById("ramSaverSelect").value =
      state.settings.ramSaver === false ? "off" : "on";

    document.getElementById("currentPanicKeyLabel").textContent =
      state.settings.panicKey || "`";
    document.getElementById("panicUrlInput").value =
      state.settings.panicUrl || "https://classroom.google.com";
    const decoySel = document.getElementById("decoyTemplateSelect");
    if (decoySel) {
      decoySel.value = state.settings.decoyTemplate || "gdocs";
    }
    document.getElementById("hkGamesInput").value =
      state.settings.hkGames || "Alt+G";
    document.getElementById("hkSplitInput").value =
      state.settings.hkSplit || "Alt+S";

    const sessionBox = document.getElementById("sessionInfoBox");
    sessionBox.innerHTML = "";
    const infoText = document.createElement("div");
    if (state.user && state.user.mode === "supabase") {
      infoText.textContent =
        "Signed in as " +
        (state.user.email || "Cloud User") +
        " (Cloud Sync active)";
    } else if (
      state.user &&
      (state.user.mode === "key" || state.user.mode === "temp_key")
    ) {
      infoText.textContent = "Unlocked with Temporary Access Key";
    } else if (state.user && state.user.mode === "passcode") {
      infoText.textContent = "Unlocked with Passcode";
    } else {
      infoText.textContent = "Local session";
    }
    sessionBox.appendChild(infoText);

    const actionWrap = document.createElement("div");
    actionWrap.style.display = "flex";
    actionWrap.style.gap = "8px";

    if (!state.user || state.user.mode !== "supabase") {
      const signInBtn = document.createElement("button");
      signInBtn.type = "button";
      signInBtn.className = "btn btn-secondary";
      signInBtn.textContent = "Cloud Sign In";
      signInBtn.addEventListener("click", () => {
        modal.classList.add("hidden");
        state.gateForceOpen = true;
        switchGateTab("account");
        refreshGateVisibility();
      });
      actionWrap.appendChild(signInBtn);
    }

    if (state.user || state.authRequired) {
      const outBtn = document.createElement("button");
      outBtn.type = "button";
      outBtn.className = "btn btn-danger";
      outBtn.textContent = state.authRequired ? "Lock / Sign Out" : "Sign Out";
      outBtn.addEventListener("click", logoutSession);
      actionWrap.appendChild(outBtn);
    }

    sessionBox.appendChild(actionWrap);
    modal.classList.remove("hidden");
  }

  function saveSettingsFromModal() {
    const prevEngine = state.settings.proxyEngine;
    state.settings.proxyEngine =
      document.getElementById("proxyEngineSelect").value || "scramjet";
    state.settings.bareTransport =
      document.getElementById("bareTransportSelect").value || "libcurl";
    state.settings.wispPreset =
      document.getElementById("wispPresetSelect").value || "auto";
    state.settings.customWispUrl = document
      .getElementById("customWispInput")
      .value.trim();
    state.settings.shieldEnabled =
      document.getElementById("shieldModeSelect").value !== "off";

    state.settings.themePreset =
      document.getElementById("themePresetSelect").value || "strawberry";
    state.settings.customColors = {
      bgBase: document.getElementById("colBgPrimary").value,
      bgSurface: document.getElementById("colBgSurface").value,
      accent: document.getElementById("colAccent").value,
      textPrimary: document.getElementById("colText").value,
    };
    state.settings.particlesEnabled =
      document.getElementById("particlesSelect").value !== "off";

    state.settings.customTitle = document
      .getElementById("customCloakTitle")
      .value.trim();
    state.settings.customIcon = document
      .getElementById("customCloakIcon")
      .value.trim();
    state.settings.autoCloakBlur =
      document.getElementById("autoCloakBlurSelect").value === "on";
    state.settings.antiClose =
      document.getElementById("antiCloseSelect").value === "on";
    state.settings.ramSaver =
      document.getElementById("ramSaverSelect").value !== "off";

    state.settings.panicUrl =
      document.getElementById("panicUrlInput").value.trim() ||
      "https://classroom.google.com";
    const decoySel = document.getElementById("decoyTemplateSelect");
    if (decoySel) {
      state.settings.decoyTemplate = decoySel.value || "gdocs";
    }
    state.settings.hkGames =
      document.getElementById("hkGamesInput").value.trim() || "Alt+G";
    state.settings.hkSplit =
      document.getElementById("hkSplitInput").value.trim() || "Alt+S";

    saveJson(STORAGE_KEYS.SETTINGS, state.settings);
    applyTheme();
    applyCloak();
    applyWispConfiguration();
    if (
      window.IbossCineCloud &&
      typeof window.IbossCineCloud.wakeGlobalParticleEngine === "function"
    ) {
      window.IbossCineCloud.wakeGlobalParticleEngine();
    }
    syncToolbarSettings();
    if (prevEngine !== state.settings.proxyEngine) {
      const curTab = getActiveTab();
      if (curTab && curTab.url && !isInternalUrl(curTab.url)) {
        navigateTab(curTab, curTab.url, false);
      }
    }
    pushToCloud();
    document.getElementById("settingsModal").classList.add("hidden");
    showToast("Settings & theme applied");
  }

  function matchesShortcut(ev, comboStr) {
    if (!comboStr) return false;
    const parts = comboStr
      .toLowerCase()
      .split("+")
      .map((s) => s.trim());
    const needAlt = parts.includes("alt");
    const needCtrl = parts.includes("ctrl") || parts.includes("control");
    const needShift = parts.includes("shift");
    const keyPart = parts[parts.length - 1];
    return (
      Boolean(ev.altKey) === needAlt &&
      Boolean(ev.ctrlKey) === needCtrl &&
      Boolean(ev.shiftKey) === needShift &&
      String(ev.key || "").toLowerCase() === keyPart
    );
  }

  function updateAdminCrownPill(onlineCount) {
    const pill = document.getElementById("adminLivePill");
    if (!pill) return;
    if (!state.isAdmin) {
      pill.classList.add("hidden");
      return;
    }
    pill.classList.remove("hidden");
    const countLabel =
      typeof onlineCount === "number" ? " · " + onlineCount + " online" : "";
    pill.innerHTML = "<span>👑 Admin" + countLabel + "</span>";
  }

  function openTabContextMenu(tabId, clientX, clientY) {
    ctxMenuTabId = tabId;
    const menu = document.getElementById("tabContextMenu");
    if (!menu) return;
    menu.classList.remove("hidden");
    const maxLeft = Math.max(8, window.innerWidth - 230);
    const maxTop = Math.max(8, window.innerHeight - 280);
    menu.style.left = Math.min(clientX, maxLeft) + "px";
    menu.style.top = Math.min(clientY, maxTop) + "px";
  }

  function handleTabContextAction(action) {
    const menu = document.getElementById("tabContextMenu");
    if (menu) menu.classList.add("hidden");
    const tab = state.tabs.find((t) => t.id === ctxMenuTabId);
    if (!tab) return;

    if (action === "pin") {
      togglePinTab(tab.id);
    } else if (action === "duplicate") {
      createTab(tab.url || "", true, false);
      showToast("Duplicated tab");
    } else if (action === "mute") {
      setTabAudioMuted(tab, !tab.muted);
      renderTabs();
      showToast(tab.muted ? "Tab muted" : "Tab unmuted");
    } else if (action === "sleep") {
      if (tab.iframe) {
        tab.sleeping = true;
        if (scramjetEngine) scramjetEngine.destroyTabFrame(tab.id);
        tab.iframe.remove();
        tab.iframe = null;
        if (state.activeTabId === tab.id) {
          const fallback = state.tabs.find((t) => t.id !== tab.id);
          if (fallback) switchTab(fallback.id);
        }
        renderTabs();
        showToast("Tab put to sleep (RAM freed)");
      } else {
        showToast("Tab has no active frame to sleep.");
      }
    } else if (action === "pip") {
      if (tab.url && !isInternalUrl(tab.url)) {
        openMiniPlayer(tab.url, tab.title);
      } else {
        showToast("Open an external site or game to pop into PiP.");
      }
    } else if (action === "blank") {
      openInAboutBlank(window.location.href);
    } else if (action === "close-others") {
      const toClose = state.tabs
        .filter((t) => t.id !== tab.id && !t.pinned)
        .map((t) => t.id);
      toClose.forEach((id) => closeTab(id));
      switchTab(tab.id);
    } else if (action === "close") {
      closeTab(tab.id);
    }
  }

  const INTERNAL_OMNI_DIRECTORY = [
    { url: "iboss://study", title: "Study Hub", tag: "Page" },
    { url: "iboss://games", title: "200+ Games & Apps Hub", tag: "Page" },
    { url: "iboss://media", title: "Ad-Free YouTube & Radio", tag: "Page" },
    {
      url: "iboss://emulator",
      title: "Retro EmulatorJS ROM Player",
      tag: "Page",
    },
    {
      url: "iboss://jojo",
      title:
        "JoJo's Bizarre Adventure: Heritage for the Future (CPS-3 Stealth Arcade)",
      tag: "Arcade",
    },
    {
      url: "iboss://cinecloud",
      title: "Cine-Cloud OS (106 AAA PC Cloud Games)",
      tag: "Cloud",
    },
    {
      url: "iboss://launchpad",
      title: "Focus & Study Launchpad (Pomodoro, Tasks & Soundscapes)",
      tag: "Focus",
    },
    {
      url: "iboss://servers",
      title: "Unblocked Server Finder (Binary WISP Scanner)",
      tag: "Page",
    },
    {
      url: "iboss://store",
      title: "1-Click Mod & DevTools Store",
      tag: "Page",
    },
    {
      url: "iboss://diagnostics",
      title: "WISP Relay Latency Benchmark",
      tag: "Page",
    },
    {
      url: "iboss://history",
      title: "Workspaces & Local History",
      tag: "Page",
    },
    {
      url: "iboss://tools",
      title: "Scratchpad, JWT Codec & Math",
      tag: "Page",
    },
    {
      url: "iboss://downloads",
      title: "Safe-Filename Proxy Downloader",
      tag: "Page",
    },
    {
      url: "iboss://extensions",
      title: ".zip Extensions & Custom Scripts",
      tag: "Page",
    },
    {
      url: "iboss://storage",
      title: "Game-Save Backup & Cloud Sync",
      tag: "Page",
    },
    {
      url: "iboss://editor",
      title: "Live HTML/CSS/JS Playground",
      tag: "Page",
    },
    { url: "iboss://admin", title: "Admin Command Center", tag: "Admin" },
    { url: "iboss://urls", title: "All Internal iboss:// URLs", tag: "Page" },
  ];

  function renderOmniboxAutocomplete(rawQuery) {
    const box = document.getElementById("omniboxSuggestions");
    if (!box) return;
    const q = String(rawQuery || "")
      .trim()
      .toLowerCase();
    if (!q || q.length < 2) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    const matches = [];
    const mathVal = evaluateSafeMath(rawQuery);
    if (mathVal !== null) {
      matches.push({
        title: "= " + String(mathVal),
        sub: "Instant Calculator · Click to copy answer",
        copyText: String(mathVal),
        tag: "Math",
      });
    }

    if (q.charAt(0) === "!") {
      Object.keys(BANG_ROUTES).forEach((bk) => {
        if (bk.indexOf(q.split(" ")[0]) === 0 && matches.length < 8) {
          matches.push({
            title: bk + " search shortcut",
            sub: "Type '" + bk + " <query>' and press Enter",
            url: BANG_ROUTES[bk](
              q.indexOf(" ") === -1
                ? ""
                : rawQuery.slice(rawQuery.indexOf(" ") + 1)
            ),
            tag: "Bang",
          });
        }
      });
    }

    INTERNAL_OMNI_DIRECTORY.forEach((p) => {
      if (
        p.url.toLowerCase().includes(q) ||
        p.title.toLowerCase().includes(q)
      ) {
        matches.push({ title: p.title, sub: p.url, url: p.url, tag: p.tag });
      }
    });

    state.bookmarks.forEach((b) => {
      if (
        matches.length < 8 &&
        ((b.title && b.title.toLowerCase().includes(q)) ||
          (b.url && b.url.toLowerCase().includes(q)))
      ) {
        matches.push({
          title: b.title || b.url,
          sub: b.url,
          url: b.url,
          tag: "Bookmark",
        });
      }
    });

    if (window.IbossGamesCatalog && matches.length < 8) {
      window.IbossGamesCatalog.search(q, "all", state.customGames)
        .slice(0, 5)
        .forEach((g) => {
          if (matches.length < 8) {
            matches.push({
              title: g.title,
              sub: g.category,
              url: g.url,
              tag: "Game",
            });
          }
        });
    }

    if (window.IbossDiagnosticsTools && matches.length < 8) {
      window.IbossDiagnosticsTools.getLocalHistory()
        .filter(
          (h) =>
            h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q)
        )
        .slice(0, 3)
        .forEach((h) => {
          if (matches.length < 8 && !matches.some((m) => m.url === h.url)) {
            matches.push({
              title: h.title,
              sub: h.url,
              url: h.url,
              tag: "History",
            });
          }
        });
    }

    if (!matches.length) {
      box.classList.add("hidden");
      return;
    }

    box.innerHTML = matches
      .map(
        (m, idx) =>
          '<button type="button" class="omni-item" data-omni-idx="' +
          idx +
          '"><div><div><strong>' +
          escapeChatHtml(m.title) +
          '</strong></div><div class="omni-item-sub">' +
          escapeChatHtml(m.sub || "") +
          '</div></div><span class="omni-tag">' +
          escapeChatHtml(m.tag) +
          "</span></button>"
      )
      .join("");
    box.classList.remove("hidden");

    box.querySelectorAll("[data-omni-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        const picked = matches[Number(btn.getAttribute("data-omni-idx"))];
        box.classList.add("hidden");
        if (picked) {
          if (picked.copyText !== undefined) {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard
                .writeText(picked.copyText)
                .catch(function () {});
            }
            showToast("Copied " + picked.copyText + " to clipboard!");
            return;
          }
          const tab = getActiveTab() || createTab("", true);
          navigateTab(tab, picked.url, true);
        }
      });
    });
  }

  function buildCommandPaletteItems(rawQuery) {
    const q = String(rawQuery || "")
      .trim()
      .toLowerCase();
    const all = [];

    // 1. Open tabs
    state.tabs.forEach((t) => {
      all.push({
        title: "Switch to Tab: " + (t.title || "New Tab"),
        desc: t.url || "iboss://newtab",
        badge: "Tab",
        run: () => switchTab(t.id),
      });
    });

    // 2. Quick browser actions
    [
      {
        title: "New Tab",
        desc: "Open a fresh browser tab (Alt+T)",
        badge: "Action",
        run: () => createTab("", true),
      },
      {
        title: "Reopen Closed Tab",
        desc: "Restore most recently closed tab (Ctrl+Shift+T)",
        badge: "Action",
        run: () => reopenClosedTab(),
      },
      {
        title: "Toggle Split-Screen View",
        desc: "View two proxied tabs side by side",
        badge: "Action",
        run: () => {
          state.splitMode = !state.splitMode;
          updateViewportForActiveTab();
        },
      },
      {
        title: "Launch in about:blank Stealth Tab",
        desc: "Cloak entire session inside untraceable about:blank",
        badge: "Stealth",
        run: () => openInAboutBlank(window.location.href),
      },
      {
        title: "Toggle Boss-Key School Decoy",
        desc: "Show/hide Docs, Desmos, Canvas, or Khan decoy",
        badge: "Stealth",
        run: () => handleBossKeyActivation(),
      },
      {
        title: "Open Browser Settings & Themes",
        desc: "Customize WISP relay, TLS, colors & shortcuts",
        badge: "Settings",
        run: () => openSettingsModal(),
      },
    ].forEach((a) => all.push(a));

    // 3. Internal iboss:// pages
    INTERNAL_OMNI_DIRECTORY.forEach((p) => {
      all.push({
        title: p.title,
        desc: p.url,
        badge: p.tag,
        run: () => {
          const tab = getActiveTab() || createTab("", true);
          navigateTab(tab, p.url, true);
        },
      });
    });

    // 4. 1-Click Store Mods
    if (window.IbossExtensions && window.IbossExtensions.storeCatalog) {
      window.IbossExtensions.storeCatalog.forEach((mod) => {
        all.push({
          title: "Run Mod: " + mod.name,
          desc: mod.desc,
          badge: "Mod",
          run: () => {
            const target = state.tabs.find(
              (t) => t.iframe && t.url && !isInternalUrl(t.url)
            );
            if (target && target.iframe && target.iframe.contentWindow) {
              target.iframe.contentWindow.eval(mod.code);
              switchTab(target.id);
              showToast("Injected " + mod.name);
            } else {
              const tab = getActiveTab() || createTab("", true);
              navigateTab(tab, "iboss://store", true);
            }
          },
        });
      });
    }

    // 5. Theme Presets
    Object.keys(THEME_PRESETS).forEach((tk) => {
      all.push({
        title: "Apply Theme: " + tk.charAt(0).toUpperCase() + tk.slice(1),
        desc: "Instant UI color theme switch",
        badge: "Theme",
        run: () => {
          state.settings.themePreset = tk;
          saveJson(STORAGE_KEYS.SETTINGS, state.settings);
          applyTheme();
          pushToCloud();
          showToast("Theme set to " + tk);
        },
      });
    });

    // 6. Games search (when query present or top featured)
    if (window.IbossGamesCatalog) {
      const gameHits = q
        ? window.IbossGamesCatalog.search(q, "all", state.customGames).slice(
            0,
            18
          )
        : window.IbossGamesCatalog.search(
            "",
            "featured",
            state.customGames
          ).slice(0, 8);
      gameHits.forEach((g) => {
        all.push({
          title: "Play: " + g.title,
          desc: g.category + " · " + g.url,
          badge: "Game",
          run: () => createTab(g.url, true),
        });
      });
    }

    // 7. Cine-Cloud AAA PC Cloud Games search
    if (Array.isArray(window.IBOSS_CINE_CLOUD_CATALOG) && q) {
      window.IBOSS_CINE_CLOUD_CATALOG.filter(
        (cg) =>
          cg.n.toLowerCase().includes(q) ||
          (cg.dev && cg.dev.toLowerCase().includes(q)) ||
          (cg.tags || []).some((t) => t.toLowerCase().includes(q))
      )
        .slice(0, 10)
        .forEach((cg) => {
          all.push({
            title: "Cloud PC: " + cg.n,
            desc: cg.dev + " · Cine-Cloud",
            badge: "Cloud",
            run: () => createTab(cg.url, true),
          });
        });
    }

    if (!q) return all.slice(0, 24);

    const matched = all.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.desc.toLowerCase().includes(q) ||
        item.badge.toLowerCase().includes(q)
    );

    matched.push({
      title: 'Navigate / Search: "' + rawQuery.trim() + '"',
      desc: "Open directly in active tab",
      badge: "Go",
      run: () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, rawQuery.trim(), true);
      },
    });

    return matched.slice(0, 25);
  }

  function renderCommandPaletteList() {
    const listEl = document.getElementById("cmdPaletteList");
    const inputEl = document.getElementById("cmdPaletteInput");
    if (!listEl || !inputEl) return;
    cmdFilteredItems = buildCommandPaletteItems(inputEl.value);
    if (cmdSelectedIdx >= cmdFilteredItems.length) {
      cmdSelectedIdx = 0;
    }

    listEl.innerHTML = cmdFilteredItems
      .map(
        (it, idx) =>
          '<button type="button" class="cmd-row' +
          (idx === cmdSelectedIdx ? " selected" : "") +
          '" data-cmd-idx="' +
          idx +
          '"><div class="cmd-row-left"><strong>' +
          escapeChatHtml(it.title) +
          '</strong><span class="cmd-row-desc">' +
          escapeChatHtml(it.desc || "") +
          '</span></div><span class="omni-tag">' +
          escapeChatHtml(it.badge || "") +
          "</span></button>"
      )
      .join("");

    listEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-cmd-idx"));
        closeCommandPalette();
        if (cmdFilteredItems[idx]) cmdFilteredItems[idx].run();
      });
    });

    const selRow = listEl.querySelector(".cmd-row.selected");
    if (selRow && selRow.scrollIntoView) {
      selRow.scrollIntoView({ block: "nearest" });
    }
  }

  function openCommandPalette() {
    if (!state.authenticated) return;
    const modal = document.getElementById("commandPaletteModal");
    const input = document.getElementById("cmdPaletteInput");
    if (!modal || !input) return;
    modal.classList.remove("hidden");
    input.value = "";
    cmdSelectedIdx = 0;
    renderCommandPaletteList();
    setTimeout(() => input.focus(), 10);
  }

  function closeCommandPalette() {
    const modal = document.getElementById("commandPaletteModal");
    if (modal) modal.classList.add("hidden");
  }

  // --- Initialization & Event Listeners ---
  async function bootstrap() {
    updateClock();
    setInterval(updateClock, 10000);
    applyTheme();
    initParticleStarfield();
    initCamouflageSuite();
    initDraggableMiniPlayer();

    if (window.IbossExtensions) {
      window.IbossExtensions.syncFpsHud();
    }

    if (window.IbossMediaEmulator) {
      mediaEmulator = window.IbossMediaEmulator.create({
        navigate: (url) => {
          const tab = getActiveTab() || createTab("", true);
          navigateTab(tab, url, true);
        },
        openInNewTab: (url) => createTab(url, true),
        openMiniPlayer: openMiniPlayer,
        buildProxiedUrl: (targetUrl) =>
          state.settings.proxyEngine === "scramjet" && scramjetEngine
            ? scramjetEngine.encodeUrl(targetUrl)
            : buildProxiedPath(targetUrl),
        toast: showToast,
        onRadioStateChange: (radioSt) => {
          const bar = document.getElementById("radioMiniBar");
          if (!bar) return;
          if (!radioSt || !radioSt.station) {
            bar.classList.add("hidden");
            return;
          }
          bar.classList.remove("hidden");
          document.getElementById("radioNowPlaying").textContent =
            "🎵 " + radioSt.station.name + " · " + radioSt.station.genre;
          const radioToggle = document.getElementById("radioPlayPauseBtn");
          if (radioToggle) {
            radioToggle.textContent = radioSt.playing ? "Pause" : "Resume";
            radioToggle.setAttribute(
              "aria-label",
              radioSt.playing
                ? "Pause background radio"
                : "Resume background radio"
            );
          }
          const liveIndicator = bar.querySelector(".radio-live-indicator");
          const liveLabel = bar.querySelector(".radio-live-label");
          if (liveIndicator) {
            liveIndicator.classList.toggle("is-paused", !radioSt.playing);
          }
          if (liveLabel) {
            liveLabel.textContent = radioSt.playing ? "LIVE" : "PAUSED";
          }
        },
      });
    }

    if (window.IbossDiagnosticsTools) {
      diagnosticsTools = window.IbossDiagnosticsTools.create({
        getSettings: () => state.settings,
        getSwCacheStats: () =>
          scramjetEngine && scramjetEngine.getCacheStats
            ? scramjetEngine.getCacheStats()
            : Promise.resolve(null),
        clearSwCache: () =>
          scramjetEngine && scramjetEngine.clearAssetCache
            ? scramjetEngine.clearAssetCache()
            : Promise.resolve(null),
        getServerDnsStats: () => {
          const d = state.serverSpeed && state.serverSpeed.dnsCache;
          if (!d) return "Active (8192-slot TTL)";
          return (
            d.hits + " hits · " + d.deduped + " deduped (" + d.size + " cached)"
          );
        },
        applyWispPreset: (presetVal) => {
          state.settings.wispPreset = presetVal;
          saveJson(STORAGE_KEYS.SETTINGS, state.settings);
          applyWispConfiguration();
          pushToCloud();
        },
        getOpenTabUrls: () =>
          state.tabs
            .map((t) => t.url)
            .filter((u) => u && !/^javascript:/i.test(u)),
        restoreWorkspaceTabs: (urls) => {
          if (!Array.isArray(urls) || !urls.length) return;
          urls.forEach((u, idx) => createTab(u, idx === 0));
        },
        openInNewTab: (url) => createTab(url, true),
        toast: showToast,
      });
    }

    applyCloak();
    applyWispConfiguration();
    syncToolbarSettings();
    syncNewTabWallpaper();
    const wpCycleBtn = document.getElementById("wallpaperCycleBtn");
    if (wpCycleBtn && window.IbossVisualArt) {
      wpCycleBtn.addEventListener("click", () => {
        const nextWp = window.IbossVisualArt.cycleWallpaper();
        syncNewTabWallpaper();
        showToast("Wallpaper: " + nextWp.label);
      });
    }
    renderQuickLinks();
    renderBookmarks();

    // Fetch backend status, redeem ?invite= links & restore tabs if unlocked
    try {
      const bootParams = new URLSearchParams(window.location.search);
      const inviteParam = bootParams.get("invite");
      if (inviteParam) {
        const invRes = await fetch("/api/auth/invite", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: inviteParam }),
        });
        const invData = await invRes.json();
        window.history.replaceState({}, "", "/");
        if (invRes.ok && invData.ok) {
          showToast("Invite link accepted! Browser unlocked.");
        }
      }

      // The catalog can be slow independently of authentication. Load it in
      // parallel without delaying the gate, restored tabs, or event handlers.
      customGamesLoadPromise = reloadCustomGames().then(() => {
        customGamesLoadPromise = null;
      });
      const res = await fetch("/api/status");
      const status = await res.json();
      state.authenticated = Boolean(status.authenticated);
      state.authRequired = Boolean(status.authRequired);
      state.passcodeEnabled = Boolean(status.passcodeEnabled);
      state.camouflageServerEnabled = Boolean(status.camouflage);
      state.lockdownEnabled = Boolean(status.lockdownEnabled);
      state.lockdownMessage = status.lockdownMessage || "";
      state.lootlabs = status.lootlabs || { enabled: false };
      state.motd = status.motd || null;
      state.chatEnabled = status.chatEnabled !== false;
      state.isAdmin = Boolean(status.isAdmin);
      updateAdminCrownPill(status.onlineCount);
      state.prefix = status.prefix || "/proxy/";
      state.contentOrigin = status.contentOrigin || "";
      state.user = status.user || null;
      state.supabase = status.supabase || { enabled: false };
      state.serverSpeed = status.speed || null;
      if (
        scramjetEngine &&
        status.speed &&
        typeof scramjetEngine.setServerSpeedHints === "function"
      ) {
        scramjetEngine.setServerSpeedHints(status.speed);
      }

      const savedSupa = getStoredSupabaseTokens();
      if (
        !state.authenticated &&
        savedSupa &&
        savedSupa.access_token &&
        !state.passcodeEnabled
      ) {
        const restoreRes = await fetch("/api/auth/token-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ access_token: savedSupa.access_token }),
        });
        const restoreData = await restoreRes.json();
        if (restoreRes.ok && restoreData.ok) {
          state.authenticated = true;
          state.user = restoreData.user;
        }
      }

      refreshGateVisibility();

      if (state.authenticated) {
        if (state.settings.proxyEngine === "scramjet") {
          ensureScramjetEngine()
            .then((engine) => engine.ensureReady())
            .catch(() => {});
        } else if (state.settings.proxyEngine === "wisp") {
          ensureWispEngine()
            .then((engine) => engine.ensureConnected())
            .catch(() => {});
        }
        if (state.user && state.user.mode === "supabase") {
          syncFromCloud(false);
        }
        const savedTabs = loadJson(STORAGE_KEYS.OPEN_TABS, []);
        if (state.settings.ramSaver !== false && savedTabs.length > 0) {
          savedTabs.forEach((entry, i) => {
            if (typeof entry === "string") {
              createTab(entry, i === 0, false);
            } else if (entry && entry.url) {
              createTab(entry.url, i === 0, Boolean(entry.pinned));
            }
          });
        } else {
          createTab("", true);
        }
        handlePostUnlockRedirect();
      } else {
        createTab("", true);
      }
    } catch (_e) {
      createTab("", true);
    }

    // Periodic Heartbeat, Key Timer & Chromebook RAM Saver
    setInterval(updateKeyCountdownPill, 1000);
    setInterval(() => {
      sendPresenceHeartbeat();
      refreshChatMessages();
    }, 4500);

    setInterval(() => {
      if (state.settings.ramSaver === false) return;
      const now = Date.now();
      state.tabs.forEach((t) => {
        if (
          t.id !== state.activeTabId &&
          !t.sleeping &&
          t.iframe &&
          t.url &&
          !isInternalUrl(t.url) &&
          now - t.lastActiveTs > 10 * 60 * 1000
        ) {
          t.sleeping = true;
          if (scramjetEngine) scramjetEngine.destroyTabFrame(t.id);
          t.iframe.remove();
          t.iframe = null;
          renderTabs();
        }
      });
    }, 60000);

    // Auto-Cloak on Blur & Anti-Close Guard
    document.addEventListener("visibilitychange", () => {
      if (state.settings.autoCloakBlur) {
        applyCloak(document.hidden);
      }
      if (
        window.IbossCineCloud &&
        typeof window.IbossCineCloud.wakeGlobalParticleEngine === "function"
      ) {
        window.IbossCineCloud.wakeGlobalParticleEngine();
      }
    });
    window.addEventListener("beforeunload", (ev) => {
      if (state.settings.antiClose) {
        ev.preventDefault();
        ev.returnValue = "";
      }
    });

    // Gate & LootLabs Events
    document
      .getElementById("gateTabPasscode")
      .addEventListener("click", () => switchGateTab("passcode"));
    document
      .getElementById("gateTabAccount")
      .addEventListener("click", () => switchGateTab("account"));
    const gateTabAdmin = document.getElementById("gateTabAdmin");
    if (gateTabAdmin) {
      gateTabAdmin.addEventListener("click", () => switchGateTab("admin"));
    }

    document
      .getElementById("lootlabsClaimBtn")
      .addEventListener("click", async () => {
        try {
          // The server route is POST-only and returns { lootlabsUrl,
          // callbackUrl } — open the provider link in a new tab; completing
          // it returns this browser to the signed claim callback.
          const r = await fetch("/api/keys/lootlabs-start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          const d = await r.json();
          if (r.ok && d.ok && d.lootlabsUrl) {
            window.open(d.lootlabsUrl, "_blank", "noopener");
            setGateAlert(
              "Complete the key link in the new tab — you'll be signed in automatically when it finishes."
            );
          } else {
            setGateAlert(
              (d && d.error) || "LootLabs link is not configured yet."
            );
          }
        } catch (_e) {
          setGateAlert("Could not start the key flow. Try again shortly.");
        }
      });

    document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.authMode = btn.dataset.authMode;
        document.querySelectorAll("[data-auth-mode]").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        document.getElementById("accountSubmitBtn").textContent =
          state.authMode === "signup"
            ? "Create Account & Sync"
            : "Sign In & Sync";
        setGateAlert("");
      });
    });

    document
      .getElementById("passcodeForm")
      .addEventListener("submit", handlePasscodeSubmit);
    document
      .getElementById("accountForm")
      .addEventListener("submit", handleAccountSubmit);
    const adminGateForm = document.getElementById("adminGateForm");
    if (adminGateForm) {
      adminGateForm.addEventListener("submit", handleAdminGateSubmit);
    }

    document.getElementById("authGate").addEventListener("click", (ev) => {
      if (ev.target.id === "authGate" && state.authenticated) {
        state.gateForceOpen = false;
        refreshGateVisibility();
      }
    });

    document
      .getElementById("dismissBroadcastBtn")
      .addEventListener("click", () => {
        const banner = document.getElementById("broadcastBanner");
        state.dismissedBroadcastTs = Number(banner.dataset.ts || 0);
        banner.classList.add("hidden");
      });

    // Internal Page Jump Pills on New Tab
    document.querySelectorAll("[data-internal-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.getAttribute("data-internal-jump");
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, url, true);
      });
    });

    const heroRandomGameBtn = document.getElementById("heroRandomGameBtn");
    if (heroRandomGameBtn) {
      heroRandomGameBtn.addEventListener("click", () => {
        const list = window.IbossGamesCatalog
          ? window.IbossGamesCatalog.search("", "all", state.customGames)
          : [];
        if (!list.length) return;
        const pick = list[Math.floor(Math.random() * list.length)];
        showToast("🎲 Launching " + pick.title + "!");
        createTab(pick.url, true);
      });
    }

    // Top Bar & Toolbar Navigation Events
    document
      .getElementById("newTabBtn")
      .addEventListener("click", () => createTab("", true));

    document.getElementById("gamesHubBtn").addEventListener("click", () => {
      const tab = getActiveTab() || createTab("", true);
      navigateTab(tab, "iboss://games", true);
    });

    const studyHubBtn = document.getElementById("studyHubBtn");
    if (studyHubBtn) {
      studyHubBtn.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://study", true);
      });
    }

    const cineCloudBtn = document.getElementById("cineCloudBtn");
    if (cineCloudBtn) {
      cineCloudBtn.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://cinecloud", true);
      });
    }

    const serverFinderPill = document.getElementById("serverFinderPill");
    if (serverFinderPill) {
      serverFinderPill.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://servers", true);
      });
    }

    const settingsFindServerBtn = document.getElementById(
      "settingsFindServerBtn"
    );
    if (settingsFindServerBtn) {
      settingsFindServerBtn.addEventListener("click", async () => {
        settingsFindServerBtn.disabled = true;
        settingsFindServerBtn.textContent = "⏳ Scanning...";
        try {
          const finder = await ensureServerFinder();
          const best = await finder.findBestUnblockedServer({
            forceFullScan: true,
          });
          if (best) {
            state.settings.wispPreset = "custom";
            state.settings.customWispUrl = best.url;
            const presetSel = document.getElementById("wispPresetSelect");
            const customBox = document.getElementById("customWispBox");
            const customInp = document.getElementById("customWispInput");
            if (presetSel) presetSel.value = "custom";
            if (customBox) customBox.classList.remove("hidden");
            if (customInp) customInp.value = best.url;
            saveJson(STORAGE_KEYS.SETTINGS, state.settings);
            if (scramjetEngine && scramjetEngine.setDirectWispServer) {
              await scramjetEngine.setDirectWispServer(
                best.url,
                best.label,
                best.latencyMs
              );
            }
            applyWispConfiguration();
            showToast(
              "⚡ Connected to " + best.label + " (" + best.latencyMs + "ms)"
            );
          } else {
            showToast("No unblocked WISP servers responded on this network.");
          }
        } catch (_e) {
          showToast("Unable to load server finder. Please retry.");
        } finally {
          settingsFindServerBtn.disabled = false;
          settingsFindServerBtn.textContent = "⚡ Find Unblocked";
        }
      });
    }

    // Heal any legacy MonkeyGG2 / pijgalk.desarrollos-lowcost.com bookmarks saved earlier
    if (Array.isArray(state.bookmarks) && state.bookmarks.length) {
      let healedAny = false;
      state.bookmarks.forEach((bm) => {
        if (bm && bm.url) {
          const h = healLegacyUrl(bm.url);
          if (h !== bm.url) {
            bm.url = h;
            healedAny = true;
          }
        }
      });
      if (healedAny) {
        saveJson(STORAGE_KEYS.BOOKMARKS, state.bookmarks);
        renderBookmarks();
      }
    }

    // Listen for Smart Auto-Recovery iframe messages (failover relay + retry)
    window.addEventListener("message", async (ev) => {
      const d = ev && ev.data;
      if (!d || typeof d !== "object") return;
      const senderTab = state.tabs.find(
        (tab) => tab.iframe && tab.iframe.contentWindow === ev.source
      );
      if (!senderTab || ev.origin !== window.location.origin) return;
      if (d.type === "iboss:failover-retry") {
        if (senderTab.id !== state.activeTabId || d.url !== senderTab.url)
          return;
        let switched = null;
        if (scramjetEngine && scramjetEngine.failoverRelay) {
          try {
            switched = await scramjetEngine.failoverRelay(true);
          } catch (_e) {}
        }
        if (switched) {
          showToast(
            "⚡ Auto-switched to unblocked server: " +
              switched.label +
              (switched.latency ? " (" + switched.latency + "ms)" : "")
          );
        }
        if (d.url) {
          const tab = getActiveTab();
          if (tab) {
            navigateTab(tab, d.url, false);
          }
        }
      } else if (d.type === "iboss:navigate-active" && d.url) {
        if (senderTab.id !== state.activeTabId) return;
        const allowedHttps = /^http:\/\//i.test(senderTab.url)
          ? senderTab.url.replace(/^http:\/\//i, "https://")
          : "";
        if (d.url !== allowedHttps && d.url !== "iboss://media") return;
        navigateTab(senderTab, d.url, true);
      }
    });

    const mediaHubBtn = document.getElementById("mediaHubBtn");
    if (mediaHubBtn) {
      mediaHubBtn.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://media", true);
      });
    }

    const radioPlayPauseBtn = document.getElementById("radioPlayPauseBtn");
    if (radioPlayPauseBtn) {
      radioPlayPauseBtn.addEventListener("click", () => {
        if (mediaEmulator) mediaEmulator.toggleRadioPlayPause();
      });
    }

    const radioStopBtn = document.getElementById("radioStopBtn");
    if (radioStopBtn) {
      radioStopBtn.addEventListener("click", () => {
        if (mediaEmulator) mediaEmulator.stopRadio();
      });
    }

    document.querySelectorAll(".decoy-switcher").forEach((sel) => {
      sel.addEventListener("change", (ev) => {
        state.settings.decoyTemplate = ev.target.value;
        saveJson(STORAGE_KEYS.SETTINGS, state.settings);
        syncDecoyTemplateView();
      });
    });

    const desmosPlotBtn = document.getElementById("desmosPlotBtn");
    if (desmosPlotBtn) {
      desmosPlotBtn.addEventListener("click", drawDesmosDecoyCanvas);
    }

    const ackMotd = () => {
      const modal = document.getElementById("motdModal");
      if (modal.dataset.kind !== "admin" && state.motd && state.motd.id) {
        localStorage.setItem("ibossbad_ack_motd_v1", String(state.motd.id));
      }
      modal.classList.add("hidden");
    };
    const closeMotdBtn = document.getElementById("closeMotdBtn");
    const ackMotdBtn = document.getElementById("ackMotdBtn");
    if (closeMotdBtn) closeMotdBtn.addEventListener("click", ackMotd);
    if (ackMotdBtn) ackMotdBtn.addEventListener("click", ackMotd);

    document.getElementById("adminNavBtn").addEventListener("click", () => {
      const tab = getActiveTab() || createTab("", true);
      navigateTab(tab, "iboss://admin", true);
    });

    const adminLivePill = document.getElementById("adminLivePill");
    if (adminLivePill) {
      adminLivePill.addEventListener("click", () => {
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://admin", true);
      });
    }

    const cmdPaletteBtn = document.getElementById("cmdPaletteBtn");
    if (cmdPaletteBtn) {
      cmdPaletteBtn.addEventListener("click", openCommandPalette);
    }

    const cmdModal = document.getElementById("commandPaletteModal");
    const cmdInput = document.getElementById("cmdPaletteInput");
    if (cmdModal && cmdInput) {
      cmdModal.addEventListener("click", (ev) => {
        if (ev.target === cmdModal) closeCommandPalette();
      });
      cmdInput.addEventListener("input", () => {
        cmdSelectedIdx = 0;
        renderCommandPaletteList();
      });
      cmdInput.addEventListener("keydown", (ev) => {
        if (ev.key === "ArrowDown") {
          ev.preventDefault();
          cmdSelectedIdx =
            (cmdSelectedIdx + 1) % Math.max(1, cmdFilteredItems.length);
          renderCommandPaletteList();
        } else if (ev.key === "ArrowUp") {
          ev.preventDefault();
          cmdSelectedIdx =
            (cmdSelectedIdx - 1 + Math.max(1, cmdFilteredItems.length)) %
            Math.max(1, cmdFilteredItems.length);
          renderCommandPaletteList();
        } else if (ev.key === "Enter") {
          ev.preventDefault();
          const chosen = cmdFilteredItems[cmdSelectedIdx];
          closeCommandPalette();
          if (chosen) chosen.run();
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          closeCommandPalette();
        }
      });
    }

    document.querySelectorAll("[data-tab-ctx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        handleTabContextAction(btn.getAttribute("data-tab-ctx"));
      });
    });

    window.addEventListener("click", () => {
      const ctx = document.getElementById("tabContextMenu");
      if (ctx) ctx.classList.add("hidden");
      const omni = document.getElementById("omniboxSuggestions");
      if (omni) omni.classList.add("hidden");
    });

    const omniboxInputEl = document.getElementById("omniboxInput");
    if (omniboxInputEl) {
      omniboxInputEl.addEventListener("input", (ev) => {
        renderOmniboxAutocomplete(ev.target.value);
      });
      omniboxInputEl.addEventListener("blur", () => {
        setTimeout(() => {
          const omni = document.getElementById("omniboxSuggestions");
          if (omni) omni.classList.add("hidden");
        }, 160);
      });
    }

    document.getElementById("omniboxForm").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const omni = document.getElementById("omniboxSuggestions");
      if (omni) omni.classList.add("hidden");
      const val = document.getElementById("omniboxInput").value;
      const tab = getActiveTab() || createTab("", true);
      navigateTab(tab, val, true);
    });

    document
      .getElementById("heroSearchForm")
      .addEventListener("submit", (ev) => {
        ev.preventDefault();
        const val = document.getElementById("heroSearchInput").value;
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, val, true);
        document.getElementById("heroSearchInput").value = "";
      });

    document.getElementById("engineSelect").addEventListener("change", (ev) => {
      state.settings.searchEngine = ev.target.value;
      saveJson(STORAGE_KEYS.SETTINGS, state.settings);
      pushToCloud();
    });

    document.getElementById("backBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      if (!tab) return;
      if (
        !isInternalUrl(tab.url) &&
        state.settings.proxyEngine === "scramjet" &&
        scramjetEngine
      ) {
        const sjFrame = scramjetEngine.getTabFrame(tab.id);
        if (sjFrame) {
          try {
            sjFrame.back();
            return;
          } catch (_e) {}
        }
      }
      if (tab.historyIdx > 0) {
        tab.historyIdx--;
        navigateTab(tab, tab.history[tab.historyIdx], false);
      }
    });

    document.getElementById("forwardBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      if (!tab) return;
      if (
        !isInternalUrl(tab.url) &&
        state.settings.proxyEngine === "scramjet" &&
        scramjetEngine
      ) {
        const sjFrame = scramjetEngine.getTabFrame(tab.id);
        if (sjFrame) {
          try {
            sjFrame.forward();
            return;
          } catch (_e) {}
        }
      }
      if (tab.historyIdx < tab.history.length - 1) {
        tab.historyIdx++;
        navigateTab(tab, tab.history[tab.historyIdx], false);
      }
    });

    document.getElementById("reloadBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      if (!tab || !tab.url) return;
      if (
        !isInternalUrl(tab.url) &&
        state.settings.proxyEngine === "scramjet" &&
        scramjetEngine
      ) {
        const sjFrame = scramjetEngine.getTabFrame(tab.id);
        if (sjFrame) {
          try {
            sjFrame.reload();
            return;
          } catch (_e) {}
        }
      }
      navigateTab(tab, tab.url, false);
    });

    document.getElementById("homeBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      if (tab) navigateTab(tab, "iboss://newtab", true);
    });

    document.getElementById("muteTabBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      if (!tab) return;
      setTabAudioMuted(tab, !tab.muted);
      renderTabs();
      showToast(tab.muted ? "Tab muted" : "Tab unmuted");
    });

    document.getElementById("splitViewBtn").addEventListener("click", () => {
      state.splitMode = !state.splitMode;
      updateViewportForActiveTab();
      showToast(
        state.splitMode
          ? "Split-Screen ON (open 2 site tabs to view side-by-side)"
          : "Split-Screen OFF"
      );
    });

    document.getElementById("fullscreenBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      const el =
        (tab && tab.iframe) ||
        document.getElementById("internalPageView") ||
        document.documentElement;
      if (el && el.requestFullscreen) {
        el.requestFullscreen().catch(() => {});
      }
    });

    // DevTools Console Drawer
    document.getElementById("devtoolsBtn").addEventListener("click", () => {
      document.getElementById("devtoolsDrawer").classList.toggle("hidden");
    });
    document
      .getElementById("closeDevtoolsBtn")
      .addEventListener("click", () => {
        document.getElementById("devtoolsDrawer").classList.add("hidden");
      });
    document.getElementById("clearConsoleBtn").addEventListener("click", () => {
      document.getElementById("devtoolsOutput").innerHTML = "";
    });
    document
      .getElementById("inspectDomSnapshotBtn")
      .addEventListener("click", () => {
        const tab = getActiveTab();
        try {
          const doc = tab && tab.iframe && tab.iframe.contentDocument;
          if (!doc) {
            appendConsoleLine("Open a proxied tab first to inspect DOM.");
            return;
          }
          appendConsoleLine(
            "DOM Title: " +
              doc.title +
              " | Scripts: " +
              doc.scripts.length +
              " | Links: " +
              doc.links.length
          );
          appendConsoleLine(
            doc.documentElement.outerHTML.slice(0, 600) + "..."
          );
        } catch (e) {
          appendConsoleLine("DOM Error: " + e.message);
        }
      });
    document.getElementById("devtoolsForm").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const input = document.getElementById("devtoolsInput");
      if (!input.value.trim()) return;
      executeJavascriptInActiveTab(input.value);
      input.value = "";
    });

    // Instance Chat Drawer
    document.getElementById("chatToggleBtn").addEventListener("click", () => {
      const dr = document.getElementById("chatDrawer");
      dr.classList.toggle("hidden");
      if (!dr.classList.contains("hidden")) refreshChatMessages();
    });
    document.getElementById("closeChatBtn").addEventListener("click", () => {
      document.getElementById("chatDrawer").classList.add("hidden");
    });
    document
      .getElementById("chatSendForm")
      .addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const input = document.getElementById("chatMsgInput");
        const txt = input.value.trim();
        if (!txt) return;
        input.value = "";
        const r = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: txt }),
        });
        const d = await r.json();
        if (!r.ok || !d.ok) {
          showToast((d && d.error) || "Unable to send message.");
        }
        refreshChatMessages();
      });

    document
      .getElementById("bookmarkToggleBtn")
      .addEventListener("click", toggleBookmarkForActiveTab);
    document
      .getElementById("transportPillBtn")
      .addEventListener("click", openSettingsModal);

    document.getElementById("shieldBtn").addEventListener("click", () => {
      state.settings.shieldEnabled = !(state.settings.shieldEnabled !== false);
      saveJson(STORAGE_KEYS.SETTINGS, state.settings);
      applyWispConfiguration();
      pushToCloud();
      showToast(
        state.settings.shieldEnabled
          ? "Ad & WebRTC Shield enabled"
          : "Ad & WebRTC Shield paused"
      );
    });

    document.getElementById("inspectorBtn").addEventListener("click", () => {
      document.getElementById("inspectorDrawer").classList.toggle("hidden");
    });
    document
      .getElementById("closeInspectorBtn")
      .addEventListener("click", () => {
        document.getElementById("inspectorDrawer").classList.add("hidden");
      });
    document.getElementById("clearLogBtn").addEventListener("click", () => {
      state.requestLogs = [];
      document.getElementById("inspectorList").innerHTML =
        '<div class="empty-bookmarks">Requests routed over WISP will appear here in real time.</div>';
    });

    document.getElementById("openDirectBtn").addEventListener("click", () => {
      const tab = getActiveTab();
      if (tab && tab.url && !isInternalUrl(tab.url)) {
        const directHref =
          state.settings.proxyEngine === "scramjet" && scramjetEngine
            ? scramjetEngine.encodeUrl(tab.url)
            : buildProxiedPath(tab.url);
        window.open(directHref, "_blank", "noopener");
      } else {
        showToast("Open an external site first to pop it out.");
      }
    });

    document.getElementById("aboutBlankBtn").addEventListener("click", () => {
      openInAboutBlank(window.location.href);
    });
    document
      .getElementById("modalAboutBlankBtn")
      .addEventListener("click", () => {
        openInAboutBlank(window.location.href);
      });
    document.getElementById("modalBlobTabBtn").addEventListener("click", () => {
      openInBlobTab(window.location.href);
    });

    document
      .getElementById("panicBtn")
      .addEventListener("click", handleBossKeyActivation);

    document.getElementById("accountBadgeBtn").addEventListener("click", () => {
      if (state.user && state.user.mode === "supabase") {
        openSettingsModal();
      } else {
        state.gateForceOpen = true;
        switchGateTab("account");
        refreshGateVisibility();
      }
    });

    // Bookmarks form
    document
      .getElementById("showAddBookmarkBtn")
      .addEventListener("click", () => {
        document.getElementById("addBookmarkForm").classList.remove("hidden");
      });
    document
      .getElementById("cancelAddBookmarkBtn")
      .addEventListener("click", () => {
        document.getElementById("addBookmarkForm").classList.add("hidden");
      });
    document
      .getElementById("addBookmarkForm")
      .addEventListener("submit", (ev) => {
        ev.preventDefault();
        const title = document.getElementById("bmTitleInput").value.trim();
        const rawUrl = document.getElementById("bmUrlInput").value.trim();
        const url = resolveInputToUrl(rawUrl);
        if (!url) return;
        state.bookmarks.unshift({ title: title || getDomain(url), url });
        saveJson(STORAGE_KEYS.BOOKMARKS, state.bookmarks);
        renderBookmarks();
        pushToCloud();
        document.getElementById("bmTitleInput").value = "";
        document.getElementById("bmUrlInput").value = "";
        document.getElementById("addBookmarkForm").classList.add("hidden");
        showToast("Bookmark added");
      });

    // Settings Modal
    document
      .getElementById("settingsBtn")
      .addEventListener("click", openSettingsModal);
    document
      .getElementById("wispPresetSelect")
      .addEventListener("change", (ev) => {
        document
          .getElementById("customWispBox")
          .classList.toggle("hidden", ev.target.value !== "custom");
      });
    document
      .getElementById("themePresetSelect")
      .addEventListener("change", (ev) => {
        document
          .getElementById("customThemePickers")
          .classList.toggle("hidden", ev.target.value !== "custom");
      });
    document
      .getElementById("closeSettingsBtn")
      .addEventListener("click", () => {
        state.recordingPanicKey = false;
        document.getElementById("settingsModal").classList.add("hidden");
      });
    document
      .getElementById("saveSettingsBtn")
      .addEventListener("click", saveSettingsFromModal);

    document
      .getElementById("recordPanicKeyBtn")
      .addEventListener("click", () => {
        state.recordingPanicKey = true;
        document.getElementById("currentPanicKeyLabel").textContent =
          "Press any key...";
      });

    // Global Keyboard Shortcuts & Secret Camouflage Unlock
    window.addEventListener("keydown", (ev) => {
      // Secret Camouflage Front Door Unlock: Ctrl+Shift+U
      if (ev.ctrlKey && ev.shiftKey && (ev.key === "U" || ev.key === "u")) {
        ev.preventDefault();
        state.camoRevealed = true;
        refreshGateVisibility();
        return;
      }

      if (state.recordingPanicKey) {
        ev.preventDefault();
        state.recordingPanicKey = false;
        state.settings.panicKey = ev.key;
        document.getElementById("currentPanicKeyLabel").textContent = ev.key;
        return;
      }

      // Universal Command Palette: Ctrl+K or Cmd+K
      if (
        (ev.ctrlKey || ev.metaKey) &&
        !ev.shiftKey &&
        (ev.key === "k" || ev.key === "K")
      ) {
        ev.preventDefault();
        const modal = document.getElementById("commandPaletteModal");
        if (modal && !modal.classList.contains("hidden")) {
          closeCommandPalette();
        } else {
          openCommandPalette();
        }
        return;
      }

      // Reopen Recently Closed Tab: Ctrl+Shift+T or Alt+Shift+T
      if (
        (ev.ctrlKey || ev.altKey) &&
        ev.shiftKey &&
        (ev.key === "T" || ev.key === "t")
      ) {
        ev.preventDefault();
        reopenClosedTab();
        return;
      }

      if (ev.altKey && !ev.shiftKey && (ev.key === "t" || ev.key === "T")) {
        ev.preventDefault();
        createTab("", true);
        return;
      }

      // Quick Tab Switch: Alt+1..8 jumps to tab index, Alt+9 jumps to last tab
      if (
        ev.altKey &&
        !ev.ctrlKey &&
        !ev.shiftKey &&
        /^[1-9]$/.test(ev.key) &&
        state.tabs.length > 0
      ) {
        ev.preventDefault();
        const num = Number(ev.key);
        const targetTab =
          num === 9
            ? state.tabs[state.tabs.length - 1]
            : state.tabs[num - 1] || null;
        if (targetTab) switchTab(targetTab.id);
        return;
      }

      if (matchesShortcut(ev, state.settings.hkGames)) {
        ev.preventDefault();
        const tab = getActiveTab() || createTab("", true);
        navigateTab(tab, "iboss://games", true);
        return;
      }

      if (matchesShortcut(ev, state.settings.hkSplit)) {
        ev.preventDefault();
        state.splitMode = !state.splitMode;
        updateViewportForActiveTab();
        return;
      }

      const tag =
        ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : "";
      const isTyping =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        (ev.target && ev.target.isContentEditable);

      if (
        state.settings.panicKey &&
        ev.key === state.settings.panicKey &&
        (!isTyping || ev.key === "Escape" || state.decoyActive)
      ) {
        ev.preventDefault();
        handleBossKeyActivation();
      }
    });

    // Listen to messages from proxied iframes & .zip Extension popups
    window.addEventListener("message", (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;

      const popup = document.getElementById("miniPlayerFrame");
      let trustedPopup = false;
      try {
        trustedPopup = Boolean(
          extensionPopupUrl &&
            popup &&
            popup.contentWindow === ev.source &&
            ev.origin === window.location.origin &&
            popup.contentWindow.location.href === extensionPopupUrl
        );
      } catch (_e) {}
      if (msg.__ibossExtExec && msg.code && trustedPopup) {
        executeJavascriptInActiveTab(msg.code);
        return;
      }

      if (msg.__ibossExtOpen && msg.url && trustedPopup) {
        createTab(msg.url, true);
        return;
      }

      const matchingTab = state.tabs.find(
        (t) => t.iframe && t.iframe.contentWindow === ev.source
      );
      const allowedTabOrigin =
        ev.origin === window.location.origin ||
        Boolean(state.contentOrigin && ev.origin === state.contentOrigin);
      if (!matchingTab || !allowedTabOrigin) return;
      if (msg.type === "ibossbad:keydown") {
        if (state.settings.panicKey && msg.key === state.settings.panicKey) {
          handleBossKeyActivation();
        }
        return;
      }

      if (msg.type === "ibossbad:navigation") {
        if (matchingTab) {
          if (typeof msg.url === "string" && /^https?:\/\//i.test(msg.url)) {
            matchingTab.url = msg.url;
          }
          if (typeof msg.title === "string" && msg.title) {
            matchingTab.title = msg.title.slice(0, 120);
          }
          renderTabs();
          if (matchingTab.id === state.activeTabId) {
            updateOmniboxForTab(matchingTab);
          }
        }
      }
    });
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
