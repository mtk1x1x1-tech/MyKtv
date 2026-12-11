/* MyKtv - LRC 解析 / 標題解析 / 分享碼（classic script，與 content.js 共用隔離世界全域） */
(function (global) {
  'use strict';

  const TS_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const TAG_RE = /^\[(ar|ti|al|by|offset|length|re|ve)\s*:(.*)\]$/i;
  const WORD_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

  function toSec(min, sec, frac) {
    let f = 0;
    if (frac != null) f = frac.length === 3 ? Number(frac) / 1000 : Number(frac) / 100;
    return Number(min) * 60 + Number(sec) + f;
  }

  /* LRC 文字 -> { lines:[{t,text}], offsetMs, meta } */
  function parse(text) {
    const out = { lines: [], offsetMs: 0, meta: {} };
    if (!text || typeof text !== 'string') return out;

    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;

      const tag = line.match(TAG_RE);
      if (tag) {
        const key = tag[1].toLowerCase();
        const val = tag[2].trim();
        out.meta[key] = val;
        if (key === 'offset') {
          const n = Number(val.replace(/[^\d+-]/g, ''));
          if (Number.isFinite(n)) out.offsetMs = n;
        }
        continue;
      }

      const stamps = [];
      TS_RE.lastIndex = 0;
      let m;
      while ((m = TS_RE.exec(line)) !== null) stamps.push(toSec(m[1], m[2], m[3]));
      if (!stamps.length) continue;

      let body = line.replace(TS_RE, '').trim();

      // 逐字時間軸（enhanced LRC）：保留文字，時間用於最細的時間點
      const words = [];
      WORD_RE.lastIndex = 0;
      let w;
      while ((w = WORD_RE.exec(body)) !== null) {
        words.push({ at: toSec(w[1], w[2], w[3]), index: w.index });
      }
      const plain = body.replace(WORD_RE, '').trim();

      for (const t of stamps) {
        out.lines.push({ t, text: plain === '' ? '' : body.replace(WORD_RE, '').trim() });
      }
    }

    out.lines = out.lines
      .filter((l) => l.text !== '')
      .sort((a, b) => a.t - b.t);

    // 同時間點去重
    const dedup = [];
    for (const l of out.lines) {
      if (dedup.length && Math.abs(dedup[dedup.length - 1].t - l.t) < 0.02) continue;
      dedup.push(l);
    }
    out.lines = dedup;
    return out;
  }

  /* 純文字歌詞（無時間） -> 平均分佈的假時間軸（僅供手動微調起點用） */
  function fromPlain(text, duration) {
    const rows = String(text || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!rows.length) return { lines: [], offsetMs: 0, meta: {} };
    const start = 1;
    const end = Math.max(duration || 0, start + rows.length * 2.2) - 1;
    const step = (end - start) / rows.length;
    return {
      lines: rows.map((t, i) => ({ t: +(start + i * step).toFixed(2), text: t })),
      offsetMs: 0,
      meta: { generated: 'plain' }
    };
  }

  /* KTV 變色：目前這句、以及「這句到下句」之間的時間比例
   * 變色一定要用「當下這句 → 下一句」的實際間隔，否則每句都一樣快，就沒有 KTV 感覺。
   * 最後一句沒有下一句，用 5 秒估算；間奏等超長間隔上限 8 秒（避免變色爬得像壞掉）。 */
  const FILL_GUESS = 5;
  const FILL_MAX = 8;
  function progressAt(lines, t) {
    if (!Array.isArray(lines) || !lines.length) return { idx: -1, progress: 0, span: 0 };
    let lo = 0;
    let hi = lines.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= t) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (idx < 0) return { idx: -1, progress: 0, span: 0 };
    const start = lines[idx].t;
    const end = idx + 1 < lines.length ? lines[idx + 1].t : start + FILL_GUESS;
    let span = Math.max(0.05, end - start);
    if (span > FILL_MAX) span = FILL_MAX;
    const p = (t - start) / span;
    return { idx, progress: p < 0 ? 0 : p > 1 ? 1 : p, span };
  }

  /* YouTube 標題 -> { artist, track } */
  function cleanTitle(s) {
    let out = String(s || '')
      .replace(/\s+/g, ' ')
      .trim();
    out = out.replace(/[（(\[【]([^）)\]】]*)[）)\]】]/g, (all, inner) => {
      const t = inner.trim();
      if (/^(official|mv|m\/v|lyrics?|audio|hd|hq|4k|live|color\s*coded|中文字幕|歌詞版|字幕版|高清|完整版)/i.test(t)) return ' ';
      if (/^\d{4}$/.test(t)) return ' ';
      return ` ${t} `;
    });
    out = out
      .replace(/(official\s*(music\s*)?video|official\s*audio|official|mv|m\/v|lyric\s*video|lyrics?|audio|hd|hq|4k|1080p|color\s*coded|中文字幕|歌詞版|字幕版|完整版|高清|現場版|live)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return out.replace(/^[-–—\s]+|[-–—\s]+$/g, '').trim();
  }

  const NOISE_INNER = /^(official|mv|m\/v|lyrics?|audio|hd|hq|4k|live|color|中文字幕|歌詞|字幕|高清|完整版)/i;
  const BRACKET = /^(.*?)[【「《〈]\s*([^】」》〉]{1,80}?)\s*[】」》〉](.*)$/;
  const compact = (s) => String(s || '').toLowerCase().replace(/[\s\-_.,!?'"‘’“”()（）\[\]【】《》·・:：]/g, '');
  const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /* 把 artist 逐字（允許中間有空白）從字串開頭切掉 */
  function stripLeadArtist(s, artist) {
    const a = String(artist || '').trim();
    const t = String(s || '').trim();
    if (!a || !t) return t;
    if (!compact(t).startsWith(compact(a))) return t;
    const re = new RegExp('^\\s*' + a.split('').map(escRe).join('\\s*') + '\\s*[-–—:：|]?\\s*', 'i');
    const cut = t.replace(re, '').trim();
    return cut || t;
  }

  function parseTitle(title, channel) {
    const raw = String(title || '').replace(/\s+/g, ' ').trim();
    const ch = String(channel || '')
      .replace(/\s*-\s*Topic$/i, '')
      .trim();

    let artist = '';
    let track = '';

    // 1) 【】/「」/《》 = 歌名（華語 MV 最常見）
    const br = raw.match(BRACKET);
    if (br && br[2].trim() && !NOISE_INNER.test(br[2].trim())) {
      track = br[2].trim();
      artist = cleanTitle(br[1]);
      if (!artist) artist = cleanTitle(br[3]);
    }

    if (!track) {
      // 2) "歌手 - 歌名"
      const cleaned = cleanTitle(raw);
      const parts = cleaned.split(/\s+[-–—|/]\s+/).filter(Boolean);
      if (parts.length >= 2) {
        artist = parts[0].trim();
        track = parts.slice(1).join(' ').trim();
      } else {
        artist = ch;
        track = cleaned;
      }
    }

    const stripFeat = (s) => String(s || '').replace(/\s*[(（]?\s*(feat\.?|ft\.?)\s.*$/i, '').trim();
    artist = stripFeat(artist) || ch;
    track = stripFeat(track) || cleanTitle(raw);
    artist = artist || ch;

    // 3) "盧廣仲 刻在我心底的名字"：歌手名重複出現在歌名開頭 → 切掉
    track = stripLeadArtist(track, artist);

    let query = [artist, track].filter(Boolean).join(' ').trim() || raw;
    if (compact(track).includes(compact(artist))) query = track;

    return { artist, track, query };
  }

  function pad(n, w) {
    return String(n).padStart(w, '0');
  }
  function fmtTime(t) {
    if (!Number.isFinite(t) || t < 0) t = 0;
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    const cs = Math.round((t - Math.floor(t)) * 100);
    return `${pad(m, 2)}:${pad(s, 2)}.${pad(cs, 2)}`;
  }
  function fmtOffset(sec) {
    const s = Number(sec) || 0;
    return (s > 0 ? '+' : s < 0 ? '−' : '±') + Math.abs(s).toFixed(1) + 's';
  }

  /* ---- 分享碼：JSON -> base64url ---- */
  function b64urlEncode(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64urlDecode(str) {
    const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function encodeShare(payload) {
    const json = JSON.stringify(payload);
    return 'MK1.' + b64urlEncode(new TextEncoder().encode(json));
  }
  function decodeShare(code) {
    const s = String(code || '').trim().replace(/\s+/g, '');
    const body = s.startsWith('MK1.') ? s.slice(4) : s;
    const json = new TextDecoder().decode(b64urlDecode(body));
    const obj = JSON.parse(json);
    if (!obj || typeof obj !== 'object') throw new Error('分享碼格式不正確');
    return obj;
  }

  global.MyKtvLRC = {
    parse,
    fromPlain,
    progressAt,
    parseTitle,
    fmtTime,
    fmtOffset,
    encodeShare,
    decodeShare
  };
})(window);
