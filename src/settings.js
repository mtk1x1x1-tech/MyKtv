/* MyKtv 設定：預設值 + 正規化
 * 由 background（module import）、content script、popup、options 共用，
 * 全部以 classic script 形式載入，掛在 globalThis.MyKtvSettings。
 */
(function (g) {
  'use strict';

  const KEY = 'mk:settings';

  /* 內建歌詞來源；options 頁面用這張表產生開關，background 用 key 對應實作 */
  const SOURCE_DEFS = [
    { key: 'lrclib', name: 'LRCLIB', note: '歐美流行歌為主，時間軸品質最好' },
    { key: 'qq', name: 'QQ 音樂', note: '華語歌主力（Referer 由 rules.json 補）' },
    { key: 'netease', name: '網易雲音樂', note: '華語歌主力，會濾掉 credits 行' },
    { key: 'kugou', name: '酷狗音樂', note: '華語歌備援' },
    { key: 'ovh', name: 'lyrics.ovh', note: '純文字英文歌詞（沒有時間軸）' },
    { key: 'youtube', name: 'YouTube 內建字幕', note: '官方 MV 常附中文字幕' }
  ];

  const FONT = {
    size: 40,         // 目前句字級 px
    side: 22,         // 上下句字級 px
    color: '#ffffff', // 一般歌詞顏色
    active: '#ffd24d',// 目前句主色
    active2: '#ff5fa2', // 目前句漸層第二色（與主色相同 = 單色）
    stroke: 2,        // 文字描邊粗細 0-6
    strokeColor: '#000000'
  };

  /* 播放相關開關。預設「完全不接管音訊」，YouTube 走原生播放：
   * 一旦建立 MediaElementSource，音訊就永遠繞道 Web Audio（多一层緩衝 → 聲音比畫面慢），
   * 所以沒有要用的時候不要碰它。使用者拉「去人聲」或按 Key 時才自動接管。 */
  const AUDIO = {
    enabled: false,           // 總開關：接管 <video> 音訊（去人聲／升降 Key 才需要）
    limiter: true,            // 峰值限制器（避免破音）
    smooth: true,             // 參數平滑（拖滑桿不喀啦）
    latency: 'interactive',   // interactive 低延遲 / balanced 平衡 / playback 穩定但慢
    scriptProcessor: false    // 相容模式：強制 ScriptProcessor（主執行緒，較容易卡）
  };

  const DEFAULTS = {
    enabled: true,
    showLyrics: true,         // 畫面上的歌詞圖層（關掉只剩控制面板，完全不動畫面）
    animate: true,            // 逐字上色（關掉 = 每句一次變色，最省資源）
    voice: 0,
    semitones: 0,
    speed: 1,
    toTraditional: true,
    font: Object.assign({}, FONT),
    audio: Object.assign({}, AUDIO),
    sources: { lrclib: true, qq: true, netease: true, kugou: true, ovh: true, youtube: true },
    custom: []
  };

  const clamp = (n, lo, hi, dflt) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return dflt;
    return Math.min(hi, Math.max(lo, v));
  };

  const HEX = /^#[0-9a-f]{6}$/i;
  function color(v, dflt) {
    return HEX.test(String(v || '')) ? String(v).toLowerCase() : dflt;
  }

  function cleanCustom(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const url = String(raw.url || '').trim();
      const name = String(raw.name || '').trim().slice(0, 40);
      if (!url || !name) continue;
      if (!/^https?:\/\//i.test(url)) continue;
      const id = String(raw.id || '').trim() || 'custom-' + (out.length + 1) + '-' + Date.now().toString(36);
      if (seen.has(id)) continue;
      seen.add(id);
      const fmt = ['auto', 'lrc', 'plain', 'json'].includes(raw.format) ? raw.format : 'auto';
      out.push({ id, name, url, format: fmt, enabled: raw.enabled !== false });
      if (out.length >= 12) break;
    }
    return out;
  }

  /* 任何來源（storage、舊版資料）→ 完整、可用、欄位齊全的設定 */
  function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const out = {
      enabled: r.enabled !== false,
      showLyrics: r.showLyrics !== false,
      animate: r.animate !== false,
      voice: clamp(r.voice, 0, 1, DEFAULTS.voice),
      semitones: clamp(r.semitones, -12, 12, 0),
      speed: clamp(r.speed, 0.5, 1.5, 1),
      toTraditional: r.toTraditional !== false,
      font: { size: FONT.size, side: FONT.side, color: FONT.color, active: FONT.active, active2: FONT.active2, stroke: FONT.stroke, strokeColor: FONT.strokeColor },
      sources: Object.assign({}, DEFAULTS.sources),
      custom: cleanCustom(r.custom)
    };

    const f = r.font && typeof r.font === 'object' ? r.font : {};
    out.font.size = Math.round(clamp(f.size, 18, 72, FONT.size));
    out.font.side = Math.round(clamp(f.side, 10, 48, FONT.side));
    out.font.stroke = clamp(f.stroke, 0, 6, FONT.stroke);
    out.font.color = color(f.color, FONT.color);
    out.font.active = color(f.active, FONT.active);
    out.font.active2 = color(f.active2, FONT.active2);
    out.font.strokeColor = color(f.strokeColor, FONT.strokeColor);

    /* 舊版沒有 audio 欄位：那時是「一開頁就接管音訊」，
     * 已經在使用效果的人要維持原行為，沒在用的人（voice=0、Key=0）就留在原生播放。 */
    const a = r.audio && typeof r.audio === 'object' ? r.audio : null;
    const legacyOn = out.voice > 0.001 || Math.abs(out.semitones) > 0.001;
    out.audio = {
      enabled: a ? a.enabled === true : legacyOn,
      limiter: a ? a.limiter !== false : AUDIO.limiter,
      smooth: a ? a.smooth !== false : AUDIO.smooth,
      latency: a && ['interactive', 'balanced', 'playback'].includes(a.latency) ? a.latency : AUDIO.latency,
      scriptProcessor: a ? a.scriptProcessor === true : AUDIO.scriptProcessor
    };

    if (r.sources && typeof r.sources === 'object') {
      for (const d of SOURCE_DEFS) out.sources[d.key] = r.sources[d.key] !== false;
    }
    return out;
  }

  async function load() {
    const got = await g.chrome.storage.local.get(KEY);
    return normalize(got && got[KEY]);
  }

  /* 只覆蓋傳進來的欄位，font / sources / audio 做深層合併（避免把其他欄位洗回預設） */
  async function save(patch) {
    const cur = await load();
    const p = patch || {};
    const mix = Object.assign({}, cur, p);
    if (p.font) mix.font = Object.assign({}, cur.font, p.font);
    if (p.sources) mix.sources = Object.assign({}, cur.sources, p.sources);
    if (p.audio) mix.audio = Object.assign({}, cur.audio, p.audio);
    const next = normalize(mix);
    await g.chrome.storage.local.set({ [KEY]: next });
    return next;
  }

  g.MyKtvSettings = { KEY, DEFAULTS, FONT, AUDIO, SOURCE_DEFS, normalize, load, save, clamp, color };
})(typeof globalThis !== 'undefined' ? globalThis : this);
