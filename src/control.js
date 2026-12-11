// 单手控制:先进入画面的手锁定,用水平挥动切换形态
const DEAD_ZONE = 0.004;

export function createViewControl() {
  let lockedIndex = null;
  let lockedPoint = null;
  let palmHistory = [];
  let pinchHistory = null;
  let pointFrames = 0;
  let releaseFrames = 0;
  let fireworkArmed = true;

  const releasePoint = () => {
    pointFrames = 0;
    releaseFrames++;
    if (releaseFrames >= 3) fireworkArmed = true;
  };

  const reset = () => {
    lockedIndex = null;
    lockedPoint = null;
    palmHistory = [];
    pinchHistory = null;
    pointFrames = 0;
    releaseFrames = 0;
    fireworkArmed = true;
  };

  return {
    update(marks, gestures, now = performance.now()) {
      if (!marks.length) {
        palmHistory = [];
        pinchHistory = null;
        releasePoint();
        return { kind: null };
      }

      if (lockedIndex == null) {
        lockedIndex = 0;
        const first = marks[0];
        lockedPoint = { x: first[9]?.x ?? first[0].x, y: first[9]?.y ?? first[0].y };
      } else {
        let nearest = 0;
        let nearestDist = Infinity;
        marks.forEach((lm, i) => {
          const p = { x: lm[9]?.x ?? lm[0].x, y: lm[9]?.y ?? lm[0].y };
          const d = Math.hypot(p.x - lockedPoint.x, p.y - lockedPoint.y);
          if (d < nearestDist) {
            nearest = i;
            nearestDist = d;
          }
        });
        lockedIndex = nearest;
      }
      const lm = marks[lockedIndex];
      const gesture = gestures[lockedIndex] ?? "none";
      const point = { x: lm[9]?.x ?? lm[0].x, y: lm[9]?.y ?? lm[0].y };
      lockedPoint = point;
      const result = { kind: null };

      if (gesture === "point") {
        palmHistory = [];
        pinchHistory = null;
        releaseFrames = 0;
        pointFrames++;
        result.kind = "point";
        if (fireworkArmed && pointFrames >= 3) {
          result.firework = true;
          fireworkArmed = false;
        }
        return result;
      }

      releasePoint();
      if (gesture === "palm") {
        palmHistory.push({ ...point, time: now });
        palmHistory = palmHistory.filter((sample) => now - sample.time <= 700);
        if (palmHistory.length >= 3) {
          const dx = point.x - palmHistory[0].x;
          const dy = point.y - palmHistory[0].y;
          if (Math.abs(dx) > 0.14 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            result.swipe = dx > 0 ? "left" : "right";
            palmHistory = [];
          }
        }
        const span = Math.hypot(lm[8].x - lm[20].x, lm[8].y - lm[20].y);
        const thumbSpan = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y);
        const spread = Math.max(0, Math.min(1, (span + thumbSpan - 0.28) / 0.42));
        let speed = 0;
        if (palmHistory.length >= 2) {
          speed = Math.min(1, Math.abs(point.x - palmHistory[0].x) * 4);
        }
        result.mode = "explode";
        result.strength = Math.max(spread, speed);
        result.kind = "palm";
        return result;
      }

      palmHistory = [];

      if (gesture === "fist") {
        result.mode = "restore";
        result.kind = "fist";
        return result;
      }

      if (gesture === "pinch") {
        const p = { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
        if (pinchHistory) {
          const dx = -(p.x - pinchHistory.x);
          const dy = p.y - pinchHistory.y;
          if (Math.hypot(dx, dy) > DEAD_ZONE) {
            result.kind = "rotate";
            result.rotate = { yaw: dx * 14, pitch: dy * 14 };
          }
        }
        pinchHistory = p;
        return result;
      }

      pinchHistory = null;
      return result;
    },
    reset,
  };
}
