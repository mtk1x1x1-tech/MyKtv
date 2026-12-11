/* MyKtv background service worker
 * 歌詞來源（同時查、擇優採用）：
 *   1. LRCLIB        歐美流行歌為主，時間軸品質最好（免金鑰）
 *   2. QQ 音樂       中文歌主力，官方 LRC（需要 Referer，由 rules.json 補）
 *   3. 網易雲音樂    中文歌主力，官方 LRC
 *   4. 酷狗音樂      中文歌備援，LRC
 *   5. lyrics.ovh    純文字英文歌詞（沒有時間軸的最後手段）
 *   6. YouTube 內建字幕（官方 MV 常附中文字幕，由 content script 提供 baseUrl）
 * 抓到的結果一律寫入 chrome.storage.local，同一支影片不再重抓。
 * 全部自動比對都失敗時，content script 會顯示「候選清單」讓使用者自己點一首，
 * 再加手動匯入 LRC / 拖放 .lrc 檔，確保一定拿得到歌詞。
 */

import './hanzi.js';
import './settings.js';
import './match.js';

const SET = globalThis.MyKtvSettings;
const MATCH = globalThis.MyKtvMatch;

const CACHE_PREFIX = 'mk:lyrics:';
const LRCLIB = 'https://lrclib.net/api';
const QQ = 'https://c.y.qq.com';
const NE = 'https://music.163.com/api';
const KG = 'https://lyrics.kugou.com';
const OVH = 'https://api.lyrics.ovh/v1';

/* ---------------- 文字比對 ---------------- */
/* 歌名／歌手／長度的判定在 src/match.js，background 與離線測試共用同一套規則 */
const norm = MATCH.norm;
const dice = MATCH.dice;
const judge = MATCH.judge;

const SOURCE_WEIGHT = { lrclib: 12, qq: 12, netease: 9, kugou: 6, ovh: 0, youtube: 8, manual: 99 };

function score(cand, want) {
  let s = (SOURCE_WEIGHT[cand.source] || 0) + (cand.custom ? CUSTOM_WEIGHT : 0);
  const ct = norm(cand.trackName);
  const wt = norm(want.track);
  if (ct && wt) {
    if (ct === wt) s += 100;
    else if (ct.includes(wt) || wt.includes(ct)) s += 55;
    else s += 40 * dice(ct, wt);
  }
  const ca = norm(cand.artistName);
  const wa = norm(want.artist);
  if (wa && ca) {
    if (ca === wa) s += 50;
    else if (ca.includes(wa) || wa.includes(ca)) s += 28;
    else s += 16 * dice(ca, wa);
  }
  if (cand.hasSynced) s += 45;
  if (want.duration && cand.duration) {
    s += Math.max(-30, 40 - Math.abs(cand.duration - want.duration) * 2.5);
  }
  return s;
}

/* 名稱／歌手／長度的判定全部在 src/match.js（background 與離線測試共用同一套規則）。
 * 這裡只留一個別名給評分排序用。 */
function plausible(cand, want) {
  return judge(cand, want).ok;
}

const durSec = (d) => {
  const n = Number(d) || 0;
  return n > 5000 ? n / 1000 : n; // 酷狗有些來源用毫秒
};

/* ---------------- HTTP ---------------- */
async function reqJson(url, opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, Object.assign({ signal: ctrl.signal }, opts || {}));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function reqText(url, opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, Object.assign({ signal: ctrl.signal }, opts || {}));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

const decodeEntities = (s) =>
  String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

const countLines = (lrc) => String(lrc || '').split('\n').filter((l) => /\[\d+:\d+/.test(l)).length;

function b64utf8(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/* ---------------- 1. LRCLIB ---------------- */
async function lrclibSearch(want) {
  const tries = [];
  if (want.artist && want.track) {
    tries.push(
      `${LRCLIB}/search?track_name=${encodeURIComponent(want.track)}&artist_name=${encodeURIComponent(want.artist)}`
    );
  }
  if (want.track) tries.push(`${LRCLIB}/search?q=${encodeURIComponent(want.track)}`);
  if (want.query) tries.push(`${LRCLIB}/search?q=${encodeURIComponent(want.query)}`);

  const seen = new Set();
  const out = [];
  for (const url of tries) {
    let data = null;
    try {
      data = await reqJson(url);
    } catch (e) {
      continue;
    }
    if (!data) continue;
    for (const c of Array.isArray(data) ? data : [data]) {
      if (!c || seen.has(c.id)) continue;
      if (!(c.syncedLyrics || c.plainLyrics)) continue;
      seen.add(c.id);
      out.push({
        source: 'lrclib',
        ref: String(c.id),
        trackName: c.trackName,
        artistName: c.artistName,
        albumName: c.albumName,
        duration: c.duration,
        hasSynced: !!c.syncedLyrics,
        synced: c.syncedLyrics || '',
        plain: c.plainLyrics || ''
      });
    }
    if (out.some((c) => c.hasSynced)) break;
    if (out.length > 50) break;
  }
  return out;
}
async function lrclibFetch(cand) {
  if (cand.synced || cand.plain) return { synced: cand.synced, plain: cand.plain };
  const c = await reqJson(`${LRCLIB}/get/${encodeURIComponent(cand.ref)}`);
  if (!c) return null;
  return { synced: c.syncedLyrics || '', plain: c.plainLyrics || '' };
}

/* ---------------- 2. QQ 音樂（rules.json 會補 Referer） ---------------- */
async function qqSearch(want) {
  const terms = [];
  if (want.track) terms.push([want.artist, want.track].filter(Boolean).join(' '));
  if (want.track && want.artist) terms.push([want.track, want.artist].join(' '));
  if (want.track) terms.push(want.track);

  const seen = new Set();
  const out = [];
  for (const term of terms.slice(0, 2)) {
    let data = null;
    try {
      data = await reqJson(
        `${QQ}/soso/fcgi-bin/search_for_qq_cp?p=1&n=10&format=json&w=${encodeURIComponent(term)}`
      );
    } catch (e) {
      continue;
    }
    const list = (data && data.data && data.data.song && data.data.song.list) || [];
    for (const s of list) {
      if (!s || !s.songmid || seen.has(s.songmid)) continue;
      seen.add(s.songmid);
      out.push({
        source: 'qq',
        ref: s.songmid,
        trackName: s.songname || s.title,
        artistName: (s.singer || []).map((x) => x.name).join('/'),
        albumName: s.albumname,
        duration: Number(s.interval) || 0,
        hasSynced: true
      });
    }
    if (out.length >= 12) break;
  }
  return out;
}
async function qqFetch(cand) {
  const data = await reqJson(
    `${QQ}/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(cand.ref)}&format=json&nobase64=1&g_tk=5381`
  );
  const lrc = decodeEntities((data && (data.lyric || data.Lyric)) || '');
  return lrc ? { synced: tidyLrc(lrc), plain: '' } : null;
}

/* ---------------- 3. 網易雲音樂 ---------------- */
const NE_META_LINE =
  /^(作[词詞曲]|编曲|編曲|制作人?|製作人?|监制|監製|混音(師|师)?|母带|母帶|录音(室|师)?|錄音(室|師)?|吉他(手)?|貝斯(手)?|贝斯(手)?|鼓(手)?|键盘|鍵盤|和[声聲]|合[声聲音]|弦乐|弦樂|絃樂|管弦(乐团|樂團|乐|樂)?|演奏|指挥|指揮|出品人?|发行|發行|统筹|統籌|企划|企劃|演唱|原唱|OP|SP|Produced|Composed|Arranged|Lyrics?|Music|Written|Mixed|Mastered|Producer|Director|Studio)\s*[:：]/i;
const NE_INSTRUMENTAL = /^(纯音乐|純音樂|暂无歌词|暫無歌詞|此歌曲为没有填词的纯音乐|该歌曲由于版权原因)/;
const CREDIT_KW =
  /(作[词詞曲]|编曲|編曲|制作|製作|监制|監製|混音|母带|母帶|录音|錄音|吉他|貝斯|贝斯|鼓手|鍵盤|键盘|和[声聲音]|合[声聲音]|弦乐|弦樂|絃樂|管[弦絃乐樂]|演奏|指挥|指揮|出品|发行|發行|统筹|統籌|企划|企劃|演唱|原唱|配唱|producer|composer|arranger|lyric|music|written|mixed|mastered)/i;

/* 判斷一行是「製作名單」而不是歌詞（網易雲的 LRC 常把 credits 也上時間軸） */
function isCreditLine(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (NE_META_LINE.test(t)) return true;
  if (NE_INSTRUMENTAL.test(t)) return true;
  const m = t.match(/^([^:：]{1,14})[:：]/);
  if (m && CREDIT_KW.test(m[1])) return true;
  const seps = (t.match(/[:：]/g) || []).length;
  if (seps >= 2 && t.length < 90 && CREDIT_KW.test(t)) return true;
  return false;
}
const LRC_HEADER_TAG = /^\s*\[(ti|ar|al|by|id|hash|total|sign|ver|length|re|ve|kana|offset)\s*:[^\]]*\]\s*$/i;

/* 丟掉 [ti:]/[ar:]/[by:] 這類只描述歌曲的標籤行，只留時間軸與歌詞 */
function tidyLrc(text) {
  return String(text || '')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !LRC_HEADER_TAG.test(l))
    .join('\n');
}

function cleanNeteaseLrc(raw) {
  const keep = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(\[\d+:\d+[.\]:]\d*\])\s*(.*)$/);
    if (!m) continue;
    const text = m[2].trim();
    if (!text) continue;
    if (isCreditLine(text)) continue;
    keep.push(m[1] + text);
  }
  return keep.join('\n');
}

async function neteaseSearch(want) {
  const terms = [];
  if (want.track) terms.push([want.artist, want.track].filter(Boolean).join(' '));
  if (want.track) terms.push(want.track);

  const seen = new Set();
  const out = [];
  for (const term of terms) {
    let data = null;
    try {
      data = await reqJson(`${NE}/search/get/web?s=${encodeURIComponent(term)}&type=1&offset=0&total=true&limit=30`);
    } catch (e) {
      continue;
    }
    const songs = (data && data.result && data.result.songs) || [];
    for (const s of songs) {
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({
        source: 'netease',
        ref: String(s.id),
        trackName: s.name,
        artistName: (s.artists || []).map((a) => a.name).join('/'),
        albumName: s.album && s.album.name,
        duration: durSec(s.duration),
        hasSynced: true
      });
    }
    if (out.length >= 20) break;
  }
  return out;
}
async function neteaseFetch(cand) {
  const data = await reqJson(`${NE}/song/lyric?id=${encodeURIComponent(cand.ref)}&lv=1&kv=1&tv=-1`);
  const lrc = cleanNeteaseLrc(data && data.lrc && data.lrc.lyric);
  return lrc ? { synced: tidyLrc(lrc), plain: '' } : null;
}

/* ---------------- 4. 酷狗音樂 ---------------- */
async function kugouSearch(want) {
  const terms = [];
  if (want.track) terms.push([want.artist, want.track].filter(Boolean).join(' '));
  if (want.track) terms.push(want.track);

  const seen = new Set();
  const out = [];
  for (const term of terms.slice(0, 2)) {
    let data = null;
    try {
      data = await reqJson(
        `${KG}/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(term)}` +
          (want.duration ? `&duration=${Math.round(want.duration)}` : '') +
          '&hash='
      );
    } catch (e) {
      continue;
    }
    for (const c of (data && data.candidates) || []) {
      if (!c || !c.id || seen.has(c.id)) continue;
      seen.add(c.id);
      // 酷狗的 song / singer 常常是反的，兩個欄位都拿來比對
      out.push({
        source: 'kugou',
        ref: `${c.id}|${c.accesskey || ''}`,
        trackName: c.song,
        artistName: c.singer,
        altName: c.singer,
        duration: durSec(c.duration),
        hasSynced: true,
        score: Number(c.score) || 0
      });
    }
    if (out.length >= 12) break;
  }
  return out;
}
async function kugouFetch(cand) {
  const [id, key] = String(cand.ref || '').split('|');
  const data = await reqJson(`${KG}/download?ver=1&client=pc&id=${encodeURIComponent(id)}&accesskey=${encodeURIComponent(key)}&fmt=lrc&charset=utf8`);
  const lrc = data && data.content ? b64utf8(data.content) : '';
  return lrc ? { synced: tidyLrc(lrc), plain: '' } : null;
}

/* ---------------- 5. lyrics.ovh（純文字） ---------------- */
async function ovhSearch(want) {
  if (!want.artist || !want.track) return [];
  let data = null;
  try {
    data = await reqJson(`${OVH}/${encodeURIComponent(want.artist)}/${encodeURIComponent(want.track)}`);
  } catch (e) {
    return [];
  }
  if (!data || !data.lyrics) return [];
  return [
    {
      source: 'ovh',
      ref: `${want.artist}\u0000${want.track}`,
      trackName: want.track,
      artistName: want.artist,
      duration: want.duration || 0,
      hasSynced: false,
      plain: String(data.lyrics).trim()
    }
  ];
}
async function ovhFetch(cand) {
  if (cand.plain) return { synced: '', plain: cand.plain };
  const [artist, track] = String(cand.ref || '').split('\u0000');
  const data = await reqJson(`${OVH}/${encodeURIComponent(artist)}/${encodeURIComponent(track)}`);
  return data && data.lyrics ? { synced: '', plain: String(data.lyrics).trim() } : null;
}

/* ---------------- 來源註冊 ---------------- */
const SOURCES = {
  lrclib: { search: lrclibSearch, fetch: lrclibFetch },
  qq: { search: qqSearch, fetch: qqFetch },
  netease: { search: neteaseSearch, fetch: neteaseFetch },
  kugou: { search: kugouSearch, fetch: kugouFetch },
  ovh: { search: ovhSearch, fetch: ovhFetch }
};

/* ---------------- 自訂 server（設定頁新增） ---------------- */
const CUSTOM_WEIGHT = 10;
const LRC_LINE_RE = /^\s*\[\d{1,3}:\d{1,2}/;

function fillUrl(tpl, want, videoId) {
  return String(tpl || '')
    .replace(/\{query\}/g, encodeURIComponent(want.query || ''))
    .replace(/\{track\}/g, encodeURIComponent(want.track || ''))
    .replace(/\{artist\}/g, encodeURIComponent(want.artist || ''))
    .replace(/\{duration\}/g, String(Math.round(want.duration || 0)))
    .replace(/\{videoId\}/g, encodeURIComponent(videoId || ''));
}

function isLrcText(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  const timed = lines.filter((l) => LRC_LINE_RE.test(l)).length;
  return timed >= 3 ? { synced: lines.join('\n'), plain: '', timed } : { synced: '', plain: String(text || '').trim(), timed };
}

/* 自訂來源是「單次請求」：把使用者的 URL 模板填好參數直接要歌詞 */
function makeCustomSource(def) {
  return {
    custom: true,
    name: def.name,
    search(want, videoId) {
      if (!def.url) return [];
      return [{
        source: def.id,
        sourceName: def.name,
        custom: true,
        ref: fillUrl(def.url, want, videoId),
        trackName: want.track,
        artistName: want.artist,
        duration: want.duration,
        hasSynced: true
      }];
    },
    async fetch(cand) {
      const raw = await reqText(cand.ref);
      if (!raw) return null;
      let body = raw;
      const looksJson = /^\s*[{[]/.test(raw);
      if (def.format === 'json' || (def.format === 'auto' && looksJson)) {
        try {
          const j = JSON.parse(raw);
          body = j.synced || j.lrc || j.lyrics || j.plain || j.text || '';
          if (Array.isArray(body)) body = body.join('\n');
        } catch (e) {
          if (def.format === 'json') return null;
          body = raw;
        }
      }
      const text = String(body || '').trim();
      if (!text) return null;
      const parsed = isLrcText(text);
      if (parsed.timed >= 3) return { synced: parsed.synced, plain: '' };
      if (text.length > 40) return { synced: '', plain: text };
      return null;
    }
  };
}

/* 依設定組出這次要用的來源：內建（可個別關閉）+ 自訂 server */
function sourceMap(settings) {
  const s = settings || SET.normalize(null);
  const list = [];
  const map = {};
  const names = {};
  for (const d of SET.SOURCE_DEFS) {
    if (d.key === 'youtube') continue; // YouTube 字幕由 content script 直接向播放器要
    if (s.sources[d.key] === false) continue;
    const impl = SOURCES[d.key];
    if (!impl) continue;
    list.push({ key: d.key, impl });
    map[d.key] = impl;
    names[d.key] = d.name;
  }
  for (const def of s.custom) {
    if (def.enabled === false) continue;
    const impl = makeCustomSource(def);
    list.push({ key: def.id, impl });
    map[def.id] = impl;
    names[def.id] = def.name;
  }
  return { list, map, names, enabled: s.sources };
}

function customCount(settings) {
  return (settings && settings.custom ? settings.custom.filter((c) => c.enabled !== false).length : 0);
}

/* ---------------- 標題解析（與 lrc.js 一致） ---------------- */
function cleanTitle(s) {
  let out = String(s || '').replace(/\s+/g, ' ').trim();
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

  // 3) "盧廣仲 刻在我心底的名字"：歌手名重複出現在歌名開頭 → 切掉
  track = stripLeadArtist(track, artist);

  let query = [artist, track].filter(Boolean).join(' ').trim() || raw;
  if (compact(track).includes(compact(artist))) query = track;

  return { artist, track, query };
}

/* ---------------- 候選彙整 ---------------- */
async function collectCandidates(want, sm, videoId) {
  const sources = sm || sourceMap(await loadSettings());
  const settled = await Promise.allSettled(
    sources.list.map((s) => Promise.resolve().then(() => s.impl.search(want, videoId)).catch(() => []))
  );
  const all = [];
  for (const r of settled) if (r.status === 'fulfilled' && Array.isArray(r.value)) all.push(...r.value);

  // 去重：來源 + 正規化歌名 + 正規化歌手 + 四捨五入長度
  const seen = new Set();
  const out = [];
  for (const c of all) {
    const k = `${c.source}|${norm(c.trackName)}|${norm(c.artistName)}|${Math.round(durSec(c.duration))}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  return out;
}

function rankCandidates(cands, want) {
  return cands
    .map((c) => {
      const j = judge(c, want);
      return Object.assign({}, c, { score: score(c, want), ok: j.ok, reason: j.reason });
    })
    .sort((a, b) => {
      if (a.ok !== b.ok) return a.ok ? -1 : 1;
      return b.score - a.score;
    });
}

function labelFor(c) {
  const d = durSec(c.duration);
  const t = d ? ` ${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')}` : '';
  return `${c.trackName || '?'} — ${c.artistName || '?'}${t}`;
}

const SOURCE_NAME = { lrclib: 'LRCLIB', qq: 'QQ音樂', netease: '網易雲', kugou: '酷狗', ovh: 'lyrics.ovh', youtube: 'YouTube', manual: '手動' };

/* ---------------- 對外流程 ---------------- */
async function loadSettings() {
  try {
    const got = await chrome.storage.local.get(SET.KEY);
    return SET.normalize(got && got[SET.KEY]);
  } catch (e) {
    return SET.normalize(null);
  }
}

async function cacheGet(videoId) {
  const key = CACHE_PREFIX + videoId;
  const hit = await chrome.storage.local.get(key);
  return hit[key] || null;
}

/* pick 說明這份歌詞是怎麼來的：
 *   auto     = 自動比對（一定要通過 match.judge，重新檢查也一樣）
 *   pick     = 使用者從候選清單自己點的
 *   manual   = 手動貼上／載入 .lrc
 *   shared   = 分享碼
 *   captions = 影片自己的 YouTube 字幕
 * 只有 auto 會被「重新驗證並作廢」，其餘都是使用者的明確選擇。 */
function makeEntry(videoId, want, cand, lyr, pick) {
  return {
    videoId,
    source: cand.source,
    sourceName: cand.sourceName || SOURCE_NAME[cand.source] || cand.source,
    fetchedAt: Date.now(),
    pick: pick || 'auto',
    want,
    matched: {
      id: cand.ref,
      trackName: cand.trackName,
      artistName: cand.artistName,
      albumName: cand.albumName,
      duration: durSec(cand.duration)
    },
    synced: (lyr && lyr.synced) || '',
    plain: (lyr && lyr.plain) || ''
  };
}

/* 任何來源的 entry 都跑一次核對，回傳加上 suspect / reason 的副本。
 * 舊版存下來的 entry 沒有 pick 欄位 → 當成 auto 重新檢查（就是這次要修掉的錯誤快取）。 */
function judgeEntry(entry, want) {
  const pick = entry.pick || 'auto';
  if (pick === 'manual' || pick === 'shared' || pick === 'captions' || !entry.matched) {
    return Object.assign({}, entry, { pick, suspect: false, reason: '' });
  }
  const cand = {
    source: entry.source,
    trackName: entry.matched.trackName,
    artistName: entry.matched.artistName,
    duration: entry.matched.duration
  };
  const j = judge(cand, want);
  return Object.assign({}, entry, { pick, suspect: !j.ok, reason: j.reason || '' });
}

async function saveEntry(entry) {
  if (entry.synced || entry.plain) {
    await chrome.storage.local.set({ [CACHE_PREFIX + entry.videoId]: entry });
  }
  return entry;
}

async function fetchForCandidate(cand, sm) {
  const impl = (sm && sm.map && sm.map[cand.source]) || SOURCES[cand.source];
  if (!impl) return null;
  try {
    const lyr = await impl.fetch(cand);
    if (!lyr) return null;
    if (lyr.synced && countLines(lyr.synced) >= 3) return lyr;
    if (lyr.plain && lyr.plain.length > 60) return lyr;
    return null;
  } catch (e) {
    return null;
  }
}

async function getLyrics({ videoId, title, channel, duration, force }) {
  if (!videoId) throw new Error('缺少 videoId');

  const want = parseTitle(title, channel);
  want.duration = Number(duration) || 0;

  if (!force) {
    const hit = await cacheGet(videoId);
    if (hit && (hit.synced || hit.plain)) {
      const entry = judgeEntry(hit, want);
      /* 使用者自己選的（手動／分享碼／影片字幕）一律尊重；
       * 自動比對的快取只要和現在的影片標題對不上就作廢重抓——
       * 「有快取」不該讓錯誤歌詞永遠錯下去。 */
      if (entry.pick !== 'auto' || !entry.suspect) {
        return Object.assign({}, entry, { cached: true });
      }
      await chrome.storage.local.remove(CACHE_PREFIX + videoId);
    }
  }

  const settings = await loadSettings();
  const sm = sourceMap(settings);
  const cands = await collectCandidates(want, sm, videoId);
  const ranked = rankCandidates(cands, want);
  const good = ranked.filter((c) => c.ok);
  // 先試「有時間軸」的候選，全部失敗才退回純文字歌詞
  const ordered = good.filter((c) => c.hasSynced).concat(good.filter((c) => !c.hasSynced));

  for (const c of ordered.slice(0, 8)) {
    const lyr = await fetchForCandidate(c, sm);
    if (!lyr) continue;
    if (!lyr.synced && !lyr.plain) continue;
    const entry = await saveEntry(makeEntry(videoId, want, c, lyr, 'auto'));
    return Object.assign(entry, { cached: false, suspect: false, reason: '' });
  }

  // 全部落空 → 回傳「沒有歌詞」但附上候選清單，content script 會顯示讓使用者選
  return {
    videoId,
    source: 'none',
    sourceName: '無',
    fetchedAt: Date.now(),
    pick: 'none',
    want,
    matched: null,
    suspect: false,
    reason: '',
    synced: '',
    plain: '',
    candidates: ranked.slice(0, 12).map(toPublic),
    cached: false
  };
}

const toPublic = (c) => ({
  source: c.source,
  sourceName: c.sourceName || SOURCE_NAME[c.source] || c.source,
  ref: c.ref,
  trackName: c.trackName,
  artistName: c.artistName,
  duration: Math.round(durSec(c.duration)) || 0,
  hasSynced: !!c.hasSynced,
  custom: !!c.custom,
  label: labelFor(c),
  ok: !!c.ok,
  reason: c.reason || ''
});

async function searchLyrics({ videoId, title, channel, duration, q }) {
  const base = parseTitle(title, channel);
  base.duration = Number(duration) || 0;
  const want = q
    ? { artist: '', track: String(q).trim(), query: String(q).trim(), duration: base.duration }
    : base;

  const sm = sourceMap(await loadSettings());
  const cands = await collectCandidates(want, sm, videoId);
  const ranked = rankCandidates(cands, want);
  return {
    want,
    candidates: ranked.slice(0, 20).map(toPublic),
    sources: sm.list.map((s) => s.key)
  };
}

async function pickLyrics({ videoId, source, ref, title, channel, duration, trackName, artistName }) {
  if (!source || !ref) throw new Error('缺少來源');
  const want = parseTitle(title, channel);
  want.duration = Number(duration) || 0;
  const cand = {
    source,
    ref,
    trackName: trackName || want.track,
    artistName: artistName || want.artist,
    duration: want.duration,
    hasSynced: true
  };
  const sm = sourceMap(await loadSettings());
  const lyr = await fetchForCandidate(cand, sm);
  if (!lyr) throw new Error('這個來源抓不到歌詞，換一個候選試試');
  /* 手動點的候選一律保留（使用者自己選的），但如果和影片標題對不上，
   * 也馬上標出來，不要等到下一次讀快取才突然變紅。 */
  return judgeEntry(await saveEntry(makeEntry(videoId, want, cand, lyr, 'pick')), want);
}

/* ---------------- YouTube 內建字幕 ---------------- */
function captionsToLrc(payload) {
  if (payload && Array.isArray(payload.events)) {
    const rows = [];
    let last = '';
    for (const ev of payload.events) {
      if (!ev || !ev.segs) continue;
      const text = ev.segs
        .map((s) => s.utf8 || '')
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text || text === last) continue;
      last = text;
      const t = (ev.tStartMs || 0) / 1000;
      rows.push(`[${fmtLrcTime(t)}]${text}`);
    }
    return rows.join('\n');
  }
  return '';
}

function fmtLrcTime(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const cs = Math.round((t - Math.floor(t)) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function parseTimedTextXml(xml) {
  const rows = [];
  const re = /<text[^>]*start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
  let m;
  let last = '';
  while ((m = re.exec(xml)) !== null) {
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!text || text === last) continue;
    last = text;
    rows.push(`[${fmtLrcTime(parseFloat(m[1]))}]${text}`);
  }
  return rows.join('\n');
}

async function fetchCaptions(baseUrl) {
  let raw = String(baseUrl || '');
  if (!raw) return '';
  if (raw.startsWith('/')) raw = 'https://www.youtube.com' + raw;

  let url = raw;
  try {
    const u = new URL(raw);
    u.searchParams.set('fmt', 'json3');
    url = u.toString();
  } catch (e) {
    url = raw + (raw.includes('?') ? '&' : '?') + 'fmt=json3';
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  let body = '';
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'include' });
    if (!res.ok) return '';
    body = await res.text();
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
  }
  if (!body) return '';
  if (body.trim().startsWith('{')) {
    try {
      return captionsToLrc(JSON.parse(body));
    } catch (e) {
      return '';
    }
  }
  return parseTimedTextXml(body);
}

/* ---------------- 訊息 ---------------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  const wrap = (p) =>
    Promise.resolve(p)
      .then((r) => sendResponse({ ok: true, data: r }))
      .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));

  if (msg.type === 'lyrics.get') {
    wrap(getLyrics(msg));
    return true;
  }
  if (msg.type === 'lyrics.search') {
    wrap(searchLyrics(msg));
    return true;
  }
  if (msg.type === 'lyrics.pick') {
    wrap(pickLyrics(msg));
    return true;
  }
  if (msg.type === 'lyrics.captions') {
    wrap(
      (async () => {
        const lrc = await fetchCaptions(msg.url);
        const entry = {
          videoId: msg.videoId,
          source: 'youtube',
          sourceName: 'YouTube 字幕',
          fetchedAt: Date.now(),
          pick: 'captions',
          matched: null,
          synced: lrc,
          plain: ''
        };
        if (lrc) await chrome.storage.local.set({ [CACHE_PREFIX + msg.videoId]: entry });
        return entry;
      })()
    );
    return true;
  }
  if (msg.type === 'lyrics.clear') {
    wrap(chrome.storage.local.remove(CACHE_PREFIX + msg.videoId).then(() => true));
    return true;
  }
  if (msg.type === 'ping') {
    sendResponse({ ok: true });
    return false;
  }
});
