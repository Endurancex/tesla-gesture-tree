// 挥动识别合成评估集(纯 node)。注意:这是合成数据,不等于真机表现。
// 轨迹:minimum-jerk 钟形速度 + 手腕弧线 + tremor + 帧率/时间戳抖动/丢帧;姿势为真实几何关键点,走完整分类+防抖链路。
import { createViewControl } from "../../src/control.js";

export function rng(seed) {
  let s = seed >>> 0;
  const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  r.range = (a, b) => a + (b - a) * r();
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.sign = () => (r() < 0.5 ? -1 : 1);
  return r;
}

// ---- 关键点几何(局部坐标,掌长=0.2,手指朝 -y)----
const MCP_X = [-0.07, -0.023, 0.023, 0.07];
const FL = [[0.08, 0.05, 0.045], [0.085, 0.055, 0.047], [0.08, 0.05, 0.045], [0.065, 0.04, 0.035]];
const lerp = (a, b, t) => a + (b - a) * t;
function finger(i, curl) {
  const x = MCP_X[i], [l1, l2, l3] = FL[i];
  const S = [{ x, y: -0.2 - l1 }, { x, y: -0.2 - l1 - l2 }, { x, y: -0.2 - l1 - l2 - l3 }];
  const C = [{ x, y: -0.2 - l1 * 0.9 }, { x, y: -0.2 - l1 * 0.9 + l2 * 0.8 }, { x, y: -0.2 - l1 * 0.9 + l2 * 0.8 + l3 * 0.9 }];
  return [{ x, y: -0.2 }, ...S.map((s, k) => ({ x: lerp(s.x, C[k].x, curl), y: lerp(s.y, C[k].y, curl) }))];
}
function localHand(curls, thumb) {
  const p = new Array(21);
  p[0] = { x: 0, y: 0 }; p[1] = { x: -0.05, y: -0.04 }; p[2] = { x: -0.09, y: -0.08 };
  p[3] = { x: (-0.09 + thumb.x) / 2, y: (-0.08 + thumb.y) / 2 }; p[4] = thumb;
  curls.forEach((c, i) => finger(i, c).forEach((q, k) => (p[5 + i * 4 + k] = q)));
  return p;
}
const THUMB = { palm: { x: -0.17, y: -0.2 }, fist: { x: -0.05, y: -0.12 }, point: { x: -0.03, y: -0.12 } };
export function poseLocal(pose, curl = 0) {
  if (pose === "palm") { // curl:0=张开 ... 1=握拳(半握过渡)
    const t = { x: lerp(THUMB.palm.x, THUMB.fist.x, curl), y: lerp(THUMB.palm.y, THUMB.fist.y, curl) };
    return localHand([curl, curl, curl, curl], t);
  }
  if (pose === "fist") return localHand([1, 1, 1, 1], THUMB.fist);
  if (pose === "point") { // 比心:拇指与食指交叉,其余三指弯曲
    const h = localHand([0, 1, 1, 1], { x: -0.035, y: -0.323 });
    h[3] = { x: -0.105, y: -0.272 }; h[4] = { x: -0.035, y: -0.323 };
    h[6] = { x: -0.077, y: -0.281 }; h[7] = { x: -0.06, y: -0.345 }; h[8] = { x: -0.065, y: -0.411 };
    return h;
  }
  const h = localHand([0, 0, 0, 0], { x: -0.075, y: -0.29 }); // pinch
  h[6] = { x: -0.09, y: -0.26 }; h[7] = { x: -0.09, y: -0.30 }; h[8] = { x: -0.078, y: -0.29 };
  return h;
}
function place(local, x, y, size, noise, r) {
  const s = size / 0.2;
  return local.map((p) => ({ x: x + p.x * s + (r() - 0.5) * 2 * noise, y: y + p.y * s + (r() - 0.5) * 2 * noise, z: 0 }));
}

// ---- 轨迹 ----
const mj = (t) => 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;
// Script:关键帧位置序列 + 分段姿势
export class Script {
  constructor(x, y) { this.x = x; this.y = y; this.t = 0; this.segs = []; }
  hold(d) { this.segs.push({ t0: this.t, t1: this.t + d, x0: this.x, y0: this.y, x1: this.x, y1: this.y, arc: 0 }); this.t += d; return this; }
  move(dx, dy, d, arc = 0) {
    this.segs.push({ t0: this.t, t1: this.t + d, x0: this.x, y0: this.y, x1: this.x + dx, y1: this.y + dy, arc });
    this.t += d; this.x += dx; this.y += dy; return this;
  }
  pos(t) {
    const s = this.segs.find((g) => t < g.t1) ?? this.segs.at(-1);
    const u = Math.min(1, Math.max(0, (t - s.t0) / Math.max(1e-9, s.t1 - s.t0)));
    const m = mj(u);
    return { x: lerp(s.x0, s.x1, m), y: lerp(s.y0, s.y1, m) + s.arc * Math.sin(Math.PI * u) };
  }
}

// 运行一个场景:返回 swipe 列表 [{dir,t}]
// scn: {script, end, size, poseAt(t)->{pose,curl}, hands?(t, mainPos)->[{x,y,pose,curl,size}], fps, tremor, dropout}
export function runScenario(scn, r, control = createViewControl(), opts = {}) {
  const period = 1 / scn.fps;
  const out = [];
  let k = 0;
  for (let t = 0; t <= scn.end; t = ++k * period) {
    const tj = t + (r() - 0.5) * 0.3 * period; // 时间戳抖动 ±15%
    if (r() < (scn.skip ?? 0.03)) continue; // 整帧未处理
    const main = scn.script.pos(tj);
    const tr = scn.tremor ?? 0.005;
    const mx = main.x + (r() - 0.5) * 2 * tr, my = main.y + (r() - 0.5) * 2 * tr;
    let hands;
    if (scn.hands) hands = scn.hands(tj, { x: mx, y: my });
    else {
      const p = scn.poseAt(tj);
      hands = [{ x: mx, y: my, pose: p.pose, curl: p.curl ?? 0, size: scn.size }];
    }
    if (r() < (scn.dropout ?? 0.03)) hands = []; // 检测丢帧
    const marks = hands.map((h) => place(poseLocal(h.pose, h.curl ?? 0), h.x, h.y, h.size ?? scn.size, 0.002, r));
    const res = control.update(marks, null, tj * 1000, 1, scn.mode ?? "tree");
    if (res.swipe) out.push({ dir: res.swipe, t: tj });
  }
  return out;
}

// ---- 场景生成器(返回 {cls, label, expect:[dir...], ...scn})----
const common = (r) => ({ fps: r.range(12, 30), tremor: r.range(0.003, 0.008), size: r.range(0.06, 0.2) });
const palmAt = () => ({ pose: "palm", curl: 0 });

// 正样本/灰区:单次挥动。amp∈[0.25,0.7], dur∈[0.2,0.7]
function swipeSample(r, o = {}) {
  const c = common(r);
  const dir = o.dir ?? r.sign(); // +1: x 增大 = left
  const amp = o.amp ?? r.range(0.25, 0.7);
  const dur = o.dur ?? r.range(0.2, 0.7);
  const x0 = 0.5 - (dir * amp) / 2 + r.range(-0.05, 0.05);
  const y0 = r.range(0.35, 0.65);
  const sc = new Script(x0, y0).hold(0.6);
  const t0 = sc.t;
  sc.move(dir * amp, r.range(-0.05, 0.05) * amp, dur, r.range(-0.03, 0.03) * amp);
  const withReturn = o.ret ?? r() < 0.5;
  if (withReturn) {
    sc.hold(r.range(0.05, 0.3));
    sc.move(-dir * amp * r.range(0.7, 1), 0, dur * r.range(1.3, 2.5));
  }
  sc.hold(0.8);
  const transition = o.transition ?? r() < 0.5;
  const poseAt = (t) => {
    if (!transition) return palmAt();
    // 起始半握(curl 0.7),在挥动前 0.15s 到挥动 45% 处张开
    const a = t0 - 0.1, b = t0 + dur * 0.45;
    const u = Math.min(1, Math.max(0, (t - a) / (b - a)));
    return { pose: "palm", curl: 0.7 * (1 - u) };
  };
  const goodSpeed = amp / dur >= 0.6;
  const cls = amp >= 0.35 && dur <= 0.6 && goodSpeed ? "pos" : amp >= 0.25 ? "gray" : "neg_small";
  return { cls, expect: cls === "pos" ? [dir > 0 ? "left" : "right"] : null, script: sc, end: sc.t, poseAt, ...c, size: o.size ?? c.size, fps: o.fps ?? c.fps };
}

const negBase = (r, sc, poseAt, extra = {}) => ({ expect: [], script: sc, end: sc.t, poseAt, ...common(r), ...extra });

export const CLASSES = {
  pos: (r) => swipeSample(r, { amp: r.range(0.35, 0.7), dur: r.range(0.2, 0.6) }),
  pos_lowfps: (r) => swipeSample(r, { amp: r.range(0.35, 0.7), dur: r.range(0.25, 0.6), fps: r.range(10, 14) }),
  pos_far: (r) => swipeSample(r, { amp: r.range(0.35, 0.7), dur: r.range(0.2, 0.6), size: r.range(0.06, 0.09) }),
  gray: (r) => { let s; do s = swipeSample(r); while (s.cls !== "gray"); return s; }, // 中等幅度/偏慢(不计入精确率,仅观察)
  mid_0p2: (r) => ({ ...swipeSample(r, { amp: r.range(0.17, 0.22), dur: r.range(0.2, 0.4) }), cls: "neg_mid", expect: [] }),
  small_wiggle: (r) => ({ ...swipeSample(r, { amp: r.range(0.05, 0.15), dur: r.range(0.15, 0.4), ret: true }), cls: "neg_small", expect: [] }),
  drift: (r) => {
    const sc = new Script(r.range(0.2, 0.4), 0.5).hold(0.5).move(r.sign() * r.range(0.25, 0.45), 0, r.range(2.5, 6)).hold(0.5);
    return negBase(r, sc, palmAt);
  },
  vertical: (r) => {
    const sc = new Script(0.5, r.range(0.25, 0.4)).hold(0.6).move(r.range(-0.05, 0.05), r.range(0.35, 0.55), r.range(0.25, 0.6)).hold(0.6);
    return negBase(r, sc, palmAt);
  },
  diagonal: (r) => { // 与水平夹角 40~60°
    const a = r.range(40, 60) * Math.PI / 180, L = r.range(0.4, 0.7), d = r.range(0.25, 0.6);
    const sc = new Script(0.3, 0.3).hold(0.6).move(r.sign() * L * Math.cos(a), L * Math.sin(a) * 0.9, d).hold(0.6);
    return negBase(r, sc, palmAt);
  },
  enter_only: (r) => { // 手从边缘快速进入画面并停在中间
    const sc = new Script(0.04, 0.5).move(0.42, 0, r.range(0.3, 0.7)).hold(1.5);
    return negBase(r, sc, palmAt, { size: 0.1 });
  },
  // 手快速移向边缘退出:与有意挥动在到达边缘前无法区分,仅作观察(不计入精确率)
  exit_edge: (r) => {
    const sc = new Script(0.46, 0.5).hold(1.0).move(0.5, 0, r.range(0.3, 0.7));
    return { ...negBase(r, sc, palmAt, { size: 0.1 }), cls: "gray", expect: null };
  },
  // 捏合旋转时的大位移,中途松开成张手并继续移动
  pinch_to_palm: (r) => {
    const sc = swipeSample(r, { amp: r.range(0.4, 0.7), dur: r.range(0.3, 0.6), ret: false }).script;
    const tsw = 0.6 + r.range(0.05, 0.25);
    return negBase(r, sc, (t) => (t < tsw ? { pose: "pinch" } : { pose: "palm", curl: 0 }));
  },
  // 连续小幅挥手打招呼:3Hz、幅度 0.1~0.18,持续 2 秒
  hi_wave: (r) => {
    const sc = new Script(0.5, 0.5).hold(0.6);
    const a = r.range(0.1, 0.18);
    for (let i = 0; i < 12; i++) sc.move(a * (i % 2 ? -1 : 1) * (i === 0 ? 0.5 : 1), 0, r.range(0.14, 0.2));
    sc.hold(0.5);
    return negBase(r, sc, palmAt);
  },
  pinch_big: (r) => negBase(r, swipeSample(r, { amp: r.range(0.35, 0.7), dur: r.range(0.2, 0.6) }).script, () => ({ pose: "pinch" })),
  fist_fast: (r) => negBase(r, swipeSample(r, { amp: r.range(0.35, 0.7), dur: r.range(0.2, 0.5) }).script, () => ({ pose: "fist" })),
  point_fast: (r) => negBase(r, swipeSample(r, { amp: r.range(0.35, 0.7), dur: r.range(0.2, 0.5) }).script, () => ({ pose: "point" })),
  // 双手:A 在左静止,B 从右侧出现、A 消失(位置跳变 0.4~0.6)
  hand_switch: (r) => {
    const ax = r.range(0.15, 0.3), bx = ax + r.range(0.45, 0.6);
    const sc = new Script(ax, 0.5).hold(3);
    const tsw = r.range(1, 1.6);
    return negBase(r, sc, palmAt, {
      size: 0.12,
      hands: (t, p) => {
        const A = { x: ax + (p.x - ax), y: p.y, ...palmAt(), size: 0.12 };
        const B = { x: bx + (p.x - ax), y: p.y, ...palmAt(), size: 0.12 };
        return t < tsw - 0.15 ? [A] : t < tsw + 0.15 ? [A, B] : [B];
      },
    });
  },
  // 丢失超过容忍后在远处重新出现
  lost_reappear: (r) => {
    const sc = new Script(0.2, 0.5).hold(3);
    const tl = r.range(1, 1.5), gap = r.range(0.4, 1.0), jump = r.range(0.4, 0.6);
    return negBase(r, sc, palmAt, {
      size: 0.12,
      hands: (t, p) => (t > tl && t < tl + gap ? [] : [{ x: t >= tl + gap ? p.x + jump : p.x, y: p.y, ...palmAt(), size: 0.12 }]),
    });
  },
  // 挥完回手:首笔 + 较慢/较小的回程(应只触发一次)
  flick_return: (r) => {
    const dir = r.sign(), amp = r.range(0.4, 0.65), d1 = r.range(0.2, 0.35);
    const sc = new Script(0.5 - (dir * amp) / 2, 0.5).hold(0.6).move(dir * amp, 0, d1).hold(r.range(0.05, 0.2)).move(-dir * amp * r.range(0.8, 1), 0, d1 * r.range(1.5, 2.5)).hold(0.8);
    return { cls: "flick_return", expect: [dir > 0 ? "left" : "right"], script: sc, end: sc.t, poseAt: palmAt, ...common(r), size: r.range(0.08, 0.2) };
  },
  // 连续两次有意来回挥手(第二笔与首笔相当):期望两次
  double_wave: (r) => {
    const dir = r.sign(), amp = r.range(0.45, 0.7), d = r.range(0.22, 0.4), g = r.range(0.35, 0.6);
    const sc = new Script(0.5 - (dir * amp) / 2, 0.5).hold(0.6).move(dir * amp, 0, d).hold(g).move(-dir * amp * r.range(0.95, 1.1), 0, d * r.range(0.85, 1.1)).hold(0.8);
    const a = dir > 0 ? "left" : "right", b = dir > 0 ? "right" : "left";
    return { cls: "double_wave", expect: [a, b], script: sc, end: sc.t, poseAt: palmAt, ...common(r), size: r.range(0.08, 0.2) };
  },
};

// 评分:expect 为数组 -> 触发序列方向需完全一致;null -> 灰区(只统计触发率)
export function evaluate(makeControl = () => createViewControl(), n = 150, seed = 1234, classes = Object.keys(CLASSES)) {
  const rows = {};
  for (const name of classes) {
    const r = rng(seed + name.length * 97 + name.charCodeAt(0));
    let ok = 0, fired = 0, extra = 0;
    for (let i = 0; i < n; i++) {
      const scn = CLASSES[name](r);
      const swipes = runScenario(scn, r, makeControl()).map((s) => s.dir);
      if (swipes.length) fired++;
      if (scn.expect) {
        if (swipes.join() === scn.expect.join()) ok++;
        else if (scn.expect.length === 0 || swipes.length > scn.expect.length) extra++;
      }
    }
    rows[name] = { n, fired: fired / n, ok: ok / n, extra: extra / n, cls: CLASSES[name](rng(1)).cls };
  }
  // 精确率/召回率:正样本(pos*, flick_return, double_wave)按期望序列;负样本任何触发为 FP
  let tp = 0, fn = 0, fp = 0;
  const posNames = ["pos", "pos_lowfps", "pos_far", "flick_return", "double_wave"];
  for (const [name, row] of Object.entries(rows)) {
    if (posNames.includes(name)) { tp += row.ok * n; fn += (1 - row.ok) * n; fp += row.extra * n; }
    else if (row.cls !== "gray") fp += row.fired * n;
  }
  const summary = { precision: tp / (tp + fp || 1), recall: tp / (tp + fn || 1), tp, fp, fn };
  return { rows, summary };
}

export function formatTable(res) {
  const lines = ["类别                 n   触发率  正确序列率  多/误触发率"];
  for (const [k, v] of Object.entries(res.rows))
    lines.push(`${k.padEnd(18)} ${String(v.n).padStart(4)}   ${(v.fired * 100).toFixed(1).padStart(5)}%   ${(v.ok * 100).toFixed(1).padStart(6)}%     ${(v.extra * 100).toFixed(1).padStart(5)}%`);
  lines.push(`精确率 ${(res.summary.precision * 100).toFixed(1)}%  召回率 ${(res.summary.recall * 100).toFixed(1)}%  (TP ${res.summary.tp.toFixed(0)} FP ${res.summary.fp.toFixed(0)} FN ${res.summary.fn.toFixed(0)})`);
  return lines.join("\n");
}
