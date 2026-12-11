English ｜ [繁體中文](README.md) ｜ [简体中文](README.zh-CN.md) ｜ [日本語](README.ja.md)

# MyKtv

KTV lyrics and backing-track extension for the YouTube player (Chrome Extension, Manifest V3).

It fetches lyrics for the video you are playing, paints them word by word in KTV style, and lets you
nudge the timing, remove the vocals, transpose the key and change the speed. Everything it finds —
lyrics, timing corrections, per-video settings — stays on your machine and is reused next time.

```
MyKtv/
├─ manifest.json
├─ rules.json                 Referer rule for the QQ Music lyrics API (declarativeNetRequest)
├─ icons/                     16 / 48 / 128
├─ src/
│  ├─ background.js           service worker: multi-source lyric lookup + match scoring + local cache
│  ├─ match.js                title/artist/duration matching rules (shared by worker and tests)
│  ├─ settings.js             defaults / normalisation / deep merge (shared everywhere)
│  ├─ hanzi.js                OpenCC simplified↔traditional table (simp→trad for display, trad→simp for matching)
│  ├─ hanzi-phrases.js        OpenCC phrase table (头发→頭髮, 干杯→乾杯); content script only
│  ├─ content/
│  │  ├─ lrc.js               LRC parsing, YouTube title parsing, share codes
│  │  ├─ overlay.js           Shadow DOM lyric layer + control panel (incl. search & candidate list)
│  │  ├─ content.js           navigation detection, lyric flow, sync loop, file import
│  │  └─ content.css           mount-point styles
│  ├─ page/bridge.js          MAIN world: Web Audio pipeline + YouTube caption track reader
│  ├─ options/                options page (appearance / conversion / lyrics sources)
│  └─ popup/                  toolbar popup
└─ tests/selftest.mjs         offline self-test (node tests/selftest.mjs)
```

## Install (developer mode)

Requires Chrome 111 or newer (uses a `world: "MAIN"` content script).

1. Open `chrome://extensions`
2. Turn on "Developer mode" (top right)
3. "Load unpacked" → pick this folder (the one containing `manifest.json`)
4. Open any YouTube watch page — a `KTV` badge appears in the bottom-right corner

After changing code, hit "Reload" on the extension card in `chrome://extensions`, then refresh the YouTube tab.

## Usage

Click the `KTV` badge at the bottom-right of the player to open the panel:

| Control | What it does |
|---|---|
| Lyrics −0.1s / +0.1s / reset | Timing correction, **saved locally** per video |
| Key ♭ / ♯ / original | Transpose ±12 semitones without changing speed |
| Speed | 0.50×–1.50×, pitch preserved (browser time-stretch) |
| Remove vocals | 0–100 %, phase-cancellation backing track |
| Search | Type "song artist" yourself and pick one of the candidates |
| Import / File | Paste LRC lyrics or a share code, or pick a `.lrc` file |
| Refetch | Ignore the cache and match again |
| Share code | Packs video + lyrics + corrections into one string on the clipboard |
| Playback toggles | `Native / Taken over`, `Latency`, `Reset FX`, `Limiter`, `Smooth`, `SP`, `Lyrics on/off`, `Paint on/off`, `Pause all` (see the troubleshooting order and fps readout below) |
| ⚙ Settings | Opens the options page (font size/colour, conversion, lyric sources) |

Shortcuts: `Alt` + `[` / `]` to shift the lyrics, `Alt` + `↑` / `↓` to transpose.

## KTV painting (each line gets its own time)

The paint speed is **not fixed** — it is the real interval from "this line starts" to "the next line starts":

* A 4-second line takes 4 seconds to fill; a 1-second line fills in 1 second, so every line tracks the singing
* The colour layer covers **only the width of the text itself**, not the whole 1100 px container. This matters:
  if the layer covered the container, a short line would sit in a small block at the centre and the paint would
  sweep the whole line in a fraction of its duration — it looks like "done in a flash, no KTV feel"
* Very long gaps (instrumental breaks > 8 s) finish painting within 8 s and stay full
* The last line has no successor, so it is estimated at 5 s

## Options

Click "⚙ Settings" in the toolbar popup, or `chrome://extensions` → MyKtv → "Extension options".
Settings live in `mk:settings` and apply to open YouTube tabs immediately (no reload needed).

### Lyric appearance

| Item | Range | Notes |
|---|---|---|
| Font size | 18–72 px | Current line |
| Neighbour size | 10–48 px | Previous/next line, faded automatically |
| Lyric colour | swatch / hex | Colour of unpainted characters (used faded) |
| Current colour | swatch / hex | Start colour of the KTV fill |
| Second gradient | swatch / hex | End colour of the gradient; same as the previous = solid |
| Stroke width / colour | 0–6 px | Outline so bright scenes don't swallow the text |

There is a live preview at the top of the page; sliders and colours update instantly.

### Simplified → Traditional

On by default. It only affects what is drawn:

* Fetched lyrics (mostly simplified from QQ / NetEase / Kugou) are converted at display time; the raw string,
  the cache and share codes are untouched
* Uses OpenCC **phrase tables**, so you get 頭髮 / 乾杯 / 關係 / 一隻 / 裡面 rather than 頭發 / 干杯 / 關系
* Turning it off restores the original simplified text instantly — no refetch

### Lyric sources

All six built-in sources can be toggled individually; disabled ones are never queried:

```
LRCLIB / QQ Music / NetEase Cloud Music / Kugou Music / lyrics.ovh / YouTube captions
```

Everything off still works (manual import / share codes / candidate list remain available).

### Custom server

At the bottom of "Lyric sources" you can add your own lyric site. The URL is a template whose variables are
substituted per lookup:

| Variable | Value |
|---|---|
| `{query}` | artist + title (e.g. `周杰倫 稻香`) |
| `{track}` | title |
| `{artist}` | artist |
| `{duration}` | video duration in seconds |
| `{videoId}` | YouTube video id |

Example: `https://my-lyrics.example/api?q={query}&dur={duration}`

Response format can be "auto / LRC / plain text / JSON". JSON is probed for `synced`, `lrc`, `lyrics`, `plain`,
`text` in that order. Chrome will ask for host permission when you add one (the extension only has the built-in
hosts by default). The "Test" button calls it with `周杰倫 稻香` and reports how many lines came back and how many
are timed. Up to 12 servers.

Custom results are scored together with the built-in sources (slightly lower weight than LRCLIB / QQ), so a
mismatched song is still rejected by the duration/artist checks.

### When no lyrics are found (there is always a way out)

Automatic matching runs five network sources plus the video's caption track in parallel; the first hit is used.
If all fail:

1. The panel lists the **candidates** (source, title, artist, duration) — click one to load it
2. Not the right one → change the keywords in "Search" (title, artist, or just the title) and search again
3. Still nothing → "File" to load a `.lrc`, or "Import" to paste lyric text
4. Manual imports are cached too, so they show up automatically next time

## Lyric sources

| Source | Content | Needs |
|---|---|---|
| **LRCLIB** | Official/community LRC; best timing for Western pop | no key |
| **QQ Music** | Main source for Chinese songs, official LRC | `rules.json` adds `Referer: https://y.qq.com/` |
| **NetEase Cloud Music** | Main source for Chinese songs, official LRC (drops "作词: …" credit lines) | — |
| **Kugou Music** | Backup for Chinese songs, LRC | — |
| **lyrics.ovh** | Plain English lyrics (evenly spread when there is no timing) | — |
| **YouTube captions** | Official MVs often ship Chinese subtitles; `bridge.js` reads the track from `playerResponse` | — |

Matching (rules in `src/match.js`, shared by the worker and the offline tests):

* Title parsing handles `artist - title`, `artist【title】`, `artist《title》`, `channel - Topic`, and strips an
  artist name repeated at the start of the title
* Titles are converted **traditional → simplified** before comparing (`src/hanzi.js`), so 溫柔 and 温柔 are the same song
* Titles must be similar; a mere "contains" match **also requires the artist to match**. So "a song that does not
  exist" is not confused with "the song 世界上不存在的歌", and other songs by the same artist cannot slip in
* Durations must be close (tolerance `max(14 s, 14 %)`), otherwise rejected
* Every result is cached in `chrome.storage.local` as `mk:lyrics:<videoId>`; the same video is not fetched twice

### Wrong-song protection (no silent mistakes)

A miss is visible; a wrong match is not — so a wrong one must be blocked before it is applied:

* Every automatic result goes through `judge()` first; a failure means no apply, and the candidate list is shown
* **Cache hits are re-validated too.** Old cached entries without a `pick` field are treated as automatic and
  re-checked; if they no longer pass they are discarded and refetched — having a cache is no excuse for keeping a mistake
* The status line states the origin: `auto match`, `manual pick`, `manual import`, `share code`, `YouTube captions`, `cache`
* A genuine mismatch (e.g. force-picked from the list) turns the status line red with the reason
  (`title mismatch: 一開始到最後 ≠ 花與鐵` / `duration off by 60 s`) and opens the panel so you can switch
* Mismatching candidates are shown in red with the reason on hover, so you don't click blindly

## Audio pipeline (does not touch your sound by default)

```
(default) <video> ─────────────────────────────────▶ speakers      untouched native playback

(with effects) <video> ──MediaElementSource──▶ AudioWorkletNode("ktv-dsp") ──▶ destination
                                                  │
                                     ┌────────────┴────────────┐
                                vocal removal (phase)      key shift (granular + SOLA)
```

**By default the extension does not take over audio at all.** Unless you turn on "Taken over" and move
"Remove vocals / Key" away from 0, no `AudioContext` is even created → the YouTube playback path is exactly
the same as without the extension. Reason: `createMediaElementSource` permanently routes audio through Web Audio,
adding an output buffer — "sound behind the picture" almost always comes from this step.

* Taken over but effect is 0 (e.g. took over, Key back at 0) → `src → gain → destination` bypass, no worklet, one less stage.
* **One chain only**: one `AudioContext`, one `MediaElementSource`, one processing node. Track/ad changes rewire the element only; the context is never rebuilt.
* Speed goes through `video.playbackRate` (`preservesPitch`), so speed and key are independent; at 1.00 `playbackRate` is never written.
* Key shift uses 43 ms grains overlapped and added; each new grain is **SOLA cross-correlation aligned (with fractional interpolation)**,
  and only a **2.7 ms crossfade** is applied in the overlap (the old version crossfaded a whole 21 ms grain → the two waveforms
  drift apart and become a 47 Hz wobble that sounds like distortion).
* If `AudioWorklet` is unavailable (e.g. page CSP blocks blob workers) it falls back to `ScriptProcessorNode` with the same DSP code.
* Vocal removal is **mid/side + frequency split**: it attenuates only the centre between 150 Hz and 8 kHz, keeping bass and cymbals.
  The output amplitude is guaranteed not to exceed the original left/right channels (the old `L − v·R` doubled the side signal ≈ +6 dB,
  which clipped full-scale songs).
* **Vocal-removal gain compensation**: removing the centre always costs 2–4 dB, so the slow peak of the *processed* signal is checked
  for remaining headroom, and gain is added only when there is room (up to +4 dB). Full-scale songs get no boost — and never any clipping for the sake of it.
* Parameter smoothing: dragging "Remove vocals" or "Key" makes the applied value chase the target per sample (20 ms / 10 ms), no clicks.
* Overload protection is a **stateless soft knee**: nothing below 0.9 is touched; only the excess is compressed into 0.97 with `tanh`.
  The old one applied a global gain and released over 120 ms — full-scale pop stayed squashed → quieter and pumping. Turn it off with "Limiter".
* With zero effect it is still a bit-exact bypass.

### "Taken over" but it distorts or gets quieter?

The status line tells you **what is actually applied right now**:

```
DSP · vocal 35% · Key +2 · Worklet 48k · latency 24ms        ← DSP is really running
Taken over · bypass (no effect applied, sound should be native) ← taken over, effect is zero
```

If it says `vocal…` / `Key…`, your persisted settings still carry effect values — press **"Reset FX"**
(zeroes vocal removal and Key in one click) and you are back to a bit-exact bypass that should sound identical
to the extension not being installed.

The button area is a 3×3 grid:

```
Native / Taken over   Latency low        Reset FX
Limiter               Smooth             SP
Lyrics on/off         Paint on/off       Pause all
```

The panel is pinned inside the player and **scrolls on its own** when it does not fit, while the status line
(DSP / bypass / fps) sits outside the scroll area, so the status line is never clipped no matter how small the player is.

### If audio is delayed or stutters, turn things off one by one

Everything that affects playback is an independent switch (a row in the panel, the same group in Settings → "Playback & audio"):

| # | Turn off | Where | What it proves |
|---|---|---|---|
| 1 | KTV mode | popup top switch | Lyrics and all effects stop; native playback only |
| 2 | Audio takeover → "Native" | panel / settings | No Web Audio is built; effects disabled |
| 3 | Lyric layer | panel "Lyrics on/off" | Layer not drawn, sync loop not running (isolates the lyrics) |
| 4 | Overload protection | panel "Limiter" | No soft knee, one less stage |
| 5 | Parameter smoothing | panel "Smooth" | No per-sample chasing |
| 6 | Latency mode | panel "Latency low→balanced→stable" | `interactive` is the lowest; reload the tab after changing |
| 7 | Compatibility (SP) | panel "SP" | Uses ScriptProcessor (main thread, usually worse; only if worklet misbehaves) |
| 8 | Pause all | panel "Pause all" | Lyric layer removed, rAF stopped, host shrunk to 0×0, audio back to native; only the badge remains (click it to restore) |

"Pause all" is the **decisive test**: no per-frame work at all, no transparent layer over the video.
If playback still stutters like that, the extension runtime is not the cause.

### fps readout on the panel

The panel footer shows `xx fps ｜ slow frames n/s`, measured from the real `requestAnimationFrame` callback rate
(not the lyric update rate — lyrics update at a fixed 30 fps):

* Healthy playback should be close to the display refresh rate (60 / 120)
* A clearly low number (e.g. below 30) with slow frames → the browser really is dropping frames; compare with
  "Lyrics off" / "Pause all" to see whether the extension causes it
* If fps is fine but audio **sounds** half a beat late → that is audio output/device latency, not dropped frames

### Note about native playback

Once `createMediaElementSource()` is called, **that tab can never truly return to native playback** (Web Audio has no restore API).
So "Native" only disables effects and uses the bypass path — audio still goes through Web Audio.
To fully return to native: **refresh the tab (F5)** and do not use effects on that page.
The new default does not take over on page load; an audio context is only created when you actually move "Remove vocals / Key" away from 0.

The point of the order: first confirm sound is fine *without* takeover. If native playback also lags or stutters,
the extension is not the cause (disable the whole extension and compare once more).

## Self-test

```
node tests/selftest.mjs
```

Covers: LRC parsing (`mm:ss:cc`, multiple timestamps, word timing, offset), title parsing (`【】`/`《》`/dash/repeated artist),
share-code round-trip with Chinese, simplified/traditional conversion (phrases and Taiwanese glyphs, 了 is not turned into 瞭),
title matching (different title / another song by the same artist / contains-but-different-artist / 60 s duration gap all rejected,
simplified treated as the same song), cache re-validation (old entries without `pick` treated as automatic, manual picks kept but flagged,
`manual`/`shared`/`captions` not misjudged), settings normalisation (clamping, bad custom servers filtered, playback default is no takeover,
legacy data migration, latency mode validation), KTV paint timeline (each line uses the current→next interval, last line 5 s, break capped at 8 s),
DSP bit-exact bypass, +4 semitones = 554 Hz ±3 %, −5 semitones = 330 Hz, vocal removal attenuation > 15 dB,
loudness loss after vocal removal < 3 dB (compensation works), vocal removal does not boost the side signal,
soft knee touches only what exceeds 0.9 (sample-identical at 0.9 peak), 1.3 peak held below 0.97,
loudness difference after pitch shift < 1.5 dB, no hop-rate wobble on a 2 kHz tone (< 5 %),
no sample steps while dragging vocal removal, no NaN under continuous parameter changes.

Currently **106 tests pass**. They only cover pure logic and DSP; the UI and audio still need one run in real Chrome.

## Known limitations

* Only `youtube.com/watch` pages (Shorts / Music not handled)
* DRM videos expose no `<video>` audio → lyrics work, backing/key do not (the panel shows why)
* Vocal removal only attenuates the **centre** between 150 Hz and 8 kHz: if the voice is off-centre, heavily harmonised,
  or drenched in reverb, some remains; bass and cymbals are kept on purpose (removing them sounds like broken headphones).
  Large transposes (> ±5 semitones) still sound granular
* QQ Music relies on `declarativeNetRequest` to rewrite the Referer; if a Chrome policy change breaks it, the other sources still work
* Plain-text lyrics have no real timing and are spread evenly; fine-tune by hand
* If the video title yields no song title (radio shows, live archives) there is nothing to verify against, only duration
* Painting is **line-level** (LRC has no per-word timestamps): a line is assumed to be sung at a constant rate, so a long pause
  inside a line will drift; when a long line wraps, the whole block is swept, not line by line
* A custom server needs host permission; if you later move the URL to another host, re-add it to obtain permission

## License

MIT, see [LICENSE](LICENSE). Lyrics remain the property of their respective rights holders; this project only queries and displays them.
