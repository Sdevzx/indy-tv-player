(() => {
  const BATCH_SIZE = 5;
  const STORAGE_KEY = 'indy_tv_progress_v1';
  const KEYBINDS_STORAGE_KEY = 'indy_tv_keybinds_v1';
  const JW_KEY = 'ITWMv7t88JGzI0xPwW8I0+LveiXX9SWbfdmt0ArUSyc=';

  const KEYBIND_ACTIONS = [
    { id: 'seekForward', label: 'ข้ามหน้า +5 วิ', defaultKey: 'ArrowRight' },
    { id: 'seekBackward', label: 'ย้อนกลับ -5 วิ', defaultKey: 'ArrowLeft' },
    { id: 'nextEp', label: 'ไปตอนต่อไป', defaultKey: 'n' },
    { id: 'prevEp', label: 'ย้อนตอนก่อนหน้า', defaultKey: 'p' },
    { id: 'playPause', label: 'เล่น / หยุด', defaultKey: ' ' },
    { id: 'toggleEpisodes', label: 'เปิด/ปิด รายการตอน', defaultKey: 'e' },
  ];

  const els = {
    browseView: document.getElementById('browseView'),
    playerView: document.getElementById('playerView'),
    browseFrame: document.getElementById('browseFrame'),
    currentUrlLabel: document.getElementById('currentUrlLabel'),
    btnHome: document.getElementById('btnHome'),
    btnAnimeYou: document.getElementById('btnAnimeYou'),
    btnBackFrame: document.getElementById('btnBackFrame'),
    btnHistory: document.getElementById('btnHistory'),
    btnResumePlayer: document.getElementById('btnResumePlayer'),
    playerTopInfo: document.getElementById('playerTopInfo'),
    playerLoading: document.getElementById('playerLoading'),
    playerLoadingText: document.getElementById('playerLoadingText'),
    resumeToast: document.getElementById('resumeToast'),
    hudSeriesTitle: document.getElementById('hudSeriesTitle'),
    hudEpLabel: document.getElementById('hudEpLabel'),
    hudPreloadBadge: document.getElementById('hudPreloadBadge'),
    episodeDrawer: document.getElementById('episodeDrawer'),
    drawerTitle: document.getElementById('drawerTitle'),
    drawerSubtitle: document.getElementById('drawerSubtitle'),
    episodeGrid: document.getElementById('episodeGrid'),
    btnCloseDrawer: document.getElementById('btnCloseDrawer'),
    confirmModal: document.getElementById('confirmModal'),
    modalSeriesTitle: document.getElementById('modalSeriesTitle'),
    modalSeriesMeta: document.getElementById('modalSeriesMeta'),
    modalEpisodeGrid: document.getElementById('modalEpisodeGrid'),
    btnWatchSeries: document.getElementById('btnWatchSeries'),
    btnResumeSaved: document.getElementById('btnResumeSaved'),
    btnDismissModal: document.getElementById('btnDismissModal'),
    historyModal: document.getElementById('historyModal'),
    historyList: document.getElementById('historyList'),
    btnCloseHistory: document.getElementById('btnCloseHistory'),
    btnToggleDebug: document.getElementById('btnToggleDebug'),
    debugPanel: document.getElementById('debugPanel'),
    debugLogBody: document.getElementById('debugLogBody'),
    btnClearDebug: document.getElementById('btnClearDebug'),
    btnCloseDebug: document.getElementById('btnCloseDebug'),
    settingsMenu: document.getElementById('settingsMenu'),
    mainMenu: document.querySelector('.vjs-mainmenu-container'),
    qualityMenu: document.querySelector('.vjs-quality-menu'),
    speedMenu: document.querySelector('.vjs-speed-menu'),
    keybindsMenu: document.querySelector('.vjs-keybinds-menu'),
    speedOptions: document.getElementById('speedOptions'),
    qualityOptions: document.getElementById('qualityOptions'),
    keybindOptions: document.getElementById('keybindOptions'),
  };

  function loadKeybinds() {
    const defaults = {};
    KEYBIND_ACTIONS.forEach((a) => { defaults[a.id] = a.defaultKey; });
    try {
      const saved = JSON.parse(localStorage.getItem(KEYBINDS_STORAGE_KEY) || '{}');
      return { ...defaults, ...saved };
    } catch {
      return defaults;
    }
  }

  function saveKeybinds(map) {
    try {
      localStorage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(map));
    } catch {}
  }

  function formatKeyLabel(k) {
    if (k === ' ') return 'Space';
    if (k === 'ArrowRight') return '→ (ขวา)';
    if (k === 'ArrowLeft') return '← (ซ้าย)';
    if (k === 'ArrowUp') return '↑ (ขึ้น)';
    if (k === 'ArrowDown') return '↓ (ลง)';
    return k.length === 1 ? k.toUpperCase() : k;
  }

  const state = {
    pendingSeries: null,
    pendingSavedHistory: null,
    activeSeries: null,
    currentIndex: 0,
    pendingResumeSec: 0,
    lastLocalSyncMs: 0,
    lastHistorySyncMs: 0,
    resolvedLinks: new Map(),
    loadingUrls: new Set(),
    hudTimer: null,
    toastTimer: null,
    dismissedSeriesUrl: null,
    playerInstance: null,
    injectedButtons: { prev: null, next: null, episodes: null, browse: null },
    suppressUrlPush: false,
    keybinds: loadKeybinds(),
    listeningAction: null,
  };

  function debugLog(source, message, data) {
    const time = new Date().toLocaleTimeString('th-TH', { hour12: false });
    const extra = data !== undefined && data !== null ? ' ' + JSON.stringify(data) : '';
    const line = `[${time}] [${source}] ${message}${extra}`;
    console.log(line);
    if (els.debugLogBody) {
      els.debugLogBody.textContent += line + '\n';
      els.debugLogBody.scrollTop = els.debugLogBody.scrollHeight;
    }
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function showToast(text) {
    els.resumeToast.textContent = text;
    els.resumeToast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.resumeToast.classList.add('hidden');
    }, 3500);
  }

  function toggleDebugPanel() {
    els.debugPanel.classList.toggle('hidden');
  }

  // ==================== History (Server + LocalStorage fallback) ====================
  function loadLocalProgressMap() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  }

  function saveLocalProgress(seriesUrl, payload) {
    try {
      const map = loadLocalProgressMap();
      map[seriesUrl] = payload;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch {}
  }

  async function fetchSeriesHistory(seriesUrl) {
    try {
      const res = await fetch(`/api/history?seriesUrl=${encodeURIComponent(seriesUrl)}`);
      if (res.ok) {
        const data = await res.json();
        if (data.item) return data.item;
      }
    } catch {}
    const local = loadLocalProgressMap()[seriesUrl];
    return local || null;
  }

  async function fetchAllHistory() {
    try {
      const res = await fetch('/api/history');
      if (res.ok) {
        const data = await res.json();
        return data.items || [];
      }
    } catch {}
    return Object.values(loadLocalProgressMap()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function syncHistory(positionSec = 0, durationSec = 0, force = false, useBeacon = false) {
    if (!state.activeSeries) return;
    const now = Date.now();
    if (!force && now - state.lastLocalSyncMs < 5000) return;
    state.lastLocalSyncMs = now;

    const ep = state.activeSeries.episodes[state.currentIndex];
    if (!ep) return;

    let siteName = state.activeSeries.siteName || '';
    if (!siteName) {
      try { siteName = new URL(state.activeSeries.pageUrl).hostname.replace(/^www\./, ''); } catch {}
    }

    const payload = {
      seriesUrl: state.activeSeries.pageUrl,
      siteName: siteName || 'indy-anime.net',
      seriesTitle: state.activeSeries.seriesTitle,
      epIndex: state.currentIndex,
      epNum: ep.epNum,
      epUrl: ep.url,
      totalEps: state.activeSeries.episodes.length,
      positionSec: Math.floor(positionSec || 0),
      durationSec: Math.floor(durationSec || 0),
      updatedAt: now,
    };

    saveLocalProgress(state.activeSeries.pageUrl, payload);

    // Sync to server on force (episode change, pause, exit) or every 30s
    if (!force && now - state.lastHistorySyncMs < 30000) return;
    state.lastHistorySyncMs = now;

    const body = JSON.stringify(payload);
    if (useBeacon && navigator.sendBeacon) {
      navigator.sendBeacon('/api/history', new Blob([body], { type: 'application/json' }));
      return;
    }

    fetch('/api/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }).catch(() => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.activeSeries && state.playerInstance) {
      try {
        syncHistory(state.playerInstance.getPosition(), state.playerInstance.getDuration(), true, true);
      } catch {}
    }
  });

  // ==================== Browser URL State ====================
  function updateBrowserUrl(paramsObj, replace = false) {
    if (state.suppressUrlPush) return;
    const u = new URL(window.location.href);
    u.search = '';
    for (const [k, v] of Object.entries(paramsObj)) {
      if (v !== undefined && v !== null && v !== '') {
        u.searchParams.set(k, String(v));
      }
    }
    const target = u.pathname + u.search;
    if (target === window.location.pathname + window.location.search) return;
    if (replace) history.replaceState(paramsObj, '', target);
    else history.pushState(paramsObj, '', target);
  }

  function switchView(viewName) {
    els.browseView.classList.toggle('active', viewName === 'browse');
    els.playerView.classList.toggle('active', viewName === 'player');
    if (viewName === 'browse') {
      els.btnResumePlayer.classList.toggle('hidden', !state.activeSeries);
    } else {
      wakeTopInfo();
    }
  }

  function wakeTopInfo() {
    els.playerTopInfo.classList.remove('hud-hidden');
    clearTimeout(state.hudTimer);
    if (!els.episodeDrawer.classList.contains('hidden')) return;
    state.hudTimer = setTimeout(() => {
      if (els.playerView.classList.contains('active') && els.episodeDrawer.classList.contains('hidden')) {
        els.playerTopInfo.classList.add('hud-hidden');
      }
    }, 4000);
  }

  function updatePreloadBadge(extraText = '') {
    if (!state.activeSeries) return;
    const total = state.activeSeries.episodes.length;
    const readyCount = state.activeSeries.episodes.filter((ep) => state.resolvedLinks.has(ep.url)).length;
    els.hudPreloadBadge.textContent = extraText || `พร้อม ${readyCount}/${total} ตอน`;
  }

  function updatePlayerEpisodeButtons() {
    if (!state.activeSeries) return;
    const total = state.activeSeries.episodes.length;
    if (state.injectedButtons.prev) {
      state.injectedButtons.prev.disabled = state.currentIndex <= 0;
    }
    if (state.injectedButtons.next) {
      state.injectedButtons.next.disabled = state.currentIndex >= total - 1;
    }
  }

  function renderEpisodeGrid(containerEl, onPick) {
    if (!state.activeSeries && !state.pendingSeries) return;
    const series = containerEl === els.modalEpisodeGrid ? state.pendingSeries : state.activeSeries;
    if (!series) return;

    containerEl.innerHTML = '';
    const frag = document.createDocumentFragment();

    series.episodes.forEach((ep, idx) => {
      const btn = document.createElement('button');
      btn.className = 'ep-card';
      if (containerEl === els.episodeGrid && idx === state.currentIndex) btn.classList.add('active');
      if (containerEl === els.modalEpisodeGrid && state.pendingSavedHistory && idx === state.pendingSavedHistory.epIndex) {
        btn.classList.add('active');
      }
      if (state.resolvedLinks.has(ep.url)) btn.classList.add('ready');
      else if (state.loadingUrls.has(ep.url)) btn.classList.add('loading');

      btn.dataset.index = String(idx);
      btn.innerHTML = `<span class="ep-status-dot"></span>ตอน ${ep.epNum}`;
      btn.title = ep.title;
      btn.addEventListener('click', () => onPick(idx));
      frag.appendChild(btn);
    });

    containerEl.appendChild(frag);
  }

  async function resolveBatch(startIndex, count = BATCH_SIZE) {
    if (!state.activeSeries) return;
    const eps = state.activeSeries.episodes;
    const slice = eps.slice(startIndex, startIndex + count);
    const needed = slice.filter((ep) => !state.resolvedLinks.has(ep.url) && !state.loadingUrls.has(ep.url));

    if (needed.length === 0) return;

    needed.forEach((ep) => state.loadingUrls.add(ep.url));
    const firstEp = needed[0].epNum;
    const lastEp = needed[needed.length - 1].epNum;
    updatePreloadBadge(`กำลังโหลดตอนที่ ${firstEp}–${lastEp}...`);
    if (!els.episodeDrawer.classList.contains('hidden')) {
      renderEpisodeGrid(els.episodeGrid, (idx) => { closeDrawer(); playEpisode(idx); });
    }

    try {
      debugLog('APP', 'Resolving batch', { count: needed.length, firstEp, lastEp });
      const res = await fetch('/api/resolve-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: needed.map((ep) => ep.url) }),
      });
      const data = await res.json();
      for (const item of data.results || []) {
        if (item.playerlink) {
          state.resolvedLinks.set(item.url, item.playerlink);
        }
      }
      debugLog('APP', 'Batch resolved', { totalCached: state.resolvedLinks.size });
    } catch (err) {
      debugLog('APP', 'Batch resolve failed', { error: err.message });
    } finally {
      needed.forEach((ep) => state.loadingUrls.delete(ep.url));
      updatePreloadBadge();
      if (!els.episodeDrawer.classList.contains('hidden')) {
        renderEpisodeGrid(els.episodeGrid, (idx) => { closeDrawer(); playEpisode(idx); });
      }
    }
  }

  function maybePreloadNextBatch(currentIdx) {
    if (!state.activeSeries) return;
    const eps = state.activeSeries.episodes;
    const nextIdx = currentIdx + 1;
    if (nextIdx >= eps.length) return;

    const nextEp = eps[nextIdx];
    const lookaheadUnloaded =
      !state.resolvedLinks.has(nextEp.url) && !state.loadingUrls.has(nextEp.url);

    if (lookaheadUnloaded) {
      resolveBatch(nextIdx, BATCH_SIZE);
    }
  }

  // ==================== JW Player Setup & Controls Injection ====================
  function injectEpisodeControlsIntoJW() {
    const btnContainer = document.querySelector('#video-container .jw-button-container');
    if (!btnContainer) return;

    if (btnContainer.querySelector('.jw-tv-btn')) {
      updatePlayerEpisodeButtons();
      return;
    }

    const spacer = btnContainer.querySelector('.jw-spacer');

    const mkBtn = (text, cls, title, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `jw-tv-btn ${cls}`;
      btn.textContent = text;
      btn.title = title;
      btn.tabIndex = 0;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      });
      return btn;
    };

    const prevBtn = mkBtn('⏮ ก่อนหน้า', '', 'ตอนก่อนหน้า (P)', () => playEpisode(state.currentIndex - 1));
    const nextBtn = mkBtn('⏭ ตอนต่อไป', 'primary', 'ตอนต่อไป (N)', () => playEpisode(state.currentIndex + 1));
    const epBtn = mkBtn('☰ รายการตอน', '', 'รายการตอน (E)', () => {
      if (els.episodeDrawer.classList.contains('hidden')) openDrawer();
      else closeDrawer();
    });
    const browseBtn = mkBtn('🏠 เลือกเรื่อง', '', 'กลับหน้าเลือกเรื่อง', () => {
      if (state.playerInstance) {
        try {
          syncHistory(state.playerInstance.getPosition(), state.playerInstance.getDuration(), true);
          state.playerInstance.pause();
        } catch {}
      }
      updateBrowserUrl({});
      switchView('browse');
    });

    state.injectedButtons = { prev: prevBtn, next: nextBtn, episodes: epBtn, browse: browseBtn };

    const anchor = spacer || null;
    btnContainer.insertBefore(prevBtn, anchor);
    btnContainer.insertBefore(nextBtn, anchor);
    btnContainer.insertBefore(epBtn, anchor);
    btnContainer.insertBefore(browseBtn, anchor);

    updatePlayerEpisodeButtons();
    debugLog('JW', 'Injected TV episode controls into JW controlbar');
  }

  function setupSettingsAndSpeedMonitor(playerInstance) {
    let lastLoaded = 0;
    let lastTime = Date.now();

    playerInstance.on('levels', () => {
      const levels = playerInstance.getQualityLevels();
      els.qualityOptions.innerHTML = '';
      levels.forEach((level, index) => {
        const li = document.createElement('li');
        li.className = 'vjs-menu-item';
        li.dataset.quality = index;
        li.textContent = level.label || `${level.height}p`;
        if (index === playerInstance.getCurrentQuality()) {
          li.classList.add('vjs-selected');
          document.getElementById('quality-detail').textContent = li.textContent;
        }
        els.qualityOptions.appendChild(li);
      });
    });

    playerInstance.on('firstFrame', () => {
      if (state.pendingResumeSec > 5) {
        const targetSec = state.pendingResumeSec;
        state.pendingResumeSec = 0;
        const dur = playerInstance.getDuration() || 0;
        if (!dur || targetSec < dur - 10) {
          playerInstance.seek(targetSec);
          showToast(`⏩ เล่นต่อจากเวลา ${formatTime(targetSec)}`);
        }
      }
    });

    playerInstance.on('time', (e) => {
      syncHistory(e.position, e.duration, false);
    });

    playerInstance.on('pause', () => {
      syncHistory(playerInstance.getPosition(), playerInstance.getDuration(), true);
    });

    playerInstance.on('bufferChange', (e) => {
      if (e.bufferPercent > 0) {
        const video = document.querySelector('#video-container video');
        if (video) {
          const currentTime = Date.now();
          const currentLoaded = video.buffered.length > 0 ? video.buffered.end(0) : 0;
          const timeDiff = (currentTime - lastTime) / 1000;
          const loadedDiff = currentLoaded - lastLoaded;

          if (timeDiff > 0 && loadedDiff > 0) {
            const speed = (loadedDiff * 8) / timeDiff;
            let speedDisplay = document.querySelector('#video-container .loading-speed');
            if (!speedDisplay) {
              const timeDisplay = document.querySelector('#video-container .jw-text-duration');
              if (timeDisplay) {
                speedDisplay = document.createElement('span');
                speedDisplay.className = 'loading-speed';
                timeDisplay.parentNode.insertBefore(speedDisplay, timeDisplay.nextSibling);
              }
            }
            if (speedDisplay && speed > 0) {
              speedDisplay.textContent = `↓ ${speed.toFixed(2)} Mbps`;
            }
          }
          lastLoaded = currentLoaded;
          lastTime = currentTime;
        }
      }
    });

    playerInstance.on('ready', () => {
      setTimeout(() => {
        injectEpisodeControlsIntoJW();

        const settingsBtns = document.querySelectorAll('#video-container .jw-icon-settings, #video-container .jw-settings-submenu-button');
        settingsBtns.forEach((btn) => {
          btn.style.display = 'block';
          btn.style.visibility = 'visible';
          const newBtn = btn.cloneNode(true);
          btn.parentNode.replaceChild(newBtn, btn);
          newBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            els.settingsMenu.classList.toggle('active');
            if (els.settingsMenu.classList.contains('active')) {
              const firstItem = els.mainMenu.querySelector('.vjs-menu-item');
              if (firstItem) firstItem.focus();
            }
            return false;
          }, true);
        });
      }, 400);
    });

    playerInstance.on('complete', () => {
      debugLog('JW', 'Episode completed');
      if (state.activeSeries && state.currentIndex < state.activeSeries.episodes.length - 1) {
        playEpisode(state.currentIndex + 1, 0);
      }
    });

    playerInstance.on('error', (e) => {
      debugLog('JW', 'Player error', { message: e.message });
    });
  }

  function loadVideoInJW(videoUrl) {
    if (typeof jwplayer === 'undefined') {
      debugLog('JW', 'jwplayer.js not loaded');
      return;
    }

    jwplayer.key = JW_KEY;

    if (state.playerInstance) {
      try {
        state.playerInstance.load([{ file: videoUrl }]);
        state.playerInstance.play();
        setTimeout(injectEpisodeControlsIntoJW, 250);
        return;
      } catch (err) {
        debugLog('JW', 'Reload failed, recreating instance', { error: err.message });
      }
    }

    state.playerInstance = jwplayer('video-container').setup({
      file: videoUrl,
      width: '100%',
      height: '100%',
      autostart: true,
      androidhls: true,
      hlshtml: true,
      displaytitle: false,
      displaydescription: false,
      qualityLabels: {
        '0': 'Auto',
        '360': '360p',
        '480': '480p',
        '720': '720p',
        '1080': '1080p',
      },
      defaultQuality: 0,
      visualplaylist: false,
      hlsjsConfig: {
        debug: false,
        enableWorker: true,
        startLevel: -1,
        capLevelToPlayerSize: true,
        maxBufferLength: 30,
        maxMaxBufferLength: 600,
      },
      skin: {
        name: 'myskin',
        active: '#f44336',
        inactive: '#ffffff',
        background: '#000000',
      },
    });

    setupSettingsAndSpeedMonitor(state.playerInstance);
  }

  async function playEpisode(idx, resumeSec = 0) {
    if (!state.activeSeries) return;
    const eps = state.activeSeries.episodes;
    if (idx < 0 || idx >= eps.length) return;

    state.currentIndex = idx;
    state.pendingResumeSec = resumeSec || 0;
    const ep = eps[idx];

    updateBrowserUrl({ series: state.activeSeries.pageUrl, ep: ep.epNum });
    syncHistory(resumeSec || 0, 0, true);

    els.hudSeriesTitle.textContent = state.activeSeries.seriesTitle;
    els.hudEpLabel.textContent = `ตอนที่ ${ep.epNum} / ${eps.length}${ep.isLasted ? ' (ล่าสุด)' : ''}`;
    updatePlayerEpisodeButtons();

    switchView('player');

    if (!state.resolvedLinks.has(ep.url)) {
      els.playerLoadingText.textContent = `กำลังดึงลิงก์ตอนที่ ${ep.epNum}...`;
      els.playerLoading.classList.remove('hidden');

      await resolveBatch(idx, BATCH_SIZE);
      els.playerLoading.classList.add('hidden');
    } else {
      maybePreloadNextBatch(idx);
    }

    const playerlink = state.resolvedLinks.get(ep.url);
    if (!playerlink) {
      debugLog('APP', 'No playerlink resolved for episode', { epNum: ep.epNum, url: ep.url });
      els.playerLoadingText.textContent = `ไม่พบลิงก์เล่นวิดีโอสำหรับตอนที่ ${ep.epNum}`;
      els.playerLoading.classList.remove('hidden');
      setTimeout(() => els.playerLoading.classList.add('hidden'), 2500);
      return;
    }

    debugLog('APP', 'Playing episode in JW Player', { epNum: ep.epNum, resumeSec: state.pendingResumeSec, playerlink });
    loadVideoInJW(playerlink);
    wakeTopInfo();
    maybePreloadNextBatch(idx);
  }

  function startSeries(seriesData, startIdx = 0, resumeSec = 0) {
    state.activeSeries = seriesData;
    state.resolvedLinks.clear();
    state.loadingUrls.clear();
    els.drawerTitle.textContent = seriesData.seriesTitle;
    els.drawerSubtitle.textContent = `ทั้งหมด ${seriesData.episodes.length} ตอน`;
    closeConfirmModal();
    closeHistoryModal();
    playEpisode(startIdx, resumeSec);
  }

  async function openConfirmModal(seriesData) {
    state.pendingSeries = seriesData;
    state.pendingSavedHistory = await fetchSeriesHistory(seriesData.pageUrl);

    const total = seriesData.episodes.length;
    const lastedEp = seriesData.episodes.find((e) => e.isLasted) || seriesData.episodes[total - 1];

    els.modalSeriesTitle.textContent = seriesData.seriesTitle;
    const siteLabel = seriesData.siteName ? ` [${seriesData.siteName}]` : '';
    els.modalSeriesMeta.textContent = `พบทั้งหมด ${total} ตอน (ตอนล่าสุด: ตอนที่ ${lastedEp ? lastedEp.epNum : total})${siteLabel}`;

    const saved = state.pendingSavedHistory;
    if (saved && saved.epIndex >= 0 && saved.epIndex < total) {
      const savedEp = seriesData.episodes[saved.epIndex];
      const timeText = saved.positionSec > 5 ? ` (นาทีที่ ${formatTime(saved.positionSec)})` : '';
      els.btnResumeSaved.textContent = `⏩ ดูต่อจากตอนที่ ${savedEp.epNum}${timeText}`;
      els.btnResumeSaved.classList.remove('hidden');
    } else {
      els.btnResumeSaved.classList.add('hidden');
    }

    renderEpisodeGrid(els.modalEpisodeGrid, (idx) => {
      const resumeSec = saved && saved.epIndex === idx ? (saved.positionSec || 0) : 0;
      startSeries(seriesData, idx, resumeSec);
    });

    els.confirmModal.classList.remove('hidden');
    setTimeout(() => {
      if (!els.btnResumeSaved.classList.contains('hidden')) {
        els.btnResumeSaved.focus();
      } else {
        els.btnWatchSeries.focus();
      }
    }, 50);
  }

  function closeConfirmModal() {
    els.confirmModal.classList.add('hidden');
  }

  async function openHistoryModal() {
    els.historyList.innerHTML = '<div class="history-empty">กำลังโหลดประวัติ...</div>';
    els.historyModal.classList.remove('hidden');

    const items = await fetchAllHistory();
    if (!items.length) {
      els.historyList.innerHTML = '<div class="history-empty">ยังไม่มีประวัติการดู</div>';
      setTimeout(() => els.btnCloseHistory.focus(), 40);
      return;
    }

    els.historyList.innerHTML = '';
    const frag = document.createDocumentFragment();
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.className = 'history-item';
      const timeStr = item.positionSec > 0
        ? `เวลา ${formatTime(item.positionSec)}${item.durationSec ? ' / ' + formatTime(item.durationSec) : ''}`
        : 'เริ่มตอน';
      const dateStr = item.updatedAt ? new Date(item.updatedAt).toLocaleString('th-TH') : '';
      let siteBadgeText = item.siteName || '';
      if (!siteBadgeText && item.seriesUrl) {
        try { siteBadgeText = new URL(item.seriesUrl).hostname.replace(/^www\./, ''); } catch {}
      }
      const siteBadgeHtml = siteBadgeText ? `<span class="site-badge">${siteBadgeText}</span>` : '';
      btn.innerHTML = `
        <div>
          <div class="history-item-title">${item.seriesTitle}${siteBadgeHtml}</div>
          <div class="history-item-meta">ดูค้างไว้: ตอนที่ ${item.epNum}${item.totalEps ? ' / ' + item.totalEps : ''} • ${timeStr}</div>
          <div class="history-item-sub">${dateStr}</div>
        </div>
        <div class="tv-btn primary">▶ ดูต่อ</div>
      `;
      btn.addEventListener('click', async () => {
        try {
          const res = await fetch(`/api/series?url=${encodeURIComponent(item.seriesUrl)}`);
          const data = await res.json();
          if (data.hasMVP && data.episodes && data.episodes.length > 0) {
            const idx = Math.min(item.epIndex || 0, data.episodes.length - 1);
            startSeries(data, idx, item.positionSec || 0);
          }
        } catch (err) {
          debugLog('APP', 'Failed to resume from history', { error: err.message });
        }
      });
      frag.appendChild(btn);
    });
    els.historyList.appendChild(frag);
    setTimeout(() => {
      const first = els.historyList.querySelector('.history-item');
      if (first) first.focus();
    }, 40);
  }

  function closeHistoryModal() {
    els.historyModal.classList.add('hidden');
  }

  function openDrawer() {
    renderEpisodeGrid(els.episodeGrid, (idx) => {
      closeDrawer();
      playEpisode(idx, 0);
    });
    els.episodeDrawer.classList.remove('hidden');
    els.episodeDrawer.setAttribute('aria-hidden', 'false');
    clearTimeout(state.hudTimer);
    const activeCard = els.episodeGrid.querySelector('.ep-card.active') || els.episodeGrid.querySelector('.ep-card');
    if (activeCard) {
      activeCard.focus();
      activeCard.scrollIntoView({ block: 'nearest' });
    }
  }

  function closeDrawer() {
    els.episodeDrawer.classList.add('hidden');
    els.episodeDrawer.setAttribute('aria-hidden', 'true');
    wakeTopInfo();
  }

  // ==================== Settings Menu Events ====================
  function renderKeybindOptions() {
    if (!els.keybindOptions) return;
    els.keybindOptions.innerHTML = '';

    KEYBIND_ACTIONS.forEach((action) => {
      const li = document.createElement('li');
      li.className = 'vjs-menu-item';
      li.tabIndex = 0;
      li.dataset.action = action.id;
      const isListening = state.listeningAction === action.id;
      if (isListening) li.classList.add('listening');

      const keyText = isListening ? '⏳ กดปุ่มที่ต้องการ...' : formatKeyLabel(state.keybinds[action.id]);
      li.innerHTML = `
        <div class="vjs-menu-item-container">
          <div class="vjs-menu-item-title-text">${action.label}</div>
          <div class="keybind-badge">${keyText}</div>
        </div>
      `;
      li.addEventListener('click', (e) => {
        e.stopPropagation();
        state.listeningAction = action.id;
        renderKeybindOptions();
        const activeEl = els.keybindOptions.querySelector(`[data-action="${action.id}"]`);
        if (activeEl) activeEl.focus();
      });
      els.keybindOptions.appendChild(li);
    });

    const resetLi = document.createElement('li');
    resetLi.className = 'vjs-menu-item';
    resetLi.tabIndex = 0;
    resetLi.innerHTML = `
      <div class="vjs-menu-item-container">
        <div class="vjs-menu-item-title-text">🔄 รีเซ็ตปุ่มเริ่มต้น</div>
      </div>
    `;
    resetLi.addEventListener('click', (e) => {
      e.stopPropagation();
      state.listeningAction = null;
      const defaults = {};
      KEYBIND_ACTIONS.forEach((a) => { defaults[a.id] = a.defaultKey; });
      state.keybinds = defaults;
      saveKeybinds(defaults);
      renderKeybindOptions();
      showToast('🔄 รีเซ็ตปุ่มรีโมทเป็นค่าเริ่มต้นแล้ว');
    });
    els.keybindOptions.appendChild(resetLi);
  }

  function showSubmenu(submenuName) {
    els.mainMenu.classList.add('jw-hidden');
    if (submenuName === 'quality') els.qualityMenu.classList.remove('jw-hidden');
    else if (submenuName === 'speed') els.speedMenu.classList.remove('jw-hidden');
    else if (submenuName === 'keybinds') {
      renderKeybindOptions();
      els.keybindsMenu.classList.remove('jw-hidden');
      const first = els.keybindOptions.querySelector('.vjs-menu-item');
      if (first) first.focus();
    }
  }

  function showMainMenu() {
    state.listeningAction = null;
    els.qualityMenu.classList.add('jw-hidden');
    els.speedMenu.classList.add('jw-hidden');
    if (els.keybindsMenu) els.keybindsMenu.classList.add('jw-hidden');
    els.mainMenu.classList.remove('jw-hidden');
  }

  function seekRelative(deltaSec) {
    if (!state.playerInstance) return;
    const pos = state.playerInstance.getPosition() || 0;
    const dur = state.playerInstance.getDuration() || 0;
    let target = Math.max(0, pos + deltaSec);
    if (dur > 0) target = Math.min(dur - 0.5, target);
    state.playerInstance.seek(target);
    showToast(deltaSec > 0 ? `⏩ +${deltaSec} วินาที` : `⏪ ${deltaSec} วินาที`);
  }

  function runKeybindAction(actionId) {
    if (actionId === 'seekForward') {
      seekRelative(5);
    } else if (actionId === 'seekBackward') {
      seekRelative(-5);
    } else if (actionId === 'nextEp') {
      if (state.activeSeries && state.currentIndex < state.activeSeries.episodes.length - 1) {
        playEpisode(state.currentIndex + 1, 0);
      }
    } else if (actionId === 'prevEp') {
      if (state.activeSeries && state.currentIndex > 0) {
        playEpisode(state.currentIndex - 1, 0);
      }
    } else if (actionId === 'playPause') {
      if (state.playerInstance) {
        if (state.playerInstance.getState() === 'playing') state.playerInstance.pause();
        else state.playerInstance.play();
      }
    } else if (actionId === 'toggleEpisodes') {
      if (els.episodeDrawer.classList.contains('hidden')) openDrawer();
      else closeDrawer();
    }
  }

  document.querySelectorAll('.vjs-mainmenu-container .vjs-menu-item').forEach((item) => {
    item.addEventListener('click', function () {
      if (this.dataset.submenu) showSubmenu(this.dataset.submenu);
    });
  });

  document.querySelectorAll('.vjs-menu-back-button').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      showMainMenu();
    });
  });

  document.querySelectorAll('.vjs-menu-close-button').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      els.settingsMenu.classList.remove('active');
      showMainMenu();
    });
  });

  els.speedOptions.addEventListener('click', (e) => {
    if (e.target.classList.contains('vjs-menu-item') && state.playerInstance) {
      const speed = parseFloat(e.target.dataset.speed);
      state.playerInstance.setPlaybackRate(speed);
      els.speedOptions.querySelectorAll('.vjs-menu-item').forEach((b) => b.classList.remove('vjs-selected'));
      e.target.classList.add('vjs-selected');
      document.getElementById('speed-detail').textContent = speed + 'x';
      setTimeout(() => {
        els.settingsMenu.classList.remove('active');
        showMainMenu();
      }, 250);
    }
  });

  els.qualityOptions.addEventListener('click', (e) => {
    if (e.target.classList.contains('vjs-menu-item') && state.playerInstance) {
      const qualityIndex = parseInt(e.target.dataset.quality, 10);
      state.playerInstance.setCurrentQuality(qualityIndex);
      els.qualityOptions.querySelectorAll('.vjs-menu-item').forEach((b) => b.classList.remove('vjs-selected'));
      e.target.classList.add('vjs-selected');
      document.getElementById('quality-detail').textContent = e.target.textContent;
      setTimeout(() => {
        els.settingsMenu.classList.remove('active');
        showMainMenu();
      }, 250);
    }
  });

  document.addEventListener('click', (e) => {
    if (!els.settingsMenu.contains(e.target) && !e.target.closest('.jw-icon-settings')) {
      els.settingsMenu.classList.remove('active');
      showMainMenu();
    }
  });

  // ==================== Bridge & Topbar Events ====================
  window.addEventListener('message', async (event) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'indy-debug') {
      debugLog(msg.source || 'BRIDGE', msg.msg, msg.data);
      return;
    }

    if (msg.type !== 'indy-nav') return;

    debugLog('APP', 'Received indy-nav', msg);
    els.currentUrlLabel.textContent = msg.url;

    if (els.browseView.classList.contains('active')) {
      updateBrowserUrl(msg.url === 'https://indy-anime.net/' ? {} : { browse: msg.url });
    }

    if (msg.hasMVP && msg.url !== state.dismissedSeriesUrl) {
      try {
        debugLog('APP', 'Fetching /api/series for MVP page', { url: msg.url });
        const res = await fetch(`/api/series?url=${encodeURIComponent(msg.url)}`);
        const data = await res.json();
        debugLog('APP', 'Series API response', { hasMVP: data.hasMVP, count: data.episodes?.length });
        if (data.hasMVP && data.episodes && data.episodes.length > 0) {
          openConfirmModal(data);
        }
      } catch (err) {
        debugLog('APP', 'Failed to parse series', { error: err.message });
      }
      return;
    }

    if (msg.isWatchPage) {
      try {
        if (msg.seriesUrl) {
          debugLog('APP', 'Watch page detected, fetching seriesUrl', { seriesUrl: msg.seriesUrl });
          const res = await fetch(`/api/series?url=${encodeURIComponent(msg.seriesUrl)}`);
          const data = await res.json();
          if (data.hasMVP && data.episodes && data.episodes.length > 0) {
            const norm = (u) => u.replace(/\/+$/, '');
            const targetIdx = Math.max(
              0,
              data.episodes.findIndex((ep) => norm(ep.url) === norm(msg.url))
            );
            const saved = await fetchSeriesHistory(data.pageUrl);
            const resumeSec = saved && saved.epIndex === targetIdx ? (saved.positionSec || 0) : 0;
            startSeries(data, targetIdx, resumeSec);
            return;
          }
        }
        startSeries(
          {
            seriesTitle: msg.title || 'Indy TV Player',
            pageUrl: msg.url,
            episodes: [{ index: 0, epNum: '1', title: msg.title || 'ตอนที่ 1', url: msg.url, isLasted: false }],
          },
          0,
          0
        );
      } catch (err) {
        debugLog('APP', 'Failed to load watch page', { error: err.message });
      }
    }
  });

  els.btnToggleDebug.addEventListener('click', toggleDebugPanel);
  els.btnCloseDebug.addEventListener('click', () => els.debugPanel.classList.add('hidden'));
  els.btnClearDebug.addEventListener('click', () => { els.debugLogBody.textContent = ''; });

  els.btnHome.addEventListener('click', () => {
    state.dismissedSeriesUrl = null;
    updateBrowserUrl({});
    els.browseFrame.src = '/proxy?url=' + encodeURIComponent('https://indy-anime.net/');
  });

  els.btnAnimeYou.addEventListener('click', () => {
    state.dismissedSeriesUrl = null;
    updateBrowserUrl({ browse: 'https://anime-you.com/' });
    els.browseFrame.src = '/proxy?url=' + encodeURIComponent('https://anime-you.com/');
  });

  els.btnBackFrame.addEventListener('click', () => {
    try {
      els.browseFrame.contentWindow.history.back();
    } catch {}
  });

  els.btnHistory.addEventListener('click', openHistoryModal);
  els.btnCloseHistory.addEventListener('click', closeHistoryModal);

  els.btnResumePlayer.addEventListener('click', () => {
    if (state.activeSeries) switchView('player');
  });

  els.btnWatchSeries.addEventListener('click', () => {
    if (state.pendingSeries) startSeries(state.pendingSeries, 0, 0);
  });

  els.btnResumeSaved.addEventListener('click', () => {
    if (!state.pendingSeries || !state.pendingSavedHistory) return;
    startSeries(
      state.pendingSeries,
      state.pendingSavedHistory.epIndex || 0,
      state.pendingSavedHistory.positionSec || 0
    );
  });

  els.btnDismissModal.addEventListener('click', () => {
    if (state.pendingSeries) {
      state.dismissedSeriesUrl = state.pendingSeries.pageUrl;
    }
    closeConfirmModal();
  });

  els.btnCloseDrawer.addEventListener('click', closeDrawer);

  ['mousemove', 'mousedown', 'touchstart'].forEach((evt) => {
    els.playerView.addEventListener(evt, wakeTopInfo, { passive: true });
  });

  // ==================== Grid D-pad Helper ====================
  function navigateGrid(gridEl, key) {
    const cards = Array.from(gridEl.querySelectorAll('.ep-card'));
    if (!cards.length) return false;
    const curIdx = cards.indexOf(document.activeElement);
    if (curIdx === -1) {
      cards[0].focus();
      cards[0].scrollIntoView({ block: 'nearest' });
      return true;
    }
    const firstRect = cards[0].getBoundingClientRect();
    const cols = Math.max(1, Math.floor(gridEl.clientWidth / (firstRect.width + 10)));
    let next = curIdx;
    if (key === 'ArrowRight') next = Math.min(cards.length - 1, curIdx + 1);
    else if (key === 'ArrowLeft') next = Math.max(0, curIdx - 1);
    else if (key === 'ArrowDown') next = Math.min(cards.length - 1, curIdx + cols);
    else if (key === 'ArrowUp') {
      if (curIdx - cols < 0) return false; // allow moving back up out of grid
      next = curIdx - cols;
    }
    cards[next].focus();
    cards[next].scrollIntoView({ block: 'nearest' });
    return true;
  }

  // ==================== Android TV / Remote D-Pad Navigation ====================
  function matchesBoundKey(eventKey, boundKey) {
    if (!boundKey) return false;
    if (eventKey === boundKey) return true;
    if (eventKey.length === 1 && boundKey.length === 1) {
      return eventKey.toLowerCase() === boundKey.toLowerCase();
    }
    return false;
  }

  document.addEventListener('keydown', (e) => {
    // 1) Press-to-capture mode for custom keybinds
    if (state.listeningAction) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const actionId = state.listeningAction;
      state.listeningAction = null;

      if (e.key === 'Escape' || e.key === 'Backspace') {
        renderKeybindOptions();
        return;
      }

      state.keybinds[actionId] = e.key;
      saveKeybinds(state.keybinds);
      renderKeybindOptions();
      const actionMeta = KEYBIND_ACTIONS.find((a) => a.id === actionId);
      showToast(`✅ ตั้งปุ่ม "${actionMeta ? actionMeta.label : actionId}" เป็น ${formatKeyLabel(e.key)}`);
      const itemEl = els.keybindOptions.querySelector(`[data-action="${actionId}"]`);
      if (itemEl) itemEl.focus();
      return;
    }

    if (e.key === 'd' || e.key === 'D') {
      e.preventDefault();
      toggleDebugPanel();
      return;
    }

    const settingsOpen = els.settingsMenu.classList.contains('active');
    if (settingsOpen) {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        els.settingsMenu.classList.remove('active');
        showMainMenu();
        return;
      }
      const visibleItems = Array.from(
        els.settingsMenu.querySelectorAll('.vjs-menu-container:not(.jw-hidden) .vjs-menu-item')
      );
      if (visibleItems.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const curIdx = visibleItems.indexOf(document.activeElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        visibleItems[(curIdx + delta + visibleItems.length) % visibleItems.length].focus();
        return;
      }
      if (e.key === 'Enter' && document.activeElement && document.activeElement.classList.contains('vjs-menu-item')) {
        e.preventDefault();
        document.activeElement.click();
        return;
      }
      return;
    }

    const historyOpen = !els.historyModal.classList.contains('hidden');
    const modalOpen = !els.confirmModal.classList.contains('hidden');
    const drawerOpen = !els.episodeDrawer.classList.contains('hidden');
    const inPlayer = els.playerView.classList.contains('active');

    if (historyOpen) {
      const items = [els.btnCloseHistory, ...Array.from(els.historyList.querySelectorAll('.history-item'))];
      const curIdx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        const next = items[(curIdx + 1) % items.length];
        next.focus();
        next.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = items[(curIdx - 1 + items.length) % items.length];
        prev.focus();
        prev.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        closeHistoryModal();
      }
      return;
    }

    if (modalOpen) {
      const modalBtns = [els.btnResumeSaved, els.btnWatchSeries, els.btnDismissModal].filter(
        (b) => !b.classList.contains('hidden')
      );
      const inGrid = els.modalEpisodeGrid.contains(document.activeElement);

      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        els.btnDismissModal.click();
        return;
      }

      if (inGrid) {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault();
          const moved = navigateGrid(els.modalEpisodeGrid, e.key);
          if (!moved && e.key === 'ArrowUp') {
            modalBtns[0].focus();
          }
        }
        return;
      }

      const curIdx = modalBtns.indexOf(document.activeElement);
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        modalBtns[(curIdx + 1) % modalBtns.length].focus();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        modalBtns[(curIdx - 1 + modalBtns.length) % modalBtns.length].focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        navigateGrid(els.modalEpisodeGrid, 'ArrowDown');
      }
      return;
    }

    if (!inPlayer) {
      // Browse View Topbar D-pad
      const topBtns = [els.btnHome, els.btnAnimeYou, els.btnBackFrame, els.btnHistory, els.btnToggleDebug, els.btnResumePlayer].filter(
        (b) => !b.classList.contains('hidden')
      );
      const curIdx = topBtns.indexOf(document.activeElement);
      if (curIdx >= 0 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        topBtns[(curIdx + delta + topBtns.length) % topBtns.length].focus();
      }
      return;
    }

    wakeTopInfo();

    if (drawerOpen) {
      if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'e' || e.key === 'E' || e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        closeDrawer();
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        navigateGrid(els.episodeGrid, e.key);
      }
      return;
    }

    // Check custom keybinds first (skip ArrowLeft/ArrowRight if a TV control button is focused)
    const tvBtns = [
      state.injectedButtons.prev,
      state.injectedButtons.next,
      state.injectedButtons.episodes,
      state.injectedButtons.browse,
    ].filter((b) => b && !b.disabled);
    const onTvBtn = tvBtns.includes(document.activeElement);

    if (!(onTvBtn && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) {
      for (const action of KEYBIND_ACTIONS) {
        if (matchesBoundKey(e.key, state.keybinds[action.id])) {
          e.preventDefault();
          e.stopPropagation();
          runKeybindAction(action.id);
          return;
        }
      }
    }

    // Android TV Media Keys & Episode Shortcuts
    if (e.key === 'PageDown' || e.key === 'ChannelUp' || e.key === 'MediaTrackNext') {
      e.preventDefault();
      runKeybindAction('nextEp');
    } else if (e.key === 'PageUp' || e.key === 'ChannelDown' || e.key === 'MediaTrackPrevious') {
      e.preventDefault();
      runKeybindAction('prevEp');
    } else if (e.key === 'MediaPlayPause') {
      e.preventDefault();
      runKeybindAction('playPause');
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      openDrawer();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const curIdx = tvBtns.indexOf(document.activeElement);
      if (curIdx >= 0) {
        e.preventDefault();
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        tvBtns[(curIdx + delta + tvBtns.length) % tvBtns.length].focus();
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const focusOrder = [
        state.injectedButtons.next,
        state.injectedButtons.prev,
        state.injectedButtons.episodes,
        state.injectedButtons.browse,
      ].filter((b) => b && !b.disabled);
      if (focusOrder.length > 0 && !focusOrder.includes(document.activeElement)) {
        e.preventDefault();
        focusOrder[0].focus();
      }
    }
  }, true);

  // ==================== Restore from URL / Popstate ====================
  async function restoreFromLocation() {
    const params = new URLSearchParams(window.location.search);
    const seriesUrl = params.get('series');
    const epParam = params.get('ep');
    const browseUrl = params.get('browse');

    state.suppressUrlPush = true;
    try {
      if (seriesUrl) {
        const res = await fetch(`/api/series?url=${encodeURIComponent(seriesUrl)}`);
        const data = await res.json();
        if (data.hasMVP && data.episodes && data.episodes.length > 0) {
          const saved = await fetchSeriesHistory(seriesUrl);
          let targetIdx = 0;
          if (epParam) {
            const found = data.episodes.findIndex((e) => String(e.epNum) === String(epParam));
            if (found >= 0) targetIdx = found;
          } else if (saved) {
            targetIdx = Math.min(saved.epIndex || 0, data.episodes.length - 1);
          }
          const resumeSec = saved && saved.epIndex === targetIdx ? (saved.positionSec || 0) : 0;
          startSeries(data, targetIdx, resumeSec);
          return;
        }
      }

      if (browseUrl) {
        els.browseFrame.src = '/proxy?url=' + encodeURIComponent(browseUrl);
      } else {
        els.browseFrame.src = '/proxy?url=' + encodeURIComponent('https://indy-anime.net/');
      }
      switchView('browse');
    } catch (err) {
      debugLog('APP', 'Restore from URL failed', { error: err.message });
    } finally {
      state.suppressUrlPush = false;
    }
  }

  window.addEventListener('popstate', restoreFromLocation);
  restoreFromLocation();
})();
