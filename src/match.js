/* MyKtv 歌名／歌手比對（classic script，background 與離線測試共用）
 *
 * 這裡只做一件事：判斷「抓到的歌詞」是不是「這支影片」的歌。
 * 抓錯歌比抓不到更糟——使用者會以為 KTV 壞掉，所以判定要保守、而且理由要能顯示出來。
 */
(function (g) {
  'use strict';

  /* 繁體→簡體再比對：「溫柔」與「温柔」必須算同一首。hanzi.js 未必先載入，所以延後取用。 */
  const toSimp = (s) => (g.MyKtvHan ? g.MyKtvHan.toSimp(String(s || '')) : String(s || ''));

  const norm = (s) =>
    toSimp(s)
      .toLowerCase()
      .replace(/[\s\-_.,!?'"‘’“”()（）\[\]【】·・]/g, '');

  function bigrams(s) {
    const out = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g2 = s.slice(i, i + 2);
      out.set(g2, (out.get(g2) || 0) + 1);
    }
    return out;
  }

  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const den = a.length + b.length - 2;
    if (den <= 0) return 0;
    const A = bigrams(a);
    const B = bigrams(b);
    let hit = 0;
    for (const [k, n] of A) hit += Math.min(n, B.get(k) || 0);
    return (2 * hit) / den;
  }

  function nameMatches(name, wt) {
    const n = norm(name);
    if (!n || !wt) return true;
    return n === wt || n.includes(wt) || wt.includes(n) || dice(n, wt) >= 0.5;
  }

  function artistMatches(cand, want) {
    const ca = norm(cand.artistName);
    const wa = norm(want.artist);
    if (!ca || !wa) return true;
    if (ca === wa || ca.includes(wa) || wa.includes(ca)) return true;
    return dice(ca, wa) >= 0.25;
  }

  /* 回傳 { ok, reason }。reason 直接顯示給使用者（例：歌名不符：一開始到最後 ≠ 花與鐵）。 */
  function judge(cand, want) {
    if (!cand) return { ok: false, reason: '沒有候選' };
    const wt = norm(want && want.track);
    if (!wt) return { ok: true, reason: '' }; // 影片標題解析不出歌名，沒有可核對的依據

    const ct = norm(cand.trackName);
    if (!ct && !cand.altName) {
      return { ok: false, reason: '來源沒有歌名，無法核對' };
    }
    const exact = ct === wt || (cand.altName && norm(cand.altName) === wt);
    const byName = nameMatches(cand.trackName, wt) || (cand.altName && nameMatches(cand.altName, wt));
    if (!byName) {
      return { ok: false, reason: `歌名不符：${cand.trackName || '?'} ≠ ${want.track}` };
    }
    if (!exact && !artistMatches(cand, want)) {
      return { ok: false, reason: `歌手不符：${cand.artistName || '?'} ≠ ${want.artist || '?'}` };
    }
    if (want.duration && cand.duration) {
      const diff = Math.abs(Number(cand.duration) - Number(want.duration));
      if (diff > Math.max(14, want.duration * 0.14)) {
        return {
          ok: false,
          reason: `長度差 ${Math.round(diff)} 秒（${Math.round(cand.duration)}s vs ${Math.round(want.duration)}s）`
        };
      }
    }
    return { ok: true, reason: '' };
  }

  g.MyKtvMatch = { norm, dice, nameMatches, artistMatches, judge };
})(typeof globalThis !== 'undefined' ? globalThis : this);
