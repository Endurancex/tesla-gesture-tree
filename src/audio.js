// 合成音效:圣诞树铃声、银河低频氛围。全部由 Web Audio 实时合成,无需音频文件。
const PENTATONIC = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];

export function createAudio() {
  let ctx = null;
  let master = null;
  let muted = false;
  let mode = "tree";
  let bellTimer = 0;
  let shimmerTimer = 0;
  let drone = null;

  function init() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    const limiter = ctx.createDynamicsCompressor();
    limiter.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.8;
    master.connect(limiter);
    applyMode();
  }

  // 浏览器要求用户操作后才能出声,首次点击/按键时调用
  function unlock() {
    if (!ctx) init();
    if (ctx && ctx.state === "suspended") ctx.resume();
  }

  const ready = () => ctx && ctx.state === "running" && !muted;

  function bell(freq, t, vol = 0.07, dest = master) {
    for (const [ratio, amp] of [[1, 1], [2.76, 0.35], [5.4, 0.12]]) {
      if (freq * ratio > 12000) continue;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = freq * ratio;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol * amp, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6 / ratio ** 0.5);
      o.connect(g).connect(dest);
      o.start(t);
      o.stop(t + 3);
    }
  }

  function scheduleBells() {
    clearTimeout(bellTimer);
    if (mode !== "tree") return;
    bellTimer = setTimeout(() => {
      if (ready() && mode === "tree") bell(PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)], ctx.currentTime);
      scheduleBells();
    }, 700 + Math.random() * 1400);
  }

  function startDrone() {
    if (drone) return;
    const t = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.13, t + 3);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 420;
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 0.08;
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain).connect(lp.frequency);
    const oscs = [[55, "sine"], [82.41, "triangle"], [110.5, "sine"], [164.8, "triangle"]].map(([f, type]) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      o.detune.value = (Math.random() - 0.5) * 12;
      o.connect(lp);
      o.start(t);
      return o;
    });
    lp.connect(gain).connect(master);
    lfo.start(t);
    drone = { gain, oscs, lfo };
  }

  function stopDrone() {
    if (!drone) return;
    const { gain, oscs, lfo } = drone;
    const t = ctx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0.0001, t + 2);
    for (const o of [...oscs, lfo]) o.stop(t + 2.1);
    drone = null;
  }

  function shimmer() {
    clearTimeout(shimmerTimer);
    if (mode !== "galaxy") return;
    shimmerTimer = setTimeout(() => {
      if (ready() && mode === "galaxy") bell(2000 + Math.random() * 2500, ctx.currentTime, 0.012);
      shimmer();
    }, 900 + Math.random() * 2200);
  }

  function applyMode() {
    if (!ctx) return;
    if (mode === "tree") {
      stopDrone();
      clearTimeout(shimmerTimer);
      scheduleBells();
    } else {
      clearTimeout(bellTimer);
      startDrone();
      shimmer();
    }
  }

  function setMode(next) {
    if (next === mode) return;
    mode = next;
    if (!ready()) return;
    applyMode();
    const t = ctx.currentTime;
    if (mode === "tree") [0, 2, 3, 5].forEach((n, i) => bell(PENTATONIC[n], t + i * 0.14, 0.08));
  }

  function setMuted(value) {
    muted = value;
    if (!ctx) return;
    master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.05);
    if (!muted) applyMode();
  }

  return { unlock, setMode, setMuted, isMuted: () => muted };
}
