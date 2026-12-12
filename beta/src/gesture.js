// 纯函数手势分类 + 防抖(不依赖 MediaPipe/浏览器,可在 node 下单测)

// ======== 可调参数(全部以「手掌尺寸」归一化,与远近/朝向/左右手/镜像无关)========
// 每个阈值有「进入」值;若上一帧稳定手势就是该手势,则按 HYST 放宽(退出更难),形成迟滞,防止边界抖动。
export const GESTURE_TUNING = {
  pinchGapOpen: 0.32, // 其余三指伸直时,拇指-食指间距/掌宽 小于它算捏合(OK 手势)
  pinchGapStrict: 0.22, // 其余手指也弯曲时更严格的捏合间距
  straight: 0.75, // 指节伸直度(指根到指尖直线/指骨总长)高于它算伸直
  fistCurl: 0.7, // 中/无名/小指平均伸直度低于它算握拳
  pointIndex: 0.83, // 食指伸直度下限
  pointOthers: 0.72, // 其余三指伸直度上限
  pointReach: 1.05, // 食指尖离掌心距离/掌宽 下限
  palmStraight: 0.8, // 张手:至少 3 指伸直度高于它
  palmMissing: 0, // 张手:四指里允许几根没伸直(0 = 必须四指全伸直,配合拇指共五指)
  palmThumbStraight: 0.8, // 张手:拇指伸直度下限
  palmThumbReach: 0.9, // 张手:拇指尖离掌心距离/掌宽 下限
  palmGap: 0.4, // 张手:拇指-食指间距/掌宽 下限
  hyst: 1, // 迟滞强度倍数:0 关闭迟滞,1 默认(各阈值放宽约 0.05~0.08)
  enterFrames: 2, // 切换到新手势需连续一致的帧数(20fps 下 100ms)
  enterFramesPoint: 3, // 摇滚手势(放烟花)需连续一致 3 帧(约 150ms);食指+小指同时伸出的姿势很少是过渡态,比单食指更不易误触
  dropFrames: 3, // 切换到 none(姿势模糊/过渡)需更多帧,避免过渡帧打断
};

// 分类单只手的原始姿势: 'fist' | 'palm' | 'pinch' | 'point' | 'none'
// aspect = 画面宽/高。x、z 按宽归一化、y 按高归一化,需换算后才是真实距离。
// prev = 上一帧稳定手势(用于迟滞)
export function classifyGesture(lm, aspect = 4 / 3, prev = "none", tuning = GESTURE_TUNING) {
  if (!lm || lm.length < 21) return "none";
  const T = tuning;
  const H = (label, amount) => (prev === label ? amount * T.hyst : 0);

  const P = (j) => ({ x: lm[j].x * aspect, y: lm[j].y, z: (lm[j].z ?? 0) * aspect });
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  const palmSize = (d(P(0), P(9)) + d(P(5), P(17)) * 1.1) / 2;
  if (!(palmSize > 1e-6)) return "none";
  const center = { x: 0, y: 0, z: 0 };
  for (const j of [0, 5, 9, 13, 17]) {
    const p = P(j);
    center.x += p.x / 5;
    center.y += p.y / 5;
    center.z += p.z / 5;
  }

  const straight = FINGERS.map(([m, p, di, t]) => d(P(m), P(t)) / (d(P(m), P(p)) + d(P(p), P(di)) + d(P(di), P(t))));
  const [index, middle, ring, pinky] = straight;
  const others = [middle, ring, pinky];
  const gap = d(P(4), P(8)) / palmSize;
  const indexPalm = d(P(8), center) / palmSize;
  const thumbPalm = d(P(4), center) / palmSize;

  const pinchStraight = T.straight - H("pinch", 0.07);
  if (gap < T.pinchGapOpen + H("pinch", 0.08) && others.filter((v) => v > pinchStraight).length >= 2) return "pinch";
  if (
    gap < T.pinchGapStrict + H("pinch", 0.06) &&
    index > 0.65 - H("pinch", 0.05) &&
    thumbPalm > 0.75 - H("pinch", 0.1) &&
    indexPalm > 0.8 - H("pinch", 0.1)
  )
    return "pinch";

  if (
    // 内部仍叫 "point"(放烟花触发手势),现在是:食指伸直、中指/无名指弯曲,小指不判断(伸不伸都行,常被遮挡看不到)
    index > T.pointIndex - H("point", 0.07) &&
    middle < T.pointOthers + H("point", 0.07) &&
    ring < T.pointOthers + H("point", 0.07) &&
    indexPalm > T.pointReach - H("point", 0.15) &&
    gap > 0.35 - H("point", 0.07)
  )
    return "point";
  if ((middle + ring + pinky) / 3 < T.fistCurl + H("fist", 0.07) && index < 0.9 + H("fist", 0.05)) return "fist";
  const palmThr = T.palmStraight - H("palm", 0.06);
  // 张手 = 五指张开:四指都伸直(至多容许 palmMissing 根略弯) + 拇指伸直且离开掌心 + 拇食间距够大
  const thumbStraight = d(P(1), P(4)) / (d(P(1), P(2)) + d(P(2), P(3)) + d(P(3), P(4)));
  if (
    straight.filter((v) => v > palmThr).length >= 4 - (T.palmMissing ?? 0) &&
    thumbStraight > (T.palmThumbStraight ?? 0) - H("palm", 0.06) &&
    thumbPalm > (T.palmThumbReach ?? 0) - H("palm", 0.1) &&
    gap > T.palmGap - H("palm", 0.08)
  )
    return "palm";

  return "none";
}

// 挥动用的「宽松张手」:四指里至少 3 根大致伸直即可(快速挥动时有运动模糊,
// 严格的五指张开判定经常掉成 none,导致挥动切换失败)
export function isOpenHand(lm, aspect = 4 / 3, minStraight = 0.7, minCount = 3) {
  if (!lm || lm.length < 21) return false;
  const P = (j) => ({ x: lm[j].x * aspect, y: lm[j].y, z: (lm[j].z ?? 0) * aspect });
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  let n = 0;
  for (const [m, p, di, t] of FINGERS) {
    if (d(P(m), P(t)) / (d(P(m), P(p)) + d(P(p), P(di)) + d(P(di), P(t))) > minStraight) n++;
  }
  return n >= minCount;
}

// 每根手指按 [指根, 近节, 中节, 指尖] 的关键点索引分组(食/中/无名/小指)
const FINGERS = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];

// 调试用:返回分类所用的各项特征与「食指」各条件是否满足(页面加 ?debug=1 时显示在手势胶囊里)
export function gestureFeatures(lm, aspect = 4 / 3, tuning = GESTURE_TUNING) {
  if (!lm || lm.length < 21) return null;
  const T = tuning;
  const P = (j) => ({ x: lm[j].x * aspect, y: lm[j].y, z: (lm[j].z ?? 0) * aspect });
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const palmSize = (d(P(0), P(9)) + d(P(5), P(17)) * 1.1) / 2;
  if (!(palmSize > 1e-6)) return null;
  const center = { x: 0, y: 0, z: 0 };
  for (const j of [0, 5, 9, 13, 17]) {
    const p = P(j);
    center.x += p.x / 5;
    center.y += p.y / 5;
    center.z += p.z / 5;
  }
  const [index, middle, ring, pinky] = FINGERS.map(([m, p, di, t]) => d(P(m), P(t)) / (d(P(m), P(p)) + d(P(p), P(di)) + d(P(di), P(t))));
  const gap = d(P(4), P(8)) / palmSize;
  const reach = d(P(8), center) / palmSize;
  return {
    raw: classifyGesture(lm, aspect, "none", T),
    index, middle, ring, pinky, gap, reach,
    point: {
      index: index > T.pointIndex,
      others: middle < T.pointOthers && ring < T.pointOthers,
      reach: reach > T.pointReach,
      gap: gap > 0.35,
    },
  };
}

// 掌心中心与掌宽(归一化坐标,不含 aspect 换算,仅用于位移/尺度估计)
export function palmMetrics(lm) {
  let x = 0;
  let y = 0;
  for (const j of [0, 5, 9, 13, 17]) {
    x += lm[j].x / 5;
    y += lm[j].y / 5;
  }
  const size = Math.hypot(lm[0].x - lm[9].x, lm[0].y - lm[9].y);
  return { x, y, size };
}

// 多帧防抖:原始标签需连续 N 帧一致才切换稳定标签
export function createGestureStabilizer(tuning = GESTURE_TUNING) {
  let stable = "none";
  let candidate = null;
  let count = 0;
  return {
    get stable() {
      return stable;
    },
    update(raw) {
      if (raw === stable) {
        candidate = null;
        count = 0;
        return stable;
      }
      if (raw === candidate) count++;
      else {
        candidate = raw;
        count = 1;
      }
      // 张手(放大/爆炸)与食指(放烟花)是"误触代价高"的手势,进入需要更多帧一致
      const need =
        raw === "none"
          ? tuning.dropFrames
          : raw === "palm"
            ? (tuning.enterFramesPalm ?? tuning.enterFrames)
            : raw === "point"
              ? (tuning.enterFramesPoint ?? tuning.enterFrames)
              : tuning.enterFrames;
      if (count >= need) {
        stable = raw;
        candidate = null;
        count = 0;
      }
      return stable;
    },
    reset() {
      stable = "none";
      candidate = null;
      count = 0;
    },
  };
}

// ======== 挥动笔画检测器 ========
// 输入:每个可见帧的 {t(ms), x, y, size, palm}。输出:触发时返回 {dir:+1|-1, dx, peak},否则 null。
// dir=+1 表示屏幕 x 增大(调用方映射为 left)。参数见 control.js 的 CONTROL_TUNING。
class OneEuro {
  constructor(minCutoff, beta, dCutoff = 1) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.reset();
  }
  reset() {
    this.x = null;
    this.dx = 0;
    this.t = 0;
  }
  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v, t) {
    if (this.x == null) {
      this.x = v;
      this.t = t;
      return v;
    }
    const dt = Math.max(1e-3, (t - this.t) / 1000);
    this.t = t;
    const d = (v - this.x) / dt;
    this.dx += (d - this.dx) * OneEuro.alpha(this.dCutoff, dt);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += (v - this.x) * OneEuro.alpha(cutoff, dt);
    return this.x;
  }
}

// 峰值速度:在不短于 spanMs 的滑动区间上取净位移/时间的最大值(对关键点抖动和帧率不均更稳,低帧率下自动拉长跨度)
function peakSpeed(seg, sign, spanMs) {
  let peak = 0;
  for (let i = 0; i < seg.length - 1; i++) {
    let j = i + 1;
    while (j < seg.length - 1 && seg[j].t - seg[i].t < spanMs) j++;
    const dt = (seg[j].t - seg[i].t) / 1000;
    if (dt > 0) peak = Math.max(peak, ((seg[j].x - seg[i].x) * sign) / dt);
  }
  return peak;
}

// 最近 spanMs 内沿 sign 方向的速度
function recentSpeed(seg, sign, spanMs) {
  const n = seg.length;
  if (n < 2) return 0;
  let i = n - 2;
  while (i > 0 && seg[n - 1].t - seg[i].t < spanMs) i--;
  const dt = (seg[n - 1].t - seg[i].t) / 1000;
  return dt > 0 ? ((seg[n - 1].x - seg[i].x) * sign) / dt : 0;
}

export function createSwipeDetector(T) {
  const fx = new OneEuro(T.swipeSmoothMinCutoff, T.swipeSmoothBeta, T.swipeSmoothDCutoff);
  const fy = new OneEuro(T.swipeSmoothMinCutoff, T.swipeSmoothBeta, T.swipeSmoothDCutoff);
  let hist = []; // 平滑后的样本 {t,x,y,palm}
  let presenceStart = null;
  let cooldownUntil = -Infinity;
  let last = null; // 最近一次挥动 {dir, t, x0, maxDx, peak, followUntil}
  let lastReject = null; // ?debug=1:最近一次「位移够大但没触发」的原因,用于真机调参

  const reset = () => {
    hist = [];
    presenceStart = null;
    fx.reset();
    fy.reset();
  };

  return {
    reset,
    get lastReject() {
      return lastReject;
    },
    // 完全清空(含冷却和回程记忆)
    resetAll() {
      reset();
      cooldownUntil = -Infinity;
      last = null;
    },
    push(s, allowFire = true) {
      if (presenceStart == null) presenceStart = s.t;
      const sample = { t: s.t, x: fx.filter(s.x, s.t), y: fy.filter(s.y, s.t), palm: !!s.palm, block: !!s.block };
      const prev = hist.at(-1);
      hist.push(sample);
      while (hist.length && s.t - hist[0].t > T.swipeWindowMs) hist.shift();

      // 跟随刚触发的笔画,更新其真实幅度/峰值速度(触发发生在笔画中段),供回程抑制比较
      if (last && !last.ended) {
        if (s.t >= last.followUntil) {
          last.ended = true;
          last.endedAt = s.t;
        }
        else if (prev) {
          const along = (sample.x - last.x0) * last.dir;
          if (along > last.maxDx) {
            last.maxDx = along;
            last.peak = Math.max(last.peak, peakSpeed(hist, last.dir, T.swipePeakSpanMs));
          }
          // 笔画结束:沿原方向的速度跌到峰值的一小部分(手停下或掉头)
          const v = recentSpeed(hist, last.dir, T.swipePeakSpanMs);
          if (v < last.peak * T.swipeEndSpeedFrac) {
            last.ended = true;
            last.endedAt = s.t;
          }
        }
      }

      if (!allowFire || s.t < cooldownUntil || hist.length < T.swipeMinSamples) return null;

      // 上一笔还没结束(同一长笔画的后半段):不识别新笔画,避免一次挥动触发两次
      if (last && !last.ended) return null;
      // 笔画起点:窗内离当前位置水平距离最大且已稳定在场 settleMs 之后的样本
      const cur = sample;
      let si = -1;
      let best = 0;
      for (let i = 0; i < hist.length - 1; i++) {
        if (hist[i].t - presenceStart < T.swipeSettleMs) continue;
        if (last && hist[i].t < last.endedAt - T.swipeEndSlackMs) continue; // 新笔画必须在上一笔结束之后开始
        const d = Math.abs(cur.x - hist[i].x);
        if (d > best) {
          best = d;
          si = i;
        }
      }
      if (si < 0) return null;
      // 起点前移到真正的起动处:跳过起点之后仍近似静止的样本(静止期的样本不应计入笔画时长/张手占比)
      while (si + 1 < hist.length - 1 && Math.abs(hist[si + 1].x - hist[si].x) < T.swipeOnsetEps) si++;
      // 起点须近似静止(挥动从停顿开始):起点前 spanMs 内的速度低于上限,滤掉「手一直在动」(如入画中)
      if (si > 0 && Math.abs(recentSpeed(hist.slice(0, si + 1), 1, T.swipePeakSpanMs)) > T.swipeStartSpeedMax) return null;
      const seg = hist.slice(si);
      if (seg.length < T.swipeMinSamples) return null;
      const start = seg[0];
      const dxs = cur.x - start.x;
      const dys = cur.y - start.y;
      const dx = Math.abs(dxs);
      const dur = (cur.t - start.t) / 1000;
      if (dur <= 0) return null;

      // 幅度:画面宽度比例与掌宽取稳健组合,并设下限(远处小手也不低于 floor,避免 0.2 的小挥动触发)
      const size = s.size > 0 ? s.size : Infinity;
      const need = Math.max(T.swipeMinDxFloor, Math.min(T.swipeMinDx, T.swipeMinDxPalm * size));
      const rej = (reason) => {
        if (dx >= 0.12) lastReject = { reason, t: s.t, dx };
        return null;
      };
      if (dx < need) return rej(`幅度 ${dx.toFixed(2)}<${need.toFixed(2)}`);
      if (dx / dur < T.swipeMinSpeed) return rej(`均速 ${(dx / dur).toFixed(2)}<${T.swipeMinSpeed}`);
      if (dx < Math.abs(dys) / T.swipeMaxSlope) return rej("太斜"); // 方向偏离水平过多

      let path = 0;
      for (let i = 1; i < seg.length; i++) path += Math.abs(seg[i].x - seg[i - 1].x);
      const peak = peakSpeed(seg, Math.sign(dxs), T.swipePeakSpanMs);
      if (dx < path * T.swipeStraight) return rej("不够直"); // 直线度:来回抖动路径远大于净位移
      if (peak < T.swipePeakSpeed) return rej(`峰速 ${peak.toFixed(2)}<${T.swipePeakSpeed}`);
      // 笔画必须仍在进行(或刚结束):避免窗口滑动后用「已结束的老笔画」迟到触发
      if (recentSpeed(seg, Math.sign(dxs), T.swipePeakSpanMs) < peak * T.swipeLiveSpeedFrac) return null;

      // 笔画边缘:起点/终点贴着画面边缘多半是手进入/退出(关键点被截断)
      const m = T.swipeEdgeMargin;
      if (start.x < m || start.x > 1 - m || cur.x < m || cur.x > 1 - m) return rej("贴画面边缘");

      // 张手占比:笔画后 75% 的样本中,张手帧比例须达标(起始半握过渡不算)
      const tail = seg.filter((q) => q.t - start.t >= dur * 1000 * 0.25);
      const palmFrac = tail.length ? tail.filter((q) => q.palm).length / tail.length : 0;
      if (palmFrac < T.swipePalmFrac || !cur.palm) return rej(`张手占比 ${palmFrac.toFixed(2)}`);

      // 捏合/食指期间的移动(或刚从捏合松开)不是挥动:笔画及其起点前 swipeBlockLookbackMs 内出现过则否决
      if (hist.some((q) => q.block && q.t >= start.t - T.swipeBlockLookbackMs)) return rej("刚做过捏合/食指");

      const dir = Math.sign(dxs);
      // 回程抑制:刚挥完一次后,反方向且明显更小/更慢的笔画视为收手回程
      if (last && dir !== last.dir && start.t - last.t < T.swipeReturnWindowMs) {
        if (dx < last.maxDx * T.swipeReturnRatio || peak < last.peak * T.swipeReturnRatio) return rej("视为回程");
      }

      cooldownUntil = s.t + T.swipeCooldownMs;
      last = { dir, t: s.t, x0: start.x, maxDx: dx, peak, ended: false, followUntil: s.t + T.swipeFollowMs };
      hist = [cur];
      return { dir, dx, peak };
    },
  };
}
