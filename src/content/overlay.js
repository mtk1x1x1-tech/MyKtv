/* MyKtv overlay：Shadow DOM 的歌詞層 + 控制面板 */
(function (global) {
  'use strict';

  const CSS = `
    :host { all: initial; }
    .mk-root {
      position: absolute; inset: 0; z-index: 60;
      pointer-events: none;
      font-family: "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", system-ui, sans-serif;
      direction: ltr;
    }
    .mk-lyrics {
      position: absolute; left: 50%; bottom: 11%;
      transform: translateX(-50%);
      width: min(92%, 1100px);
      text-align: center;
      pointer-events: none;
      transition: opacity .18s ease;
      opacity: 0;
      /* 把重排/重繪限制在這個盒子裡，不要讓歌詞變化影響播放器其他部分 */
      contain: layout style;
    }
    .mk-lyrics.on { opacity: 1; }
    /* 面板上的「字幕 關」：整個歌詞圖層不顯示，播放畫面完全不受影響 */
    .mk-root.hide-lyrics .mk-lyrics { display: none; }
    /* 「全部暫停」：歌詞層整個不畫（連合成層都不留），只剩 KTV 徽章可以叫回來 */
    .mk-root.suspended .mk-lyrics { display: none; }
    .mk-root.suspended .mk-body { display: none; }
    /* 暫停時宿主縮成 0×0，畫面上不再有大面積透明圖層蓋著影片（避免影片被迫離開硬體 overlay） */
    .mk-root.suspended .mk-panel { position: fixed; right: 12px; bottom: 14px; top: auto; }
    .mk-line {
      padding: 2px 10px;
      line-height: 1.24;
      font-weight: 800;
      letter-spacing: .02em;
      white-space: pre-wrap;
      word-break: break-word;
      transition: opacity .18s ease, transform .18s ease;
    }
    .mk-line.prev, .mk-line.next {
      font-size: var(--mk-side, clamp(13px, 1.9vw, 22px));
      color: var(--mk-side-color, rgba(255,255,255,.55));
      text-shadow: var(--mk-shadow, 0 2px 6px rgba(0,0,0,.85));
    }
    .mk-line.prev { opacity: .45; }
    .mk-line.cur {
      font-size: var(--mk-size, clamp(20px, 3.4vw, 40px));
      color: var(--mk-cur-color, rgba(255,255,255,.42));
      text-shadow: var(--mk-shadow, 0 3px 10px rgba(0,0,0,.9));
      margin: 2px 0 4px;
    }
    /* 變色層必須貼齊「文字本身的寬度」。若貼齊整個容器（1000px 寬），短句的文字
     * 只佔中間一小段，變色就會在整句時間的一小部分裡掃完 → 看起來一下就唱完。 */
    .mk-cur-box {
      position: relative;
      display: inline-block;
      max-width: 100%;
      text-align: center;
    }
    .mk-line.cur .mk-hi {
      position: absolute; inset: 0;
      padding: 0;
      color: #fff;
      background: linear-gradient(92deg, var(--mk-a1, #ffd24d) 0%, var(--mk-a2, #ff5fa2) 100%);
      -webkit-background-clip: text;
      background-clip: text;
      -webkit-text-fill-color: transparent;
      text-shadow: none;
      /* 這裡原本有 drop-shadow。它是每幀重繪的主因（逐字上色時整塊文字重新模糊），
         描邊與陰影改由下面那層靜態的 .mk-base／.mk-line.cur 提供，畫面幾乎一樣但省很多。 */
      will-change: clip-path;
      pointer-events: none;
    }
    .mk-line.cur.idle { color: rgba(255,255,255,.75); }
    .mk-line.cur .mk-base { display: inline; }

    .mk-panel {
      /* 面板最高只到播放器上緣：內容再多就自己捲，狀態列永遠不會被裁掉。
         top/bottom 同時給 = 可用高度是「播放器高度 − 96」，body 超出就在裡面滾動。 */
      position: absolute; right: 12px; bottom: 84px; top: 12px;
      pointer-events: none;
      display: flex; flex-direction: column; align-items: flex-end; justify-content: flex-end; gap: 8px;
      font-size: 12px; color: #e9eef7;
      max-width: 300px;
    }
    .mk-badge {
      pointer-events: auto;
      display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 11px; border-radius: 999px; cursor: pointer;
      background: rgba(16,18,24,.92);
      border: 1px solid rgba(255,255,255,.18);
      color: #fff; font: inherit; font-weight: 700; letter-spacing: .06em;
      /* 不要用 backdrop-filter：它會讓顯示卡每一幀都去模糊底下的影片，
         在小尺寸/內顯的機器上就是播放卡頓的來源。改用不透明度較高的底色。 */
      box-shadow: 0 4px 16px rgba(0,0,0,.4);
      user-select: none;
    }
    .mk-badge:hover { background: rgba(28,32,42,.9); }
    .mk-badge .dot {
      width: 7px; height: 7px; border-radius: 50%; background: #6b7280;
    }
    .mk-badge.live .dot { background: #34d399; box-shadow: 0 0 8px #34d399; }

    .mk-body {
      display: none; width: 288px;
      flex: 0 1 auto; min-height: 0;
      overflow-y: auto; overscroll-behavior: contain;
      pointer-events: auto;
      background: rgba(10,12,17,.97);
      border: 1px solid rgba(255,255,255,.14);
      border-radius: 14px;
      padding: 10px 12px 12px;
      box-shadow: 0 14px 40px rgba(0,0,0,.55);
    }
    .mk-panel.open .mk-body { display: block; }

    .mk-row { display: flex; align-items: center; gap: 8px; margin-top: 9px; }
    .mk-row:first-child { margin-top: 0; }
    .mk-lab { flex: 0 0 52px; color: #98a4b8; font-size: 11px; }
    .mk-val {
      flex: 1; text-align: center; font-variant-numeric: tabular-nums;
      font-size: 12px; color: #fff; font-weight: 700;
    }
    .mk-btn {
      border: 1px solid rgba(255,255,255,.16);
      background: rgba(255,255,255,.06);
      color: #dfe6f2; border-radius: 8px;
      padding: 4px 8px; cursor: pointer; font: inherit; font-size: 11px;
      white-space: nowrap;
    }
    .mk-btn:hover { background: rgba(255,255,255,.14); color: #fff; }
    .mk-btn.primary { background: #2563eb; border-color: #3b82f6; color: #fff; }
    .mk-btn.primary:hover { background: #1d4ed8; }
    .mk-btn:disabled { opacity: .45; cursor: default; }
    .mk-btn.on { background: #166534; border-color: #22c55e; color: #dcfce7; }
    .mk-btn.on:hover { background: #15803d; }
    .mk-btn.warn { background: #713f12; border-color: #f59e0b; color: #fef3c7; }
    .mk-audio-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
    .mk-audio-row .mk-btn { flex: 1 1 calc(33% - 6px); text-align: center; }

    input[type="range"] {
      flex: 1; -webkit-appearance: none; appearance: none;
      height: 4px; border-radius: 999px; background: rgba(255,255,255,.18);
      outline: none; margin: 0;
    }
    input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none; width: 13px; height: 13px; border-radius: 50%;
      background: #fff; border: 2px solid #2563eb; cursor: pointer;
    }
    .mk-status {
      font-size: 11px; color: #8fa0b8; line-height: 1.5;
      border-top: 1px solid rgba(255,255,255,.08);
      padding-top: 8px; margin-top: 10px;
      overflow-wrap: anywhere;
    }
    .mk-status.err { color: #fca5a5; }
    .mk-status.ok { color: #86efac; }
    /* 狀態列的第二行（歌名／歌手／原因）可以換行，不再被裁掉 */
    .mk-status-sub {
      font-size: 10.5px; color: #7b8798; line-height: 1.5;
      margin-top: 2px; overflow-wrap: anywhere;
    }
    .mk-status-sub:empty { display: none; }
    .mk-hint { color: #5f6b7e; font-size: 10px; margin-top: 6px; line-height: 1.5; }
    .mk-audio { flex: 1; min-width: 0; font-size: 10.5px; color: #8fa0b8; overflow-wrap: anywhere; }
    .mk-audio.err { color: #fca5a5; }
    .mk-audio.warn { color: #fcd34d; }
    .mk-perf { font-size: 10px; color: #6b7a90; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .mk-perf.bad { color: #fca5a5; }
    /* 面板關著時只留徽章；狀態列跟著面板一起出現 */
    .mk-foot {
      display: none; width: 288px; box-sizing: border-box;
      pointer-events: auto;
      background: rgba(10,12,17,.97);
      border: 1px solid rgba(255,255,255,.14);
      border-radius: 12px;
      padding: 7px 10px 8px;
      box-shadow: 0 10px 30px rgba(0,0,0,.5);
    }
    .mk-panel.open .mk-foot { display: block; }
    .mk-panel:not(.open) .mk-foot { display: none; }
    .mk-title { font-size: 11px; color: #93a1b8; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    textarea.mk-import {
      width: 100%; height: 70px; resize: vertical;
      background: rgba(0,0,0,.45); color: #cfe0f5;
      border: 1px solid rgba(255,255,255,.14); border-radius: 8px;
      font: 11px/1.4 ui-monospace, Consolas, monospace; padding: 6px;
      display: none;
    }
    .mk-panel.importing textarea.mk-import { display: block; }

    .mk-input {
      flex: 1; min-width: 0;
      background: rgba(0,0,0,.45); color: #dfe6f2;
      border: 1px solid rgba(255,255,255,.16); border-radius: 8px;
      padding: 5px 8px; font: inherit; font-size: 11px;
      outline: none;
    }
    .mk-input:focus { border-color: #3b82f6; }
    .mk-input::placeholder { color: #5f6b7e; }
    .mk-cands {
      display: none; max-height: 168px; overflow-y: auto; margin-top: 8px;
      border-top: 1px solid rgba(255,255,255,.08); padding-top: 6px;
    }
    .mk-cands.on { display: block; }
    .mk-cand {
      display: block; width: 100%; text-align: left; cursor: pointer;
      background: transparent; border: 0; border-radius: 7px;
      color: #cfd8e6; font: inherit; font-size: 11px;
      padding: 5px 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .mk-cand:hover { background: rgba(59,130,246,.22); color: #fff; }
    .mk-cand.bad { color: #e3a3a3; }
    .mk-cand .src { color: #7dd3fc; font-size: 10px; margin-right: 5px; }
    .mk-cand .dim { color: #7b8798; }
  `;

  function h(tag, attrs, children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        if (k === 'class') el.className = attrs[k];
        else if (k === 'text') el.textContent = attrs[k];
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), attrs[k]);
        else el.setAttribute(k, attrs[k]);
      }
    }
    if (children) for (const c of children) el.appendChild(c);
    return el;
  }

  function create(opts) {
    const cb = opts || {};
    const host = document.createElement('div');
    host.id = 'myktv-host';
    host.style.cssText = 'position:absolute;inset:0;z-index:60;pointer-events:none;';
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);

    const lyricsEl = h('div', { class: 'mk-lyrics' });
    const prevEl = h('div', { class: 'mk-line prev' });
    const curEl = h('div', { class: 'mk-line cur idle' });
    const curBase = h('span', { class: 'mk-base' });
    const curHi = h('div', { class: 'mk-hi' });
    const curBox = h('div', { class: 'mk-cur-box' }, [curBase, curHi]);
    curEl.append(curBox);
    const nextEl = h('div', { class: 'mk-line next' });
    lyricsEl.append(prevEl, curEl, nextEl);

    const badgeDot = h('span', { class: 'dot' });
    const badge = h('button', { class: 'mk-badge', type: 'button' }, [
      badgeDot,
      h('span', { text: 'KTV' })
    ]);

    const statusEl = h('div', { class: 'mk-status', text: '待命' });
    const statusSub = h('div', { class: 'mk-status-sub' });
    const titleEl = h('div', { class: 'mk-title', text: '' });

    const importArea = h('textarea', {
      class: 'mk-import',
      placeholder: '貼上 LRC 歌詞，或 MyKtv 分享碼（MK1.…）'
    });

    const btnImportOk = h('button', { class: 'mk-btn primary', type: 'button', text: '套用' });
    const btnImport = h('button', { class: 'mk-btn', type: 'button', text: '匯入' });
    const btnFile = h('button', { class: 'mk-btn', type: 'button', text: '選檔' });
    const fileInput = h('input', { type: 'file', accept: '.lrc,.txt,text/plain', style: 'display:none' });

    const searchInput = h('input', {
      class: 'mk-input',
      type: 'text',
      placeholder: '歌名 / 歌手（找不到歌詞時自己搜）'
    });
    const btnSearch = h('button', { class: 'mk-btn', type: 'button', text: '搜尋' });
    const candBox = h('div', { class: 'mk-cands' });

    const offVal = h('span', { class: 'mk-val', text: '±0.0s' });
    const keyVal = h('span', { class: 'mk-val', text: '0' });
    const spdVal = h('span', { class: 'mk-val', text: '1.00x' });
    const vocVal = h('span', { class: 'mk-val', text: '0%' });

    const speedRange = h('input', { type: 'range', min: '50', max: '150', step: '1', value: '100' });
    const vocalRange = h('input', { type: 'range', min: '0', max: '100', step: '1', value: '0' });

    /* ---- 播放／音訊開關：一個一個關掉來找卡頓來源 ---- */
    const audOn = h('button', { class: 'mk-btn', type: 'button', text: '原生播放' });
    const audLat = h('button', { class: 'mk-btn', type: 'button', text: '延遲 低' });
    /* 一鍵把「去人聲 / Key」歸零：很多人按了「接管中」才發現效果早就開著，
     * 於是聽到破音或變小聲。這顆按鈕讓「純淨直通」只要一下。 */
    const btnZeroFx = h('button', { class: 'mk-btn', type: 'button', text: '效果歸零' });
    const audLim = h('button', { class: 'mk-btn', type: 'button', text: '限幅' });
    const audSm = h('button', { class: 'mk-btn', type: 'button', text: '平滑' });
    const audSp = h('button', { class: 'mk-btn', type: 'button', text: 'SP' });
    const audTxt = h('button', { class: 'mk-btn', type: 'button', text: '字幕 開' });
    const audAnim = h('button', { class: 'mk-btn', type: 'button', text: '上色 開' });
    const btnSuspend = h('button', { class: 'mk-btn', type: 'button', text: '全部暫停' });
    const audInfo = h('div', { class: 'mk-audio', text: '' });
    const perfEl = h('div', { class: 'mk-perf', text: '' });

    const body = h('div', { class: 'mk-body' }, [
      titleEl,
      h('div', { class: 'mk-row' }, [
        h('span', { class: 'mk-lab', text: '字幕' }),
        h('button', { class: 'mk-btn', type: 'button', text: '−0.1s', onclick: () => cb.onOffset && cb.onOffset(-0.1) }),
        offVal,
        h('button', { class: 'mk-btn', type: 'button', text: '+0.1s', onclick: () => cb.onOffset && cb.onOffset(0.1) }),
        h('button', { class: 'mk-btn', type: 'button', text: '歸零', onclick: () => cb.onResetOffset && cb.onResetOffset() })
      ]),
      h('div', { class: 'mk-row' }, [
        h('span', { class: 'mk-lab', text: 'Key' }),
        h('button', { class: 'mk-btn', type: 'button', text: '♭', onclick: () => cb.onKey && cb.onKey(-1) }),
        keyVal,
        h('button', { class: 'mk-btn', type: 'button', text: '♯', onclick: () => cb.onKey && cb.onKey(1) }),
        h('button', { class: 'mk-btn', type: 'button', text: '原key', onclick: () => cb.onKey && cb.onKey(0, true) })
      ]),
      h('div', { class: 'mk-row' }, [
        h('span', { class: 'mk-lab', text: '速度' }),
        speedRange,
        spdVal
      ]),
      h('div', { class: 'mk-row' }, [
        h('span', { class: 'mk-lab', text: '去人聲' }),
        vocalRange,
        vocVal
      ]),
      h('div', { class: 'mk-audio-row' }, [audOn, audLat, btnZeroFx, audLim, audSm, audSp, audTxt, audAnim, btnSuspend]),
      h('div', { class: 'mk-row' }, [
        btnImport,
        btnFile,
        btnImportOk,
        h('button', { class: 'mk-btn', type: 'button', text: '重新抓取', onclick: () => cb.onRefetch && cb.onRefetch() }),
        h('button', { class: 'mk-btn', type: 'button', text: '分享碼', onclick: () => cb.onShare && cb.onShare() })
      ]),
      importArea,
      fileInput,
      h('div', { class: 'mk-row' }, [searchInput, btnSearch]),
      candBox,
      statusEl,
      statusSub,
      h('div', { class: 'mk-hint', text: 'MyKtv 0.3.3　快捷鍵：Alt+[ / ] 校正字幕　Alt+↑ / ↓ 升降 Key' })
    ]);

    /* 狀態列放在面板「外面」（不進捲動區）：面板內容再長，狀態列也永遠看得到 */
    const foot = h('div', { class: 'mk-foot' }, [audInfo, perfEl]);
    const panel = h('div', { class: 'mk-panel' }, [badge, body, foot]);

    // 避免點擊面板時觸發 YouTube 播放／暫停（bubble 階段攔，才不會擋到面板自己的按鈕）
    for (const evt of ['click', 'dblclick', 'mousedown', 'pointerdown']) {
      panel.addEventListener(evt, (e) => e.stopPropagation());
    }
    panel.addEventListener('keydown', (e) => e.stopPropagation());

    const wrap = h('div', { class: 'mk-root' }, [lyricsEl, panel]);
    root.appendChild(wrap);

    badge.addEventListener('click', () => {
      /* 暫停狀態下點徽章 = 恢復（不然「全部暫停」按鈕被隱藏後就沒出口了） */
      if (suspended) {
        suspended = false;
        api.setSuspended(false);
        cb.onSuspend && cb.onSuspend(false);
        panel.classList.add('open');
        return;
      }
      panel.classList.toggle('open');
    });

    btnImport.addEventListener('click', () => {
      panel.classList.add('importing');
      importArea.focus();
    });
    btnImportOk.addEventListener('click', () => {
      const raw = importArea.value.trim();
      if (raw && cb.onImport) cb.onImport(raw);
      panel.classList.remove('importing');
    });

    const runSearch = () => {
      const q = searchInput.value.trim();
      if (cb.onSearch) cb.onSearch(q);
    };
    btnSearch.addEventListener('click', runSearch);
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runSearch();
      }
    });
    btnFile.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      if (f && cb.onImportFile) cb.onImportFile(f);
      fileInput.value = '';
    });

    speedRange.addEventListener('input', () => {
      const v = Number(speedRange.value) / 100;
      spdVal.textContent = v.toFixed(2) + 'x';
      cb.onSpeed && cb.onSpeed(v);
    });
    vocalRange.addEventListener('input', () => {
      const v = Number(vocalRange.value) / 100;
      vocVal.textContent = Math.round(v * 100) + '%';
      cb.onVocal && cb.onVocal(v);
    });

    /* ---- 播放開關：把每一個會影響播放的東西做成獨立按鈕 ---- */
    const aud = { enabled: false, limiter: true, smooth: true, latency: 'interactive', sp: false, lyrics: true, animate: true };
    const LAT_LABEL = { interactive: '低', balanced: '平衡', playback: '穩' };
    const LAT_ORDER = ['interactive', 'balanced', 'playback'];
    /* 目前套用中的效果值（給「效果歸零」按鈕判斷要不要亮） */
    let curVoice = 0;
    let curSemis = 0;

    function paintAudio() {
      audOn.textContent = aud.enabled ? '接管中' : '原生播放';
      audOn.classList.toggle('on', aud.enabled);
      audLat.textContent = '延遲 ' + (LAT_LABEL[aud.latency] || '低');
      audLat.classList.toggle('on', aud.latency !== 'interactive');
      const hasFx = curVoice > 0.001 || Math.abs(curSemis) > 0.001;
      btnZeroFx.classList.toggle('on', hasFx);
      btnZeroFx.textContent = hasFx ? '效果歸零' : '無效果';
      audLim.classList.toggle('on', aud.limiter);
      audSm.classList.toggle('on', aud.smooth);
      audSp.classList.toggle('on', aud.sp);
      audSp.classList.toggle('warn', aud.sp);
      audTxt.textContent = aud.lyrics ? '字幕 開' : '字幕 關';
      audTxt.classList.toggle('on', aud.lyrics);
      audAnim.textContent = aud.animate ? '上色 開' : '上色 關';
      audAnim.classList.toggle('on', aud.animate);
    }

    const fireAudio = (patch) => {
      Object.assign(aud, patch);
      paintAudio();
      cb.onAudio && cb.onAudio(patch);
    };

    audOn.addEventListener('click', () => fireAudio({ enabled: !aud.enabled }));
    audLat.addEventListener('click', () => {
      const i = LAT_ORDER.indexOf(aud.latency);
      fireAudio({ latency: LAT_ORDER[(i + 1) % LAT_ORDER.length] });
    });
    btnZeroFx.addEventListener('click', () => {
      curVoice = 0;
      curSemis = 0;
      vocalRange.value = '0';
      vocVal.textContent = '0%';
      keyVal.textContent = '0';
      paintAudio();
      cb.onResetFx && cb.onResetFx();
    });
    audLim.addEventListener('click', () => fireAudio({ limiter: !aud.limiter }));
    audSm.addEventListener('click', () => fireAudio({ smooth: !aud.smooth }));
    audSp.addEventListener('click', () => fireAudio({ scriptProcessor: !aud.sp }));
    audTxt.addEventListener('click', () => {
      const on = !aud.lyrics;
      aud.lyrics = on;
      paintAudio();
      cb.onShowLyrics && cb.onShowLyrics(on);
    });
    audAnim.addEventListener('click', () => {
      const on = !aud.animate;
      aud.animate = on;
      paintAudio();
      api.setAnimate(on);
      cb.onAnimate && cb.onAnimate(on);
    });

    let suspended = false;
    btnSuspend.addEventListener('click', () => {
      suspended = true;
      api.setSuspended(true);
      cb.onSuspend && cb.onSuspend(true);
    });
    paintAudio();

    let raf = 0;

    /* ---- 字幕外觀（由設定頁控制）---- */
    const rgb = (hex) => {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ''));
      return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
    };
    const fade = (hex, a, dflt) => {
      const c = rgb(hex);
      if (!c) return dflt;
      return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    };
    const stroke = (w, c) => {
      const r = Number(w) || 0;
      if (!r) return 'none';
      const out = [];
      for (const [dx, dy] of [[-r, 0], [r, 0], [0, -r], [0, r], [-r, -r], [r, -r], [-r, r], [r, r]]) {
        out.push(`${dx}px ${dy}px 0 ${c}`);
      }
      return out.join(',');
    };

    const api = {
      host,
      root,
      wrap,
      setStyle(f) {
        if (!f) return;
        const st = host.style;
        st.setProperty('--mk-size', Math.round(Number(f.size) || 40) + 'px');
        st.setProperty('--mk-side', Math.round(Number(f.side) || 22) + 'px');
        st.setProperty('--mk-side-color', fade(f.color, 0.55, 'rgba(255,255,255,.55)'));
        st.setProperty('--mk-cur-color', fade(f.color, 0.42, 'rgba(255,255,255,.42)'));
        st.setProperty('--mk-a1', f.active || '#ffd24d');
        st.setProperty('--mk-a2', f.active2 || f.active || '#ff5fa2');
        st.setProperty('--mk-shadow', stroke(f.stroke, f.strokeColor || '#000000'));
        st.setProperty('--mk-glow', Number(f.stroke) > 0 ? fade(f.strokeColor, 0.75, 'rgba(0,0,0,.75)') : 'transparent');
      },
      setPanelOpen(open) {
        panel.classList.toggle('open', !!open);
      },
      setStatus(text, kind, sub) {
        statusEl.textContent = text || '';
        statusEl.className = 'mk-status' + (kind ? ' ' + kind : '');
        statusSub.textContent = sub || '';
      },
      setTitle(t) {
        titleEl.textContent = t || '';
      },
      /* 播放／音訊開關的狀態（由 content.js 依實際設定同步） */
      setAudio(a) {
        if (!a) return;
        if (a.enabled != null) aud.enabled = !!a.enabled;
        if (a.limiter != null) aud.limiter = a.limiter !== false;
        if (a.smooth != null) aud.smooth = a.smooth !== false;
        if (a.latency) aud.latency = a.latency;
        if (a.scriptProcessor != null) aud.sp = a.scriptProcessor === true;
        if (a.lyrics != null) aud.lyrics = a.lyrics !== false;
        if (a.animate != null) aud.animate = a.animate !== false;
        paintAudio();
      },
      setAnimate(on) {
        animateOn = on !== false;
        lastClip = null; // 下一次 show 一定重畫
      },
      setSuspended(on) {
        suspended = on === true;
        wrap.classList.toggle('suspended', suspended);
        if (suspended) {
          /* 宿主縮到 0×0：不再有一整層透明 div 蓋在影片上 */
          host.style.inset = 'auto';
          host.style.right = '0';
          host.style.bottom = '0';
          host.style.width = '0';
          host.style.height = '0';
        } else {
          host.style.inset = '0';
          host.style.right = '';
          host.style.bottom = '';
          host.style.width = '';
          host.style.height = '';
        }
        badge.textContent = '';
        badge.appendChild(badgeDot);
        badge.appendChild(h('span', { text: suspended ? 'KTV 已暫停（點我恢復）' : 'KTV' }));
        if (suspended) {
          panel.classList.remove('open');
          lyricsEl.classList.remove('on');
        }
      },
      setAudioInfo(text, kind) {
        audInfo.textContent = text || '';
        audInfo.className = 'mk-audio' + (kind ? ' ' + kind : '');
      },
      setPerf(text, bad) {
        perfEl.textContent = text || '';
        perfEl.className = 'mk-perf' + (bad ? ' bad' : '');
      },
      setValues(v) {
        if (!v) return;
        if (v.offset != null) offVal.textContent = global.MyKtvLRC.fmtOffset(v.offset);
        if (v.semitones != null) {
          curSemis = Number(v.semitones) || 0;
          keyVal.textContent = (curSemis > 0 ? '+' : '') + curSemis;
        }
        if (v.speed != null) {
          spdVal.textContent = Number(v.speed).toFixed(2) + 'x';
          speedRange.value = String(Math.round(v.speed * 100));
        }
        if (v.vocal != null) {
          curVoice = Number(v.vocal) || 0;
          vocVal.textContent = Math.round(curVoice * 100) + '%';
          vocalRange.value = String(Math.round(curVoice * 100));
        }
        paintAudio();
        if (v.active != null) badge.classList.toggle('live', !!v.active);
      },
      setLyrics(lines) {
        lines = Array.isArray(lines) ? lines : [];
        api.lines = lines;
        lyricsEl.classList.toggle('on', lines.length > 0);
        prevEl.textContent = '';
        nextEl.textContent = '';
        curBase.textContent = '';
        curHi.textContent = '';
        curEl.classList.add('idle');
        curHi.style.clipPath = 'inset(0 100% 0 0)';
        show(-1, 0);
      },
      setCandidates(list, onPick) {
        candBox.textContent = '';
        const arr = Array.isArray(list) ? list : [];
        candBox.classList.toggle('on', arr.length > 0);
        for (const c of arr) {
          const bad = c.ok === false;
          const btn = h('button', {
            class: 'mk-cand' + (bad ? ' bad' : ''),
            type: 'button',
            title: (bad ? (c.reason ? c.reason + '｜' : '') : '') + (c.label || '')
          });
          btn.appendChild(h('span', { class: 'src', text: c.sourceName || c.source || '' }));
          btn.appendChild(document.createTextNode((bad ? '⚠ ' : '') + (c.label || c.trackName || '?')));
          btn.addEventListener('click', () => {
            if (onPick) onPick(c);
          });
          candBox.appendChild(btn);
        }
      },
      setSearchValue(v) {
        searchInput.value = String(v || '');
      },
      show,
      destroy() {
        if (raf) cancelAnimationFrame(raf);
        host.remove();
      }
    };

    let lastPrev = null;
    let lastNext = null;
    let lastClip = null;
    let animateOn = true;

    function show(idx, progress) {
      const lines = api.lines || [];
      const prev = idx > 0 ? lines[idx - 1] : null;
      const cur = idx >= 0 && idx < lines.length ? lines[idx] : null;
      const next = idx + 1 < lines.length ? lines[idx + 1] : null;

      /* 只在文字真的變了才寫 DOM：每幀都寫 textContent 會讓整個圖層重排 */
      const pt = prev ? prev.text : '';
      if (pt !== lastPrev) {
        prevEl.textContent = pt;
        lastPrev = pt;
      }
      const nt = next ? next.text : '';
      if (nt !== lastNext) {
        nextEl.textContent = nt;
        lastNext = nt;
      }

      if (cur) {
        if (curBase.textContent !== cur.text) curBase.textContent = cur.text;
        if (curHi.textContent !== cur.text) curHi.textContent = cur.text;
        curEl.classList.remove('idle');
        const p = animateOn ? Math.max(0, Math.min(1, progress || 0)) : 1;
        /* 量化到 0.2%，避免每幀都產生新的 style 字串（同一句內幾乎無感） */
        const clip = 'inset(0 ' + (Math.round((1 - p) * 500) / 5).toFixed(1) + '% 0 0)';
        if (clip !== lastClip) {
          curHi.style.clipPath = clip;
          lastClip = clip;
        }
      } else {
        if (curBase.textContent !== '') curBase.textContent = '';
        if (curHi.textContent !== '') curHi.textContent = '';
        curEl.classList.add('idle');
        if (lastClip !== 'inset(0 100% 0 0)') {
          curHi.style.clipPath = 'inset(0 100% 0 0)';
          lastClip = 'inset(0 100% 0 0)';
        }
      }
    }

    api.show = show;
    api.lines = [];
    return api;
  }

  global.MyKtvOverlay = { create };
})(window);
