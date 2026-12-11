// 模式循环(纯函数,可在 node 下单测):tree → galaxy → fly → tree
export const MODES = ["tree", "galaxy", "fly"];
export function cycleMode(cur, dir) {
  const i = Math.max(0, MODES.indexOf(cur));
  const n = MODES.length;
  return MODES[(i + (dir === "right" ? 1 : -1) + n) % n];
}
