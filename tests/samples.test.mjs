import test from "node:test";
import assert from "node:assert/strict";
import { distanceToParams, MANIFEST, createSampleBank } from "../src/samples.js";

test("distanceToParams: 越远越轻越闷、延迟越大", () => {
  const a = distanceToParams(10), b = distanceToParams(200), c = distanceToParams(600);
  assert.ok(a.gain > b.gain && b.gain > c.gain);
  assert.ok(a.lowpassHz > b.lowpassHz && b.lowpassHz > c.lowpassHz);
  assert.ok(a.delay < b.delay && b.delay < c.delay);
  assert.equal(a.gain, 1);
  assert.ok(c.lowpassHz >= 400 && c.delay <= 1.5);
});
test("distanceToParams: 非法输入安全", () => {
  for (const v of [NaN, undefined, -5, Infinity, "x"]) {
    const p = distanceToParams(v);
    assert.ok(Number.isFinite(p.gain) && Number.isFinite(p.lowpassHz) && Number.isFinite(p.delay));
  }
});
test("manifest 类别齐全", () => {
  const cats = new Set(Object.values(MANIFEST).map((m) => m.category));
  assert.deepEqual([...cats].sort(), ["fwBoom", "fwCrackle", "galaxyMusic"]);
});
test("无 ctx 时全部静默", async () => {
  const b = createSampleBank(null);
  assert.equal(await b.load("fw_01"), null);
  b.play("fw_01").stop(); b.playRandom("fwBoom").stop(); b.stopMusic();
  assert.equal((await b.playMusic()).stop(), undefined);
});

import { flyInterval, burstRate, boomProb, canBurst } from "../src/samples.js";
test("flyInterval: 范围,慢动作拉长,加速缩短", () => {
  for (const r of [0, 0.5, 1]) {
    const n = flyInterval(1, r);
    assert.ok(n >= 0.7 - 1e-9 && n <= 2.2 + 1e-9);
  }
  assert.ok(flyInterval(0.3, 0.5) > flyInterval(1, 0.5));
  assert.ok(flyInterval(2.5, 0.5) < flyInterval(1, 0.5));
  assert.ok(Number.isFinite(flyInterval(NaN, 0.5)));
});
test("burstRate: 慢动作降低,加速封顶", () => {
  assert.equal(burstRate(1), 1);
  assert.ok(burstRate(0.3) < 0.8 && burstRate(0.3) >= 0.6);
  assert.ok(burstRate(3) <= 1.15);
});
test("boomProb / canBurst 限流", () => {
  assert.ok(boomProb(0) < boomProb(1) && boomProb(0.3) < 0.5);
  assert.equal(canBurst([], 10), true);
  assert.equal(canBurst([9.9], 10), false); // 间隔 < 250ms
  assert.equal(canBurst([9.0, 9.4, 9.7], 10), false); // 窗口内已 3 个
  assert.equal(canBurst([8.0, 9.4], 10), true);
  assert.equal(canBurst([8.0], 10), true); // 超出窗口不计
});
