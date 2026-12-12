// 全合成音频(Web Audio,无外部素材文件):
//  - 圣诞树模式:依次循环播放公共领域圣诞歌(钟琴/钢片琴音色 + 低音和弦拨奏 + 雪橇铃),曲间渐隐渐入
//  - 银河模式:太空 pad + 低频嗡鸣 + 稀疏高频闪烁
//  - 穿梭模式:低音量夜空风声(滤波噪声+低频),setSpeed 调整截止/音高
//  - 背景音通过独立增益总线交叉淡入淡出
//  - 烟花(升空哨声 / 爆炸闷响 / 噼啪,多种随机变体)与手势短音效
// 对外接口:unlock / setMode / setMuted / isMuted(原有)+ firework / gesture(新增)
import { BUILT } from "./carols.js";
import { createSampleBank, distanceToParams, flyInterval, burstRate, boomProb, canBurst, MANIFEST } from "./samples.js";

const MASTER_VOL = 0.8;
const MUSIC_VOL = 0.5; // 背景乐总线(音乐盒+pad)
const AMB_VOL = 0.6; // 银河氛围总线
const FLY_VOL = 0.5; // 穿梭模式风声总线(低音量)
const SFX_VOL = 0.9; // 音效总线
const FADE = 1.2; // 交叉淡入淡出时间常数(秒),约 3.5s 收敛

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const GALAXY_MUSIC_VOL = 0.42; // 银河真实音乐(直接进 master,与合成层 AMB_VOL*0.16 平衡)
const TREE_FW_SCALE = 1.3; // 圣诞树模式烟花:同一套真实录音,近处观看所以比穿梭里的远景略响
const FLY_FW_SCALE = 1.0; // 穿梭烟花素材整体缩放(再乘距离衰减);素材本身按 RMS≈0.02 对齐偏轻,用户要求再大一些(原 0.4)
const CAROL_VOL = 0.8; // 圣诞歌子总线(再经 MUSIC_VOL),克制,不盖过烟花
const CAROL_GAP = 2.2; // 曲间停顿(秒)
const CAROL_FADE = 1.4; // 曲首渐入 / 曲尾渐出(秒)

export function createAudio() {
  let ctx = null;
  let master = null;
  let musicBus = null;
  let ambBus = null;
  let flyBus = null;
  let flyNodes = null;
  let flyStopTimer = 0;
  let speed = 1;
  let sfxBus = null;
  let noiseBuf = null;
  let muted = false;
  let mode = "tree";
  let timer = 0;
  let bank = null;
  let galaxyMusicOn = false;
  let musicTok = 0;
  let sampleIdle = 0;
  let flyFwTimer = 0;
  let flyStarts = [];
  let swellTimer = 0;
  let galaxyRev = null;
  let carolBus = null;
  let cs = null; // 当前歌曲播放状态
  let si = -1; // 当前曲目序号
  let lastRun = 0; // 上次真正调度的音频时间(用于挂起/静音后重新对齐)
  const beatListeners = new Set();
  let lastBeat = null;
  let ambNodes = null;
  let ambTimer = 0;
  let ambStopTimer = 0;
  let musicUntil = Infinity;
  let lastFw = 0;

  function init() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      ctx = new AC();
      const limiter = ctx.createDynamicsCompressor();
      limiter.connect(ctx.destination);
      master = ctx.createGain();
      master.gain.value = muted ? 0 : MASTER_VOL;
      master.connect(limiter);
      musicBus = ctx.createGain();
      ambBus = ctx.createGain();
      sfxBus = ctx.createGain();
      flyBus = ctx.createGain();
      flyBus.gain.value = 0;
      flyBus.connect(master);
      musicBus.gain.value = mode === "tree" ? MUSIC_VOL : 0;
      ambBus.gain.value = mode === "galaxy" ? AMB_VOL : 0;
      sfxBus.gain.value = SFX_VOL;
      musicBus.connect(master);
      ambBus.connect(master);
      sfxBus.connect(master);
      // 简易混响:短衰减噪声做卷积,让音乐盒更有空间感
      const rev = ctx.createConvolver();
      const len = Math.floor(ctx.sampleRate * 1.8);
      const ir = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
      }
      rev.buffer = ir;
      const revGain = ctx.createGain();
      revGain.gain.value = 0.35;
      rev.connect(revGain).connect(master);
      musicBus.reverbSend = rev;
      // 圣诞歌专用子总线 + 独立短混响(混响也经 musicBus,随模式交叉淡出)
      carolBus = ctx.createGain();
      carolBus.gain.value = CAROL_VOL;
      carolBus.connect(musicBus);
      const crev = ctx.createConvolver();
      const clen = Math.floor(ctx.sampleRate * 1.4);
      const cir = ctx.createBuffer(2, clen, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = cir.getChannelData(c);
        for (let i = 0; i < clen; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / clen) ** 3;
      }
      crev.buffer = cir;
      const crevSend = ctx.createGain();
      crevSend.gain.value = 0.22;
      const crevOut = ctx.createGain();
      crevOut.gain.value = 0.9;
      carolBus.connect(crevSend).connect(crev).connect(crevOut).connect(musicBus);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const nd = noiseBuf.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      try {
        bank = createSampleBank(ctx, master);
      } catch {
        bank = null;
      }
      applyMode(true);
      // 首次交互后延迟到空闲再预载烟花小素材(避免与 MediaPipe 模型下载抢带宽);银河音乐在首次进入银河时才加载
      sampleIdle = setTimeout(() => {
        const go = () => bank && bank.preload("fwBoom").then(() => bank.preload("fwCrackle")).catch(() => {});
        if (typeof requestIdleCallback === "function") requestIdleCallback(go, { timeout: 8000 });
        else go();
      }, 6000);
    } catch {
      ctx = null; // 任何失败都静默放弃,不影响页面
    }
  }

  // 浏览器要求用户手势后才能出声:首次点击/按键时创建并 resume
  function unlock() {
    try {
      if (!ctx) init();
      if (ctx && ctx.state === "suspended") {
        ctx.resume().then(() => applyMode(true), () => {});
        // 部分浏览器首次 resume 不触发后续回调,状态变成 running 时再补一次
        ctx.onstatechange = () => {
          if (ctx.state === "running") applyMode(true);
        };
      }
    } catch {
      /* 静默 */
    }
  }

  const ready = () => ctx && ctx.state === "running" && !muted;

  function noiseSrc(t, dur) {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur);
    return s;
  }

  // ---- 钢片琴/钟琴音符:基频 + 3 个泛音,短衰减;低音越高衰减越短 ----
  function celesta(freq, t, vol, len = 1) {
    const k = Math.min(1.5, Math.max(0.5, 440 / freq)) * len;
    for (const [ratio, amp, dec] of [[1, 1, 1.5], [2, 0.28, 0.8], [3, 0.1, 0.45], [5.4, 0.06, 0.18]]) {
      if (freq * ratio > 12000) continue;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = ratio === 1 ? "triangle" : "sine";
      o.frequency.value = freq * ratio;
      const d = dec * k;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol * amp, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(carolBus);
      o.start(t);
      o.stop(t + d + 0.05);
    }
  }

  // 柔和低音:正弦 + 轻微二次谐波,中等衰减
  function softBass(midi, t, dur, vol) {
    const f = mtof(midi);
    for (const [r, a] of [[1, 1], [2, 0.18]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f * r;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol * a, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(carolBus);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
  }

  // 和弦拨奏:低通三角波,短促
  function pluck(midi, t, vol) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    o.type = "triangle";
    o.frequency.value = mtof(midi);
    lp.type = "lowpass";
    lp.frequency.value = 1400;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
    o.connect(lp).connect(g).connect(carolBus);
    o.start(t);
    o.stop(t + 0.75);
  }

  // 雪橇铃:高通噪声短脉冲 + 窄带金属感
  function sleighBell(t, vol) {
    const s = noiseSrc(t, 0.12);
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 5200;
    const bp = ctx.createBiquadFilter();
    bp.type = "peaking";
    bp.frequency.value = 7600;
    bp.gain.value = 6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    s.connect(hp).connect(bp).connect(g).connect(carolBus);
  }

  // 把一首歌展开为按时间排序的事件(单位:拍),只在开始播放时构建一次
  function songEvents(song) {
    const ev = [];
    song.notes.forEach((n) => {
      const bar = Math.floor(Math.max(0, n.t - song.pickup + 1e-9) / song.beatsPerBar);
      const inBar = n.t - song.pickup - bar * song.beatsPerBar;
      const down = n.t >= song.pickup - 1e-9 && Math.abs(inBar) < 1e-9;
      ev.push({ t: n.t, k: "m", midi: n.midi, d: n.d, strength: down ? 1 : Number.isInteger(n.t) ? 0.7 : 0.45 });
    });
    song.chordSegs.forEach((c) => {
      ev.push({ t: c.t, k: "b", midi: c.bass, d: Math.min(c.d, 2) });
      for (let b = 1; b < c.d; b++) {
        ev.push({ t: c.t + b, k: "c", midi: c.tones[b % c.tones.length] });
      }
    });
    if (song.bells) {
      for (let t = song.pickup; t < song.totalBeats - 1e-9; t += 0.5) {
        ev.push({ t, k: "s", strength: Number.isInteger(t) ? 1 : 0.5 });
      }
    }
    return ev.sort((a, b) => a.t - b.t);
  }

  function startCarol(t) {
    si = (si + 1) % BUILT.length;
    const song = BUILT[si];
    const spb = 60 / song.bpm;
    const len = song.totalBeats * spb;
    cs = { song, spb, t0: t, i: 0, ev: songEvents(song), endT: t + len + 0.8 };
    const g = carolBus.gain;
    g.cancelScheduledValues(Math.max(0, t - 0.5));
    g.setValueAtTime(0.0001, t);
    g.linearRampToValueAtTime(CAROL_VOL, t + CAROL_FADE);
    g.setValueAtTime(CAROL_VOL, Math.max(t + CAROL_FADE, cs.endT - CAROL_FADE));
    g.linearRampToValueAtTime(0.0001, cs.endT);
  }

  // 节拍通知:音符发声时刻(而非调度时刻)回调 {beat, note, strength, song, time}
  function emitBeat(at, info) {
    const delay = Math.max(0, (at - ctx.currentTime) * 1000);
    setTimeout(() => {
      lastBeat = { ...info, time: performance.now() };
      for (const cb of beatListeners) {
        try {
          cb(lastBeat);
        } catch {
          /* 回调出错不影响播放 */
        }
      }
    }, delay);
  }

  function playEvent(e, at, song, spb) {
    const vel = e.strength ?? 0.7;
    if (e.k === "m") {
      celesta(mtof(e.midi), at, 0.075 * (0.8 + 0.2 * vel), Math.min(1.6, 0.8 + e.d * 0.25));
      if (beatListeners.size) emitBeat(at, { beat: e.t, note: e.midi, strength: vel, song: song.id });
    } else if (e.k === "b") softBass(e.midi, at, e.d * spb * 0.95, 0.06);
    else if (e.k === "c") pluck(e.midi + 12, at, 0.022);
    else if (e.k === "s") sleighBell(at, 0.012 * vel);
  }

  // 前瞻调度:每 ~100ms 检查一次,提前排入未来 0.5s 内的事件;歌曲依次循环,曲间停顿
  function musicTick() {
    clearTimeout(timer);
    if (!ctx) return;
    if (ctx.state === "running" && !muted && ctx.currentTime < musicUntil && carolBus) {
      const now = ctx.currentTime;
      // 挂起/静音/切走模式后回来:从下一首重新开始,而不是追赶补播
      if (!cs || now - lastRun > 1.0 || now > cs.endT + CAROL_GAP) startCarol(now + 0.15);
      lastRun = now;
      for (let guard = 0; guard < 400; guard++) {
        const e = cs.ev[cs.i];
        if (!e) {
          if (now + 0.5 >= cs.endT + CAROL_GAP) startCarol(cs.endT + CAROL_GAP);
          else break;
          continue;
        }
        const at = cs.t0 + e.t * cs.spb;
        if (at > now + 0.5) break;
        cs.i++;
        if (at >= now - 0.05) playEvent(e, Math.max(at, now), cs.song, cs.spb);
      }
    }
    timer = setTimeout(musicTick, 100);
  }

  // ---- 雪夜微风(树模式,混在 musicBus):带通噪声 + 慢 LFO ----
  // ---- 银河氛围:pad + 低频嗡鸣 + 噪声气流 ----
  function makeGalaxyReverb() {
    if (galaxyRev) return galaxyRev;
    const len = Math.floor(ctx.sampleRate * 4.5);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        lp += ((Math.random() * 2 - 1) - lp) * 0.35; // 简易低通:更暗更深
        d[i] = lp * (1 - i / len) ** 2.2;
      }
    }
    galaxyRev = ctx.createConvolver();
    galaxyRev.buffer = ir;
    return galaxyRev;
  }

  // 银河合成层:多声部慢速起伏 pad(五度/八度叠加,失谐锯齿+三角) + 深沉次低频涌动 + 周期性 swell + 长混响
  function startAmbient() {
    if (ambNodes || !ctx) return;
    const t = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 520;
    lp.Q.value = 0.6;
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.frequency.value = 0.045;
    lfoG.gain.value = 300;
    lfo.connect(lfoG).connect(lp.frequency);
    lfo.start(t);
    const padG = ctx.createGain();
    padG.gain.value = 0.17;
    lp.connect(padG).connect(ambBus);
    const rev = makeGalaxyReverb();
    const send = ctx.createGain();
    send.gain.value = 0.7;
    const revOut = ctx.createGain();
    revOut.gain.value = 0.9;
    padG.connect(send).connect(rev).connect(revOut).connect(ambBus);
    // 声部:A 小调开放排列,根音 + 五度 + 八度,每个频率一对轻微失谐的锯齿/三角
    const voices = [[55, 0.5], [82.41, 0.5], [110, 0.6], [164.81, 0.45], [220, 0.35], [329.63, 0.2], [440, 0.12]];
    const oscs = [];
    voices.forEach(([f, a], i) => {
      for (const [type, det, amp] of [["sawtooth", rand(5, 12), 0.35], ["triangle", -rand(3, 8), 0.8]]) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f;
        o.detune.value = det;
        const g = ctx.createGain();
        g.gain.value = a * amp;
        // 每个声部有各自的缓慢起伏,错开相位
        const l = ctx.createOscillator();
        const lg = ctx.createGain();
        l.frequency.value = 0.03 + i * 0.011;
        lg.gain.value = a * amp * 0.45;
        l.connect(lg).connect(g.gain);
        l.start(t + i * 1.7);
        o.connect(g).connect(lp);
        o.start(t);
        oscs.push(o, l);
      }
    });
    // 深沉次低频(~36Hz)缓缓涌动
    const sub = ctx.createOscillator();
    const subG = ctx.createGain();
    const subLfo = ctx.createOscillator();
    const subLfoG = ctx.createGain();
    sub.frequency.value = 36;
    subG.gain.value = 0.14;
    subLfo.frequency.value = 0.07;
    subLfoG.gain.value = 0.08;
    subLfo.connect(subLfoG).connect(subG.gain);
    sub.connect(subG).connect(ambBus);
    sub.start(t);
    subLfo.start(t);
    // 太空气流
    const air = ctx.createBufferSource();
    air.buffer = noiseBuf;
    air.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 700;
    bp.Q.value = 0.7;
    const airG = ctx.createGain();
    airG.gain.value = 0.03;
    const lfo2 = ctx.createOscillator();
    const lfo2G = ctx.createGain();
    lfo2.frequency.value = 0.05;
    lfo2G.gain.value = 300;
    lfo2.connect(lfo2G).connect(bp.frequency);
    lfo2.start(t);
    air.connect(bp).connect(airG).connect(ambBus);
    air.start(t);
    ambNodes = { oscs: [...oscs, sub, subLfo, lfo, lfo2, air], padG, lp };
    scheduleShimmer();
    scheduleSwell();
  }

  // 每 20~40 秒一次 swell:pad 音量与滤波缓缓升起(~7s)再落下(~9s)
  function scheduleSwell() {
    clearTimeout(swellTimer);
    if (mode !== "galaxy" || !ctx) return;
    swellTimer = setTimeout(() => {
      if (ready() && mode === "galaxy" && ambNodes) {
        const t = ctx.currentTime;
        const { padG, lp } = ambNodes;
        padG.gain.setTargetAtTime(0.3, t, 2.5);
        lp.frequency.setTargetAtTime(1100, t, 2.5);
        padG.gain.setTargetAtTime(0.17, t + 8, 3);
        lp.frequency.setTargetAtTime(520, t + 8, 3);
      }
      scheduleSwell();
    }, rand(20000, 40000));
  }

  function stopAmbient() {
    clearTimeout(ambTimer);
    clearTimeout(swellTimer);
    clearTimeout(ambStopTimer);
    // 等交叉淡出结束后再真正停止振荡器节省 CPU;期间若切回银河则取消
    ambStopTimer = setTimeout(() => {
      if (mode === "galaxy" || !ambNodes) return;
      for (const n of ambNodes.oscs) {
        try {
          n.stop();
        } catch {
          /* 已停止 */
        }
      }
      ambNodes = null;
    }, FADE * 5000);
  }

  function scheduleShimmer() {
    clearTimeout(ambTimer);
    if (mode !== "galaxy" || !ctx) return;
    ambTimer = setTimeout(() => {
      if (ready() && mode === "galaxy") {
        const t = ctx.currentTime;
        const f = mtof(pick([81, 84, 88, 91, 93]));
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        o.frequency.value = f;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.012, t + 0.4);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 3.5);
        if (pan) {
          pan.pan.value = rand(-0.8, 0.8);
          o.connect(g).connect(pan).connect(ambBus);
        } else o.connect(g).connect(ambBus);
        o.start(t);
        o.stop(t + 3.6);
      }
      scheduleShimmer();
    }, rand(1200, 3500));
  }

  // ---- 穿梭:夜空风声(滤波噪声 + 轻微低频),随速度调整截止/音高 ----
  function startFly() {
    clearTimeout(flyStopTimer);
    if (flyNodes || !ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.Q.value = 0.8;
    const windG = ctx.createGain();
    windG.gain.value = 0.22;
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.frequency.value = 0.11;
    lfoG.gain.value = 0.08;
    lfo.connect(lfoG).connect(windG.gain);
    src.connect(lp).connect(windG).connect(flyBus);
    const low = ctx.createOscillator();
    low.type = "sine";
    const lowG = ctx.createGain();
    lowG.gain.value = 0.07;
    low.connect(lowG).connect(flyBus);
    src.start(t, Math.random() * 1.5);
    low.start(t);
    lfo.start(t);
    flyNodes = { src, low, lfo, lp };
    applySpeed(true);
  }

  function stopFly() {
    clearTimeout(flyStopTimer);
    flyStopTimer = setTimeout(() => {
      if (mode === "fly" || !flyNodes) return;
      for (const n of [flyNodes.src, flyNodes.low, flyNodes.lfo]) {
        try {
          n.stop();
        } catch {
          /* 已停止 */
        }
      }
      flyNodes = null;
    }, FADE * 5000);
  }

  // speed:1 正常,>1 加速(更亮更高),<1 慢动作(更低沉)
  function applySpeed(immediate = false) {
    if (!ctx || !flyNodes) return;
    const t = ctx.currentTime;
    const k = immediate ? 0.05 : 0.25;
    const sp = Math.max(0.1, Math.min(3, speed));
    flyNodes.lp.frequency.setTargetAtTime(160 + 380 * sp ** 1.2, t, k);
    flyNodes.low.frequency.setTargetAtTime(38 + 22 * sp, t, k);
  }

  function setSpeed(x) {
    try {
      if (!Number.isFinite(x)) return;
      speed = x;
      applySpeed();
    } catch {
      /* 静默 */
    }
  }

  // 背景交叉淡入淡出:两条总线的增益互相渐变
  function applyMode(initial = false) {
    if (!ctx) return;
    const t = ctx.currentTime;
    const tau = initial ? 0.3 : FADE;
    const tree = mode === "tree";
    const galaxy = mode === "galaxy";
    musicBus.gain.setTargetAtTime(tree ? MUSIC_VOL : 0, t, tau);
    ambBus.gain.setTargetAtTime(galaxy ? AMB_VOL : 0, t, tau);
    if (flyBus) flyBus.gain.setTargetAtTime(mode === "fly" ? FLY_VOL : 0, t, tau);
    if (mode === "fly") startFly();
    else stopFly();
    syncSamples();
    if (tree) {
      musicUntil = Infinity;
      stopAmbient();
    } else if (mode === "fly") {
      musicUntil = t + FADE * 5;
      stopAmbient();
    } else {
      musicUntil = t + FADE * 5; // 音乐盒淡出后不再排新音符
      clearTimeout(ambStopTimer);
      startAmbient();
    }
    if (!timer) musicTick();
  }

  // ---- 真实素材:银河音乐 / 穿梭远处烟花 ----
  function syncSamples() {
    if (!bank || !ctx) return;
    const galaxy = mode === "galaxy";
    if (galaxy && ctx.state === "running" && !galaxyMusicOn) {
      galaxyMusicOn = true;
      const tok = ++musicTok;
      bank.playMusic("galaxy_music", { gain: GALAXY_MUSIC_VOL, fadeIn: 3 }).then(
        (h) => {
          if (mode !== "galaxy" || tok !== musicTok) h.stop(0.5);
        },
        () => {},
      );
    } else if (!galaxy && galaxyMusicOn) {
      galaxyMusicOn = false;
      musicTok++;
      bank.stopMusic(1.5);
    }
    if (mode === "fly" && ctx.state === "running") {
      if (!flyFwTimer) {
        bank.preload("fwBoom").then(() => bank.preload("fwCrackle")).catch(() => {});
        scheduleFlyFw();
      }
    } else {
      clearTimeout(flyFwTimer);
      flyFwTimer = 0;
    }
  }

  function scheduleFlyFw() {
    clearTimeout(flyFwTimer);
    flyFwTimer = setTimeout(() => {
      if (mode !== "fly") return void (flyFwTimer = 0);
      // 渲染侧已在做声画同步时(近 4 秒内收到过外部通知),不再随机补声,避免重复
      if (performance.now() - lastExtBurst > 4000) burstImpl({ distance: rand(25, 115), pan: rand(-1, 1), size: Math.random() * 0.6 });
      scheduleFlyFw();
    }, flyInterval(speed) * 1000);
  }

  // 精确同步接口:渲染侧每次爆炸时调用 audio.flyBurst({distance 10~120, pan -1~1, size 0~1})
  // 返回是否真的排入(限流/未就绪/素材未加载时为 false)。仅在穿梭模式有效。
  let lastExtBurst = -1e9;
  function flyBurst(o = {}) {
    lastExtBurst = performance.now();
    return burstImpl(o);
  }
  function burstImpl(o = {}) {
    try {
      if (!bank || !ready() || mode !== "fly") return false;
      const now = ctx.currentTime;
      flyStarts = flyStarts.filter((t) => t > now - 1.5);
      if (!canBurst(flyStarts, now)) return false;
      const size = Number.isFinite(o.size) ? Math.min(1, Math.max(0, o.size)) : 0.5;
      const dist = Number.isFinite(o.distance) ? o.distance : 60;
      const p = distanceToParams(dist * 4); // 10~120 映射到 40~480 世界单位
      p.delay = Math.min(p.delay, 0.12) * 0.5; // 声画同步:声速延迟压到很小(原物理延迟最大约 0.5s 会明显滞后于画面)
      const cat = Math.random() < boomProb(size) ? "fwBoom" : "fwCrackle";
      const names = Object.keys(MANIFEST).filter((n) => MANIFEST[n].category === cat);
      const name = pick(names);
      const when = now + 0.02 + p.delay;
      flyStarts.push(now);
      bank.play(name, {
        when,
        gain: MANIFEST[name].gain * FLY_FW_SCALE * p.gain * (0.6 + 0.4 * size) * rand(0.85, 1.15),
        lowpassHz: p.lowpassHz,
        pan: Number.isFinite(o.pan) ? o.pan : 0,
        rate: burstRate(speed) * rand(0.94, 1.06),
      });
      return true;
    } catch {
      return false;
    }
  }

  // ---- 手势/模式短音效 ----
  function sweep(t, f0, f1, dur, vol, type = "sine") {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(sfxBus);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  function whoosh(t, dur, f0, f1, vol) {
    const s = noiseSrc(t, dur + 0.1);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(bp).connect(g).connect(sfxBus);
  }

  function thump(t, vol, f0 = 130, dur = 0.5) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(38, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(sfxBus);
    o.start(t);
    o.stop(t + dur + 0.05);
    // 低通噪声增加"闷响"质感
    const s = noiseSrc(t, 0.4);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 450;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.9, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    s.connect(lp).connect(ng).connect(sfxBus);
  }

  function crackle(t, count, spread, vol) {
    for (let i = 0; i < count; i++) {
      const tt = t + Math.random() * spread;
      const s = noiseSrc(tt, 0.05);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = rand(2500, 6000);
      const g = ctx.createGain();
      g.gain.setValueAtTime(vol * rand(0.4, 1), tt);
      g.gain.exponentialRampToValueAtTime(0.0001, tt + rand(0.015, 0.04));
      s.connect(hp).connect(g).connect(sfxBus);
    }
  }

  function chime(freq, t, vol) {
    for (const [ratio, amp] of [[1, 1], [2.76, 0.3]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq * ratio;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol * amp, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.8 / ratio ** 0.5);
      o.connect(g).connect(sfxBus);
      o.start(t);
      o.stop(t + 2);
    }
  }

  // 烟花:升空哨声 → 爆炸闷响 → 噼啪,随机变体
  // 树模式烟花的真实录音:boom 必播,非牡丹变体再补一声 crackle;素材未就绪返回 false(调用方回退合成)
  function playRealFw(when, variant) {
    try {
      if (!bank || !bank.hasLoaded("fwBoom") || !bank.hasLoaded("fwCrackle")) return false;
      const one = (cat, at, pan, lp) => {
        const names = Object.keys(MANIFEST).filter((n) => MANIFEST[n].category === cat && bank.isLoaded(n));
        if (!names.length) return;
        const name = pick(names);
        bank.play(name, { when: at, gain: MANIFEST[name].gain * TREE_FW_SCALE * rand(0.85, 1.15), pan, lowpassHz: lp, rate: rand(0.94, 1.06) });
      };
      one("fwBoom", when, rand(-0.4, 0.4), 8000);
      if (variant !== "peony") one("fwCrackle", when + rand(0.08, 0.3), rand(-0.5, 0.5), 9000);
      return true;
    } catch {
      return false;
    }
  }

  function firework() {
    if (!ready()) return;
    const now = performance.now();
    if (now - lastFw < 120) return; // 防止连发叠加过载
    lastFw = now;
    const t = ctx.currentTime + 0.02;
    const rise = rand(0.55, 0.9);
    const variant = pick(["peony", "willow", "crackle", "double"]);
    sweep(t, rand(450, 650), rand(1800, 2600), rise, 0.05, "sine"); // 哨声
    whoosh(t, rise, 800, 3500, 0.025);
    const b = t + rise;
    // 真实烟花录音已加载:升空哨声保留(合成),爆炸与噼啪用与穿梭模式同一套真实素材;未加载则回退下面的合成爆炸声
    if (playRealFw(b, variant)) return;
    if (variant === "peony") {
      thump(b, 0.55, 140);
      crackle(b + 0.05, 10, 0.5, 0.05);
    } else if (variant === "willow") {
      thump(b, 0.35, 100, 0.6);
      whoosh(b, 1.4, 4000, 900, 0.03);
      crackle(b + 0.2, 22, 1.8, 0.035);
    } else if (variant === "crackle") {
      thump(b, 0.3, 160, 0.35);
      crackle(b + 0.05, 45, 1.6, 0.05);
    } else {
      thump(b, 0.45, 130);
      thump(b + rand(0.18, 0.3), 0.35, 170, 0.4);
      crackle(b + 0.1, 20, 1.0, 0.045);
    }
  }

  // 手势短音效:explode(张手爆炸)/ restore(握拳还原)
  function gesture(kind) {
    if (!ready()) return;
    const t = ctx.currentTime + 0.01;
    if (kind === "explode") {
      whoosh(t, 0.5, 300, 5000, 0.07);
      sweep(t, 180, 700, 0.35, 0.05, "triangle");
      thump(t + 0.3, 0.35, 120, 0.5);
    } else if (kind === "restore") {
      whoosh(t, 0.45, 4000, 300, 0.05);
      sweep(t, 900, 220, 0.4, 0.05, "sine");
      chime(mtof(84), t + 0.35, 0.04);
    }
  }

  function setMode(next) {
    if (next === mode) return;
    mode = next;
    if (!ctx) return;
    applyMode();
    if (!ready()) return;
    const t = ctx.currentTime + 0.01;
    if (mode === "tree") [72, 76, 79, 84].forEach((m, i) => chime(mtof(m), t + i * 0.14, 0.05));
    else if (mode === "fly") {
      whoosh(t, 1.2, 400, 3000, 0.04);
      sweep(t, 300, 900, 0.8, 0.03, "sine");
    } else {
      whoosh(t, 1.6, 200, 2500, 0.05);
      sweep(t, 110, 55, 1.4, 0.06, "sine");
    }
  }

  function setMuted(value) {
    muted = value;
    if (!ctx) return;
    master.gain.setTargetAtTime(muted ? 0 : MASTER_VOL, ctx.currentTime, 0.05);
    if (!muted) applyMode(true);
  }

  // 节拍接口:onBeat(cb) 订阅,返回取消函数;getBeat() 返回最近一次 {beat,note,strength,song,time}
  function onBeat(cb) {
    if (typeof cb !== "function") return () => {};
    beatListeners.add(cb);
    return () => beatListeners.delete(cb);
  }

  return { unlock, isRunning: () => !!ctx && ctx.state === "running", setMode, setSpeed, setMuted, isMuted: () => muted, firework, gesture, flyBurst, onBeat, getBeat: () => lastBeat };
}
