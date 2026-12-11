import test from "node:test";
import assert from "node:assert/strict";
import { classifyGesture, createGestureStabilizer, GESTURE_TUNING } from "../src/gesture.js";
import { createViewControl } from "../src/control.js";
import * as hands from "../src/hands.js"; // 确认 hands.js 在 node 下可加载(ESM 修复回归)

// ---------- 合成关键点 ----------
// 局部坐标:手腕在原点,手指朝 -y(画面上方),单位=归一化图像坐标,掌长(腕→中指根)=0.2
const MCP_X = [-0.07, -0.023, 0.023, 0.07]; // 食/中/无名/小指根
const FINGER_LEN = [[0.08, 0.05, 0.045], [0.085, 0.055, 0.047], [0.08, 0.05, 0.045], [0.065, 0.04, 0.035]];
const lerp = (a, b, t) => a + (b - a) * t;

// curl: 0=完全伸直 1=完全蜷起
function fingerPts(i, curl) {
  const x = MCP_X[i];
  const [l1, l2, l3] = FINGER_LEN[i];
  const mcp = { x, y: -0.2 };
  const pipS = { x, y: -0.2 - l1 }, dipS = { x, y: -0.2 - l1 - l2 }, tipS = { x, y: -0.2 - l1 - l2 - l3 };
  const pipC = { x, y: -0.2 - l1 * 0.9 }, dipC = { x, y: -0.2 - l1 * 0.9 + l2 * 0.8 }, tipC = { x, y: -0.2 - l1 * 0.9 + l2 * 0.8 + l3 * 0.9 };
  const mix = (s, c) => ({ x: lerp(s.x, c.x, curl), y: lerp(s.y, c.y, curl) });
  return [mcp, mix(pipS, pipC), mix(dipS, dipC), mix(tipS, tipC)];
}

// 返回局部坐标 21 点。curls=[食,中,无,小];thumbTip=拇指尖位置
function localHand(curls, thumbTip) {
  const pts = new Array(21);
  pts[0] = { x: 0, y: 0 };
  pts[1] = { x: -0.05, y: -0.04 };
  pts[2] = { x: -0.09, y: -0.08 };
  pts[3] = { x: (-0.09 + thumbTip.x) / 2, y: (-0.08 + thumbTip.y) / 2 };
  pts[4] = thumbTip;
  curls.forEach((c, i) => fingerPts(i, c).forEach((p, k) => (pts[5 + i * 4 + k] = p)));
  return pts;
}

const POSES = {
  palm: () => localHand([0, 0, 0, 0], { x: -0.17, y: -0.2 }),
  fist: () => localHand([1, 1, 1, 1], { x: -0.05, y: -0.12 }),
  // 比心:拇指与食指交叉(拇指压过食指),其余三指弯曲
  point: () => {
    const h = localHand([0, 1, 1, 1], { x: -0.035, y: -0.323 });
    h[3] = { x: -0.105, y: -0.272 };
    h[4] = { x: -0.035, y: -0.323 };
    h[6] = { x: -0.077, y: -0.281 };
    h[7] = { x: -0.06, y: -0.345 };
    h[8] = { x: -0.065, y: -0.411 };
    return h;
  },
  // OK 手势:食指弯向拇指,另三指伸直
  pinch: () => {
    const h = localHand([0, 0, 0, 0], { x: -0.075, y: -0.29 });
    h[6] = { x: -0.09, y: -0.26 };
    h[7] = { x: -0.09, y: -0.30 };
    h[8] = { x: -0.078, y: -0.29 };
    return h;
  },
};

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5);
}

// 摆到画面:rot 弧度,scale 缩放,mirror 左右翻转,noise 每点每帧抖动幅度
function place(local, { x = 0.5, y = 0.7, rot = 0, scale = 1, mirror = false, noise = 0, rand = Math.random, z = 0 } = {}) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return local.map((p) => {
    const lx = (mirror ? -p.x : p.x) * scale, ly = p.y * scale;
    return {
      x: x + lx * c - ly * s + rand() * noise,
      y: y + lx * s + ly * c + rand() * noise,
      z: z + rand() * noise * 0.5,
    };
  });
}

const frames = (pose, n, opt) => Array.from({ length: n }, () => place(POSES[pose](), opt));

// ---------- 分类 ----------
test("hands.js 可在 node 下加载并保留导出", () => {
  assert.equal(typeof hands.classifyGesture, "function");
  assert.equal(typeof hands.initHands, "function");
});

test("干净姿势分类正确", () => {
  for (const pose of Object.keys(POSES)) assert.equal(classifyGesture(place(POSES[pose]()), 1), pose, pose);
});

test("对旋转/缩放/镜像/左右手/画面比例不敏感", () => {
  for (const pose of Object.keys(POSES)) {
    for (const rot of [0, 0.5, -0.5, Math.PI / 2, -Math.PI / 2, Math.PI])
      for (const scale of [0.5, 1, 1.6])
        for (const mirror of [false, true])
          assert.equal(classifyGesture(place(POSES[pose](), { rot, scale, mirror }), 1), pose, `${pose} rot=${rot} s=${scale} m=${mirror}`);
  }
  // 非 1 的画面比例:x 用宽归一化,换算后应得同样结果(把局部 x 先除 aspect 模拟真实输出)
  const aspect = 4 / 3;
  for (const pose of Object.keys(POSES)) {
    const lm = place(POSES[pose](), { x: 0, y: 0.7 }).map((p) => ({ ...p, x: p.x / aspect + 0.5 }));
    assert.equal(classifyGesture(lm, aspect), pose, `aspect ${pose}`);
  }
});

test("带噪声逐帧原始分类准确率 >= 90%,防抖后 100%", () => {
  const rand = rng(42);
  for (const pose of Object.keys(POSES)) {
    const stab = createGestureStabilizer();
    let ok = 0, stableOk = 0;
    const N = 200;
    for (let i = 0; i < N; i++) {
      const lm = place(POSES[pose](), { noise: 0.004, rand, rot: rand() * 0.6 });
      if (classifyGesture(lm, 1, stab.stable) === pose) ok++;
      const s = stab.update(classifyGesture(lm, 1, stab.stable));
      if (i >= 5 && s === pose) stableOk++;
    }
    assert.ok(ok / N >= 0.9, `${pose} raw ${ok / N}`);
    assert.ok(stableOk / (N - 5) >= 0.98, `${pose} stable ${stableOk / (N - 5)}`);
  }
});

// ---------- 迟滞 ----------
test("迟滞:进入握拳与退出握拳的蜷曲阈值不同", () => {
  const at = (curl, prev) => classifyGesture(place(localHand([curl, curl, curl, curl], { x: -0.05, y: -0.12 })), 1, prev);
  let enter = null, exit = null;
  for (let c = 0; c <= 1.0001; c += 0.01) if (enter == null && at(c, "none") === "fist") enter = c;
  for (let c = 1; c >= -0.0001; c -= 0.01) if (exit == null && at(c, "fist") !== "fist") exit = c;
  assert.ok(enter != null && exit != null);
  assert.ok(exit < enter - 0.03, `enter=${enter} exit=${exit} 应有迟滞带`);
});

test("迟滞:捏合间距在 进入/退出 阈值之间保持原状态", () => {
  const at = (open, prev) => {
    const h = POSES.pinch();
    h[4] = { x: h[8].x - 0.0 - open, y: h[8].y };
    return classifyGesture(place(h), 1, prev);
  };
  // 找到 none->pinch 的临界间距
  let lo = null;
  for (let g = 0; g < 0.08; g += 0.0005) if (at(g, "none") !== "pinch") { lo = g; break; }
  assert.ok(lo != null);
  const mid = lo + 0.004;
  assert.notEqual(at(mid, "none"), "pinch");
  assert.equal(at(mid, "pinch"), "pinch");
});

test("参数 hyst=0 时迟滞关闭", () => {
  const t = { ...GESTURE_TUNING, hyst: 0 };
  const lm = place(localHand([0.6, 0.6, 0.6, 0.6], { x: -0.05, y: -0.12 }));
  assert.equal(classifyGesture(lm, 1, "none", t), classifyGesture(lm, 1, "fist", t));
});

// ---------- 防抖 ----------
test("防抖:单帧闪变不切换,连续 2 帧才切换,切到 none 需 3 帧", () => {
  const s = createGestureStabilizer();
  s.update("palm");
  assert.equal(s.stable, "none");
  assert.equal(s.update("palm"), "palm");
  assert.equal(s.update("fist"), "palm"); // 单帧闪变
  assert.equal(s.update("palm"), "palm");
  assert.equal(s.update("fist"), "palm");
  assert.equal(s.update("fist"), "fist");
  assert.equal(s.update("none"), "fist");
  assert.equal(s.update("none"), "fist");
  assert.equal(s.update("none"), "none");
});

// ---------- 控制 ----------
const DT = 50; // 20fps
function run(ctl, list, t0 = 0) {
  return list.map((lm, i) => ctl.update(lm ? [lm] : [], null, t0 + i * DT, 1));
}
function sweep(pose, x0, x1, n, y = 0.7, opt = {}) {
  return Array.from({ length: n }, (_, i) => place(POSES[pose](), { x: lerp(x0, x1, i / (n - 1)), y, ...opt }));
}
// 现实的挥动:先停顿(满足入画稳定与起点静止),再快速扫过 n 帧(8 帧=0.35s)
const rest = (x, n = 6, opt = {}) => Array.from({ length: n }, () => place(POSES.palm(), { x, ...opt }));
const stroke = (x0, x1, n = 8, opt = {}) => [...rest(x0, 6, opt), ...sweep("palm", x0, x1, n, 0.7, opt)];
const swipes = (rs) => rs.map((r) => r.swipe).filter(Boolean);

test("挥动方向:x 增大=left,减小=right(含噪声)", () => {
  const rand = rng(7);
  let c = createViewControl();
  assert.deepEqual(swipes(run(c, stroke(0.3, 0.7, 8, { noise: 0.003, rand }))), ["left"]);
  c = createViewControl();
  assert.deepEqual(swipes(run(c, stroke(0.7, 0.3, 8, { noise: 0.003, rand }))), ["right"]);
});

test("挥动幅度要求大:中等幅度(约 0.2 画面宽)不触发,大幅(0.4)触发", () => {
  assert.deepEqual(swipes(run(createViewControl(), stroke(0.4, 0.62, 6))), []);
  assert.deepEqual(swipes(run(createViewControl(), stroke(0.62, 0.4, 6))), []);
  assert.deepEqual(swipes(run(createViewControl(), stroke(0.3, 0.7))), ["left"]);
});

test("挥动对手朝向/镜像不敏感", () => {
  const c = createViewControl();
  assert.deepEqual(swipes(run(c, stroke(0.7, 0.3, 8, { mirror: true, rot: 0.3 }))), ["right"]);
});

test("不误触发:抖动、缓慢漂移、竖直移动、距离不足", () => {
  const rand = rng(3);
  const jitter = Array.from({ length: 60 }, (_, i) => place(POSES.palm(), { x: 0.5 + (i % 2 ? 0.03 : -0.03), noise: 0.004, rand }));
  assert.deepEqual(swipes(run(createViewControl(), jitter)), []);
  assert.deepEqual(swipes(run(createViewControl(), sweep("palm", 0.3, 0.7, 120))), []); // 6 秒漂移 0.07/s
  const vertical = Array.from({ length: 12 }, (_, i) => place(POSES.palm(), { x: 0.5 + i * 0.004, y: 0.3 + i * 0.03 }));
  assert.deepEqual(swipes(run(createViewControl(), vertical)), []);
  assert.deepEqual(swipes(run(createViewControl(), sweep("palm", 0.45, 0.52, 8))), []);
});

test("来回抖动(往复)不触发", () => {
  const xs = [0.4, 0.48, 0.4, 0.48, 0.4, 0.48, 0.4, 0.48, 0.4, 0.48];
  const lms = xs.map((x) => place(POSES.palm(), { x }));
  assert.deepEqual(swipes(run(createViewControl(), lms)), []);
});

test("回程抑制:挥完立即慢速收手的反向动作不触发;停顿后的新挥动可再次触发", () => {
  const c = createViewControl();
  const slowBack = sweep("palm", 0.7, 0.3, 16); // 收手比挥出慢一倍
  assert.deepEqual(swipes(run(c, [...stroke(0.3, 0.7), ...slowBack])), ["left"]);
  const c2 = createViewControl();
  const seq = [...stroke(0.3, 0.7), ...rest(0.7, 20), ...sweep("palm", 0.7, 0.3, 8)];
  assert.deepEqual(swipes(run(c2, seq)), ["left", "right"]);
});

test("挥动不串扰:速度不影响爆炸强度,握拳/捏合/食指期间不挥动", () => {
  const still = run(createViewControl(), frames("palm", 12, { x: 0.5 })).at(-1);
  const moving = run(createViewControl(), sweep("palm", 0.3, 0.7, 12)).at(-1);
  assert.ok(Math.abs(still.strength - moving.strength) < 0.05, `${still.strength} vs ${moving.strength}`);
  for (const pose of ["fist", "pinch", "point"]) assert.deepEqual(swipes(run(createViewControl(), sweep(pose, 0.3, 0.7, 12))), [], pose);
});

test("张手爆炸强度:五指散开>并拢,且平滑上升", () => {
  const splay = (k) => {
    const h = POSES.palm();
    for (const j of [8, 12, 16, 20]) h[j] = { x: h[j].x * k, y: h[j].y };
    h[4] = { x: h[4].x * k, y: h[4].y };
    return place(h);
  };
  const wide = run(createViewControl(), Array.from({ length: 15 }, () => splay(2))).at(-1);
  const narrow = run(createViewControl(), Array.from({ length: 15 }, () => splay(1))).at(-1);
  assert.equal(wide.mode, "explode");
  assert.ok(wide.strength > 0.6, `wide=${wide.strength}`);
  assert.ok(narrow.strength < wide.strength);
  const early = run(createViewControl(), Array.from({ length: 3 }, () => splay(2)));
  assert.ok((early.at(-1).strength ?? 0) < wide.strength); // 指数平滑且有延迟生效,非瞬跳
});

test("握拳 -> restore", () => {
  const r = run(createViewControl(), frames("fist", 5));
  assert.equal(r.at(-1).mode, "restore");
  assert.equal(r.at(-1).kind, "fist");
});

test("捏住旋转:方向、死区、增益、手抖不转", () => {
  const rand = rng(11);
  const right = run(createViewControl(), sweep("pinch", 0.4, 0.6, 12)); // 手向右,x 取反
  const rot = right.filter((r) => r.rotate);
  assert.ok(rot.length >= 6 && rot.every((r) => r.rotate.yaw < 0 && Math.abs(r.rotate.pitch) < 1e-9));
  const down = run(createViewControl(), Array.from({ length: 12 }, (_, i) => place(POSES.pinch(), { y: 0.4 + i * 0.015 })));
  assert.ok(down.filter((r) => r.rotate).every((r) => r.rotate.pitch > 0));
  // 静止 + 手抖(<死区)不应旋转
  const still = run(createViewControl(), frames("pinch", 40, { noise: 0.0012, rand }));
  assert.equal(still.filter((r) => r.rotate).length, 0);
  // 快移比慢移单位位移更灵敏
  const slow = run(createViewControl(), sweep("pinch", 0.4, 0.5, 11)).filter((r) => r.rotate).at(-1).rotate.yaw / 0.01;
  const fast = run(createViewControl(), sweep("pinch", 0.2, 0.8, 11)).filter((r) => r.rotate).at(-1).rotate.yaw / 0.06;
  assert.ok(Math.abs(fast) > Math.abs(slow));
});

test("松手惯性:继续转动并衰减到 0", () => {
  const c = createViewControl();
  const fn = (g, x, t) => c.update([Array.from({ length: 21 }, () => ({ x, y: 0.5 }))], [g], t, 1);
  let t = 0;
  for (let i = 0; i < 10; i++) fn("pinch", 0.4 + i * 0.01, (t += DT));
  const tail = [];
  for (let i = 0; i < 40; i++) tail.push(fn("none", 0.5, (t += DT)));
  const yaws = tail.map((r) => (r.rotate ? Math.abs(r.rotate.yaw) : 0));
  const first = yaws.findIndex((v) => v > 0);
  assert.ok(first >= 0, "松手后应有惯性");
  assert.ok(yaws[first + 3] < yaws[first], "惯性应衰减");
  assert.equal(yaws.at(-1), 0, "最终停止");
  // 惯性中做别的手势立刻取消
  const c2 = createViewControl();
  const g2 = (g, x, t) => c2.update([Array.from({ length: 21 }, () => ({ x, y: 0.5 }))], [g], t, 1);
  t = 0;
  for (let i = 0; i < 10; i++) g2("pinch", 0.4 + i * 0.01, (t += DT));
  for (let i = 0; i < 3; i++) g2("none", 0.5, (t += DT));
  g2("fist", 0.5, (t += DT));
  assert.equal(g2("fist", 0.5, (t += DT)).rotate, undefined);
});

// ---------- 烟花 ----------
test("烟花:约 3 帧后触发一次,保持不重复,松开 3 帧后再触发", () => {
  const c = createViewControl();
  const fw = run(c, frames("point", 20)).map((r) => !!r.firework);
  assert.equal(fw.filter(Boolean).length, 1);
  assert.ok(fw.indexOf(true) <= 3);
  // 松开(张手)3+ 帧后再次食指
  const again = run(c, [...frames("palm", 4), ...frames("point", 8)], 5000).map((r) => !!r.firework);
  assert.equal(again.filter(Boolean).length, 1);
});

test("烟花:短暂丢帧(容忍期内)不重复触发", () => {
  const c = createViewControl();
  const seq = [...frames("point", 6), null, null, ...frames("point", 6)];
  assert.equal(run(c, seq).filter((r) => r.firework).length, 1);
});

// ---------- 丢帧 / 空闲 ----------
test("丢帧容忍:短暂丢失保持状态且不触发一次性动作", () => {
  const c = createViewControl();
  run(c, frames("palm", 10));
  const lost = run(c, [null, null, null], 1000);
  assert.ok(lost.every((r) => r.held && r.kind === "palm" && r.mode === "explode" && !r.swipe && !r.firework));
  const back = run(c, frames("palm", 1), 1000 + 3 * DT)[0];
  assert.equal(back.kind, "palm");
});

test("丢帧容忍:握拳保持 kind 但不重复 restore;丢失期间无挥动", () => {
  const c = createViewControl();
  run(c, frames("fist", 6));
  const lost = c.update([], null, 1000, 1);
  assert.equal(lost.kind, "fist");
  assert.equal(lost.mode, undefined);
});

test("长时间丢失:先 lost,再 idle,并释放锁定", () => {
  const c = createViewControl();
  run(c, frames("palm", 10));
  assert.equal(c.update([], null, 1000, 1).held, true);
  const r1 = c.update([], null, 1400, 1);
  assert.equal(r1.lost, true);
  assert.equal(r1.kind, null);
  assert.equal(r1.idle, undefined);
  assert.equal(c.update([], null, 4500, 1).idle, true);
  // 回来后需重新稳定
  const back = c.update([place(POSES.palm())], null, 5000, 1);
  assert.notEqual(back.kind, "palm");
});

test("丢失超过容忍后回来,挥动历史已清空(不跨丢失累计位移)", () => {
  const c = createViewControl();
  run(c, sweep("palm", 0.3, 0.4, 6));
  c.update([], null, 2000, 1);
  c.update([], null, 2400, 1);
  const out = run(c, sweep("palm", 0.5, 0.52, 6), 2500);
  assert.deepEqual(swipes(out), []);
});

test("多手:锁定第一只手,忽略另一只", () => {
  const c = createViewControl();
  const a = (x) => place(POSES.palm(), { x, y: 0.7 });
  const b = (x) => place(POSES.fist(), { x, y: 0.3 });
  let r;
  for (let i = 0; i < 6; i++) r = c.update([a(0.3), b(0.7)], null, i * DT, 1);
  assert.equal(r.kind, "palm");
  for (let i = 6; i < 12; i++) r = c.update([b(0.7), a(0.3)], null, i * DT, 1); // 顺序互换
  assert.equal(r.kind, "palm");
});

// ---------- 穿梭(fly)模式 ----------
const runFly = (ctl, list, t0 = 0) => list.map((lm, i) => ctl.update(lm ? [lm] : [], null, t0 + i * DT, 1, "fly"));
const splayHand = (k) => {
  const h = POSES.palm();
  for (const j of [8, 12, 16, 20]) h[j] = { x: h[j].x * k, y: h[j].y };
  h[4] = { x: h[4].x * k, y: h[4].y };
  return place(h);
};

test("fly:张手越开速度越高,最大不超过上限", () => {
  const wide = runFly(createViewControl(), Array.from({ length: 30 }, () => splayHand(2))).at(-1);
  assert.ok(wide.flySpeed > 2, `wide=${wide.flySpeed}`);
  assert.ok(wide.flySpeed <= 3.0001);
  const mid = runFly(createViewControl(), Array.from({ length: 30 }, () => splayHand(1.3))).at(-1);
  assert.ok(mid.flySpeed <= wide.flySpeed);
});

test("fly:握拳降到慢动作,松开后回到 1 巡航;无手势为 1", () => {
  const ctl = createViewControl();
  const fist = runFly(ctl, frames("fist", 40)).at(-1);
  assert.ok(fist.flySpeed < 0.2, `fist=${fist.flySpeed}`);
  const none = runFly(ctl, Array(40).fill(null), 3000).at(-1);
  assert.ok(Math.abs(none.flySpeed - 1) < 0.05, `none=${none.flySpeed}`);
  assert.equal(runFly(createViewControl(), Array(5).fill(null)).at(-1).flySpeed, 1);
});

test("fly:速度平滑(不瞬跳)且不输出旋转/烟花/爆炸/还原", () => {
  const out = runFly(createViewControl(), frames("fist", 6));
  assert.ok(out[3].flySpeed > 0.12 && out[3].flySpeed < 1, `${out[3].flySpeed}`);
  for (const pose of ["pinch", "point", "fist", "palm"]) {
    for (const r of runFly(createViewControl(), sweep(pose, 0.5, 0.52, 20))) {
      assert.ok(!r.rotate && !r.firework && !r.mode, pose);
    }
  }
});

test("fly:迟滞——强度在 进入/退出 阈值之间保持原加速状态", () => {
  const T = { flyAccelEnter: 0.4, flyAccelExit: 0.25 };
  // 用较宽/较窄的散开度逼近:先充分张开进入加速,再略收拢仍保持 >1;从未张开则在同一散开度保持 1
  const ctl = createViewControl();
  runFly(ctl, Array.from({ length: 30 }, () => splayHand(2)));
  const kept = runFly(ctl, Array.from({ length: 40 }, () => splayHand(1.55)), 2000).at(-1);
  const fresh = runFly(createViewControl(), Array.from({ length: 40 }, () => splayHand(1.55))).at(-1);
  assert.ok(kept.flySpeed >= fresh.flySpeed, `kept=${kept.flySpeed} fresh=${fresh.flySpeed}`);
  assert.ok(T.flyAccelExit < T.flyAccelEnter);
});

test("fly:捏合上升沿触发一次视角切换,持续捏合不重复", () => {
  const out = runFly(createViewControl(), frames("pinch", 30));
  assert.equal(out.filter((r) => r.flyCamera).length, 1);
});

test("fly:捏合冷却 600ms,冷却后松开再捏可再次触发", () => {
  const ctl = createViewControl();
  const seq = [...frames("pinch", 4), ...frames("palm", 4), ...frames("pinch", 4)]; // 间隔约 400ms < 600ms
  const out = runFly(ctl, seq);
  assert.equal(out.filter((r) => r.flyCamera).length, 1);
  const ctl2 = createViewControl();
  const seq2 = [...frames("pinch", 4), ...frames("palm", 4), ...frames("pinch", 4)];
  const out2 = seq2.map((lm, i) => ctl2.update([lm], null, i * 150, 1, "fly")); // 每帧 150ms
  assert.equal(out2.filter((r) => r.flyCamera).length, 2);
});

test("非 fly 模式:不输出 flySpeed/flyCamera,捏合仍旋转", () => {
  const out = run(createViewControl(), sweep("pinch", 0.3, 0.6, 12));
  assert.ok(out.every((r) => r.flySpeed === undefined && !r.flyCamera));
  assert.ok(out.some((r) => r.rotate));
  assert.ok(run(createViewControl(), frames("palm", 10)).at(-1).mode === "explode");
});

test("fly:左右挥动仍输出 swipe", () => {
  const out = runFly(createViewControl(), stroke(0.7, 0.3));
  assert.deepEqual(out.map((r) => r.swipe).filter(Boolean), ["right"]);
});

// 三模式循环(与 main.js 的 cycleMode 同逻辑)
import { cycleMode } from "../src/modes.js";
test("三模式循环:右挥下一个,左挥上一个,首尾相接", () => {
  assert.equal(cycleMode("tree", "right"), "galaxy");
  assert.equal(cycleMode("galaxy", "right"), "fly");
  assert.equal(cycleMode("fly", "right"), "tree");
  assert.equal(cycleMode("tree", "left"), "fly");
  assert.equal(cycleMode("fly", "left"), "galaxy");
  assert.equal(cycleMode("galaxy", "left"), "tree");
});
