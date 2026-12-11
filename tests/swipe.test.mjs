import test from "node:test";
import assert from "node:assert/strict";
import { createSwipeDetector } from "../src/gesture.js";
import { createViewControl, CONTROL_TUNING } from "../src/control.js";
import { Script, rng, runScenario, CLASSES, evaluate, formatTable } from "./lib/swipe_eval.mjs";

const mj = (t) => 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;
// 直接喂检测器:positions(t_ms)->x。返回所有触发 [{t,dir}]
function drive(fn, { fps = 25, end = 2500, y = 0.5, size = 0.12, palm = () => true, block = () => false } = {}) {
  const det = createSwipeDetector(CONTROL_TUNING);
  const out = [];
  for (let t = 0; t <= end; t += 1000 / fps) {
    const r = det.push({ t, x: fn(t), y: typeof y === "function" ? y(t) : y, size, palm: palm(t), block: block(t) }, true);
    if (r) out.push({ t, dir: r.dir });
  }
  return out;
}
// 钟形速度的一笔:t0 开始、持续 dur ms,从 x0 到 x1
const bell = (x0, x1, t0, dur) => (t) => x0 + (x1 - x0) * mj(Math.min(1, Math.max(0, (t - t0) / dur)));

test("笔画:大幅钟形挥动触发一次,方向 +1=x 增大", () => {
  assert.deepEqual(drive(bell(0.25, 0.75, 600, 300)).map((o) => o.dir), [1]);
  assert.deepEqual(drive(bell(0.75, 0.25, 600, 300)).map((o) => o.dir), [-1]);
});

test("笔画:触发发生在笔画中段(低延迟),不必等到结束", () => {
  const [o] = drive(bell(0.25, 0.75, 600, 400));
  assert.ok(o.t < 600 + 400 * 0.85, `fired at ${o.t}`);
});

test("幅度:0.2 画面宽的快速挥动不触发,即使手很小/很大", () => {
  for (const size of [0.06, 0.1, 0.2]) assert.deepEqual(drive(bell(0.4, 0.6, 600, 200), { size }), []);
  assert.deepEqual(drive(bell(0.4, 0.62, 600, 200), { size: 0.06 }), []);
});

test("掌宽组合:远处小手 0.28 的挥动可触发,近处大手需 0.30", () => {
  assert.equal(drive(bell(0.36, 0.64, 600, 250), { size: 0.06 }).length, 1);
  assert.equal(drive(bell(0.36, 0.64, 600, 250), { size: 0.2 }).length, 0);
});

test("直线度:净位移够大但来回折返的路径不触发", () => {
  // 锯齿:总体向右 0.45,但每 100ms 往返 ±0.1
  const zig = (t) => 0.25 + (0.45 * Math.max(0, t - 600)) / 600 * (t < 1200) + (t >= 1200 ? 0.45 : 0) + (t >= 600 && t < 1200 ? 0.1 * (Math.floor((t - 600) / 100) % 2 ? 1 : -1) : 0);
  assert.deepEqual(drive(zig), []);
});

test("方向:斜向(>29°)不触发,近水平带轻微弧线可触发", () => {
  assert.deepEqual(drive(bell(0.25, 0.75, 600, 300), { y: (t) => 0.3 + 0.5 * mj(Math.min(1, Math.max(0, (t - 600) / 300))) }), []);
  assert.equal(drive(bell(0.25, 0.75, 600, 300), { y: (t) => 0.5 + 0.06 * Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 600) / 300))) }).length, 1);
});

test("低帧率(10fps)下 0.25s 的大幅挥动仍能识别", () => {
  for (const fps of [10, 12, 15]) assert.equal(drive(bell(0.2, 0.75, 600, 250), { fps }).length, 1, `fps ${fps}`);
});

test("时间戳抖动 + 丢帧下仍稳定识别且不重复", () => {
  const r = rng(5);
  let ok = 0;
  for (let i = 0; i < 40; i++) {
    const det = createSwipeDetector(CONTROL_TUNING);
    let n = 0;
    for (let t = 0; t < 2500; t += 40 + (r() - 0.5) * 12) {
      if (r() < 0.08) continue; // 丢帧
      if (det.push({ t, x: bell(0.25, 0.75, 700, 300)(t) + (r() - 0.5) * 0.012, y: 0.5, size: 0.1, palm: true }, true)) n++;
    }
    if (n === 1) ok++;
  }
  assert.ok(ok >= 38, `ok=${ok}/40`);
});

test("张手占比:握拳/捏合/食指姿势下的快速移动不触发;起始半握后张开可触发", () => {
  assert.deepEqual(drive(bell(0.25, 0.75, 600, 300), { palm: () => false }), []);
  assert.deepEqual(drive(bell(0.25, 0.75, 600, 300), { block: (t) => t < 800 }), []); // 捏合松开后立即甩动
  assert.equal(drive(bell(0.25, 0.75, 600, 300), { palm: (t) => t > 650 }).length, 1);
});

test("起点须近似静止/入画稳定:刚入画的快速移动不触发", () => {
  // 手在 t=0 就出现并立刻快速移动(进入画面)
  assert.deepEqual(drive(bell(0.1, 0.6, 0, 400)), []);
  // 边缘起点
  assert.deepEqual(drive(bell(0.04, 0.5, 600, 300)), []);
});

test("回程抑制:慢速/较小的反向回程被压制,明显更大更快的反向挥动通过", () => {
  const seq = (backDur, backX) => (t) => (t < 1000 ? bell(0.25, 0.75, 600, 300)(t) : bell(0.75, backX, 1200, backDur)(t));
  assert.deepEqual(drive(seq(700, 0.3)).map((o) => o.dir), [1]); // 慢收手
  assert.deepEqual(drive(seq(300, 0.5)).map((o) => o.dir), [1]); // 较小(0.25 vs 0.5)的回程
  assert.deepEqual(drive(seq(280, 0.2), { end: 3000 }).map((o) => o.dir), [1, -1]); // 更大更快 -> 放行
});

test("回程抑制窗口外:1 秒之后的反向慢挥动正常触发", () => {
  const f = (t) => (t < 1400 ? bell(0.25, 0.75, 600, 300)(t) : bell(0.75, 0.25, 2200, 700)(t));
  assert.deepEqual(drive(f, { end: 3500 }).map((o) => o.dir), [1, -1]);
});

test("连续两次有意挥动(同向,中间慢速回手):两次都触发", () => {
  const f = (t) => {
    if (t < 1200) return bell(0.25, 0.75, 600, 300)(t);
    if (t < 2300) return bell(0.75, 0.25, 1300, 900)(t);
    return bell(0.25, 0.75, 2500, 300)(t);
  };
  assert.deepEqual(drive(f, { end: 3500 }).map((o) => o.dir), [1, 1]);
});

test("同一个长笔画不会触发两次", () => {
  assert.equal(drive(bell(0.1, 0.9, 600, 700), { end: 3000 }).length, 1);
  assert.equal(drive(bell(0.1, 0.9, 600, 450), { end: 3000, fps: 12 }).length, 1);
});

test("位置跳变重置:换手/重新出现不产生伪位移", () => {
  const det = createSwipeDetector(CONTROL_TUNING);
  const fire = [];
  for (let t = 0; t < 1500; t += 40) {
    if (t === 760) det.reset(); // control 在检测到跳变时调用
    const x = t < 760 ? 0.2 : 0.7; // 位置从 0.2 瞬间到 0.7
    if (det.push({ t, x, y: 0.5, size: 0.1, palm: true }, true)) fire.push(t);
  }
  assert.deepEqual(fire, []);
});

function hand(x, y = 0.5) {
  return Array.from({ length: 21 }, (_, i) => ({ x: x + (i === 9 ? 0.01 : 0), y, z: 0 }));
}
test("control:双手切换(手数变化+位置跳变)不触发挥动;手数不变的快速挥动不被当成跳变", () => {
  const c = createViewControl();
  const sw = [];
  let t = 0;
  const up = (marks) => { const r = c.update(marks, marks.map(() => "palm"), (t += 50), 1); if (r.swipe) sw.push(r.swipe); };
  for (let i = 0; i < 10; i++) up([hand(0.2)]);
  up([hand(0.2), hand(0.75)]);
  for (let i = 0; i < 12; i++) up([hand(0.75)]); // 另一只手接管(位置跳变 0.55)
  assert.deepEqual(sw, []);
});

test("control:丢失超过容忍后在远处出现,不触发", () => {
  const r = rng(2);
  for (let i = 0; i < 10; i++) {
    const s = CLASSES.lost_reappear(r);
    assert.deepEqual(runScenario(s, r).map((o) => o.dir), []);
  }
});

test("control:fly 模式下大幅挥动同样输出 swipe,方向语义不变", () => {
  const r = rng(8);
  const s = CLASSES.pos(r);
  const dirs = runScenario({ ...s, mode: "fly" }, r).map((o) => o.dir);
  assert.deepEqual(dirs, s.expect);
});

test("评估集回归:误触发极低、召回仍高;0.2 幅度中等挥动 0 触发", () => {
  const res = evaluate(undefined, 60, 99);
  if (process.env.EVAL_PRINT) console.log("\n" + formatTable(res));
  assert.ok(res.summary.precision >= 0.97, `precision ${res.summary.precision}`);
  assert.ok(res.summary.recall >= 0.95, `recall ${res.summary.recall}`);
  assert.equal(res.rows.mid_0p2.fired, 0);
  for (const k of ["small_wiggle", "drift", "vertical", "diagonal", "pinch_big", "fist_fast", "point_fast", "pinch_to_palm", "hi_wave", "enter_only"])
    assert.ok(res.rows[k].fired <= 0.02, `${k} ${res.rows[k].fired}`);
});
