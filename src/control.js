// 单手控制:先进入画面的手锁定;挥动切换形态、捏住旋转、食指烟花、张手爆炸、握拳还原
import { classifyGesture, createGestureStabilizer, createSwipeDetector, isOpenHand, palmMetrics } from "./gesture.js";

// ======== 可调参数 ========
export const CONTROL_TUNING = {
  // --- 挥动(张手状态下水平快速移动)---
  // 总原则:大幅度才触发(0.2 画面宽的中等挥动不触发),误触发优先于召回
  swipeWindowMs: 800, // 笔画分析的时间窗(幅度要求变大,给更长的时间完成挥动)
  swipeMinDx: 0.26, // 笔画水平净位移下限(画面宽度比例);要求大幅挥动
  swipeMinDxPalm: 2.4, // 或位移 ≥ 该倍数的掌长(远处小手放宽);取两者较小
  swipeMinDxFloor: 0.22, // 但无论手多小,位移都不低于它(>0.2,保证小/中幅度晃动不触发)
  swipeMinSpeed: 0.38, // 笔画平均水平速度下限(画面宽/秒),过慢的漂移不算
  swipePeakSpeed: 0.7, // 笔画峰值速度下限(画面宽/秒);minimum-jerk 钟形曲线峰值约 1.9×均值
  swipeMaxSlope: 0.65, // |dy|/|dx| 上限(约 29°),竖直/斜向动作不触发
  swipePeakSpanMs: 100, // 峰值速度的最短统计跨度(ms),抑制关键点抖动造成的速度尖峰
  swipeStraight: 0.8, // 直线度:净位移/路径长度下限,来回抖动不触发
  swipePalmFrac: 0.6, // 笔画后 75% 样本中张手帧比例下限,握拳/捏合/食指快速移动不触发
  swipeBlockLookbackMs: 300, // 捏合/食指姿势出现在笔画起点前这么久内,仍视为捏合拖动而非挥动
  swipeLiveSpeedFrac: 0.35, // 触发时沿笔画方向的当前速度须 ≥ 峰值的这个比例(笔画仍在进行),防止对已结束的笔画迟到触发
  swipeOnsetEps: 0.012, // 笔画起点之后相邻样本位移小于它视为仍在静止,起点前移到真正起动处
  swipeSettleMs: 250, // 手入画后至少稳定这么久,笔画才能开始(滤掉手进入画面)
  swipeEdgeMargin: 0.08, // 笔画起点/终点离画面边缘小于它视为手进入/退出
  swipeCooldownMs: 350, // 触发后冷却(同一笔画的尾巴不重复触发)
  swipeReturnWindowMs: 1000, // 挥动后这段时间内抑制反向「回程」
  swipeReturnRatio: 0.75, // 反向笔画的幅度和峰值速度都 ≥ 首笔的这个比例才放行(有意来回挥手可通过)
  swipeFollowMs: 800, // 触发后继续跟踪首笔的真实幅度/峰值,并在此时间内等它结束(触发发生在笔画中段,防止同一长笔画重复触发)
  swipeEndSpeedFrac: 0.3, // 沿首笔方向的速度跌到其峰值的这个比例以下,视为首笔结束
  swipeEndSlackMs: 150, // 新笔画起点允许早于上一笔「结束」判定这么久(掉头回程的起点就在结束处)
  swipeStartSpeedMax: 0.5, // 笔画起点前的速度上限(画面宽/秒):挥动应从近似停顿开始,手一直在动(如入画)不算
  swipeMinSamples: 3, // 笔画至少样本数(低帧率下含静止起点)
  swipeSmoothMinCutoff: 2.0, // One Euro 平滑:静止截止频率(Hz),越小越稳
  swipeSmoothDCutoff: 8, // One Euro 速度估计的截止频率(Hz),太低会让速度估计滞后
  swipeSmoothBeta: 12, // One Euro 速度系数,越大快速移动时滞后越小
  // --- 张手爆炸强度 ---
  spreadMin: 1.15, // 指尖散开度(食-小指尖距 + 拇-食指尖距,以掌长计)≤ 它 → 强度 0(估计值,待真机校准)
  spreadRange: 1.6, // 再增加这么多 → 强度 1
  explodeArmFrames: 3, // 张手需持续超过这么多帧(约 200ms)才开始放大,避免手进入画面或挥手途中误触发
  strengthSmooth: 0.6, // 强度指数平滑系数(0~1,越大越跟手)
  // --- 捏住旋转 ---
  pinchSmooth: 0.55, // 掌心速度低通系数(越大越跟手,越小越稳)
  rotateDeadZone: 0.003, // 平滑后单帧位移死区(画面比例),滤掉手抖
  rotateGain: 16, // 位移 → 旋转角增益
  rotateAccel: 6, // 快速移动时的额外增益(速度越大越灵敏,0 为线性)
  inertiaDecayPer50ms: 0.8, // 松手后惯性每 50ms 的衰减比例
  inertiaMin: 0.0015, // 惯性速度低于它即停止
  inertiaMaxMs: 800, // 惯性最长持续
  // --- 烟花 ---
  fireworkFrames: 0, // 食指被判稳定(需 enterFramesPoint 帧)后立即放首发烟花
  fireworkRearmFrames: 3, // 离开食指后需这么多帧才能再次触发
  // --- 手丢失 / 锁定 ---
  lostHoldMs: 250, // 丢帧容忍:这段时间内保持上一状态
  lostIdleMs: 3000, // 丢失超过此时长认为空闲(idle=true,可回到演示)
  lockJumpMax: 0.25, // 手数量变化时,锁定手位置跳变超过此距离视为换手,重置挥动窗口
  lockJumpSameCount: 0.6, // 手数量不变时的跳变阈值(快速挥动单帧位移可达 0.5,不能误判为跳变)
  // --- 穿梭(fly)模式:张手加速 / 握拳慢动作 / 捏合切视角 ---
  flyAccelEnter: 0.4, // 张手强度(0~1)超过它才开始加速(中间状态保持 1× 巡航)
  flyAccelExit: 0.25, // 加速中强度低于它才退出(迟滞,避免在边界抖动)
  flyMaxSpeed: 3, // 张到最大时的速度倍率
  flySlowSpeed: 0.12, // 握拳时的速度倍率
  flySmooth: 0.25, // 每次更新向目标速度靠拢的比例(约 20fps 下 0.3s 收敛)
  flyCameraCooldownMs: 600, // 捏合切换视角的冷却
};

export function createViewControl(tuning = CONTROL_TUNING) {
  const T = tuning;
  let lockedPoint = null;
  const swipeDet = createSwipeDetector(T);
  let stabilizer = createGestureStabilizer();
  let pinchPrev = null;
  let pinchVel = null; // 平滑后的掌心速度
  let inertia = null; // {vx, vy, until, last}
  let pointFrames = 0;
  let lastUpdateAt = null;
  let timeK = (a) => a;
  let palmFrames = 0; // 连续张手帧数,用于"放大"的延迟生效
  let releaseFrames = 0;
  let fireworkArmed = true;
  let strength = 0;
  let lastSeen = null; // {time, result}
  let lostSince = null;
  let lastCount = 0;
  let curGesture = "none"; // 最近一次稳定手势(供 fly 映射)
  let flySpeed = 1;
  let flyAccel = false;
  let flyPrevPinch = false;
  let flyCamUntil = -Infinity;

  const clearMotion = () => {
    swipeDet.reset();
    pinchPrev = null;
  };
  const clearPinch = () => {
    pinchPrev = null;
  };

  const reset = () => {
    lockedPoint = null;
    clearMotion();
    stabilizer.reset();
    pinchVel = null;
    inertia = null;
    pointFrames = 0;
    releaseFrames = 0;
    fireworkArmed = true;
    swipeDet.resetAll();
    strength = 0;
    lastSeen = null;
    lostSince = null;
    curGesture = "none";
    flyReset();
    flyCamUntil = -Infinity;
  };

  function flyReset() {
    flySpeed = 1;
    flyAccel = false;
    flyPrevPinch = false;
  }

  const releasePoint = () => {
    pointFrames = 0;
    releaseFrames++;
    if (releaseFrames >= T.fireworkRearmFrames) fireworkArmed = true;
  };

  // 惯性输出(松手后继续转动并衰减)
  const inertiaStep = (now) => {
    if (!inertia) return null;
    const dt = Math.max(0, now - inertia.last);
    inertia.last = now;
    const k = Math.pow(T.inertiaDecayPer50ms, dt / 50);
    inertia.vx *= k;
    inertia.vy *= k;
    if (now > inertia.until || Math.hypot(inertia.vx, inertia.vy) < T.inertiaMin) {
      inertia = null;
      return null;
    }
    return rotateFrom(inertia.vx, inertia.vy);
  };

  const rotateFrom = (vx, vy) => {
    const speed = Math.hypot(vx, vy);
    const g = T.rotateGain * (1 + T.rotateAccel * speed);
    return { yaw: vx * g, pitch: vy * g };
  };

  // fly 模式后处理:把手势翻译成速度目标/视角切换,并去掉 3D 旋转、烟花、爆炸/还原
  const flyPost = (r, now) => {
    delete r.rotate;
    delete r.firework;
    delete r.mode;
    delete r.strength;
    let target = 1;
    if (curGesture === "palm") {
      const s = strength;
      if (!flyAccel && s > T.flyAccelEnter) flyAccel = true;
      else if (flyAccel && s < T.flyAccelExit) flyAccel = false;
      if (flyAccel) target = 1 + (T.flyMaxSpeed - 1) * Math.min(1, (s - T.flyAccelExit) / (1 - T.flyAccelExit));
    } else if (curGesture === "fist") target = T.flySlowSpeed;
    flySpeed += (target - flySpeed) * timeK(T.flySmooth);
    r.flySpeed = flySpeed;
    r.gesture = curGesture;
    // 捏合上升沿 + 冷却(丢帧容忍期内保持上一状态,不重复触发)
    const pinching = curGesture === "pinch";
    if (pinching && !flyPrevPinch && now >= flyCamUntil) {
      r.flyCamera = true;
      flyCamUntil = now + T.flyCameraCooldownMs;
    }
    flyPrevPinch = pinching;
    return r;
  };

  return {
    // gestures 为 null/undefined 时由内部分类(带迟滞,需传 aspect);传字符串数组则直接使用(测试/外部分类)
    // mode:当前视图 "tree" | "galaxy" | "fly";fly 时额外输出 flySpeed / flyCamera
    update(marks, gestures, now = performance.now(), aspect = 4 / 3, mode = "tree") {
      // 平滑系数按实际采样间隔折算(基准 50ms):推理被限频变慢时,每次推理走得更多,响应速度不随帧率变
      const sdt = lastUpdateAt == null ? 50 : Math.min(250, Math.max(10, now - lastUpdateAt));
      lastUpdateAt = now;
      timeK = (a) => 1 - Math.pow(1 - a, sdt / 50);
      const r = step(marks, gestures, now, aspect);
      if (mode === "fly") return flyPost(r, now);
      flyReset();
      return r;
    },
    reset,
    swipeReject: () => swipeDet.lastReject,
  };

  function step(marks, gestures, now, aspect) {
    {
      if (!marks.length) {
        clearPinch();
        if (lostSince == null) lostSince = now;
        const lostFor = now - lostSince;
        const inertiaRot = inertiaStep(now);
        if (lastSeen && lostFor <= T.lostHoldMs) {
          // 丢帧容忍:保持上一状态,但不再触发一次性动作
          const held = { kind: lastSeen.kind, held: true };
          if (lastSeen.mode === "explode") {
            held.mode = "explode";
            held.strength = strength;
          }
          if (inertiaRot) held.rotate = inertiaRot;
          return held;
        }
        // 超过容忍:释放锁定,回到空闲(丢帧容忍期内不计入烟花「松开」)
        releasePoint();
        swipeDet.reset(); // 丢失超过容忍:挥动窗口作废,重新出现后需重新「稳定入画」
        lockedPoint = null;
        stabilizer.reset();
        pinchVel = null;
        strength = 0;
        curGesture = "none";
        const out = { kind: null, lost: true };
        if (lostFor >= T.lostIdleMs) out.idle = true;
        if (inertiaRot) out.rotate = inertiaRot;
        return out;
      }
      lostSince = null;

      // 锁定:选离上一帧位置最近的手
      const centers = marks.map((lm) => palmMetrics(lm));
      let idx = 0;
      if (lockedPoint) {
        let best = Infinity;
        centers.forEach((c, i) => {
          const dist = Math.hypot(c.x - lockedPoint.x, c.y - lockedPoint.y);
          if (dist < best) {
            best = dist;
            idx = i;
          }
        });
        // 位置突变(换了人/双手出现或消失导致锁定目标跳变):重置状态但仍接管,不产生伪位移。
        // 手数量变化时用较小阈值;手数量不变时只有超出人手可能速度的跳变才算(快速挥动单帧可达 0.5)
        const jump = marks.length !== lastCount ? T.lockJumpMax : T.lockJumpSameCount;
        if (best > jump) {
          clearMotion();
          stabilizer.reset();
          pinchVel = null;
        }
      }
      const lm = marks[idx];
      const c = centers[idx];
      lockedPoint = { x: c.x, y: c.y };
      lastCount = marks.length;

      const raw = gestures ? (gestures[idx] ?? "none") : classifyGesture(lm, aspect, stabilizer.stable);
      const gesture = stabilizer.update(raw);
      curGesture = gesture;
      const result = { kind: null };

      if (gesture !== "pinch" && pinchVel) {
        // 松手:把最后的平滑速度转为惯性
        const sp = Math.hypot(pinchVel.x, pinchVel.y);
        if (sp > T.rotateDeadZone * 2) inertia = { vx: pinchVel.x, vy: pinchVel.y, until: now + T.inertiaMaxMs, last: now };
        pinchVel = null;
      }
      if (gesture !== "none") inertia = null; // 做了别的手势就取消惯性

      // 每个可见帧都喂给挥动检测器(含非张手帧,用于「张手占比」判断)。
      // 挥动只要「宽松张手」(≥3 指伸直):快速挥动有运动模糊,严格五指判定常掉成 none,以前会导致切换失败。
      // 捏合/食指/握拳期间不触发。
      const block = raw === "pinch" || raw === "point" || gesture === "pinch" || gesture === "point";
      const open = raw === "palm" || gesture === "palm" || (!gestures && raw === "none" && !block && isOpenHand(lm, aspect));
      const stroke = swipeDet.push(
        { t: now, x: c.x, y: c.y, size: c.size, palm: open, block },
        gesture === "palm" || (gesture === "none" && open),
      );
      // 画面水平镜像:屏幕上 x 增大 = 向左挥(沿用既有约定)
      if (stroke) result.swipe = stroke.dir > 0 ? "left" : "right";

      if (gesture === "point") {
        clearPinch();
        releaseFrames = 0;
        pointFrames++;
        result.kind = "point";
        if (fireworkArmed && pointFrames > T.fireworkFrames) {
          result.firework = true;
          fireworkArmed = false;
        }
        lastSeen = { kind: "point", mode: null };
        strength = 0;
        palmFrames = 0;
        return result;
      }

      releasePoint();

      if (gesture === "palm") {
        pinchPrev = null;
        // 爆炸强度只取决于五指张开度(掌宽归一),不受挥动速度影响,避免与切换串扰
        const span = Math.hypot(lm[8].x - lm[20].x, lm[8].y - lm[20].y);
        const thumbSpan = Math.hypot(lm[4].x - lm[8].x, lm[4].y - lm[8].y);
        const scale = c.size > 1e-6 ? c.size : 0.19;
        const spread = Math.max(0, Math.min(1, ((span + thumbSpan) / scale - T.spreadMin) / T.spreadRange));
        palmFrames++;
        if (palmFrames <= T.explodeArmFrames) {
          // 张手刚出现(手进入画面/挥手途中的瞬间张开)先不放大;挥动检测不受影响
          strength = 0;
          result.kind = "palm";
          lastSeen = { kind: "palm", mode: null };
          return result;
        }
        strength += (spread - strength) * timeK(T.strengthSmooth);
        result.mode = "explode";
        result.strength = strength;
        result.kind = "palm";
        lastSeen = { kind: "palm", mode: "explode" };
        return result;
      }

      strength = 0;
      palmFrames = 0;

      if (gesture === "fist") {
        pinchPrev = null;
        result.mode = "restore";
        result.kind = "fist";
        lastSeen = { kind: "fist", mode: "restore" };
        return result;
      }

      if (gesture === "pinch") {
        // 用掌心位移(比指尖中点更稳),取反 x 对应镜像预览
        const p = { x: c.x, y: c.y };
        if (pinchPrev) {
          const vx = -(p.x - pinchPrev.x);
          const vy = p.y - pinchPrev.y;
          pinchVel = pinchVel
            ? { x: pinchVel.x + (vx - pinchVel.x) * T.pinchSmooth, y: pinchVel.y + (vy - pinchVel.y) * T.pinchSmooth }
            : { x: vx * T.pinchSmooth, y: vy * T.pinchSmooth };
          if (Math.hypot(pinchVel.x, pinchVel.y) > T.rotateDeadZone) {
            result.kind = "rotate";
            result.rotate = rotateFrom(pinchVel.x, pinchVel.y);
          }
        }
        pinchPrev = p;
        lastSeen = { kind: "rotate", mode: null };
        if (!result.kind) result.kind = null;
        return result;
      }

      pinchPrev = null;
      lastSeen = { kind: null, mode: null };
      const rot = inertiaStep(now);
      if (rot) result.rotate = rot;
      return result;
    }
  }
}
