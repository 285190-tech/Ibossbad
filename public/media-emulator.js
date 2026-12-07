"use strict";

(function (window) {
  function esc(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  var RADIO_STATIONS = [
    {
      id: "groovesalad",
      name: "Chill / Lofi Beats (SomaFM Groove Salad)",
      url: "https://ice2.somafm.com/groovesalad-128-mp3",
    },
    {
      id: "defcon",
      name: "Electronic / Hacker Focus (SomaFM DEF CON)",
      url: "https://ice2.somafm.com/defcon-128-mp3",
    },
    {
      id: "dronezone",
      name: "Deep Ambient Study (SomaFM Drone Zone)",
      url: "https://ice2.somafm.com/dronezone-128-mp3",
    },
    {
      id: "nightride",
      name: "Synthwave / Outrun (Nightride FM)",
      url: "https://stream.nightride.fm/nightride.m4a",
    },
    {
      id: "lush",
      name: "Mellow Vocal Chill (SomaFM Lush)",
      url: "https://ice2.somafm.com/lush-128-mp3",
    },
  ];

  var MEDIA_APPS = [
    {
      title: "Invidious (Ad-Free YouTube)",
      url: "https://inv.nadeko.net/",
      cat: "Video",
      badge: "IV",
    },
    {
      title: "YouTube",
      url: "https://www.youtube.com/",
      cat: "Video",
      badge: "YT",
    },
    {
      title: "Twitch",
      url: "https://www.twitch.tv/",
      cat: "Live",
      badge: "TW",
    },
    {
      title: "Kick",
      url: "https://kick.com/",
      cat: "Live",
      badge: "KK",
    },
    {
      title: "SoundCloud",
      url: "https://soundcloud.com/discover",
      cat: "Music",
      badge: "SC",
    },
    {
      title: "Spotify Web",
      url: "https://open.spotify.com/",
      cat: "Music",
      badge: "SP",
    },
    {
      title: "Pluto TV (Free Live TV & Movies)",
      url: "https://pluto.tv/",
      cat: "Movies/TV",
      badge: "PT",
    },
    {
      title: "Tubi (Free Movies & Shows)",
      url: "https://tubitv.com/",
      cat: "Movies/TV",
      badge: "TB",
    },
    {
      title: "Internet Archive Movies",
      url: "https://archive.org/details/moviesandfilms",
      cat: "Movies/TV",
      badge: "IA",
    },
    {
      title: "Radio Garden (World Radio Globe)",
      url: "https://radio.garden/",
      cat: "Music",
      badge: "RG",
    },
    {
      title: "MyRetroTVs (90s/00s TV Simulator)",
      url: "https://www.myretrotvs.com/",
      cat: "Retro TV",
      badge: "TV",
    },
    {
      title: "Wikimedia Commons Media",
      url: "https://commons.wikimedia.org/",
      cat: "Media",
      badge: "WM",
    },
  ];

  var EMULATOR_CORES = [
    { id: "auto", label: "Auto-Detect from File Extension" },
    { id: "gba", label: "Game Boy Advance (.gba)" },
    { id: "nds", label: "Nintendo DS (.nds)" },
    { id: "nes", label: "NES / Famicom (.nes)" },
    { id: "snes", label: "Super Nintendo (.sfc / .smc)" },
    { id: "n64", label: "Nintendo 64 (.z64 / .n64 / .v64)" },
    { id: "gb", label: "Game Boy / Color (.gb / .gbc)" },
    { id: "segaMD", label: "Sega Genesis / Mega Drive (.md / .gen / .bin)" },
    { id: "segaMS", label: "Sega Master System / Game Gear (.sms / .gg)" },
    { id: "psx", label: "PlayStation 1 (.bin / .iso / .pbp)" },
  ];

  function extractYoutubeId(input) {
    var s = String(input || "").trim();
    var m =
      s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/) ||
      (/^[A-Za-z0-9_-]{11}$/.test(s) ? [s, s] : null);
    return m ? m[1] : null;
  }

  function detectCoreFromFilename(name) {
    var lower = String(name || "").toLowerCase();
    if (lower.endsWith(".gba")) return "gba";
    if (lower.endsWith(".nds")) return "nds";
    if (lower.endsWith(".nes")) return "nes";
    if (lower.endsWith(".sfc") || lower.endsWith(".smc")) return "snes";
    if (
      lower.endsWith(".z64") ||
      lower.endsWith(".n64") ||
      lower.endsWith(".v64")
    ) {
      return "n64";
    }
    if (lower.endsWith(".gb") || lower.endsWith(".gbc")) return "gb";
    if (lower.endsWith(".md") || lower.endsWith(".gen")) return "segaMD";
    if (lower.endsWith(".sms") || lower.endsWith(".gg")) return "segaMS";
    if (lower.endsWith(".pbp") || lower.endsWith(".cue")) return "psx";
    return "gba";
  }

  function createMediaEmulatorController(hooks) {
    // Persistent Background Audio Player
    var bgAudio = new Audio();
    bgAudio.crossOrigin = "anonymous";
    var currentStationTitle = "";
    var isBgPlaying = false;

    function syncRadioMiniBar() {
      var bar = document.getElementById("radioMiniBar");
      var lbl = document.getElementById("radioNowPlaying");
      var toggleBtn = document.getElementById("radioPlayPauseBtn");
      var liveIndicator = bar && bar.querySelector(".radio-live-indicator");
      var liveLabel = bar && bar.querySelector(".radio-live-label");
      if (!bar) return;
      if (!currentStationTitle) {
        bar.classList.add("hidden");
        return;
      }
      bar.classList.remove("hidden");
      if (lbl) lbl.textContent = "🎵 " + currentStationTitle;
      if (toggleBtn) {
        toggleBtn.textContent = isBgPlaying ? "Pause" : "Resume";
        toggleBtn.setAttribute(
          "aria-label",
          isBgPlaying ? "Pause background radio" : "Resume background radio"
        );
      }
      if (liveIndicator)
        liveIndicator.classList.toggle("is-paused", !isBgPlaying);
      if (liveLabel) liveLabel.textContent = isBgPlaying ? "LIVE" : "PAUSED";
    }

    function playRadioStream(url, title) {
      try {
        bgAudio.src = url;
        currentStationTitle = title || "Background Audio";
        bgAudio
          .play()
          .then(function () {
            isBgPlaying = true;
            syncRadioMiniBar();
            hooks.toast("Playing: " + currentStationTitle);
          })
          .catch(function () {
            // If direct stream blocked by school firewall, fallback through /proxy/
            bgAudio.src = "/proxy/" + url;
            bgAudio
              .play()
              .then(function () {
                isBgPlaying = true;
                syncRadioMiniBar();
                hooks.toast("Playing via Proxy: " + currentStationTitle);
              })
              .catch(function () {
                isBgPlaying = false;
                syncRadioMiniBar();
                hooks.toast("Unable to start audio stream.");
              });
          });
      } catch (_e) {}
    }

    function toggleRadioPause(forcePause) {
      if (!currentStationTitle) return;
      if (forcePause === true || isBgPlaying) {
        bgAudio.pause();
        isBgPlaying = false;
      } else {
        bgAudio.play().catch(function () {});
        isBgPlaying = true;
      }
      syncRadioMiniBar();
    }

    function stopRadio() {
      bgAudio.pause();
      bgAudio.src = "";
      currentStationTitle = "";
      isBgPlaying = false;
      syncRadioMiniBar();
    }

    function renderMediaPage(container) {
      container.innerHTML =
        '<div class="internal-wrap media-hub-wrap">' +
        '<div class="hub-visual-hero media-hub-hero">' +
        '<img src="/ui/assets/banner-media.webp" alt="" class="hub-hero-bg" />' +
        '<div class="hub-hero-scrim"></div>' +
        '<div class="hub-hero-body"><div>' +
        '<span class="bento-kicker">MUSIC · BROWSE &amp; LISTEN</span>' +
        "<h1>Music</h1>" +
        "<p>Radio, playlists, and listening apps. Keep the music going as you browse.</p>" +
        "</div></div></div>" +
        '<div class="internal-panel media-radio-panel" style="margin-bottom:18px">' +
        "<h3>Made for you</h3>" +
        '<p class="settings-desc">Choose a live station to keep playing across tabs. Audio pauses when you use your Boss Key.</p>' +
        '<div class="internal-grid" style="margin-top:12px">' +
        RADIO_STATIONS.map(function (st, idx) {
          var isActive = isBgPlaying && currentStationTitle === st.name;
          var hue = (idx * 47) % 360;
          return (
            '<div class="internal-card radio-station-card' +
            (isActive ? " radio-active" : "") +
            '" data-radio-url="' +
            esc(st.url) +
            '" data-radio-name="' +
            esc(st.name) +
            '">' +
            '<div class="radio-card-thumb">' +
            '<img src="/ui/assets/banner-media.webp" alt="" loading="lazy" style="filter:hue-rotate(' +
            hue +
            'deg)" />' +
            '<div class="eq-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></div>' +
            "</div>" +
            '<div style="min-width:0;flex:1">' +
            '<div class="internal-card-code">' +
            esc(st.genre || "LIVE STREAM") +
            "</div>" +
            "<h3>" +
            esc(st.name) +
            "</h3><p>" +
            (isActive ? "Now Playing in Mini-Bar" : "Click to stream live") +
            "</p></div></div>"
          );
        }).join("") +
        "</div>" +
        '<div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">' +
        '<input id="customAudioUrlInput" type="text" class="field-input" placeholder="Or paste custom .mp3 / .m4a / Icecast radio stream URL..." style="flex:1;min-width:240px" />' +
        '<button type="button" class="btn btn-secondary" id="playCustomAudioBtn">Play Custom Audio</button>' +
        "</div></div>" +
        '<div class="section-header media-apps-heading"><h2>More to explore</h2></div>' +
        '<div class="games-catalog-grid">' +
        MEDIA_APPS.map(function (m, idx) {
          var iconHtml =
            window.IbossVisualArt && window.IbossVisualArt.getSiteIconHtml
              ? window.IbossVisualArt.getSiteIconHtml(m.url, m.title)
              : '<span class="game-tile-badge">' + esc(m.badge) + "</span>";
          return (
            '<div class="game-tile" data-prewarm-url="' +
            esc(m.url) +
            '">' +
            '<div class="game-cover-banner">' +
            '<img src="/ui/assets/banner-media.webp" alt="" loading="lazy" class="game-cover-photo" style="filter:hue-rotate(' +
            ((idx * 38) % 360) +
            'deg)" />' +
            '<div class="game-cover-scrim"></div>' +
            '<div class="media-app-center-icon">' +
            iconHtml +
            "</div>" +
            '<span class="game-cover-cat-pill">' +
            esc(m.cat) +
            "</span></div>" +
            '<div class="game-tile-title">' +
            esc(m.title) +
            "</div>" +
            '<div class="game-tile-actions">' +
            '<button type="button" class="btn btn-primary btn-xs" data-media-open="' +
            esc(m.url) +
            '">Open</button>' +
            '<button type="button" class="btn btn-secondary btn-xs" data-media-pip="' +
            esc(m.url) +
            '" data-media-title="' +
            esc(m.title) +
            '">Mini</button></div></div>'
          );
        }).join("") +
        "</div>" +
        '<div class="internal-panel media-video-tools" style="margin:20px 0 18px">' +
        "<h3>Smart Ad-Free YouTube &amp; Video Launcher</h3>" +
        '<p class="settings-desc">Paste any YouTube link, video ID, or search query to watch ad-free with your preferred frontend.</p>' +
        '<div class="req-grid" style="margin-top:10px">' +
        '<input id="ytSmartInput" type="text" class="field-input" placeholder="Paste a YouTube link or search term..." style="grid-column:span 2" />' +
        '<select id="ytFrontendSelect" class="field-select">' +
        '<option value="nocookie">YouTube No-Cookie Embed</option>' +
        '<option value="invidious">Invidious Privacy Frontend</option>' +
        '<option value="piped">Piped Frontend</option>' +
        '<option value="direct">Direct YouTube via Scramjet</option>' +
        "</select>" +
        '<button type="button" class="btn btn-primary" id="ytLaunchTabBtn">Watch in Tab</button>' +
        '<button type="button" class="btn btn-secondary" id="ytLaunchPipBtn">Mini PiP</button>' +
        "</div></div></div>";

      function resolveYtTarget() {
        var raw = container.querySelector("#ytSmartInput").value.trim();
        var mode = container.querySelector("#ytFrontendSelect").value;
        if (!raw) return null;
        var vid = extractYoutubeId(raw);
        if (mode === "nocookie") {
          if (vid) {
            return (
              "https://www.youtube-nocookie.com/embed/" + vid + "?autoplay=1"
            );
          }
          return "https://inv.nadeko.net/search?q=" + encodeURIComponent(raw);
        }
        if (mode === "invidious") {
          return vid
            ? "https://inv.nadeko.net/watch?v=" + vid
            : "https://inv.nadeko.net/search?q=" + encodeURIComponent(raw);
        }
        if (mode === "piped") {
          return vid
            ? "https://piped.video/watch?v=" + vid
            : "https://piped.video/results?search_query=" +
                encodeURIComponent(raw);
        }
        return vid
          ? "https://www.youtube.com/watch?v=" + vid
          : "https://www.youtube.com/results?search_query=" +
              encodeURIComponent(raw);
      }

      container
        .querySelector("#ytLaunchTabBtn")
        .addEventListener("click", function () {
          var u = resolveYtTarget();
          if (!u) {
            hooks.toast("Enter a YouTube link or search query.");
            return;
          }
          hooks.openInNewTab(u);
        });

      container
        .querySelector("#ytLaunchPipBtn")
        .addEventListener("click", function () {
          var u = resolveYtTarget();
          if (!u) {
            hooks.toast("Enter a YouTube link or search query.");
            return;
          }
          hooks.openMiniPlayer(u, "YouTube Player");
        });

      container.querySelectorAll("[data-radio-url]").forEach(function (card) {
        card.addEventListener("click", function () {
          playRadioStream(
            card.getAttribute("data-radio-url"),
            card.getAttribute("data-radio-name")
          );
        });
      });

      container
        .querySelector("#playCustomAudioBtn")
        .addEventListener("click", function () {
          var u = container.querySelector("#customAudioUrlInput").value.trim();
          if (u) playRadioStream(u, "Custom Stream");
        });

      container.querySelectorAll("[data-media-open]").forEach(function (b) {
        b.addEventListener("click", function () {
          hooks.openInNewTab(b.getAttribute("data-media-open"));
        });
      });
      container.querySelectorAll("[data-media-pip]").forEach(function (b) {
        b.addEventListener("click", function () {
          hooks.openMiniPlayer(
            b.getAttribute("data-media-pip"),
            b.getAttribute("data-media-title")
          );
        });
      });
    }

    function renderEmulatorPage(container) {
      var pads = navigator.getGamepads
        ? Array.from(navigator.getGamepads()).filter(Boolean)
        : [];
      var padLabel = pads.length
        ? "Controller Connected: " + pads[0].id.slice(0, 32)
        : "Keyboard Ready (Connect Xbox/PS/Switch controller anytime)";

      container.innerHTML =
        '<div class="internal-wrap" style="max-width:1160px">' +
        '<div class="hub-visual-hero">' +
        '<img src="/ui/assets/banner-emulator.webp" alt="" class="hub-hero-bg" />' +
        '<div class="hub-hero-scrim"></div>' +
        '<div class="hub-hero-body">' +
        "<div>" +
        '<span class="bento-kicker">🕹️ Multi-System Retro Console Lab · SharedArrayBuffer Ready</span>' +
        "<h1>Retro EmulatorJS Player</h1>" +
        "<p>Drop in any local GBA, NDS, NES, SNES, N64, GB/GBC, Genesis, or PS1 ROM from your device.</p>" +
        "</div>" +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<span class="cat-pill">' +
        esc(padLabel) +
        "</span>" +
        '<button type="button" class="btn btn-secondary" id="emuSavesBtn">Save Manager</button>' +
        '<button type="button" class="btn btn-secondary" id="emuFullscreenBtn">Fullscreen</button>' +
        "</div></div></div>" +
        '<div class="internal-panel" style="margin-bottom:16px">' +
        '<div class="req-grid">' +
        '<input type="file" id="emuRomInput" class="field-input" accept=".gba,.nds,.nes,.sfc,.smc,.z64,.n64,.v64,.gb,.gbc,.md,.gen,.bin,.sms,.gg,.iso,.cue,.pbp,.zip" />' +
        '<select id="emuCoreSelect" class="field-select">' +
        EMULATOR_CORES.map(function (c) {
          return (
            '<option value="' + esc(c.id) + '">' + esc(c.label) + "</option>"
          );
        }).join("") +
        "</select>" +
        '<button type="button" class="btn btn-primary" id="emuLaunchBtn">Boot ROM</button>' +
        '<button type="button" class="btn btn-secondary" id="emuTurboIsolatedBtn" title="Open in isolated COOP/COEP window with SharedArrayBuffer multi-threading">⚡ Turbo Multi-Thread</button>' +
        "</div></div>" +
        '<div id="emuStageBox" class="emu-stage-box">' +
        '<div class="empty-bookmarks">Select a ROM file above and click <strong>Boot ROM</strong> to start playing.</div>' +
        "</div></div>";

      container
        .querySelector("#emuSavesBtn")
        .addEventListener("click", function () {
          hooks.navigate("iboss://storage");
        });

      container
        .querySelector("#emuFullscreenBtn")
        .addEventListener("click", function () {
          var box = container.querySelector("#emuStageBox");
          if (box && box.requestFullscreen) {
            box.requestFullscreen().catch(function () {});
          }
        });

      container
        .querySelector("#emuLaunchBtn")
        .addEventListener("click", function () {
          var fileInput = container.querySelector("#emuRomInput");
          var file = fileInput.files && fileInput.files[0];
          if (!file) {
            hooks.toast("Choose a ROM file from your device first.");
            return;
          }
          var selectedCore = container.querySelector("#emuCoreSelect").value;
          var core =
            selectedCore === "auto"
              ? detectCoreFromFilename(file.name)
              : selectedCore;
          var romBlobUrl = URL.createObjectURL(file);
          var cleanTitle = file.name.replace(/\.[^.]+$/, "");

          var emuHtml =
            '<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body,#game{margin:0;padding:0;width:100%;height:100%;background:#050811;overflow:hidden}</style></head>' +
            '<body><div id="game"></div><script>' +
            "window.EJS_player = '#game';" +
            "window.EJS_core = " +
            JSON.stringify(core) +
            ";" +
            "window.EJS_gameName = " +
            JSON.stringify(cleanTitle) +
            ";" +
            "window.EJS_gameUrl = " +
            JSON.stringify(romBlobUrl) +
            ";" +
            "window.EJS_pathtodata = 'https://cdn.emulatorjs.org/stable/data/';" +
            "window.EJS_startOnLoaded = true;" +
            "</script>" +
            '<script src="https://cdn.emulatorjs.org/stable/data/loader.js"></script></body></html>';

          var stage = container.querySelector("#emuStageBox");
          stage.innerHTML = "";
          var frame = document.createElement("iframe");
          frame.className = "emu-iframe";
          frame.setAttribute("allow", "fullscreen; autoplay; gamepad");
          frame.src = URL.createObjectURL(
            new Blob([emuHtml], { type: "text/html" })
          );
          stage.appendChild(frame);
          hooks.toast(
            "Booting " + cleanTitle + " (" + core.toUpperCase() + ")"
          );
        });

      var turboBtn = container.querySelector("#emuTurboIsolatedBtn");
      if (turboBtn) {
        turboBtn.addEventListener("click", async function () {
          var fileInput = container.querySelector("#emuRomInput");
          var file = fileInput.files && fileInput.files[0];
          if (!file) {
            hooks.toast("Choose a ROM file from your device first.");
            return;
          }
          var selectedCore = container.querySelector("#emuCoreSelect").value;
          var core =
            selectedCore === "auto"
              ? detectCoreFromFilename(file.name)
              : selectedCore;
          var cleanTitle = file.name.replace(/\.[^.]+$/, "");
          var buf = await file.arrayBuffer();

          if (typeof BroadcastChannel !== "undefined") {
            var bc = new BroadcastChannel("ibossbad-emu-channel");
            var sent = false;
            var sendPayload = function () {
              if (sent) return;
              sent = true;
              bc.postMessage({
                type: "iboss-emu-boot",
                romBuffer: buf,
                core: core,
                title: cleanTitle,
              });
              setTimeout(function () {
                bc.close();
              }, 3000);
            };
            bc.onmessage = function (ev) {
              if (ev.data && ev.data.type === "iboss-emu-ready") {
                sendPayload();
              }
            };
            setTimeout(sendPayload, 1200);
          }
          window.open(
            "/emulator-sandbox",
            "_blank",
            "width=1024,height=720,menubar=no,toolbar=no"
          );
          hooks.toast(
            "Launched isolated SharedArrayBuffer emulator (" +
              core.toUpperCase() +
              ")"
          );
        });
      }
    }

    function renderDownloaderPage(container) {
      container.innerHTML =
        '<div class="internal-wrap" style="max-width:780px">' +
        '<div class="internal-hero"><h1>Safe-Filename Proxy Downloader (<code>iboss://downloads</code>)</h1>' +
        "<p>Stream remote files through the Ibossbad server with a custom school-safe filename so download history stays clean.</p></div>" +
        '<div class="internal-panel">' +
        '<label class="field-label">Direct File URL (http / https)</label>' +
        '<input id="dlSourceUrl" type="url" class="field-input" placeholder="https://example.com/archive.zip" />' +
        '<label class="field-label" style="margin-top:12px">Save As Clean Filename</label>' +
        '<input id="dlCleanName" type="text" class="field-input" placeholder="e.g. unit-5-reading-packet.pdf" />' +
        '<div style="margin-top:16px;display:flex;gap:10px;align-items:center">' +
        '<button type="button" class="btn btn-primary" id="startSafeDlBtn">Download via Proxy</button>' +
        '<span class="settings-desc">Protected by domain policy &amp; private-IP SSRF guard (100 MB max).</span>' +
        "</div></div></div>";

      container
        .querySelector("#startSafeDlBtn")
        .addEventListener("click", function () {
          var u = container.querySelector("#dlSourceUrl").value.trim();
          var fn = container.querySelector("#dlCleanName").value.trim();
          if (!u) {
            hooks.toast("Paste a file URL first.");
            return;
          }
          var href =
            "/api/safe-download?url=" +
            encodeURIComponent(u) +
            (fn ? "&filename=" + encodeURIComponent(fn) : "");
          var a = document.createElement("a");
          a.href = href;
          a.target = "_blank";
          document.body.appendChild(a);
          a.click();
          a.remove();
          hooks.toast("Started proxied download!");
        });
    }

    return {
      renderMediaPage: renderMediaPage,
      renderEmulatorPage: renderEmulatorPage,
      renderDownloaderPage: renderDownloaderPage,
      toggleRadioPause: toggleRadioPause,
      stopRadio: stopRadio,
    };
  }

  window.IbossMediaEmulator = {
    create: createMediaEmulatorController,
  };
})(window);
