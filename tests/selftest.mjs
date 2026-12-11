/* MyKtv 自我測試：node tests/selftest.mjs
 * 1. LRC 解析 / 標題解析 / 分享碼來回
 * 2. KtvDSP：移調後頻率、去人聲消除量、輸出無 NaN / 無爆音
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log('  \u2713 ' + name);
  } else {
    fail++;
    console.log('  \u2717 ' + name + (extra !== undefined ? '  \u2192 ' + extra : ''));
  }
};

/* ---------- 1. LRC ---------- */
const sandbox = { window: {}, TextEncoder, TextDecoder, btoa, atob, console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'src/content/lrc.js'), 'utf8'), sandbox);
const LRC = sandbox.window.MyKtvLRC;

console.log('\n[lrc] 解析');
{
  const text = '[ti:測試歌]\n[ar:測試歌手]\n[offset:+200]\n[00:01.20]第一句\n[00:03.50]第二句\n[00:05:00]第三句';
  const r = LRC.parse(text);
  ok('行數 = 3', r.lines.length === 3, r.lines.length);
  ok('時間 1.2 秒', Math.abs(r.lines[0].t - 1.2) < 1e-6, r.lines[0].t);
  ok('時間 5.0 秒（冒號毫秒）', Math.abs(r.lines[2].t - 5.0) < 1e-6, r.lines[2].t);
  ok('offset 讀到 +200', r.offsetMs === 200, r.offsetMs);
  ok('metadata ar 正確', r.meta.ar === '測試歌手', r.meta.ar);
}
{
  const r = LRC.parse('[00:10.00][00:20.00]副歌\n[00:30.00]<00:30.00>逐<00:30.50>字');
  ok('同一行多時間點 → 3 行', r.lines.length === 3, r.lines.length);
  ok('逐字標記被清除', !/[<>]/.test(r.lines[2].text), r.lines[2].text);
  ok('逐字歌詞文字正確', r.lines[2].text === '逐字', r.lines[2].text);
}

console.log('\n[lrc] 變色時間軸（每句都用自己的「當下句 → 下句」間隔）');
{
  const lines = [
    { t: 10, text: '一' },
    { t: 14, text: '二' },
    { t: 15, text: '三' }
  ];
  let r = LRC.progressAt(lines, 9);
  ok('還沒到第一句 → idx -1', r.idx === -1 && r.progress === 0);

  r = LRC.progressAt(lines, 11);
  ok('第一句間隔 4 秒，過 1 秒 → 0.25', r.idx === 0 && Math.abs(r.progress - 0.25) < 1e-9, r.progress);
  ok('span 回報實際間隔 4 秒', Math.abs(r.span - 4) < 1e-9, r.span);

  r = LRC.progressAt(lines, 14.5);
  ok('第二句間隔只有 1 秒，過 0.5 秒 → 0.5', r.idx === 1 && Math.abs(r.progress - 0.5) < 1e-9, r.progress);

  r = LRC.progressAt([{ t: 100, text: '末句' }], 102.5);
  ok('最後一句沒有下句 → 用 5 秒估算（0.5）', Math.abs(r.progress - 0.5) < 1e-9, r.progress);

  r = LRC.progressAt([{ t: 0, text: 'a' }, { t: 30, text: 'b' }], 29);
  ok('間奏超過 8 秒 → 8 秒內跑完，不會爬整段間奏', r.idx === 0 && r.progress === 1, r.progress);

  r = LRC.progressAt([], 5);
  ok('沒有歌詞 → idx -1', r.idx === -1);
}

console.log('\n[lrc] 標題解析');
{
  const a = LRC.parseTitle('周杰倫 Jay Chou【稻香】Official MV', '杰威爾音樂');
  ok('【】格式：track = 稻香', a.track === '稻香', JSON.stringify(a));

  const b = LRC.parseTitle('Radiohead - Creep (Official Video)', 'Radiohead');
  ok('破折號格式：artist = Radiohead', b.artist === 'Radiohead', b.artist);
  ok('破折號格式：track = Creep', b.track === 'Creep', b.track);

  const c = LRC.parseTitle('五月天 - 倔強 [Lyrics] [HD]', '五月天');
  ok('雜訊標籤移除', c.track === '倔強', c.track);

  const d = LRC.parseTitle('Perfect', 'Ed Sheeran - Topic');
  ok('無分隔時用頻道（去掉 - Topic）', d.artist === 'Ed Sheeran', d.artist);
  ok('無分隔時 track = 標題', d.track === 'Perfect', d.track);

  const e = LRC.parseTitle('陳奕迅 Eason Chan《十年》Official MV', '陳奕迅');
  ok('《》格式：track = 十年', e.track === '十年', JSON.stringify(e));

  const f = LRC.parseTitle('盧廣仲 刻在我心底的名字', '盧廣仲');
  ok('歌名開頭重複歌手時切掉', f.track === '刻在我心底的名字', f.track);

  const g = LRC.parseTitle('五月天 Mayday【溫柔】MV', '相信音樂');
  ok('【】+ 英文藝名：track = 溫柔', g.track === '溫柔', JSON.stringify(g));
}

console.log('\n[lrc] 分享碼');
{
  const payload = { v: 1, id: 'abc123', o: -0.4, k: 2, s: 0.95, r: 0.8, lrc: '[00:01.00]你好世界\n[00:03.00]第二句' };
  const code = LRC.encodeShare(payload);
  ok('分享碼前綴 MK1.', code.startsWith('MK1.'), code.slice(0, 12));
  const back = LRC.decodeShare(code);
  ok('來回一致（含中文歌詞）', JSON.stringify(back) === JSON.stringify(payload));
}

/* ---------- 1.5 簡繁轉換 ---------- */
console.log('\n[hanzi] 簡 → 繁');
{
  const hs = { console };
  vm.createContext(hs);
  hs.globalThis = hs;
  vm.runInContext(fs.readFileSync(path.join(root, 'src/hanzi.js'), 'utf8'), hs);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/hanzi-phrases.js'), 'utf8'), hs);
  const H = hs.MyKtvHan;

  ok('詞組表已載入', H.hasPhrases() && H.phraseCount() > 3000, H.phraseCount());
  ok('一字多形：头发 → 頭髮', H.toTrad('头发') === '頭髮', H.toTrad('头发'));
  ok('一字多形：干杯 → 乾杯', H.toTrad('干杯') === '乾杯', H.toTrad('干杯'));
  ok('一字多形：关系 → 關係', H.toTrad('关系') === '關係', H.toTrad('关系'));
  ok('一字多形：一只 → 一隻', H.toTrad('一只') === '一隻', H.toTrad('一只'));
  ok('台灣字形：里面 → 裡面（不是裏面）', H.toTrad('里面') === '裡面', H.toTrad('里面'));

  const line = '后来 我总算学会了如何去爱';
  ok('整句轉換正確', H.toTrad(line) === '後來 我總算學會了如何去愛', H.toTrad(line));
  ok('不會把「了」誤轉成「瞭」', !H.toTrad('学会了如何去爱').includes('瞭'), H.toTrad('学会了如何去爱'));
  ok('英文/日文原樣保留', H.toTrad('English 123 テスト') === 'English 123 テスト');
  ok('已是繁體時不再變形', H.toTrad('溫柔的雲') === '溫柔的雲', H.toTrad('溫柔的雲'));

  ok('繁 → 簡：溫柔 → 温柔', H.toSimp('溫柔') === '温柔', H.toSimp('溫柔'));
  ok('norm key：溫柔 = 温柔', H.key('溫柔') === H.key('温柔'));
}

/* ---------- 1.5 歌名比對（抓錯歌防線） ---------- */
console.log('\n[match] 抓錯歌的判定');
{
  const ms = { console };
  vm.createContext(ms);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/hanzi.js'), 'utf8'), ms);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/match.js'), 'utf8'), ms);
  const M = ms.MyKtvMatch;

  const want = { artist: '蔡恩雨', track: '花與鐵', duration: 240 };

  // 使用者實際遇到的案例：影片是《花與鐵》，網易雲卻回「蘇見信 — 一開始到最後」
  const wrong = { source: 'netease', trackName: '一開始到最後', artistName: '蘇見信(信)', duration: 240 };
  let j = M.judge(wrong, want);
  ok('不同歌名被擋下', j.ok === false, JSON.stringify(j));
  ok('理由說明歌名不符', /歌名不符/.test(j.reason), j.reason);

  j = M.judge({ trackName: '花与铁', artistName: '蔡恩雨', duration: 240 }, want);
  ok('簡體歌名視為同一首', j.ok === true, JSON.stringify(j));

  j = M.judge({ trackName: '花與鐵', artistName: 'Priscilla Abby 蔡恩雨', duration: 238 }, want);
  ok('歌手名帶英文也放行', j.ok === true, j.reason);

  j = M.judge({ trackName: '花與鐵', artistName: '蔡恩雨', duration: 300 }, want);
  ok('長度差 60 秒被擋下', j.ok === false, j.reason);
  ok('理由說明長度', /長度差/.test(j.reason), j.reason);

  // 同歌手、不同歌 → 必須擋（舊版只看歌手會放行）
  j = M.judge({ trackName: '我喜歡你', artistName: '蔡恩雨', duration: 240 }, { artist: '蔡恩雨', track: '花與鐵', duration: 240 });
  ok('同歌手的別首歌被擋下', j.ok === false, j.reason);

  // 只有「包含」關係時要求歌手也對得上
  j = M.judge({ trackName: '世界上不存在的歌', artistName: '張三' }, { artist: '李四', track: '不存在的歌' });
  ok('包含關係但歌手不同 → 擋下', j.ok === false, j.reason);

  j = M.judge({ trackName: '溫柔', artistName: '五月天', duration: 260 }, { artist: '五月天', track: '溫柔', duration: 260 });
  ok('完全符合放行', j.ok === true, j.reason);

  j = M.judge({ trackName: '?', artistName: '?', duration: 240 }, { artist: '蔡恩雨', track: '', duration: 240 });
  ok('影片解析不出歌名 → 不多擋', j.ok === true, j.reason);

  j = M.judge({ trackName: '', artistName: '蔡恩雨', duration: 240 }, { artist: '蔡恩雨', track: '花與鐵', duration: 240 });
  ok('來源沒歌名 → 不敢自動套用', j.ok === false, j.reason);
}

/* ---------- 1.55 歌詞快取重新檢查（getLyrics 的防線） ---------- */
console.log('\n[cache] 舊快取與手動選擇的處理');
{
  const bs = {
    console,
    chrome: {
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
      runtime: { onMessage: { addListener: () => {} } }
    },
    fetch: () => Promise.reject(new Error('selftest 不打網路')),
    TextDecoder, TextEncoder, URL, atob, btoa
  };
  bs.globalThis = bs;
  bs.window = bs;
  vm.createContext(bs);
  for (const f of ['src/hanzi.js', 'src/settings.js', 'src/match.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), bs);
  }
  const bg = fs.readFileSync(path.join(root, 'src/background.js'), 'utf8').replace(/^import .*$/gm, '');
  vm.runInContext(bg + '\nglobalThis.__j = { judgeEntry, makeEntry, parseTitle };\n', bs, { filename: 'background.js' });
  const J = bs.__j;

  const want = { artist: '蔡恩雨', track: '花與鐵', duration: 240 };
  const wrong = { trackName: '一開始到最後', artistName: '蘇見信(信)', duration: 240 };

  // 使用者遇到的真實情況：舊版存下來的快取沒有 pick 欄位
  const old = { source: 'netease', sourceName: '網易雲', matched: wrong, synced: '[00:10.00]x', plain: '' };
  let e = J.judgeEntry(old, want);
  ok('舊快取（無 pick）抓錯歌 → 標 suspect', e.suspect === true, JSON.stringify(e.reason));
  ok('舊快取預設視為 auto', e.pick === 'auto', e.pick);

  const good = { source: 'kugou', sourceName: '酷狗', matched: { trackName: '花与铁', artistName: '蔡恩雨', duration: 238 }, synced: '[00:10.00]x' };
  e = J.judgeEntry(good, want);
  ok('自動比對正確 → 不標 suspect', e.suspect === false, e.reason);

  // 手動選的錯誤候選：保留（使用者自己選的），但仍要標紅
  e = J.judgeEntry(Object.assign({}, old, { pick: 'pick' }), want);
  ok('手動選擇保留但標紅', e.suspect === true && e.pick === 'pick', JSON.stringify(e));

  // 手動匯入／分享碼／YouTube 字幕：不重新判定（沒有可比對的來源資料）
  for (const p of ['manual', 'shared', 'captions']) {
    e = J.judgeEntry(Object.assign({}, old, { pick: p, matched: null }), want);
    ok(`${p} 不被判為 suspect`, e.suspect === false && e.pick === p, JSON.stringify(e));
  }

  // makeEntry 一定要留下 pick，否則下次讀快取又會被當成 auto
  const me = J.makeEntry('V1', want, { source: 'qq', ref: 'r1', trackName: '花与铁', artistName: '蔡恩雨', duration: 238 }, { synced: '[00:01.00]a' }, 'pick');
  ok('makeEntry 保留 pick', me.pick === 'pick', me.pick);
  ok('makeEntry 保留 want（下次可重新核對）', !!me.want && me.want.track === '花與鐵', JSON.stringify(me.want));
}

/* ---------- 1.6 設定正規化 ---------- */
console.log('\n[settings] 預設值與正規化');
{
  const ss = { console };
  vm.createContext(ss);
  ss.globalThis = ss;
  vm.runInContext(fs.readFileSync(path.join(root, 'src/settings.js'), 'utf8'), ss);
  const SET = ss.MyKtvSettings;

  const d = SET.normalize(null);
  ok('預設開啟簡→繁', d.toTraditional === true);
  ok('預設字級 40', d.font.size === 40, d.font.size);
  ok('預設六個來源全開', Object.values(d.sources).every(Boolean), JSON.stringify(d.sources));
  ok('來源表有 6 個內建', SET.SOURCE_DEFS.length === 6, SET.SOURCE_DEFS.length);

  const c = SET.normalize({
    toTraditional: false,
    font: { size: 999, color: 'red', active: '#ABCDEF', stroke: -3 },
    sources: { qq: false, nope: true },
    custom: [{ name: 'A', url: 'https://x.test/a?q={query}' }, { name: '', url: 'x' }]
  });
  ok('字級夾在 72', c.font.size === 72, c.font.size);
  ok('不合法顏色回落預設', c.font.color === '#ffffff', c.font.color);
  ok('顏色轉小寫', c.font.active === '#abcdef', c.font.active);
  ok('描邊夾在 0', c.font.stroke === 0, c.font.stroke);
  ok('關閉來源保留', c.sources.qq === false);
  ok('來源不可新增未知 key', c.sources.nope === undefined);
  ok('自訂 server 過濾掉不合法項', c.custom.length === 1, JSON.stringify(c.custom));
  ok('自訂 server 有 id 與 enabled', !!c.custom[0].id && c.custom[0].enabled === true);
  ok('unknown 欄位被忽略', SET.normalize({ evil: 1 }).evil === undefined);

  /* 播放預設：不接管音訊、低延遲、字幕顯示 */
  ok('預設不接管音訊', d.audio.enabled === false, JSON.stringify(d.audio));
  ok('預設延遲模式 interactive', d.audio.latency === 'interactive', d.audio.latency);
  ok('預設開啟限幅與平滑', d.audio.limiter === true && d.audio.smooth === true);
  ok('預設顯示字幕圖層', d.showLyrics === true);

  /* 舊版資料（沒有 audio 欄位）：有用效果的人維持接管，沒用的人留在原生播放 */
  const legacyOff = SET.normalize({ voice: 0, semitones: 0 });
  ok('舊資料沒用效果 → 原生播放', legacyOff.audio.enabled === false);
  const legacyOn = SET.normalize({ voice: 0.5, semitones: 0 });
  ok('舊資料有用去人聲 → 維持接管', legacyOn.audio.enabled === true);
  const badLat = SET.normalize({ audio: { latency: 'turbo' } });
  ok('不合法的延遲模式回落 interactive', badLat.audio.latency === 'interactive', badLat.audio.latency);
}

console.log('\n[settings] 寫入只覆蓋自己的欄位');
{
  const store = {};
  const fake = {
    storage: {
      local: {
        get: async (k) => (typeof k === 'string' && k in store ? { [k]: store[k] } : {}),
        set: async (o) => Object.assign(store, o),
        remove: async (k) => { delete store[k]; }
      }
    }
  };
  const cs = { chrome: fake, console, Date, Math, Number, String, Array, Object, Set, JSON };
  vm.createContext(cs);
  cs.globalThis = cs;
  vm.runInContext(fs.readFileSync(path.join(root, 'src/settings.js'), 'utf8'), cs);
  const S2 = cs.MyKtvSettings;

  const a = await S2.save({ font: { size: 50 } });
  ok('改字級不會洗掉顏色', a.font.size === 50 && a.font.color === '#ffffff', JSON.stringify(a.font));

  const b = await S2.save({ sources: { qq: false } });
  ok('關閉 QQ 不會洗掉字級', b.sources.qq === false && b.font.size === 50, JSON.stringify(b.font.size));
  ok('其他來源仍為開啟', b.sources.kugou === true && b.sources.netease === true);
  ok('繁簡設定保留', b.toTraditional === true);
  ok('存回 storage 的鍵是 mk:settings', !!store['mk:settings'] && store['mk:settings'].font.size === 50);
}

/* ---------- 2. DSP ---------- */
console.log('\n[dsp] 取出 KtvDSP');
const bridgeSrc = fs.readFileSync(path.join(root, 'src/page/bridge.js'), 'utf8');
const head = bridgeSrc.indexOf('class KtvDSP {');
const tail = bridgeSrc.indexOf('const PROCESSOR_SRC');
ok('找到 KtvDSP 原始碼', head > 0 && tail > head);
const classSrc = bridgeSrc.slice(head, tail).trim();
const KtvDSP = vm.runInNewContext('(' + classSrc + ')', { Float32Array, Math });
ok('KtvDSP 可以實例化', typeof KtvDSP === 'function');

const SR = 48000;
const DUR = 2.0;
const N = Math.floor(SR * DUR);
const sine = (freq, amp = 0.5) => {
  const a = new Float32Array(N);
  for (let i = 0; i < N; i++) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return a;
};
const run = (dsp, l, r) => {
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  const CH = 512;
  for (let i = 0; i < N; i += CH) {
    const n = Math.min(CH, N - i);
    dsp.process(l.subarray(i, i + n), r.subarray(i, i + n), outL.subarray(i, i + n), outR.subarray(i, i + n), n);
  }
  return { outL, outR };
};
const zeroCrossHz = (buf, fromFrac = 0.6) => {
  const from = Math.floor(buf.length * fromFrac);
  let cross = 0;
  for (let i = from + 1; i < buf.length; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) cross++;
  }
  return cross / ((buf.length - from) / SR);
};

/* 用單頻相關掃描找主頻（對 granular 移調比零交越可靠） */
const peakHz = (buf, lo = 200, hi = 900, fromFrac = 0.6) => {
  const from = Math.floor(buf.length * fromFrac);
  const n = buf.length - from;
  let best = 0;
  let bestMag = -1;
  for (let f = lo; f <= hi; f += 0.5) {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * f) / SR;
    for (let i = 0; i < n; i++) {
      const s = buf[from + i];
      re += s * Math.cos(w * i);
      im += s * Math.sin(w * i);
    }
    const mag = re * re + im * im;
    if (mag > bestMag) {
      bestMag = mag;
      best = f;
    }
  }
  return best;
};
const rms = (buf, fromFrac = 0.6) => {
  const from = Math.floor(buf.length * fromFrac);
  let s = 0;
  for (let i = from; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / (buf.length - from));
};
const hasNaN = (buf) => buf.some((v) => !Number.isFinite(v));

console.log('[dsp] 直通（vocal=0, key=0）');
{
  const dsp = new KtvDSP(SR);
  const l = sine(440);
  const { outL } = run(dsp, l, l);
  ok('無 NaN', !hasNaN(outL));
  let maxDiff = 0;
  for (let i = 0; i < N; i++) maxDiff = Math.max(maxDiff, Math.abs(outL[i] - l[i]));
  ok('bit-exact 直通', maxDiff === 0, maxDiff);
}

console.log('[dsp] 升 4 個半音（440Hz → 約 554Hz）');
{
  const dsp = new KtvDSP(SR);
  dsp.setPitch(4);
  const l = sine(440);
  const { outL } = run(dsp, l, l);
  ok('無 NaN', !hasNaN(outL));
  const want = 440 * Math.pow(2, 4 / 12);
  const hz = peakHz(outL, want * 0.85, want * 1.15);
  ok('頻率正確 ' + hz.toFixed(1) + 'Hz（目標 ' + want.toFixed(1) + '）', Math.abs(hz - want) / want < 0.03);
  ok('沒有削波爆音', Math.max(...Array.from(outL.subarray(N / 2))) <= 0.75);
}

console.log('[dsp] 降 5 個半音（440Hz → 約 329Hz）');
{
  const dsp = new KtvDSP(SR);
  dsp.setPitch(-5);
  const l = sine(440);
  const { outL } = run(dsp, l, l);
  const want = 440 * Math.pow(2, -5 / 12);
  const hz = peakHz(outL, want * 0.85, want * 1.15);
  ok('頻率正確 ' + hz.toFixed(1) + 'Hz（目標 ' + want.toFixed(1) + '）', Math.abs(hz - want) / want < 0.03);
}

console.log('[dsp] 零移調時頻率不變');
{
  const dsp = new KtvDSP(SR);
  dsp.setPitch(0);
  const l = sine(440);
  const { outL } = run(dsp, l, l);
  ok('關閉移調時 bit-exact', outL.every((v, i) => v === l[i]));
}

console.log('[dsp] 去人聲（左右相同的中置訊號應被消除）');
{
  const dsp = new KtvDSP(SR);
  dsp.setVocal(1);
  const l = sine(440, 0.5);
  const { outL } = run(dsp, l, l);
  const before = rms(l);
  const after = rms(outL);
  ok('中置訊號大幅衰減', after < before * 0.15, after.toFixed(4) + ' vs ' + before.toFixed(4));
}
{
  const dsp = new KtvDSP(SR);
  dsp.setVocal(1);
  const l = sine(440, 0.5);
  const r = new Float32Array(N);
  for (let i = 0; i < N; i++) r[i] = 0.5 * Math.sin((2 * Math.PI * 660 * i) / SR);
  const { outL, outR } = run(dsp, l, r);
  ok('側向（未置中）訊號保留', rms(outL) > 0.1 && rms(outR) > 0.1, rms(outL).toFixed(3) + '/' + rms(outR).toFixed(3));
}

console.log('[dsp] 去人聲不再放大訊號（舊版 L−vR 會 +6dB 破音）');
{
  // 硬左聲道：舊公式 out = L - v*R 會把側向成分加倍 → 破音
  const dsp = new KtvDSP(SR);
  dsp.setVocal(1);
  const l = sine(440, 0.5);
  const r = new Float32Array(N);
  const { outL } = run(dsp, l, r);
  const ratio = rms(outL) / rms(l);
  ok('硬左聲道沒有被放大', ratio <= 1.02, ratio.toFixed(3));
}

console.log('[dsp] 峰值限制器（任何設定都不該超過 0.97）');
{
  const dsp = new KtvDSP(SR);
  const l = sine(220, 1.0);
  const { outL } = run(dsp, l, l);
  const mx = outL.reduce((a, b) => (b > a ? b : a), 0);
  ok('直通：滿刻度輸入被壓在 0.97', mx <= 0.9705, mx.toFixed(4));
}
{
  const dsp = new KtvDSP(SR);
  dsp.setVocal(1);
  const l = sine(440, 1.0);
  const r = new Float32Array(N);
  for (let i = 0; i < N; i++) r[i] = -l[i];
  const { outL } = run(dsp, l, r);
  const mx = outL.reduce((a, b) => (b > a ? b : a), 0);
  ok('去人聲 + 滿刻度側向訊號不破音', mx <= 0.9705, mx.toFixed(4));
}

console.log('[dsp] 去人聲的音量補償（不能一開就變小聲）');
{
  /* 中置人聲 + 側向伴奏：移除人聲後能量一定掉，補償要把它拉回 −3dB 以內 */
  const l = new Float32Array(N);
  const r = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const v = 0.5 * Math.sin(2 * Math.PI * 250 * t) + 0.3 * Math.sin(2 * Math.PI * 700 * t);
    const bass = 0.6 * Math.sin(2 * Math.PI * 110 * t);
    l[i] = 0.9 * (v + bass + 0.25 * Math.sin(2 * Math.PI * 1500 * t + 1));
    r[i] = 0.9 * (v + bass + 0.25 * Math.sin(2 * Math.PI * 1500 * t + 2));
  }
  const before = (rms(l) + rms(r)) / 2;
  const dsp = new KtvDSP(SR);
  dsp.setVocal(1);
  const { outL, outR } = run(dsp, l, r);
  const after = (rms(outL) + rms(outR)) / 2;
  const dB = 20 * Math.log10(after / before);
  ok('去人聲後音量掉不到 3dB：' + dB.toFixed(1) + 'dB', dB > -3, dB.toFixed(2));
  let mx = 0;
  for (let i = 0; i < N; i++) mx = Math.max(mx, Math.abs(outL[i]), Math.abs(outR[i]));
  ok('補償後仍在 0.97 以下', mx <= 0.9705, mx.toFixed(3));
}

console.log('[dsp] 限幅在正常音量下完全透明（不再整體壓小）');
{
  const dspOn = new KtvDSP(SR);
  dspOn.setLimiter(true);
  const dspOff = new KtvDSP(SR);
  dspOff.setLimiter(false);
  const l = sine(220, 0.9);
  const a = run(dspOn, l, l).outL;
  const b = run(dspOff, l, l).outL;
  let maxDiff = 0;
  for (let i = 0; i < N; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
  ok('0.9 峰值時限幅不改動任何樣本', maxDiff === 0, maxDiff);
  const hot = run(new KtvDSP(SR), sine(220, 1.3), sine(220, 1.3)).outL;
  let mx = 0;
  for (let i = 0; i < N; i++) mx = Math.max(mx, Math.abs(hot[i]));
  ok('1.3 峰值被軟削在 0.97 以下', mx <= 0.9705, mx.toFixed(3));
}

console.log('[dsp] 移調不改變音量、也沒有週期性抖動');
{
  for (const st of [-3, 2]) {
    const l = sine(440, 0.5);
    const dsp = new KtvDSP(SR);
    dsp.setPitch(st);
    const { outL } = run(dsp, l, l);
    const dB = 20 * Math.log10(rms(outL) / rms(l));
    ok('Key ' + st + ' 音量差在 1.5dB 內：' + dB.toFixed(1) + 'dB', Math.abs(dB) < 1.5, dB.toFixed(2));
  }
  const l = sine(2000, 0.5);
  const dsp = new KtvDSP(SR);
  dsp.setPitch(2);
  const { outL } = run(dsp, l, l);
  /* 舊版淡化一整個 hop，2kHz 在淡化期間會相位翻轉 → 47Hz 的振幅抖動（聽起來像破音） */
  const hop = 1024;
  const env = [];
  for (let i = Math.floor(N * 0.5); i + hop < N; i += hop) {
    let m = 0;
    for (let k = 0; k < hop; k++) m = Math.max(m, Math.abs(outL[i + k]));
    env.push(m);
  }
  const mean = env.reduce((x, y) => x + y, 0) / env.length;
  const sd = Math.sqrt(env.reduce((x, y) => x + (y - mean) * (y - mean), 0) / env.length);
  const depth = (100 * sd) / mean;
  ok('2kHz 移調沒有 hop 速率的抖動：' + depth.toFixed(1) + '%', depth < 5, depth.toFixed(2));
}

console.log('[dsp] 拖動去人聲不會產生階躍（喀啦聲）');
{
  const dsp = new KtvDSP(SR);
  const l = sine(440, 0.5);
  const outL = new Float32Array(N);
  const CH = 512;
  for (let i = 0; i < N; i += CH) {
    const n = Math.min(CH, N - i);
    if (i === CH * 20) dsp.setVocal(1); // 播放途中直接跳到 100%
    dsp.process(l.subarray(i, i + n), l.subarray(i, i + n), outL.subarray(i, i + n), outL.subarray(i, i + n), n);
  }
  let maxStep = 0;
  for (let i = CH * 20 + 1; i < N; i++) maxStep = Math.max(maxStep, Math.abs(outL[i] - outL[i - 1]));
  ok('相鄰樣本差 < 0.06（正弦本身斜率約 0.029）', maxStep < 0.06, maxStep.toFixed(4));
}

console.log('[dsp] 連續調整參數不產生 NaN');
{
  const dsp = new KtvDSP(SR);
  const l = sine(220);
  const out = new Float32Array(N);
  const CH = 512;
  for (let i = 0; i < N; i += CH) {
    const n = Math.min(CH, N - i);
    if (i % (CH * 8) === 0) dsp.setPitch(((i / CH) % 25) - 12);
    if (i % (CH * 5) === 0) dsp.setVocal(((i / CH) % 10) / 10);
    dsp.process(l.subarray(i, i + n), l.subarray(i, i + n), out.subarray(i, i + n), out.subarray(i, i + n), n);
  }
  ok('無 NaN', !hasNaN(out));
}

console.log('\n' + (fail === 0 ? '全部通過' : fail + ' 項失敗') + '：' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
