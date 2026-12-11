import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/control.js", import.meta.url));
const { createViewControl } = await import(`data:text/javascript;base64,${source.toString("base64")}`);

function hand(x, y = 0.5) {
  return Array.from({ length: 21 }, () => ({ x, y }));
}

function swipe(samples) {
  const control = createViewControl();
  return samples.map(([x, y, time]) => control.update([hand(x, y)], ["palm"], time).swipe);
}

assert.deepEqual(swipe([[0.2, 0.5, 0], [0.28, 0.5, 200], [0.36, 0.5, 400]]), [undefined, undefined, "left"]);
assert.deepEqual(swipe([[0.8, 0.5, 0], [0.72, 0.5, 200], [0.64, 0.5, 400]]), [undefined, undefined, "right"]);
assert.deepEqual(swipe([[0.2, 0.2, 0], [0.28, 0.3, 200], [0.36, 0.4, 400]]), [undefined, undefined, undefined]);
assert.deepEqual(swipe([[0.2, 0.5, 0], [0.28, 0.5, 800], [0.36, 0.5, 1000]]), [undefined, undefined, undefined]);

const control = createViewControl();
control.update([hand(0.2)], ["palm"], 0);
control.update([hand(0.28)], ["palm"], 200);
control.update([], [], 300);
assert.equal(control.update([hand(0.36)], ["palm"], 400).swipe, undefined);

const fireworks = createViewControl();
assert.equal(fireworks.update([hand(0.5)], ["point"], 0).firework, undefined);
assert.equal(fireworks.update([hand(0.5)], ["point"], 1).firework, undefined);
assert.equal(fireworks.update([hand(0.5)], ["point"], 2).firework, true);
assert.equal(fireworks.update([hand(0.5)], ["point"], 3).firework, undefined);
fireworks.update([], [], 4);
fireworks.update([hand(0.5)], ["point"], 5);
assert.equal(fireworks.update([hand(0.5)], ["point"], 6).firework, undefined);
fireworks.update([], [], 7);
fireworks.update([], [], 8);
fireworks.update([], [], 9);
fireworks.update([hand(0.5)], ["point"], 10);
fireworks.update([hand(0.5)], ["point"], 11);
assert.equal(fireworks.update([hand(0.5)], ["point"], 12).firework, true);

const { classifyGesture } = await import(new URL("../src/hands.js", import.meta.url));
const landmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.65, z: 0 }));
const setLandmark = (index, x, y) => { landmarks[index] = { x, y, z: 0 }; };
setLandmark(0, 0.5, 0.9);
setLandmark(4, 0.55, 0.72);
for (const [indices, x] of [[[5, 6, 7, 8], 0.4], [[9, 10, 11, 12], 0.5], [[13, 14, 15, 16], 0.6], [[17, 18, 19, 20], 0.7]]) {
  for (const [index, y] of indices.map((index, position) => [index, [0.65, 0.5, 0.58, 0.68][position]])) {
    setLandmark(index, x, y);
  }
}
setLandmark(7, 0.4, 0.35);
setLandmark(8, 0.4, 0.2);
assert.equal(classifyGesture(landmarks, 1), "point");
setLandmark(8, 0.4, 0.68);
assert.equal(classifyGesture(landmarks, 1), "fist");

console.log("Hand swipe tests passed");