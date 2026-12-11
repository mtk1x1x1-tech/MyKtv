/* MyKtv audio bridge —— 在頁面 MAIN world 建立唯一的音訊管線
 * <video> -> MediaElementSource -> KtvDSP(AudioWorklet，失敗則 ScriptProcessor) -> destination
 * 只處理兩件事：去人聲（mid/side 相位抵消）、升降 Key（granular 移調，時間軸不變）。
 * 變速交給 video.playbackRate（瀏覽器內建 time-stretch，音高不變），因此管線只有一條。
 */
(function () {
  'use strict';
  if (window.__myktvBridge) return;
  window.__myktvBridge = true;

  /* ---------------- DSP（同時被 Worklet 與 ScriptProcessor 使用） ---------------- */
  class KtvDSP {
    constructor(sr) {
      this.sr = sr || 48000;
      this.vocal = 0;
      this.semitones = 0;
      this.ratio = 1;
      this.pitchOn = false;

      /* 去人聲分頻：只衰減 150Hz–8kHz 的中置成分（人聲主體），低頻與空氣感保留。
       * 二階（兩層一階）讓 440Hz 這種測試音真的掉下去，不會被低頻段漏出來。 */
      this.lpLow1 = 0;
      this.lpLow2 = 0;
      this.lpHigh1 = 0;
      this.lpHigh2 = 0;
      this.bLow = 1 - Math.exp((-2 * Math.PI * 150) / this.sr);
      this.bHigh = 1 - Math.exp((-2 * Math.PI * 8000) / this.sr);

      this.size = 1 << 16;
      this.ringL = new Float32Array(this.size);
      this.ringR = new Float32Array(this.size);
      this.w = 0;
      this.written = 0;

      this.hop = 1024;
      /* 交叉淡化只做 2.7ms（128 樣本）。舊版是淡化「一整個 hop」（21ms）：
       * 兩個 grain 在這 21ms 裡的讀取位置會愈差愈遠（+2 半音就差 125 個樣本，
       * 已經超過 440Hz 的一個週期）→ 疊加時互相抵消，出現 47Hz 的抖動，
       * 聽起來就是破音／金屬聲，而且平均音量也掉。淡化短、接點再用 SOLA 對齊才乾淨。 */
      this.xf = 128;
      this.grains = [
        { start: -1, off: -1, id: 0 },
        { start: -1, off: -1, id: 0 }
      ];
      this.newest = 0;   // grains 裡哪一顆是「剛生成」的（淡入中的那顆）
      this.gid = 0;
      this.timer = 0;

      /* 參數平滑：滑桿一動就換值會產生「喀啦」聲，所以每樣本慢慢追 */
      this.vSm = 0;
      this.aV = 1 - Math.exp(-1 / (0.02 * this.sr));
      this.ratioSm = 1;
      this.aR = 1 - Math.exp(-1 / (0.01 * this.sr));

      /* 安全限制：只有峰值真的超過 0.97 才軟削進去（tanh 膝點，0.97 以下完全相等）。
       * 舊版是「整段增益壓下去再慢慢放回」，在滿刻度的流行歌上會一直被壓著 →
       * 音量變小、又帶著 pumping 失真。軟削只動超過的部分，不改變整體音量。 */
      this.ceil = 0.97;
      this.knee = this.ceil * 0.94;

      /* 去人聲的音量補償：中置人聲被移掉之後整體能量會掉 2-4dB。
       * 用「移除後訊號的慢速峰值」看還剩多少空間，有空間才補 → 不會為了補音量而破音。 */
      this.pkEnv = 1;
      this.aPk = 1 - Math.exp(-1 / (0.01 * this.sr));
      this.rPk = 1 - Math.exp(-1 / (0.4 * this.sr));
      this.mkMax = 1.6;   // 最多 +4dB

      /* 這兩個都可以在設定頁關掉（卡頓／味道不對時一個一個測） */
      this.limiterOn = true;
      this.smoothOn = true;
    }

    setLimiter(on) {
      this.limiterOn = on !== false;
    }

    setSmooth(on) {
      this.smoothOn = on !== false;
    }

    setVocal(v) {
      v = Number(v) || 0;
      this.vocal = Math.max(0, Math.min(1, v));
    }

    setPitch(st) {
      st = Number(st) || 0;
      st = Math.max(-12, Math.min(12, st));
      const was = this.pitchOn;
      this.semitones = st;
      this.ratio = Math.pow(2, st / 12);
      this.pitchOn = Math.abs(st) > 0.001;
      if (was && !this.pitchOn) {
        this.grains[0].off = -1;
        this.grains[1].off = -1;
        this.newest = 0;
      }
      if (!was && this.pitchOn) {
        this.grains[0].off = -1;
        this.grains[1].off = -1;
        this.newest = 0;
        this.timer = 0;
        this.ratioSm = this.ratio;
      }
    }

    spawn(ratio) {
      ratio = ratio || this.ratio;
      const g0 = this.grains[0];
      const g1 = this.grains[1];
      let g;
      let ref;
      if (g0.off < 0) {
        g = g0;
        ref = g1;
      } else if (g1.off < 0) {
        g = g1;
        ref = g0;
      } else if (g0.off >= g1.off) {
        g = g0;
        ref = g1;
      } else {
        g = g1;
        ref = g0;
      }

      const ALIGN = 160;
      const D = Math.ceil((this.hop + this.xf) * ratio) + 16 + ALIGN;
      const base = this.written - D;
      let start = base;

      // SOLA：新 grain 的起點對齊「正在播放的 grain 現在讀到的位置」，
      // 兩份波形同相，短淡化期間才不會互相抵消（舊版只對齊起點、淡化卻長達 21ms）。
      const refPos = ref.off >= 0 ? Math.floor(ref.start + ref.off * ratio) : -1;
      const W = this.xf;
      if (refPos > 0 && refPos + W < this.written && base - ALIGN >= 0) {
        const size = this.size;
        const ring = this.ringL;
        let best = -2;
        let bestLag = 0;
        for (let lag = -ALIGN; lag <= ALIGN; lag += 2) {
          const sc = this.corr(ring, size, base + lag, refPos, W);
          if (sc > best) {
            best = sc;
            bestLag = lag;
          }
        }
        if (best > 0.2) {
          /* 再用拋物線內插求「小數點」的對齊位置。高頻（5kHz 一個週期只有 9.6 個
           * 樣本）只要差 1 個樣本就是 37°，所以整數樣本的對齊不夠，會留下金屬感的邊帶。 */
          const m1 = this.corr(ring, size, base + bestLag - 1, refPos, W);
          const p1 = this.corr(ring, size, base + bestLag + 1, refPos, W);
          const den = m1 - 2 * best + p1;
          let frac = 0;
          if (den < -1e-6) frac = (0.5 * (m1 - p1)) / den;
          if (frac > 0.5) frac = 0.5;
          if (frac < -0.5) frac = -0.5;
          start = base + bestLag + frac;
        }
      }

      g.start = start;
      g.off = 0;
      g.id = ++this.gid;
      this.newest = g === g0 ? 0 : 1;
    }

    /* 兩段 ring 的正規化相關（1 = 完全相同相位） */    corr(ring, size, s, refPos, W) {
      if (s < 0 || s + W >= this.written) return -2;
      let dot = 0;
      let ea = 0;
      let eb = 0;
      for (let k = 0; k < W; k += 2) {
        const a = ring[(s + k) % size];
        const b = ring[(refPos + k) % size];
        dot += a * b;
        ea += a * a;
        eb += b * b;
      }
      return dot / Math.sqrt(ea * eb + 1e-12);
    }

    /* Catmull-Rom 四點內插。線性內插在 5kHz 附近會留下約 −16dB 的邊帶
     * （聽起來像鈸的「沙沙金屬感」），四點內插幾乎沒有。只有移調時會用到。 */
    rd(ring, size, i0, fr) {
      const m1 = ring[(i0 + size - 1) % size];
      const c0 = ring[i0 % size];
      const c1 = ring[(i0 + 1) % size];
      const c2 = ring[(i0 + 2) % size];
      return (
        c0 +
        0.5 * fr * (c1 - m1) +
        fr * fr * (m1 - 2.5 * c0 + 2 * c1 - 0.5 * c2) +
        fr * fr * fr * (0.5 * c2 - 0.5 * m1 + 1.5 * c0 - 1.5 * c1)
      );
    }

    process(inL, inR, outL, outR, n) {
      const hop = this.hop;
      const xf = this.xf;
      const size = this.size;
      const ringL = this.ringL;
      const ringR = this.ringR;
      const ceil = this.ceil;
      const knee = this.knee;
      const kW = ceil - knee;

      /* 目標值每塊讀一次，實際套用值是每樣本平滑後的（平滑可在設定頁關掉） */
      const vT = this.vocal;
      const rT = this.ratio;
      const aV = this.smoothOn ? this.aV : 1;
      const aR = this.smoothOn ? this.aR : 1;
      const aPk = this.aPk;
      const rPk = this.rPk;
      const mkMax = this.mkMax;
      const doLim = this.limiterOn;

      let vsm = this.vSm;
      let rsm = this.ratioSm;
      let pkEnv = this.pkEnv;

      const doVocal = vT > 0.001 || vsm > 0.001;
      const doPitch = this.pitchOn;

      for (let i = 0; i < n; i++) {
        vsm += (vT - vsm) * aV;
        rsm += (rT - rsm) * aR;

        let l = inL[i];
        let r = inR[i];

        if (doVocal) {
          /* 中/側分解後只衰減中置的中頻段（人聲主體）：
           * 低於 150Hz、高於 8kHz 的中置成分保留，所以 bass 與鑔聲不會消失，
           * 而且 |out| 永遠 <= max(|L|,|R|)，不會像 L-vR 那樣把側向訊號放大 2 倍而破音。 */
          const mid = (l + r) * 0.5;
          const side = (l - r) * 0.5;
          this.lpLow1 += (mid - this.lpLow1) * this.bLow;
          this.lpLow2 += (this.lpLow1 - this.lpLow2) * this.bLow;
          this.lpHigh1 += (mid - this.lpHigh1) * this.bHigh;
          this.lpHigh2 += (this.lpHigh1 - this.lpHigh2) * this.bHigh;
          const low = this.lpLow2;
          const high = mid - this.lpHigh2;
          const m = low + high + (mid - low - high) * (1 - vsm);
          l = m + side;
          r = m - side;

          /* 音量補償：人聲（連帶中置的鼓／貝斯泛音）被移掉後會明顯小聲。
           * 以「移除後」的慢速峰值判斷還剩多少 headroom，有空間才補，最多 +3.5dB。
           * 滿刻度的歌自然補不進去，但也不會為了補而削波。 */
          const pl = l < 0 ? -l : l;
          const pr = r < 0 ? -r : r;
          const pk = pl > pr ? pl : pr;
          pkEnv += (pk - pkEnv) * (pk > pkEnv ? aPk : rPk);
          const room = ceil / (pkEnv > 0.002 ? pkEnv : 0.002);
          let mk = 1 + 0.6 * vsm;
          if (mk > room) mk = room;
          if (mk > mkMax) mk = mkMax;
          if (mk > 1.0005) {
            l *= mk;
            r *= mk;
          }
        }

        ringL[this.w] = l;
        ringR[this.w] = r;
        this.w = (this.w + 1) % size;
        this.written++;

        let sl = l;
        let sr = r;

        if (doPitch) {
          if (this.timer === 0) this.spawn(rsm);
          this.timer = (this.timer + 1) % hop;

          /* 兩顆 grain：新的淡入（0→1，長度 xf）、舊的淡出（1→0），權重和恆為 1。
           * 淡出結束就把舊的丟掉；淡化短，相位差不會累積成抖動。 */
          const nw = this.grains[this.newest];
          const od = this.grains[1 - this.newest];
          const wNew = nw.off < 0 ? 0 : nw.off >= xf ? 1 : nw.off / xf;
          const wOld = od.off < 0 ? 0 : 1 - wNew;

          sl = 0;
          sr = 0;
          if (this.written >= 4) {
            if (wNew > 0) {
              let q = nw.start + nw.off * rsm;
              if (q < 0) q = 0;
              if (q > this.written - 3) q = this.written - 3;
              const i0 = Math.floor(q);
              const fr = q - i0;
              sl += wNew * this.rd(ringL, size, i0, fr);
              sr += wNew * this.rd(ringR, size, i0, fr);
            }
            if (wOld > 0) {
              let q = od.start + od.off * rsm;
              if (q < 0) q = 0;
              if (q > this.written - 3) q = this.written - 3;
              const i0 = Math.floor(q);
              const fr = q - i0;
              sl += wOld * this.rd(ringL, size, i0, fr);
              sr += wOld * this.rd(ringR, size, i0, fr);
            }
          }
          if (nw.off >= 0) nw.off++;
          if (od.off >= 0) {
            od.off++;
            if (od.off >= hop + xf) od.off = -1;
          }
        }

        /* 安全軟削（限幅）：0.97 以下完全不動，超過的部分用 tanh 膝點壓進 0.97。
         * 沒有整體增益的上下起伏，所以不會再出現「一直被壓著 → 變小聲 + 破音」。 */
        if (doLim) {
          let a = sl < 0 ? -sl : sl;
          if (a > knee) sl = (sl < 0 ? -1 : 1) * (knee + kW * Math.tanh((a - knee) / kW));
          a = sr < 0 ? -sr : sr;
          if (a > knee) sr = (sr < 0 ? -1 : 1) * (knee + kW * Math.tanh((a - knee) / kW));
        }
        outL[i] = sl;
        outR[i] = sr;
      }

      this.vSm = vsm;
      this.ratioSm = rsm;
      this.pkEnv = pkEnv;
    }
  }

  const PROCESSOR_SRC =
    '\nclass KtvProcessor extends AudioWorkletProcessor {' +
    'constructor(){super();this.dsp=new KtvDSP(sampleRate);' +
    'this.port.onmessage=(e)=>{const m=e.data||{};' +
    'if(m.vocal!=null)this.dsp.setVocal(m.vocal);' +
    'if(m.limiter!=null)this.dsp.setLimiter(m.limiter);' +
    'if(m.smooth!=null)this.dsp.setSmooth(m.smooth);' +
    'if(m.semitones!=null)this.dsp.setPitch(m.semitones);};' +
    'this.port.postMessage({ready:true});}' +
    'process(inputs,outputs){const out=outputs[0];if(!out||!out[0])return true;' +
    'const n=out[0].length;const inp=inputs[0];if(!inp||!inp.length)return true;' +
    'const l=inp[0],r=inp[1]||inp[0];' +
    'this.dsp.process(l,r,out[0],out[1]||out[0],n);return true;}' +
    '}\nregisterProcessor("ktv-dsp",KtvProcessor);';

  /* ---------------- 管線 ----------------
   * 原則：沒用到效果就完全不碰 <video> 的音訊。
   * 一旦 createMediaElementSource，YouTube 的聲音就永遠繞道 Web Audio（多一層輸出緩衝），
   * 「聲音比畫面慢」幾乎都來自這一步——所以不需要時就不要建立。
   */
  const cfg = {
    enabled: false,   // 接管音訊（建立 MediaElementSource）
    vocal: 0,
    semitones: 0,
    limiter: true,
    smooth: true,
    latency: 'interactive',
    sp: false
  };
  let ctx = null;
  let el = null;
  let srcNode = null;
  let sink = null;        // 共用輸出增益：直通與 DSP 都接到它
  let mode = 'native';    // native（沒接管）| bypass（接管但無效果）| dsp
  let hintUsed = '';      // 建立 AudioContext 時用的 latencyHint
  let needReload = false; // 延遲模式改了，但舊 context 不能改 → 要重新整理
  let lastTry = 0;
  let worklet = null;
  let sp = null;
  let spDsp = null;
  let workletState = 'idle'; // idle | ok | failed
  let workletPromise = null;
  const srcCache = new WeakMap();
  let lastError = '';

  const post = (type, payload) => {
    try {
      window.postMessage(Object.assign({ __myktv: 1, type }, payload || {}), '*');
    } catch (e) {
      /* ignore */
    }
  };

  const clamp = (v) => Math.max(-12, Math.min(12, Number(v) || 0));
  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const pickVideo = () =>
    document.querySelector('video.html5-main-video') || document.querySelector('video');

  function status(extra) {
    const lat = ctx ? Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000) : 0;
    return Object.assign(
      {
        ok: !!ctx && !!srcNode,
        mode,
        state: ctx ? ctx.state : 'none',
        worklet: workletState,
        sampleRate: ctx ? ctx.sampleRate : 0,
        latency: lat,
        hint: hintUsed,
        sp: !!sp,
        needReload,
        error: lastError
      },
      extra || {}
    );
  }

  function ensureCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      lastError = '此瀏覽器不支援 Web Audio';
      return null;
    }
    const hint =
      cfg.latency === 'playback' ? 'playback' : cfg.latency === 'balanced' ? 'balanced' : 'interactive';
    try {
      ctx = new AC({ latencyHint: hint });
    } catch (e) {
      ctx = new AC();
    }
    hintUsed = hint;
    return ctx;
  }

  function ensureSink() {
    if (sink && sink.context === ctx) return sink;
    sink = ctx.createGain();
    sink.gain.value = 1;
    sink.connect(ctx.destination);
    return sink;
  }

  function ensureWorklet() {
    if (workletState === 'ok') return Promise.resolve(true);
    if (workletState === 'failed') return Promise.resolve(false);
    if (workletPromise) return workletPromise;
    workletPromise = (async () => {
      try {
        const code = '(' + KtvDSP.toString() + ')' + PROCESSOR_SRC;
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        workletState = 'ok';
        return true;
      } catch (e) {
        workletState = 'failed';
        lastError = 'AudioWorklet 不可用，改用 ScriptProcessor：' + String(e && e.message ? e.message : e);
        return false;
      }
    })();
    return workletPromise;
  }

  function teardownDsp() {
    try {
      if (worklet) worklet.disconnect();
    } catch (e) {}
    try {
      if (sp) sp.disconnect();
    } catch (e) {}
    worklet = null;
    sp = null;
    spDsp = null;
  }

  function teardown() {
    teardownDsp();
    try {
      if (srcNode) srcNode.disconnect();
    } catch (e) {}
    srcNode = null;
    mode = 'native';
  }

  const cfgMsg = () => ({
    vocal: cfg.vocal,
    semitones: cfg.semitones,
    limiter: cfg.limiter,
    smooth: cfg.smooth
  });

  /* 接管但沒有要用效果：src → sink，中間不放任何節點（最省、延遲最小） */
  function routeBypass() {
    teardownDsp();
    if (!srcNode || !sink) return;
    try {
      srcNode.disconnect();
    } catch (e) {}
    srcNode.connect(sink);
    mode = 'bypass';
  }

  async function routeDsp() {
    const c = ctx;
    if (!c || !srcNode || !sink) return;
    if (mode === 'dsp' && worklet) {
      pushCfg();
      return;
    }
    let node = null;

    if (!cfg.sp) {
      const ok = await ensureWorklet();
      if (ok) {
        try {
          node = new AudioWorkletNode(c, 'ktv-dsp', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            channelCount: 2,
            channelCountMode: 'explicit',
            channelInterpretation: 'speakers'
          });
          node.port.postMessage(cfgMsg());
          worklet = node;
        } catch (e) {
          lastError = 'AudioWorklet 節點建立失敗：' + String(e && e.message ? e.message : e);
          workletState = 'failed';
          node = null;
        }
      }
    }

    if (!node) {
      try {
        spDsp = new KtvDSP(c.sampleRate);
        spDsp.setVocal(cfg.vocal);
        spDsp.setPitch(cfg.semitones);
        spDsp.setLimiter(cfg.limiter);
        spDsp.setSmooth(cfg.smooth);
        sp = c.createScriptProcessor(2048, 2, 2);
        sp.onaudioprocess = (ev) => {
          const ib = ev.inputBuffer;
          const ob = ev.outputBuffer;
          if (ib.numberOfChannels < 2) {
            const l = ib.getChannelData(0);
            spDsp.process(l, l, ob.getChannelData(0), ob.getChannelData(1), l.length);
          } else {
            spDsp.process(
              ib.getChannelData(0),
              ib.getChannelData(1),
              ob.getChannelData(0),
              ob.getChannelData(1),
              ib.length
            );
          }
        };
        node = sp;
      } catch (e) {
        lastError = 'ScriptProcessor 建立失敗：' + String(e && e.message ? e.message : e);
        post('status', status({ reason: 'processor-failed' }));
        return;
      }
    }

    try {
      srcNode.disconnect();
    } catch (e) {}
    try {
      node.disconnect();
    } catch (e) {}
    srcNode.connect(node);
    node.connect(sink);
    mode = 'dsp';
  }

  async function attach() {
    const video = pickVideo();
    if (!video) {
      post('status', status({ reason: 'no-video' }));
      return;
    }
    lastTry = Date.now();
    const c = ensureCtx();
    if (!c) {
      post('status', status({ reason: 'no-audio-context' }));
      return;
    }
    if (video !== el) {
      teardown();
      el = video;
    }

    try {
      let node = srcCache.get(video);
      if (!node) {
        node = c.createMediaElementSource(video);
        srcCache.set(video, node);
      }
      srcNode = node;
    } catch (e) {
      lastError = '無法取得影片音訊（可能是 DRM 影片）：' + String(e && e.message ? e.message : e);
      post('status', status({ reason: 'media-source-failed' }));
      return;
    }

    lastError = '';
    ensureSink();
    if (needDsp()) await routeDsp();
    else routeBypass();
    if (c.state === 'suspended') c.resume().catch(() => {});
    post('status', status());
  }

  /* 有沒有效果要做？沒有就直通，不啟用 worklet（省 CPU、少一層處理） */
  function needDsp() {
    return cfg.enabled && (cfg.vocal > 0.001 || Math.abs(cfg.semitones) > 0.001);
  }

  /* 設定變更時走這裡：該接就接、該拆就拆（不重建 context） */
  async function sync() {
    if (!needDsp()) {
      if (srcNode) routeBypass();
      post('status', status());
      return;
    }
    const v = pickVideo();
    if (!v) {
      post('status', status({ reason: 'no-video' }));
      return;
    }
    if (v !== el || !srcNode) return attach();
    if (mode === 'dsp') {
      pushCfg();
      post('status', status());
      return;
    }
    await routeDsp();
    post('status', status());
  }

  function pushCfg() {
    const m = cfgMsg();
    if (worklet) {
      worklet.port.postMessage(m);
    }
    if (spDsp) {
      spDsp.setVocal(m.vocal);
      spDsp.setPitch(m.semitones);
      spDsp.setLimiter(m.limiter);
      spDsp.setSmooth(m.smooth);
    }
  }

  /* ---------------- YouTube 原生字幕（需要 MAIN world 才拿得到 playerResponse） ---------------- */
  function playerResponse() {
    try {
      const p = document.querySelector('#movie_player');
      if (p && typeof p.getPlayerResponse === 'function') {
        const r = p.getPlayerResponse();
        if (r && r.captions) return r;
      }
    } catch (e) {}
    try {
      if (window.ytInitialPlayerResponse) return window.ytInitialPlayerResponse;
    } catch (e) {}
    try {
      const cfg = window.ytplayer && window.ytplayer.config;
      if (cfg && cfg.args && cfg.args.player_response) return JSON.parse(cfg.args.player_response);
    } catch (e) {}
    return null;
  }

  const ZH_RE = /^(zh|cmn|yue)/i;

  function captionTracks() {
    const r = playerResponse();
    const list =
      (r && r.captions && r.captions.playerCaptionsTracklistRenderer && r.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
    return list
      .filter((t) => t && t.baseUrl)
      .map((t) => ({
        url: t.baseUrl,
        lang: t.languageCode || '',
        name: (t.name && (t.name.simpleText || (t.name.runs || []).map((x) => x.text).join(''))) || '',
        asr: !!t.kind && t.kind === 'asr',
        // 人工翻譯字幕通常帶 vssId 前綴（.zh-Hant 等），自動產生的為 a.zh
        translated: !!(t.isTranslatable && t.vssId && t.vssId.charAt(0) === '.')
      }))
      .sort((a, b) => rankTrack(a) - rankTrack(b));
  }

  function rankTrack(t) {
    let s = 0;
    if (ZH_RE.test(t.lang)) s -= 100; // 中文優先
    if (!t.asr) s -= 40; // 人工字幕優先於自動辨識
    if (!t.translated) s -= 10;
    return s;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.__myktv !== 1) return;

    if (d.type === 'captions') {
      let tracks = [];
      try {
        tracks = captionTracks();
      } catch (err) {
        tracks = [];
      }
      post('captions', { reqId: d.reqId, tracks });
    } else if (d.type === 'config') {
      const prevSp = cfg.sp;
      const prevLat = cfg.latency;
      if (d.enabled != null) cfg.enabled = d.enabled !== false;
      if (d.vocal != null) cfg.vocal = clamp01(d.vocal);
      if (d.semitones != null) cfg.semitones = clamp(d.semitones);
      if (d.limiter != null) cfg.limiter = d.limiter !== false;
      if (d.smooth != null) cfg.smooth = d.smooth !== false;
      if (d.sp != null) cfg.sp = d.sp === true;
      if (d.latency != null && ['interactive', 'balanced', 'playback'].includes(d.latency)) {
        cfg.latency = d.latency;
      }
      // AudioContext 的 latencyHint 建立後不能改，只能提示使用者重新整理
      if (ctx && cfg.latency !== prevLat) needReload = true;
      if (cfg.sp !== prevSp && srcNode) {
        teardownDsp();
        if (!cfg.enabled) routeBypass();
      }
      pushCfg();
      sync();
    } else if (d.type === 'attach') {
      attach();
    } else if (d.type === 'ping') {
      post('status', status());
    }
  });

  // 使用者手勢後恢復音訊執行（Chrome 自動播放政策）
  const resume = () => {
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  };
  for (const evt of ['pointerdown', 'keydown', 'play', 'playing']) {
    document.addEventListener(evt, resume, true);
  }

  /* 只在使用者真的接管音訊時才維持連線；沒接管時這段什麼都不做。
   * 失敗（例如 DRM）不再每 0.8 秒重試一次，改成 5 秒一次，避免無謂的卡頓。 */
  setInterval(() => {
    if (!cfg.enabled) return;
    const v = pickVideo();
    if (!v) return;
    if (v !== el) {
      attach();
      return;
    }
    if (!srcNode && Date.now() - lastTry > 5000) {
      attach();
      return;
    }
    resume();
  }, 1000);

  /* 不在載入時 attach：沒有要用效果就讓 YouTube 走原生播放 */
  if (document.readyState === 'complete') sync();
  else window.addEventListener('load', sync, { once: true });

  window.__myktvApi = { attach, sync, status, captionTracks };
})();
