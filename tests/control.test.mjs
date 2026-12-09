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

console.log("Hand swipe tests passed");