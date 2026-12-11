/* MyKtv popup：控制器，把操作送進目前分頁的 content script */
const $ = (id) => document.getElementById(id);

const el = {
  enabled: $('enabled'),
  lines: $('lines'),
  offset: $('offset'),
  key: $('key'),
  speed: $('speed'),
  speedVal: $('speedVal'),
  voice: $('voice'),
  voiceVal: $('voiceVal'),
  refetch: $('refetch'),
  openOptions: $('openOptions'),
  status: $('status'),
  panel: $('panel'),
  sub: $('sub')
};

let tabId = null;

function setStatus(text, kind) {
  el.status.textContent = text;
  el.status.className = kind || '';
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function send(msg) {
  if (tabId == null) throw new Error('沒有可用分頁');
  return chrome.tabs.sendMessage(tabId, msg);
}

function paint(s) {
  if (!s) return;
  el.enabled.checked = !!s.enabled;
  el.panel.classList.toggle('off', !s.enabled);
  el.lines.textContent = s.lines ? `${s.lines} 行${s.source ? '・' + s.source : ''}` : '無歌詞';
  el.offset.textContent = fmtOffset(s.offset);
  el.key.textContent = (s.semitones > 0 ? '+' : '') + (s.semitones || 0);
  el.speed.value = String(Math.round((s.speed || 1) * 100));
  el.speedVal.textContent = Number(s.speed || 1).toFixed(2) + 'x';
  el.voice.value = String(Math.round((s.voice || 0) * 100));
  el.voiceVal.textContent = Math.round((s.voice || 0) * 100) + '%';
  if (s.title) el.sub.textContent = s.title.slice(0, 34);
  if (s.status) setStatus(s.status, s.statusKind || (s.lines && !s.suspect ? 'ok' : s.lines ? 'err' : ''));
}

function fmtOffset(v) {
  const n = Number(v) || 0;
  return (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(1) + 's';
}

async function refresh() {
  try {
    const s = await send({ type: 'mk:state' });
    paint(s);
  } catch (e) {
    setStatus('這一頁不是 YouTube 影片頁，或擴充功能剛重新載入（請重新整理分頁）', 'err');
  }
}

async function patch(p) {
  try {
    await send({ type: 'mk:set', patch: p });
    await refresh();
  } catch (e) {
    setStatus('無法送出操作：' + e.message, 'err');
  }
}

el.enabled.addEventListener('change', () => patch({ enabled: el.enabled.checked }));

document.querySelectorAll('[data-offset]').forEach((b) => {
  b.addEventListener('click', () => patch({ offsetDelta: Number(b.dataset.offset) }));
});

document.querySelectorAll('[data-key]').forEach((b) => {
  b.addEventListener('click', async () => {
    const cur = Number(el.key.textContent.replace('+', '')) || 0;
    await patch({ semitones: Math.max(-12, Math.min(12, cur + Number(b.dataset.key))) });
  });
});

el.speed.addEventListener('input', () => {
  const v = Number(el.speed.value) / 100;
  el.speedVal.textContent = v.toFixed(2) + 'x';
});
el.speed.addEventListener('change', () => patch({ speed: Number(el.speed.value) / 100 }));

el.voice.addEventListener('input', () => {
  el.voiceVal.textContent = el.voice.value + '%';
});
el.voice.addEventListener('change', () => patch({ voice: Number(el.voice.value) / 100 }));

el.refetch.addEventListener('click', async () => {
  try {
    setStatus('重新抓取中…');
    await send({ type: 'mk:refetch' });
    setTimeout(refresh, 1500);
  } catch (e) {
    setStatus('重新抓取失敗：' + e.message, 'err');
  }
});

el.openOptions.addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
  else chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') });
  window.close();
});

(async () => {
  const tab = await activeTab();
  if (!tab || !/^https?:\/\/([a-z0-9-]+\.)*youtube\.com\//i.test(tab.url || '')) {
    el.panel.classList.add('off');
    setStatus('請先開啟 YouTube 影片頁');
    return;
  }
  tabId = tab.id;
  await refresh();
})();
