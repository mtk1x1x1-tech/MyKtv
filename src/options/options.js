/* MyKtv 設定頁：字幕外觀 / 簡繁轉換 / 歌詞來源（含自訂 server） */
(function () {
  'use strict';

  const SET = window.MyKtvSettings;
  if (!SET) return;

  const $ = (id) => document.getElementById(id);
  let cur = null;
  let saveTimer = 0;

  /* ---------------- 小工具 ---------------- */
  const hexToRgb = (hex) => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
    if (!m) return null;
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  };

  const alpha = (hex, a) => {
    const rgb = hexToRgb(hex);
    if (!rgb) return hex;
    return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  };

  /* 用八方向偏移模擬文字描邊，overlay 也用同一招 */
  function shadow(width, color) {
    const w = Number(width) || 0;
    if (!w) return 'none';
    const r = w;
    const parts = [];
    for (const [dx, dy] of [[-r, 0], [r, 0], [0, -r], [0, r], [-r, -r], [r, -r], [-r, r], [r, r]]) {
      parts.push(`${dx}px ${dy}px 0 ${color}`);
    }
    return parts.join(',');
  }

  function setSaveState(text, kind) {
    const el = $('saveState');
    el.textContent = text;
    el.className = kind || '';
  }

  function flash(text, kind) {
    const el = $('cMsg');
    el.textContent = text;
    el.className = 'msg' + (kind ? ' ' + kind : '');
    if (text) {
      clearTimeout(flash.t);
      flash.t = setTimeout(() => { el.textContent = ''; el.className = 'msg'; }, 6000);
    }
  }

  /* ---------------- 儲存 ---------------- */
  /* 把多次變更疊成一份 patch，避免後一次把前一次蓋掉 */
  let pending = {};
  let selfSaveAt = 0;
  function fold(patch) {
    for (const k of Object.keys(patch || {})) {
      const v = patch[k];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        pending[k] = Object.assign({}, pending[k] || {}, v);
      } else {
        pending[k] = v;
      }
    }
  }

  async function saveNow(patch) {
    fold(patch);
    const p = pending;
    pending = {};
    clearTimeout(saveTimer);
    setSaveState('儲存中…', 'saving');
    selfSaveAt = Date.now();
    try {
      cur = await SET.save(p);
      setSaveState('已儲存 · ' + new Date().toLocaleTimeString(), 'done');
      return true;
    } catch (e) {
      setSaveState('儲存失敗：' + e.message, 'err');
      return false;
    }
  }

  function scheduleSave(patch) {
    if (!cur) return;
    fold(patch);
    setSaveState('儲存中…', 'saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow({}), 220);
  }

  /* ---------------- 預覽 ---------------- */
  function paintPreview() {
    const f = cur.font;
    const stroke = shadow(f.stroke, f.strokeColor);

    const prev = $('pvPrev');
    const next = $('pvNext');
    const base = $('pvBase');
    const hi = $('pvHi');
    const box = $('pvCur');

    for (const el of [prev, next]) {
      el.style.fontSize = f.side + 'px';
      el.style.color = alpha(f.color, 0.55);
      el.style.textShadow = stroke;
    }

    box.style.fontSize = f.size + 'px';
    box.style.lineHeight = '1.24';
    base.style.color = alpha(f.color, 0.42);
    base.style.textShadow = stroke;
    hi.style.fontSize = f.size + 'px';
    hi.style.setProperty('--pv-a1', f.active);
    hi.style.setProperty('--pv-a2', f.active2);
    hi.style.textShadow = 'none';
    hi.style.filter = f.stroke ? `drop-shadow(0 0 ${f.stroke}px ${f.strokeColor})` : 'none';
  }

  /* ---------------- 表單 <-> 設定 ---------------- */
  function readForm() {
    return {
      toTraditional: $('toTraditional').checked,
      font: {
        size: Number($('size').value),
        side: Number($('side').value),
        color: $('colorHex').value,
        active: $('activeHex').value,
        active2: $('active2Hex').value,
        stroke: Number($('stroke').value),
        strokeColor: $('strokeColorHex').value
      }
    };
  }

  function bindRow(ids, onChange) {
    for (const id of ids) {
      const el = $(id);
      if (!el) continue;
      el.addEventListener('input', () => {
        const r = readForm();
        cur.font = r.font;
        cur.toTraditional = r.toTraditional;
        paintPreview();
        syncNumberLabels();
        onChange(r);
      });
    }
  }

  function syncNumberLabels() {
    $('sizeVal').textContent = $('size').value + ' px';
    $('sideVal').textContent = $('side').value + ' px';
    $('strokeVal').textContent = $('stroke').value;
  }

  /* 顏色色塊 <-> hex 文字 互相跟隨 */
  function linkColor(colorId, hexId) {
    const c = $(colorId);
    const h = $(hexId);
    c.addEventListener('input', () => {
      h.value = c.value;
      h.classList.remove('bad');
      applyChange();
    });
    h.addEventListener('input', () => {
      const v = h.value.trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(v)) { h.classList.add('bad'); return; }
      h.classList.remove('bad');
      c.value = v;
      applyChange();
    });
  }

  let changeTimer = 0;
  function applyChange() {
    const r = readForm();
    cur.font = r.font;
    cur.toTraditional = r.toTraditional;
    paintPreview();
    syncNumberLabels();
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => scheduleSave({ font: r.font, toTraditional: r.toTraditional }), 60);
  }

  /* ---------------- 來源清單 ---------------- */
  function renderBuiltins() {
    const box = $('builtinList');
    box.textContent = '';
    for (const d of SET.SOURCE_DEFS) {
      const row = document.createElement('div');
      row.className = 'src' + (cur.sources[d.key] === false ? ' off' : '');

      const sw = document.createElement('label');
      sw.className = 'sw';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = cur.sources[d.key] !== false;
      const knob = document.createElement('span');
      sw.append(cb, knob);
      cb.addEventListener('change', () => {
        cur.sources[d.key] = cb.checked;
        row.classList.toggle('off', !cb.checked);
        scheduleSave({ sources: { [d.key]: cb.checked } });
      });

      const info = document.createElement('div');
      info.className = 'info';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = d.name;
      const desc = document.createElement('div');
      desc.className = 'desc';
      desc.textContent = d.note;
      info.append(name, desc);

      row.append(sw, info);
      box.appendChild(row);
    }
  }

  function renderCustom() {
    const box = $('customList');
    box.textContent = '';
    if (!cur.custom.length) {
      const empty = document.createElement('p');
      empty.className = 'note';
      empty.style.margin = '0';
      empty.textContent = '還沒有自訂 server。';
      box.appendChild(empty);
      return;
    }

    for (const s of cur.custom) {
      const row = document.createElement('div');
      row.className = 'src' + (s.enabled === false ? ' off' : '');

      const sw = document.createElement('label');
      sw.className = 'sw';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = s.enabled !== false;
      const knob = document.createElement('span');
      sw.append(cb, knob);
      cb.addEventListener('change', () => {
        const item = cur.custom.find((x) => x.id === s.id);
        if (item) item.enabled = cb.checked;
        row.classList.toggle('off', !cb.checked);
        scheduleSave({ custom: cur.custom });
      });

      const info = document.createElement('div');
      info.className = 'info';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = s.name;
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = s.format === 'auto' ? '自動' : s.format.toUpperCase();
      name.appendChild(tag);
      const desc = document.createElement('div');
      desc.className = 'desc';
      desc.textContent = s.url;
      desc.title = s.url;
      info.append(name, desc);

      const acts = document.createElement('div');
      acts.className = 'acts';
      const test = document.createElement('button');
      test.className = 'btn mini';
      test.type = 'button';
      test.textContent = '測試';
      test.addEventListener('click', () => testServer(s, test));
      const del = document.createElement('button');
      del.className = 'btn mini danger';
      del.type = 'button';
      del.textContent = '刪除';
      del.addEventListener('click', () => {
        if (!confirm(`刪除「${s.name}」？`)) return;
        cur.custom = cur.custom.filter((x) => x.id !== s.id);
        renderCustom();
        saveNow({ custom: cur.custom });
      });
      acts.append(test, del);

      row.append(sw, info, acts);
      box.appendChild(row);
    }
  }

  /* ---------------- 自訂 server ---------------- */
  function buildUrl(tpl, want) {
    return String(tpl)
      .replace(/\{query\}/g, encodeURIComponent(want.query || ''))
      .replace(/\{track\}/g, encodeURIComponent(want.track || ''))
      .replace(/\{artist\}/g, encodeURIComponent(want.artist || ''))
      .replace(/\{duration\}/g, String(want.duration || 0))
      .replace(/\{videoId\}/g, encodeURIComponent(want.videoId || ''));
  }

  const LRC_LINE = /^\s*\[\d{1,3}:\d{1,2}/;

  async function fetchServer(s, want) {
    const url = buildUrl(s.url, want);
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    let body = text;

    if (s.format === 'json' || (s.format === 'auto' && /^\s*[{[]/.test(text))) {
      try {
        const j = JSON.parse(text);
        body = j.synced || j.lrc || j.lyrics || j.plain || '';
        if (Array.isArray(body)) body = body.join('\n');
      } catch (e) {
        if (s.format === 'json') throw new Error('回應不是合法 JSON');
      }
    }
    body = String(body || '').trim();
    const lines = body.split(/\r?\n/).filter((l) => l.trim());
    const timed = lines.filter((l) => LRC_LINE.test(l)).length;
    return { body, lines: lines.length, timed };
  }

  async function testServer(s, btn) {
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '測試中…';
    const ok = await ensurePermission(s.url);
    if (!ok) {
      btn.disabled = false;
      btn.textContent = old;
      flash(`無法取得 ${originOf(s.url)} 的存取權限，請按「新增」重新授權。`, 'err');
      return;
    }
    try {
      const r = await fetchServer(s, { query: '周杰倫 稻香', track: '稻香', artist: '周杰倫', duration: 223 });
      if (!r.lines) flash(`${s.name}：回應沒有內容（0 行）`, 'err');
      else flash(`${s.name}：${r.lines} 行${r.timed ? `，其中 ${r.timed} 行有時間軸` : '（沒有時間軸，會平均分佈）'}`, 'ok');
    } catch (e) {
      flash(`${s.name}：${e.message}`, 'err');
    }
    btn.disabled = false;
    btn.textContent = old;
  }

  function originOf(url) {
    try { return new URL(url).origin + '/*'; } catch (e) { return ''; }
  }

  async function ensurePermission(url) {
    const origins = [originOf(url)].filter(Boolean);
    if (!origins.length) return false;
    try {
      const has = await chrome.permissions.contains({ origins });
      if (has) return true;
    } catch (e) {}
    try {
      return await chrome.permissions.request({ origins });
    } catch (e) {
      return false;
    }
  }

  async function addCustom() {
    const name = $('cName').value.trim();
    const url = $('cUrl').value.trim();
    const format = $('cFormat').value;
    flash('', '');

    if (!name) return flash('請填名稱。', 'err');
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return flash('URL 必須是 http(s) 開頭。', 'err');
    if (!/\{(query|track|artist|videoId)\}/.test(url)) {
      return flash('URL 至少要有 {query}、{track} 或 {artist} 其中之一，才知道要查什麼歌。', 'err');
    }
    if (cur.custom.length >= 12) return flash('最多 12 個自訂 server。', 'err');
    if (cur.custom.some((s) => s.url === url)) return flash('這個 URL 已經加過了。', 'err');

    const granted = await ensurePermission(url);
    if (!granted) {
      return flash('未取得該網站的存取權限，Chrome 會封鎖跨網域請求，請再按一次「新增」並允許。', 'err');
    }

    const id = 'custom-' + Math.random().toString(36).slice(2, 9);
    cur.custom.push({ id, name: name.slice(0, 40), url, format, enabled: true });
    $('cName').value = '';
    $('cUrl').value = '';
    const saved = await saveNow({ custom: cur.custom });
    renderCustom();
    flash(
      saved
        ? `已新增「${name}」，可用「測試」確認抓不抓得到歌詞。`
        : `「${name}」已加到畫面，但儲存失敗，請再試一次。`,
      saved ? 'ok' : 'err'
    );
  }

  /* ---------------- 載入 ---------------- */
  function fillForm() {
    const f = cur.font;
    $('size').value = String(f.size);
    $('side').value = String(f.side);
    $('stroke').value = String(f.stroke);
    $('color').value = f.color; $('colorHex').value = f.color;
    $('active').value = f.active; $('activeHex').value = f.active;
    $('active2').value = f.active2; $('active2Hex').value = f.active2;
    $('strokeColor').value = f.strokeColor; $('strokeColorHex').value = f.strokeColor;
    $('toTraditional').checked = cur.toTraditional !== false;
    const a = cur.audio || {};
    $('audioEnabled').checked = a.enabled === true;
    $('audioLimiter').checked = a.limiter !== false;
    $('audioSmooth').checked = a.smooth !== false;
    $('audioScriptProcessor').checked = a.scriptProcessor === true;
    $('audioLatency').value = a.latency || 'interactive';
    $('showLyrics').checked = cur.showLyrics !== false;
    $('animate').checked = cur.animate !== false;
    syncNumberLabels();
    paintPreview();
  }

  async function init() {
    cur = await SET.load();
    fillForm();
    renderBuiltins();
    renderCustom();

    bindRow(['size', 'side', 'stroke'], applyChange);
    for (const [c, h] of [['color', 'colorHex'], ['active', 'activeHex'], ['active2', 'active2Hex'], ['strokeColor', 'strokeColorHex']]) {
      linkColor(c, h);
    }
    $('toTraditional').addEventListener('change', applyChange);

    /* 播放與音訊：每一項都是獨立的儲存，改完立即套用到已開的 YouTube 分頁 */
    const audioInput = (id, key, from) => {
      const el = $(id);
      el.addEventListener('change', () => {
        cur.audio = Object.assign({}, cur.audio, { [key]: from(el) });
        scheduleSave({ audio: { [key]: from(el) } });
      });
    };
    audioInput('audioEnabled', 'enabled', (el) => el.checked);
    audioInput('audioLimiter', 'limiter', (el) => el.checked);
    audioInput('audioSmooth', 'smooth', (el) => el.checked);
    audioInput('audioScriptProcessor', 'scriptProcessor', (el) => el.checked);
    $('audioLatency').addEventListener('change', () => {
      const v = $('audioLatency').value;
      cur.audio = Object.assign({}, cur.audio, { latency: v });
      scheduleSave({ audio: { latency: v } });
    });
    $('showLyrics').addEventListener('change', () => {
      const on = $('showLyrics').checked;
      cur.showLyrics = on;
      scheduleSave({ showLyrics: on });
    });
    $('animate').addEventListener('change', () => {
      const on = $('animate').checked;
      cur.animate = on;
      scheduleSave({ animate: on });
    });

    $('cAdd').addEventListener('click', addCustom);
    $('cUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') addCustom(); });

    $('reset').addEventListener('click', async () => {
      if (!confirm('把所有設定（外觀、來源、自訂 server）還原成預設？')) return;
      cur = SET.normalize(null);
      await chrome.storage.local.set({ [SET.KEY]: cur });
      fillForm();
      renderBuiltins();
      renderCustom();
      setSaveState('已還原預設值', 'done');
    });

    /* 其他分頁／popup 改到設定時跟著更新（自己存的不重畫，免得拖曳被打斷） */
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[SET.KEY]) return;
      if (Date.now() - selfSaveAt < 1500) return;
      const ae = document.activeElement;
      if (ae && ae.tagName === 'INPUT' && (ae.type === 'text' || ae.type === 'range' || ae.type === 'color')) return;
      cur = SET.normalize(changes[SET.KEY].newValue);
      fillForm();
      renderBuiltins();
      renderCustom();
    });
  }

  init();
})();
