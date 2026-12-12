// 真实录音素材加载/播放辅助(纯静态,无构建)。
// 不在首屏加载:调用方在用户首次交互后、进入对应模式时再 load/play;idle 时可 preload(category)。
// 所有失败路径静默(返回 null / 空句柄),不抛错。

const BASE = new URL("../../assets/audio/", import.meta.url).href;

export const MANIFEST = {
  galaxy_music: { file: "galaxy_observing_the_star.ogg", category: "galaxyMusic", gain: 0.5, loop: true, duration: 134.45, bytes: 786458 },
  fw_01: { file: "fw_01.ogg", category: "fwBoom", gain: 0.55, loop: false, duration: 1.21, bytes: 49313 },
  fw_04: { file: "fw_04.ogg", category: "fwBoom", gain: 0.64, loop: false, duration: 2.4, bytes: 74460 },
  fw_06: { file: "fw_06.ogg", category: "fwBoom", gain: 0.32, loop: false, duration: 1.38, bytes: 39089 },
  fw_02: { file: "fw_02.ogg", category: "fwCrackle", gain: 0.36, loop: false, duration: 1.11, bytes: 55648 },
  fw_03: { file: "fw_03.ogg", category: "fwCrackle", gain: 0.45, loop: false, duration: 1.34, bytes: 51269 },
  fw_05: { file: "fw_05.ogg", category: "fwCrackle", gain: 0.89, loop: false, duration: 1.14, bytes: 32455 },
};
export const manifest = MANIFEST;

// ---- 纯函数:按距离(世界单位,约 0~600)模拟衰减/闷/声速延迟 ----
export function distanceToParams(distance, opts = {}) {
  const near = opts.near ?? 20, far = opts.far ?? 600, speed = opts.speed ?? 900; // 单位/秒(夸张的声速)
  let d = Number(distance);
  if (!Number.isFinite(d) || d < 0) d = 0;
  const t = Math.min(1, Math.max(0, (d - near) / (far - near)));
  return {
    gain: +(1 / (1 + 4 * t * t) * (1 - 0.5 * t)).toFixed(4), // 近 1 → 远 ~0.1
    lowpassHz: Math.round(9000 * Math.pow(500 / 9000, t)),   // 9000 → 500Hz,越远越闷
    delay: +Math.min(1.5, d / speed).toFixed(3),
  };
}

// ---- 穿梭模式烟花调度的纯函数(可在 node 下单测) ----
// 自动调度的下一次间隔(秒):基础 0.7~2.2s,慢动作拉长、加速缩短
export function flyInterval(speed, r = Math.random()) {
  const sp = Math.max(0.1, Math.min(3, Number.isFinite(speed) ? speed : 1));
  const f = Math.max(0.45, Math.min(4, sp ** -0.9));
  return (0.7 + Math.min(1, Math.max(0, r)) * 1.5) * f;
}
// 播放速率:慢动作 <1(更低沉),加速略升,封顶 1.15
export function burstRate(speed) {
  const sp = Math.max(0.1, Math.min(3, Number.isFinite(speed) ? speed : 1));
  return sp >= 1 ? Math.min(1.15, 1 + (sp - 1) * 0.15) : Math.max(0.6, 0.6 + 0.4 * sp);
}
// size(0~1)越大越倾向低沉的 boom,否则 crackle(size=0.3 约 3:7)
export const boomProb = (size) => 0.15 + 0.7 * Math.min(1, Math.max(0, Number.isFinite(size) ? size : 0.5));
// 全局限流:starts 为近期已排入的起始时间;窗口内最多 max 个、与上一个至少间隔 minGap
export function canBurst(starts, now, o = {}) {
  const max = o.max ?? 3, minGap = o.minGap ?? 0.25, win = o.window ?? 1.5;
  const recent = starts.filter((t) => t > now - win);
  if (recent.length >= max) return false;
  return !recent.some((t) => Math.abs(t - now) < minGap);
}

export function createSampleBank(ctx, dest) {
  let actx = ctx || null;
  const cache = new Map(); // name -> Promise<AudioBuffer|null>
  let music = null;
  let master = null;

  const getCtx = () => actx;
  function setContext(c) { actx = c; master = null; cache.clear(); }
  function out() {
    if (!actx) return null;
    if (!master || master.context !== actx) { master = actx.createGain(); master.connect(dest || actx.destination); }
    return master;
  }

  function load(name, timeoutMs = 12000) {
    const m = MANIFEST[name];
    if (!m || !actx) return Promise.resolve(null);
    if (cache.has(name)) return cache.get(name);
    const c = actx;
    const p = (async () => {
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = setTimeout(() => ctl && ctl.abort(), timeoutMs);
      try {
        const res = await Promise.race([
          fetch(BASE + m.file, ctl ? { signal: ctl.signal } : undefined),
          new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs)),
        ]);
        if (!res.ok) return null;
        const ab = await res.arrayBuffer();
        return await c.decodeAudioData(ab);
      } catch { return null; } finally { clearTimeout(timer); }
    })().then((b) => { if (!b) cache.delete(name); return b; }); // 失败不缓存,允许稍后重试
    cache.set(name, p);
    return p;
  }

  function preload(category) {
    const names = Object.keys(MANIFEST).filter((n) => !category || MANIFEST[n].category === category);
    return Promise.all(names.map((n) => load(n)));
  }

  // 同步播放:未加载完则返回空句柄并触发后台加载(下次可用)
  function play(name, o = {}) {
    const noop = { stop() {} };
    try {
      const m = MANIFEST[name];
      const o_ = out();
      if (!m || !o_) return noop;
      const p = cache.get(name);
      if (!p) { load(name); return noop; }
      let handle = noop, stopped = false;
      const pending = { stop(f) { stopped = true; handle.stop(f); } };
      p.then((buf) => { if (buf && !stopped) handle = start(buf, m, o, o_); });
      return pending;
    } catch { return noop; }
  }

  function start(buf, m, o, dest) {
    const t0 = Math.max(actx.currentTime, o.when ?? 0);
    const src = actx.createBufferSource();
    src.buffer = buf;
    src.loop = o.loop ?? m.loop;
    src.playbackRate.value = o.rate ?? 1;
    const g = actx.createGain();
    const target = o.gain ?? m.gain;
    const fi = o.fadeIn ?? 0.005;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(target, t0 + fi);
    let node = src; src.connect(g);
    node = g;
    if (o.lowpassHz) {
      const f = actx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = o.lowpassHz;
      node.connect(f); node = f;
    }
    if (o.pan && actx.createStereoPanner) {
      const p = actx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan));
      node.connect(p); node = p;
    }
    node.connect(dest);
    src.start(t0);
    let done = false;
    return {
      stop(fadeOut = 0.05) {
        if (done) return; done = true;
        try {
          const t = actx.currentTime;
          g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t);
          g.gain.linearRampToValueAtTime(0, t + fadeOut);
          src.stop(t + fadeOut + 0.02);
        } catch {}
      },
    };
  }

  function playRandom(category, o = {}) {
    const names = Object.keys(MANIFEST).filter((n) => MANIFEST[n].category === category);
    if (!names.length) return { stop() {} };
    const loaded = names.filter((n) => cache.has(n));
    const pool = loaded.length ? loaded : names;
    const name = pool[Math.floor(Math.random() * pool.length)];
    const base = o.gain ?? MANIFEST[name].gain;
    return play(name, {
      ...o,
      rate: (o.rate ?? 1) * (0.92 + Math.random() * 0.16),
      gain: base * (0.85 + Math.random() * 0.3),
    });
  }

  // 长音乐:两个源首尾交叉淡化循环(曲子本身首尾近乎静音,故用重叠 + 淡入淡出)
  async function playMusic(name = "galaxy_music", o = {}) {
    try {
      stopMusic(0.3);
      const m = MANIFEST[name];
      const dest = out();
      if (!m || !dest) return { stop() {} };
      const buf = await load(name, o.timeoutMs ?? 20000);
      if (!buf) return { stop() {} };
      const gain = o.gain ?? m.gain, fadeIn = o.fadeIn ?? 3, xf = Math.min(6, buf.duration / 4);
      const mg = actx.createGain();
      mg.gain.setValueAtTime(0, actx.currentTime);
      mg.gain.linearRampToValueAtTime(gain, actx.currentTime + fadeIn);
      mg.connect(dest);
      const st = { mg, timer: null, srcs: new Set(), dead: false };
      const spawn = (t) => {
        if (st.dead) return;
        const s = actx.createBufferSource(); s.buffer = buf;
        const g = actx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(1, t + xf);
        g.gain.setValueAtTime(1, t + buf.duration - xf);
        g.gain.linearRampToValueAtTime(0, t + buf.duration);
        s.connect(g); g.connect(mg); s.start(t); s.stop(t + buf.duration + 0.05);
        st.srcs.add(s); s.onended = () => st.srcs.delete(s);
        const next = t + buf.duration - xf;
        st.timer = setTimeout(() => spawn(next), Math.max(0, (next - actx.currentTime - 1) * 1000));
        st.next = next;
      };
      spawn(actx.currentTime + 0.02);
      music = st;
      return { stop: (f) => stopMusic(f) };
    } catch { return { stop() {} }; }
  }

  function stopMusic(fadeOut = 1.5) {
    const st = music; if (!st) return; music = null; st.dead = true;
    clearTimeout(st.timer);
    try {
      const t = actx.currentTime;
      st.mg.gain.cancelScheduledValues(t); st.mg.gain.setValueAtTime(st.mg.gain.value, t);
      st.mg.gain.linearRampToValueAtTime(0, t + fadeOut);
      setTimeout(() => { st.srcs.forEach((s) => { try { s.stop(); } catch {} }); try { st.mg.disconnect(); } catch {} }, fadeOut * 1000 + 100);
    } catch {}
  }

  // 某类别是否已有素材解码完成(调用方据此决定用真实录音还是回退合成音)
  const hasLoaded = (category) => Object.keys(MANIFEST).some((n) => MANIFEST[n].category === category && cache.has(n));
  const isLoaded = (name) => cache.has(name);
  return { load, preload, play, playRandom, playMusic, stopMusic, setContext, getCtx, hasLoaded, isLoaded, manifest: MANIFEST, distanceToParams };
}
