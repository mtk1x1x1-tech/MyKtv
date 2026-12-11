/* MyKtv content script —— 導覽偵測、歌詞載入/快取、字幕同步、控制面板 */
(function () {
  'use strict';

  const LRC = window.MyKtvLRC;
  const OVERLAY = window.MyKtvOverlay;
  const SET = window.MyKtvSettings;
  const HAN = window.MyKtvHan;
  if (!LRC || !OVERLAY) return;

  const KEY_SETTINGS = 'mk:settings';
  const keyOffset = (id) => 'mk:offset:' + id;
  const keyLyrics = (id) => 'mk:lyrics:' + id;

  const S = {
    videoId: null,
    enabled: true,
    showLyrics: true,
    animate: true,
    suspended: false,
    voice: 0,
    semitones: 0,
    speed: 1,
    speedApplied: false,
    offset: 0,
    lines: [],
    entry: null,
    overlay: null,
    settings: null,
    raf: 0,
    lastIdx: -2,
    status: '',
    statusKind: '',
    statusSub: '',
    audio: null,
    audioCfg: { enabled: false, limiter: true, smooth: true, latency: 'interactive', scriptProcessor: false },
    audioText: '',
    audioKind: '',
    loading: false,
    mountTimer: 0
  };

  /* ---------------- 工具 ---------------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function getVideoId() {
    try {
      const u = new URL(location.href);
      if (!u.pathname.startsWith('/watch')) return null;
      return u.searchParams.get('v');
    } catch (e) {
      return null;
    }
  }

  function getVideoEl() {
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function getPlayerEl() {
    return document.querySelector('#movie_player') || (getVideoEl() || {}).parentElement || null;
  }

  function getMeta() {
    const t = document.querySelector('ytd-watch-metadata h1 yt-formatted-string, h1.ytd-watch-metadata');
    let title = t ? t.textContent.trim() : '';
    if (!title) title = document.title.replace(/\s*-\s*YouTube\s*$/, '').trim();
    const ch = document.querySelector('ytd-video-owner-renderer ytd-channel-name a, #owner #channel-name a');
    const channel = ch ? ch.textContent.trim() : '';
    const v = getVideoEl();
    return { title, channel, duration: v && Number.isFinite(v.duration) ? v.duration : 0 };
  }

  async function storageGet(keys) {
    return new Promise((res) => chrome.storage.local.get(keys, res));
  }
  async function storageSet(obj) {
    return new Promise((res) => chrome.storage.local.set(obj, res));
  }

  async function sendBg(msg) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  /* ---------------- YouTube 原生字幕軌 ---------------- */
  let capSeq = 0;
  const capWaiters = new Map();

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.__myktv !== 1 || d.type !== 'captions') return;
    const w = capWaiters.get(d.reqId);
    if (!w) return;
    capWaiters.delete(d.reqId);
    w(d.tracks || []);
  });

  function askCaptionTracks(timeout) {
    const reqId = ++capSeq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (capWaiters.delete(reqId)) resolve([]);
      }, timeout || 2500);
      capWaiters.set(reqId, (tracks) => {
        clearTimeout(timer);
        resolve(tracks);
      });
      window.postMessage({ __myktv: 1, type: 'captions', reqId }, '*');
    });
  }

  const SOURCE_LABEL = {
    lrclib: 'LRCLIB',
    qq: 'QQ音樂',
    netease: '網易雲',
    kugou: '酷狗',
    ovh: 'lyrics.ovh',
    youtube: 'YouTube 字幕',
    shared: '分享碼',
    manual: '手動匯入',
    none: '無'
  };

  /* ---------------- 音訊管線控制 ---------------- */
  /* 一律把完整設定送進 MAIN world：bridge 自己決定要不要接管音訊。
   * enabled=false 時它連 MediaElementSource 都不建立 → YouTube 走原生播放。 */
  function pushAudio() {
    const a = S.audioCfg || {};
    window.postMessage(
      {
        __myktv: 1,
        type: 'config',
        enabled: a.enabled === true && S.enabled !== false && !S.suspended,
        vocal: S.voice,
        semitones: S.semitones,
        limiter: a.limiter !== false,
        smooth: a.smooth !== false,
        latency: a.latency || 'interactive',
        sp: a.scriptProcessor === true
      },
      '*'
    );
  }

  /* 使用者拉去人聲／按 Key 就是在要求效果 → 自動接管音訊 */
  function wantAudio() {
    if (!S.audioCfg || S.audioCfg.enabled) return;
    S.audioCfg.enabled = true;
    saveSettings();
  }

  function applyLyricsVisible() {
    if (!S.overlay) return;
    const on = S.showLyrics !== false && S.enabled;
    S.overlay.wrap.classList.toggle('hide-lyrics', !on);
  }

  function applySpeed() {
    const v = getVideoEl();
    if (!v) return;
    /* 速度 1.00 時完全不碰 playbackRate：沒有要變速就別干預 YouTube 自己的播放 */
    if (Math.abs(S.speed - 1) < 0.001) {
      if (S.speedApplied) {
        try {
          v.playbackRate = 1;
        } catch (e) {}
        S.speedApplied = false;
      }
      return;
    }
    try {
      v.preservesPitch = true;
      v.playbackRate = S.speed;
      S.speedApplied = true;
    } catch (e) {}
  }

  /* ---------------- 設定 ---------------- */
  function applySettings(s) {
    const v = s && typeof s === 'object' ? s : {};
    S.settings = v;
    if (typeof v.enabled === 'boolean') S.enabled = v.enabled;
    if (typeof v.showLyrics === 'boolean') S.showLyrics = v.showLyrics;
    if (typeof v.animate === 'boolean') S.animate = v.animate;
    if (typeof v.voice === 'number') S.voice = v.voice;
    if (typeof v.semitones === 'number') S.semitones = v.semitones;
    if (typeof v.speed === 'number') S.speed = v.speed;
    if (v.audio && typeof v.audio === 'object') S.audioCfg = Object.assign({}, S.audioCfg, v.audio);
  }

  async function loadSettings() {
    const got = await storageGet([KEY_SETTINGS]);
    applySettings(SET ? SET.normalize(got[KEY_SETTINGS]) : (got[KEY_SETTINGS] || {}));
  }

  let saveTimer = 0;
  function saveSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const patch = {
        enabled: S.enabled,
        showLyrics: S.showLyrics !== false,
        animate: S.animate !== false,
        voice: S.voice,
        semitones: S.semitones,
        speed: S.speed,
        audio: Object.assign({}, S.audioCfg)
      };
      if (SET) SET.save(patch).catch(() => {});
      else storageSet({ [KEY_SETTINGS]: patch });
    }, 300);
  }

  /* 後台（options 頁）改設定時即時套用 */
  function watchSettings() {
    if (!chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[KEY_SETTINGS]) return;
      const next = SET ? SET.normalize(changes[KEY_SETTINGS].newValue) : changes[KEY_SETTINGS].newValue;
      if (!next) return;
      const prev = S.settings || {};
      const scriptChanged = (prev.toTraditional !== false) !== (next.toTraditional !== false);
      const fontChanged = JSON.stringify(prev.font || null) !== JSON.stringify(next.font || null);
      const audioChanged =
        prev.voice !== next.voice ||
        prev.semitones !== next.semitones ||
        prev.enabled !== next.enabled ||
        JSON.stringify(prev.audio || null) !== JSON.stringify(next.audio || null);
      const speedChanged = prev.speed !== next.speed;

      applySettings(next);
      if (speedChanged) applySpeed();
      if (audioChanged) pushAudio();
      syncPanel();
      if (S.overlay && fontChanged) S.overlay.setStyle(next.font);
      if (scriptChanged && S.entry) {
        S.lines = entryToLines(S.entry, getMeta().duration);
        S.lastIdx = -2;
        if (S.overlay) S.overlay.setLyrics(S.lines);
        syncPanel();
      }
    });
  }

  /* 簡體 → 繁體（只影響畫面，原始歌詞與分享碼不動） */
  function toDisplay(text) {
    if (!HAN || !S.settings || S.settings.toTraditional === false) return String(text || '');
    return HAN.toTrad(String(text || ''));
  }

  let offsetTimer = 0;
  function saveOffset() {
    if (!S.videoId) return;
    clearTimeout(offsetTimer);
    offsetTimer = setTimeout(() => {
      storageSet({ [keyOffset(S.videoId)]: Number(S.offset.toFixed(2)) });
    }, 300);
  }

  /* ---------------- 覆蓋層 ---------------- */
  function ensureOverlay() {
    const player = getPlayerEl();
    if (!player) return null;
    if (S.overlay && S.overlay.host.parentElement === player) return S.overlay;

    if (S.overlay) S.overlay.destroy();
    S.overlay = OVERLAY.create({
      onOffset: (d) => {
        S.offset = Math.round((S.offset + d) * 10) / 10;
        syncPanel();
        saveOffset();
      },
      onResetOffset: () => {
        S.offset = 0;
        syncPanel();
        saveOffset();
      },
      onKey: (d, reset) => {
        S.semitones = reset ? 0 : Math.max(-12, Math.min(12, S.semitones + d));
        if (S.semitones !== 0) wantAudio();
        syncPanel();
        pushAudio();
        saveSettings();
      },
      onSpeed: (v) => {
        S.speed = Math.max(0.5, Math.min(1.5, v));
        applySpeed();
        syncPanel();
        saveSettings();
      },
      onVocal: (v) => {
        S.voice = Math.max(0, Math.min(1, v));
        if (S.voice > 0.001) wantAudio();
        pushAudio();
        syncPanel();
        saveSettings();
      },
      /* 「效果歸零」：去人聲與 Key 一起回到 0，回到 bit-exact 直通 */
      onResetFx: () => {
        S.voice = 0;
        S.semitones = 0;
        pushAudio();
        syncPanel();
        saveSettings();
      },
      onRefetch: () => {
        const meta = getMeta();
        loadLyrics(S.videoId, meta, true);
      },
      onImport: (raw) => handleImport(raw),
      onImportFile: (file) => importFile(file),
      onSearch: (q) => doSearch(q),
      onPick: (cand) => pickCandidate(cand),
      onShare: () => share(),
      /* 面板上的播放開關：改完立刻套用，並寫回設定 */
      onAudio: (patch) => {
        S.audioCfg = Object.assign({}, S.audioCfg, patch || {});
        saveSettings();
        pushAudio();
        syncPanel();
      },
      onShowLyrics: (on) => {
        S.showLyrics = on !== false;
        saveSettings();
        syncPanel();
      },
      onAnimate: (on) => {
        S.animate = on !== false;
        saveSettings();
        syncPanel();
      },
      onSuspend: (on) => {
        if (on) suspendAll();
        else resumeAll();
      }
    });

    player.appendChild(S.overlay.host);
    if (SET) S.overlay.setStyle((S.settings || SET.normalize(null)).font);
    S.overlay.setLyrics(S.lines);
    syncPanel();
    return S.overlay;
  }

  function syncPanel() {
    if (!S.overlay) return;
    S.overlay.setValues({
      offset: S.offset,
      semitones: S.semitones,
      speed: S.speed,
      vocal: S.voice,
      active: S.enabled && S.lines.length > 0
    });
    S.overlay.setAudio(Object.assign({}, S.audioCfg, { lyrics: S.showLyrics !== false, animate: S.animate !== false }));
    S.overlay.setAnimate(S.animate !== false);
    if (S.status) S.overlay.setStatus(S.status, S.statusKind || '', S.statusSub || '');
    paintAudioInfo();
    applyLyricsVisible();
  }

  /* 面板上的音訊狀態（原生 / 接管 / 延遲 / 需要重新整理） */
  function paintAudioInfo() {
    if (!S.overlay) return;
    if (S.suspended) {
      S.overlay.setAudioInfo('全部暫停中：外掛不做任何事，播放完全走原生', '');
      return;
    }
    const a = S.audioCfg || {};
    const st = S.audio || {};
    if (S.enabled === false) {
      S.overlay.setAudioInfo('KTV 模式關閉｜音訊走原生播放', '');
      return;
    }
    if (!a.enabled) {
      S.overlay.setAudioInfo('原生播放（未接管音訊）' + (S.voice > 0.001 || S.semitones ? '｜記得按「接管中」效果才會生效' : ''), '');
      return;
    }
    /* 目前實際套用的效果。這行很重要：很多人以為「只是按了接管」，
     * 其實去人聲／Key 的值還留著，一接管就直接套上去了。 */
    const fx = [];
    if (S.voice > 0.001) fx.push('去人聲' + Math.round(S.voice * 100) + '%');
    if (Math.abs(S.semitones) > 0.001) fx.push('Key' + (S.semitones > 0 ? '+' : '') + S.semitones);
    if (!fx.length) {
      S.overlay.setAudioInfo('已接管 · 直通（沒有套用任何效果，聲音應與原生相同）', '');
      return;
    }
    const parts = [];
    parts.push((st.mode === 'dsp' ? 'DSP · ' : st.mode === 'bypass' ? '直通 · ' : '等待播放器 · ') + fx.join('・'));
    parts.push((st.sp ? 'ScriptProcessor' : 'Worklet') + (st.sampleRate ? ' ' + Math.round(st.sampleRate / 1000) + 'k' : ''));
    if (st.latency != null) parts.push(st.latency + 'ms');
    let text = parts.join(' · ');
    if (st.state === 'suspended') text += '｜已暫停，點一下播放器恢復';
    if (st.needReload) {
      S.overlay.setAudioInfo(text + '｜延遲模式要重新整理 YouTube 分頁才會生效', 'warn');
      return;
    }
    if (st.error || st.reason) {
      S.overlay.setAudioInfo(text + '｜' + (st.error || st.reason), 'err');
      return;
    }
    S.overlay.setAudioInfo(text, '');
  }

  function setStatus(text, kind, sub) {
    S.status = text;
    S.statusKind = kind || '';
    S.statusSub = sub || '';
    if (S.overlay) S.overlay.setStatus(S.status, S.statusKind, S.statusSub);
  }

  /* ---------------- 全部暫停（只用原生播放）---------------- */
  function suspendAll() {
    S.suspended = true;
    if (S.raf) cancelAnimationFrame(S.raf);
    S.raf = 0;
    if (S.overlay) {
      S.overlay.setLyrics([]);
      S.overlay.setSuspended(true);
      S.overlay.setPerf('已暫停：外掛沒有每幀工作');
    }
    pushAudio();
    syncPanel();
  }

  function resumeAll() {
    S.suspended = false;
    perfLast = 0;
    perfT = 0;
    perfF = 0;
    perfSlow = 0;
    if (S.overlay) {
      S.overlay.setSuspended(false);
      S.overlay.setLyrics(S.lines);
    }
    if (!S.raf) loop();
    pushAudio();
    syncPanel();
    if (S.enabled && !S.lines.length && S.videoId) loadLyrics(S.videoId, getMeta(), false);
  }

  /* ---------------- 歌詞 ---------------- */
  function entryToLines(entry, duration) {
    if (!entry) return [];
    let lines = null;
    if (entry.synced) {
      const parsed = LRC.parse(entry.synced);
      if (parsed.lines.length) lines = parsed.lines;
    }
    if (!lines && entry.plain) {
      const parsed = LRC.parse(entry.plain);
      lines = parsed.lines.length ? parsed.lines : LRC.fromPlain(entry.plain, duration).lines;
    }
    if (!lines && Array.isArray(entry.lines) && entry.lines.length) lines = entry.lines;
    if (!lines || !lines.length) return [];
    /* 顯示前才做簡→繁，切換設定不必重新抓歌詞 */
    return S.settings && S.settings.toTraditional === false
      ? lines
      : lines.map((l) => Object.assign({}, l, { text: toDisplay(l.text) }));
  }

  function showCandidates(list) {
    if (!S.overlay) return;
    S.overlay.setCandidates(list || [], (cand) => pickCandidate(cand));
    if (list && list.length) S.overlay.setPanelOpen(true);
  }

  /* 一份歌詞進來時，狀態列只講三件事：幾行、怎麼來的、是不是這首歌。
   * 自動比對但與影片標題對不上 → 紅色警告 + 直接把面板打開，不讓它靜靜地錯。 */
  function presentEntry(entry, meta, opts) {
    const o = opts || {};
    const lines = entryToLines(entry, meta.duration);
    S.entry = entry;
    S.lines = lines;
    S.lastIdx = -2;
    if (S.overlay) {
      S.overlay.setLyrics(lines);
      if (lines.length) S.overlay.setCandidates([], null);
    }
    if (!lines.length) return false;

    const src = entry.sourceName || SOURCE_LABEL[entry.source] || entry.source || '?';
    const pick = entry.pick || 'auto';
    const origin =
      pick === 'manual' ? '手動匯入'
        : pick === 'shared' ? '分享碼'
          : pick === 'pick' ? '手動選擇'
            : pick === 'captions' ? 'YouTube 字幕'
              : o.cached ? src + '・快取'
                : src;

    const head = `歌詞 ${lines.length} 行 · ${origin}`;
    const who = entry.matched
      ? `${entry.matched.artistName || '?'} — ${entry.matched.trackName || '?'}`
      : '';
    const noTiming = !entry.synced && entry.plain ? '無時間軸，已平均分佈' : '';
    const sub = [who, noTiming].filter(Boolean).join('・');

    if (entry.suspect) {
      const why = entry.reason || '歌名／歌手與影片標題對不上';
      setStatus('⚠ ' + head, 'err', why + (sub ? '・' + sub : '') + '｜按「重新抓取」換一份');
      if (S.overlay) S.overlay.setPanelOpen(true);
    } else if (pick === 'manual' || pick === 'shared' || pick === 'pick') {
      setStatus(head, 'ok', sub);
    } else {
      setStatus(head, '', sub);
    }
    syncPanel();
    return true;
  }

  async function loadLyrics(videoId, meta, force) {
    S.loading = true;
    setStatus('正在比對歌詞…');
    if (!meta.duration) {
      // 等 metadata 出現，抓歌詞需要長度比對
      for (let i = 0; i < 20 && !meta.duration; i++) {
        await sleep(300);
        meta = Object.assign(meta, getMeta());
      }
    }

    const res = await sendBg({
      type: 'lyrics.get',
      videoId,
      title: meta.title,
      channel: meta.channel,
      duration: meta.duration,
      force: !!force
    });
    if (S.videoId !== videoId) return;

    if (!res || !res.ok) {
      S.loading = false;
      setStatus('歌詞抓取失敗：' + ((res && res.error) || '未知錯誤'), 'err');
      return;
    }

    let entry = res.data;
    let lines = entryToLines(entry, meta.duration);

    // 四個歌詞庫都摃龜 → 用影片自己的字幕（官方 MV 常附中文字幕）
    const captionsOn = !S.settings || !S.settings.sources || S.settings.sources.youtube !== false;
    if (!lines.length && captionsOn) {
      const tracks = await askCaptionTracks(2500);
      if (S.videoId !== videoId) return;
      const track = tracks && tracks[0];
      if (track && track.url) {
        setStatus('改用 YouTube 內建字幕（' + (track.name || track.lang || '') + '）…');
        const cap = await sendBg({ type: 'lyrics.captions', videoId, url: track.url });
        if (S.videoId !== videoId) return;
        if (cap && cap.ok && cap.data) {
          entry = cap.data;
          lines = entryToLines(entry, meta.duration);
        }
      }
    }

    S.loading = false;
    if (presentEntry(entry, meta, { cached: !!entry.cached })) return;

    // 完全找不到 → 列出各來源的候選，讓使用者點一首（這就是「保證抓得到」的保底）
    S.lines = [];
    if (S.overlay) S.overlay.setLyrics([]);
    const cands = entry.candidates || [];
    if (cands.length) {
      showCandidates(cands);
      setStatus(`自動比對沒把握，已列出 ${cands.length} 個候選（或改關鍵字重搜、匯入 LRC）。`, 'err');
    } else {
      setStatus('網路歌詞庫與 YouTube 字幕都沒有結果。可改關鍵字「搜尋」、匯入 LRC，或選 .lrc 檔。', 'err');
    }
    if (S.overlay) S.overlay.setPanelOpen(true);
    syncPanel();
  }

  async function doSearch(q) {
    if (!S.videoId) return;
    const meta = getMeta();
    setStatus('搜尋歌詞中…');
    const res = await sendBg({
      type: 'lyrics.search',
      videoId: S.videoId,
      title: meta.title,
      channel: meta.channel,
      duration: meta.duration,
      q: q || ''
    });
    if (!res || !res.ok) {
      setStatus('搜尋失敗：' + ((res && res.error) || '未知錯誤'), 'err');
      return;
    }
    const list = (res.data && res.data.candidates) || [];
    const bad = list.filter((c) => c.ok === false).length;
    showCandidates(list);
    setStatus(
      list.length ? `找到 ${list.length} 個候選，點一個套用。` : '沒有候選，換個關鍵字（歌名 歌手）。',
      list.length ? 'ok' : 'err',
      bad ? `⚠ ${bad} 個和影片標題不符（標紅色，滑過去看原因）` : ''
    );
  }

  async function pickCandidate(cand) {
    if (!S.videoId || !cand) return;
    const meta = getMeta();
    setStatus(`正在從 ${cand.sourceName || cand.source} 取歌詞…`);
    const res = await sendBg({
      type: 'lyrics.pick',
      videoId: S.videoId,
      source: cand.source,
      ref: cand.ref,
      title: meta.title,
      channel: meta.channel,
      duration: meta.duration,
      trackName: cand.trackName,
      artistName: cand.artistName
    });
    if (!res || !res.ok) {
      setStatus('取歌詞失敗：' + ((res && res.error) || '未知錯誤'), 'err');
      return;
    }
    presentEntry(res.data, meta, {});
  }

  function importFile(file) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setStatus('檔案太大（>2MB），請確認是 .lrc 歌詞檔。', 'err');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => handleImport(String(reader.result || ''));
    reader.onerror = () => setStatus('讀取檔案失敗。', 'err');
    reader.readAsText(file, 'utf-8');
  }

  function handleImport(raw) {
    const text = String(raw || '').trim();
    if (!text || !S.videoId) return;

    // 1) 分享碼
    if (text.startsWith('MK1.') || /^[A-Za-z0-9_-]{40,}$/.test(text)) {
      try {
        const obj = LRC.decodeShare(text);
        applyShare(obj);
        return;
      } catch (e) {
        if (text.startsWith('MK1.')) {
          setStatus('分享碼解析失敗：' + e.message, 'err');
          return;
        }
      }
    }

    // 2) LRC 文字（貼上或 .lrc 檔）
    const parsed = LRC.parse(text);
    const meta = getMeta();
    const entry = {
      videoId: S.videoId,
      source: 'manual',
      sourceName: '手動匯入',
      fetchedAt: Date.now(),
      pick: 'manual',
      matched: null,
      synced: parsed.lines.length ? text : '',
      plain: parsed.lines.length ? '' : text
    };
    storageSet({ [keyLyrics(S.videoId)]: entry });
    S.entry = entry;
    S.lines = entryToLines(entry, meta.duration);
    S.lastIdx = -2;
    if (S.overlay) {
      S.overlay.setLyrics(S.lines);
      S.overlay.setCandidates([], null);
    }
    const noTiming = !parsed.lines.length ? '（沒有時間軸，已平均分佈）' : '';
    setStatus(`已匯入 ${S.lines.length} 行歌詞${noTiming}。`, S.lines.length ? 'ok' : 'err');
    syncPanel();
  }

  async function share() {
    if (!S.videoId) return;
    const payload = {
      v: 1,
      id: S.videoId,
      t: (getMeta().title || '').slice(0, 120),
      o: Number(S.offset.toFixed(2)),
      k: S.semitones,
      s: Number(S.speed.toFixed(2)),
      r: Number(S.voice.toFixed(2))
    };
    if (S.entry && S.entry.synced) payload.lrc = S.entry.synced;
    else if (S.lines.length) payload.lrc = S.lines.map((l) => `[${LRC.fmtTime(l.t)}]${l.text}`).join('\n');

    const code = LRC.encodeShare(payload);
    try {
      await navigator.clipboard.writeText(code);
      setStatus(`分享碼已複製（${code.length} 字元），貼給朋友在「匯入」使用。`, 'ok');
    } catch (e) {
      setStatus('無法寫入剪貼簿，請從面板「匯入」欄位手動複製。', 'err');
      if (S.overlay) S.overlay.setPanelOpen(true);
    }
  }

  function applyShare(obj) {
    if (!obj || typeof obj !== 'object') return;
    const otherVideo = !!(obj.id && S.videoId && obj.id !== S.videoId);
    if (typeof obj.o === 'number') S.offset = obj.o;
    if (typeof obj.k === 'number') S.semitones = Math.max(-12, Math.min(12, obj.k));
    if (typeof obj.s === 'number') S.speed = Math.max(0.5, Math.min(1.5, obj.s));
    if (typeof obj.r === 'number') S.voice = Math.max(0, Math.min(1, obj.r));
    if (typeof obj.lrc === 'string' && obj.lrc.trim() && S.videoId) {
      const entry = {
        videoId: S.videoId,
        source: 'shared',
        sourceName: '分享碼',
        fetchedAt: Date.now(),
        pick: 'shared',
        matched: null,
        synced: obj.lrc,
        plain: ''
      };
      storageSet({ [keyLyrics(S.videoId)]: entry });
      S.entry = entry;
      S.lines = entryToLines(entry, getMeta().duration);
      S.lastIdx = -2;
      if (S.overlay) {
        S.overlay.setLyrics(S.lines);
        S.overlay.setCandidates([], null);
      }
    }
    pushAudio();
    applySpeed();
    saveSettings();
    saveOffset();
    syncPanel();
    if (otherVideo) {
      setStatus('注意：這個分享碼來自另一支影片（' + obj.id + '），仍套用其歌詞與參數。', 'err');
    } else {
      setStatus('已套用分享碼（字幕 ' + S.lines.length + ' 行）。', 'ok');
    }
  }

  /* ---------------- 同步顯示 ---------------- */
  function render() {
    if (!S.overlay) return;
    const v = getVideoEl();
    if (!v) return;

    if (!S.enabled || !S.lines.length) {
      if (S.lastIdx !== -3) {
        S.overlay.show(-1, 0);
        S.lastIdx = -3;
      }
      return;
    }

    const t = v.currentTime + S.offset;
    const at = LRC.progressAt(S.lines, t);
    S.overlay.show(at.idx, at.progress);
    S.lastIdx = at.idx;
  }

  let lastRender = 0;
  let perfT = 0;
  let perfF = 0;
  let perfSlow = 0;
  let perfLast = 0;

  function loop() {
    /* 全部暫停：連 rAF 都不排，頁面上完全沒有外掛的每幀工作 */
    if (S.suspended) {
      S.raf = 0;
      return;
    }
    S.raf = requestAnimationFrame(loop);

    const now = performance.now();
    /* rAF 實際被呼叫的頻率＝瀏覽器真的給得出的幀數；掉幀會先反映在這裡 */
    if (!perfLast) {
      perfLast = now;
      perfT = now;
    } else {
      perfF++;
      if (now - perfLast > 40) perfSlow++;
      perfLast = now;
    }
    if (now - perfT >= 1000) {
      const fps = perfT ? Math.round((perfF * 1000) / (now - perfT)) : 0;
      if (S.overlay) {
        S.overlay.setPerf(fps + ' fps ｜ 慢幀 ' + perfSlow + ' 次/秒', fps < 45);
      }
      perfT = now;
      perfF = 0;
      perfSlow = 0;
    }

    /* 分頁在背景、或字幕圖層被關掉時不必每幀算：省下的 CPU 就是播放的順暢度 */
    if (document.hidden) return;
    if (!S.showLyrics) return;
    /* 逐字上色每秒更新 30 次就夠順，沒必要跟影片搶 60fps */
    if (now - lastRender < 30) return;
    lastRender = now;
    render();
  }

  /* ---------------- 導覽 ---------------- */
  async function onNavigate() {
    const id = getVideoId();
    if (!id) {
      S.videoId = null;
      S.lines = [];
      if (S.overlay) S.overlay.setLyrics([]);
      return;
    }
    if (id === S.videoId) return;

    S.videoId = id;
    S.lines = [];
    S.entry = null;
    S.lastIdx = -2;
    S.offset = 0;

    ensureOverlay();
    if (S.overlay) {
      S.overlay.setLyrics([]);
      S.overlay.setTitle(getMeta().title);
    }

    const got = await storageGet([keyOffset(id)]);
    const off = got[keyOffset(id)];
    if (typeof off === 'number') S.offset = off;

    pushAudio();
    applySpeed();
    syncPanel();

    if (!S.enabled) {
      setStatus('KTV 模式已關閉（點 KTV 徽章或到擴充功能面板開啟）');
      return;
    }
    if (S.suspended) {
      setStatus('全部暫停中：點畫面上的 KTV 徽章即可恢復');
      return;
    }
    await loadLyrics(id, getMeta(), false);
  }

  /* ---------------- 啟動 ---------------- */
  async function boot() {
    await loadSettings();
    watchSettings();
    ensureOverlay();
    pushAudio();
    applySpeed();
    await onNavigate();

    loop();

    // SPA 導覽
    document.addEventListener('yt-navigate-finish', () => {
      setTimeout(onNavigate, 60);
    });
    window.addEventListener('yt-page-data-updated', () => setTimeout(onNavigate, 60));
    let lastHref = location.href;
    setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        onNavigate();
      }
      ensureOverlay();
    }, 1200);

    // 播放器重建（全螢幕切換、劇院模式）
    document.addEventListener('fullscreenchange', () => setTimeout(ensureOverlay, 120));

    // 快捷鍵
    document.addEventListener(
      'keydown',
      (e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === '[' || e.code === 'BracketLeft') {
          S.offset = Math.round((S.offset - 0.1) * 10) / 10;
        } else if (e.key === ']' || e.code === 'BracketRight') {
          S.offset = Math.round((S.offset + 0.1) * 10) / 10;
        } else if (e.key === 'ArrowUp') {
          S.semitones = Math.min(12, S.semitones + 1);
          pushAudio();
        } else if (e.key === 'ArrowDown') {
          S.semitones = Math.max(-12, S.semitones - 1);
          pushAudio();
        } else {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        syncPanel();
        saveOffset();
        saveSettings();
      },
      true
    );

    // 播放器速度可能被 YouTube 改寫，有升降速時定期補回（速度 1.00 時不干預）
    setInterval(() => {
      if (Math.abs(S.speed - 1) < 0.001) return;
      const v = getVideoEl();
      if (v && Math.abs(v.playbackRate - S.speed) > 0.001) {
        try {
          v.playbackRate = S.speed;
        } catch (e) {}
      }
    }, 2500);

    // 回報目前狀態給 popup
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'mk:state') {
        sendResponse({
          ok: true,
          videoId: S.videoId,
          lines: S.lines.length,
          offset: S.offset,
          semitones: S.semitones,
          speed: S.speed,
          voice: S.voice,
          enabled: S.enabled,
          status: S.status,
          statusKind: S.statusKind || '',
          suspect: !!(S.entry && S.entry.suspect),
          source: S.entry ? S.entry.sourceName || SOURCE_LABEL[S.entry.source] || '' : '',
          title: getMeta().title
        });
        return false;
      }
      if (msg.type === 'mk:set') {
        const p = msg.patch || {};
        if (typeof p.enabled === 'boolean') S.enabled = p.enabled;
        if (typeof p.showLyrics === 'boolean') S.showLyrics = p.showLyrics;
        if (typeof p.animate === 'boolean') S.animate = p.animate;
        if (typeof p.semitones === 'number') S.semitones = Math.max(-12, Math.min(12, p.semitones));
        if (typeof p.speed === 'number') S.speed = Math.max(0.5, Math.min(1.5, p.speed));
        if (typeof p.voice === 'number') S.voice = Math.max(0, Math.min(1, p.voice));
        if (p.audio && typeof p.audio === 'object') S.audioCfg = Object.assign({}, S.audioCfg, p.audio);
        if (typeof p.offsetDelta === 'number') S.offset = Math.round((S.offset + p.offsetDelta) * 10) / 10;
        // popup 調效果時自動接管音訊（除非明確要求關閉）
        if (!(p.audio && p.audio.enabled === false) && (S.voice > 0.001 || S.semitones !== 0)) wantAudio();
        pushAudio();
        applySpeed();
        saveSettings();
        saveOffset();
        syncPanel();
        if (S.enabled && !S.lines.length && S.videoId) loadLyrics(S.videoId, getMeta(), false);
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === 'mk:refetch') {
        if (S.videoId) loadLyrics(S.videoId, getMeta(), true);
        sendResponse({ ok: true });
        return false;
      }
    });

    // 頁面音訊狀態（供除錯）
    window.addEventListener('message', (e) => {
      if (e.source !== window) return;
      const d = e.data;
      if (!d || d.__myktv !== 1 || d.type !== 'status') return;
      S.audio = d;
      paintAudioInfo();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
