// 烟花外观的共享定义:圣诞树模式(tree.js,CPU 积分)与穿梭模式(flythrough.js,GPU 闭式解)共用,
// 保证两个模式的烟花是同一套配色/形态/物理参数/点精灵外观。

// 主题配色:每个烟花随机一个主题
export const FW_THEMES = [
  ["#ffe94d", "#ffb300", "#fff5a0", "#ffcc00"], // 金色
  ["#ff5577", "#ff99bb", "#ff2255", "#ffddee"], // 玫瑰
  ["#44eeff", "#00bbdd", "#aaf8ff", "#0088cc"], // 冰蓝
  ["#cc55ff", "#ee88ff", "#ff33dd", "#ddaaff"], // 紫粉
  ["#55ff99", "#00dd66", "#aaffcc", "#00ffaa"], // 翠绿
  ["#ff8800", "#ffcc44", "#ff5500", "#ffdd99"], // 橙焰
  ["#ffffff", "#ddeeff", "#aaccff", "#ffeecc"], // 银白
];

// 形态:peony 牡丹(双层球)/ willow 柳枝 / ring 环形 / heart 心形 / chrysanthemum 菊花(带拖尾)
// 用户要求烟花都是散点:不抽取 ring/heart 这类点排成线圈的形态(定义仍保留在 FW_PARAMS/fwHeart,以便将来恢复)
export const FW_SHAPES = ["peony", "willow", "chrysanthemum"];

// 阻力 / 重力 / 爆炸时长(秒)
export const FW_PARAMS = {
  peony: { drag: 1.1, gravity: 0.4, duration: 3.8 },
  willow: { drag: 1.9, gravity: 0.6, duration: 5.0 },
  chrysanthemum: { drag: 1.25, gravity: 0.35, duration: 4.2 },
  ring: { drag: 1.5, gravity: 0.22, duration: 3.6 },
  heart: { drag: 1.5, gravity: 0.22, duration: 3.6 },
};

export const FW_KV = 0.3; // 初速度整体缩放
export const FW_EMBER = "#ff7a2a"; // 余烬色
export const FW_GOLD = "#ffd27a";

export const fwHeart = (a) => [
  16 * Math.sin(a) ** 3,
  13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a),
];

// 点精灵片元着色器:8 芒闪光星(两个模式共用)
export const FW_FRAGMENT = `
  varying vec3 vColor;
  varying float vFade;
  void main() {
    if (vFade < 0.015) discard;
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.0, d);
    // Axial 4-ray cross
    float cr4  = max(0.0, 0.17 - min(abs(uv.x), abs(uv.y))) / 0.17 * max(0.0, 0.5 - d) * 2.2;
    // Diagonal 4-ray cross
    vec2 d45   = abs(vec2(uv.x + uv.y, uv.x - uv.y)) * 0.7071;
    float cr4d = max(0.0, 0.17 - min(d45.x, d45.y))  / 0.17 * max(0.0, 0.5 - d) * 2.2;
    float spark = core * core * 1.2 + cr4 * 0.55 + cr4d * 0.4;
    gl_FragColor = vec4(vColor, spark * vFade);
  }
`;

// ---------------------------------------------------------------------------
// 以下为树模式(tree.js)复用穿梭模式烟花表现而抽出的共享实现(闭式解顶点着色器/火箭着色器/粒子生成)。
// 内容与 flythrough.js 里的 FW_VERT / ROCK_VERT / writeFirework 逐项一致;flythrough.js 目前仍保留自己的拷贝,
// 修改烟花外观时请同步两处(或将 flythrough.js 改为从这里导入)。

// 爆炸粒子顶点着色器:位置由 uTime 闭式求解(阻力+重力),CPU 只在出生时写一次属性
// aA: x=起爆时间 y=寿命 z=阻力 w=尺寸;aB: x=闪烁相位 y=重力;aDir=初速度;aColor2=余烬色
// uSz:屏幕尺寸缩放(穿梭=1;树模式因爆点离镜头近,按距离比例传入小值使像素大小与穿梭一致)
export const FW_BURST_VERT = `
  attribute vec3 aDir;
  attribute vec3 aColor2;
  attribute vec4 aA;
  attribute vec2 aB;
  uniform float uTime;
  uniform float uPx;
  uniform float uOpacity;
  uniform float uImm;
  varying vec3 vColor;
  varying float vFade;
  void main() {
    float t = uTime - aA.x;
    float life = aA.y;
    vFade = 0.0;
    vColor = vec3(0.0);
    if (t < 0.0 || t > life) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    float k = aA.z;
    float g = aB.y;
    float e = 1.0 - exp(-k * t);
    vec3 p = position + aDir * (e / k);
    p.y += g * e / (k * k) - g * t / k;
    float localP = t / life;
    vColor = mix(color, aColor2, smoothstep(0.25, 0.85, localP));
    float szOpen  = smoothstep(0.0, 0.1, localP);
    float szClose = 1.0 - smoothstep(0.58, 1.0, localP);
    float szEnv   = min(szOpen, szClose);
    float twAmt = smoothstep(0.42, 0.78, localP);
    float tw    = max(0.01, 1.0 - twAmt * (0.65 + 0.35 * sin(uTime * 26.0 + aB.x * 6.28318 * 11.0)));
    vFade = szEnv * tw * uOpacity;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float z = -mv.z;
    if (vFade < 0.015 || z < 0.6) {
      vFade = 0.0;
      gl_Position = vec4(9999.0, 9999.0, 0.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    float raw = aA.w * szEnv * 2200.0 / z * uPx;
    float minPx = 1.7 * uPx;
    float px = clamp(raw, minPx, 46.0 * uPx);
    gl_PointSize = px;
    float bigK = clamp(15.0 / max(px / uPx, 15.0), 0.12, 1.0);
    float nearK = smoothstep(0.6, 3.2, z);
    float immK = 1.0 - 0.5 * uImm * (1.0 - smoothstep(4.0, 15.0, z));
    vFade *= clamp(raw / minPx, 0.3, 1.0) * nearK * bigK * immK * 0.9;
    gl_Position = projectionMatrix * mv;
  }
`;

// 火箭尾焰顶点着色器(与穿梭一致);uUnit 为世界单位缩放(穿梭=1,树模式按场景比例传小值),uZk 为近处淡出的距离系数
export const FW_ROCKET_VERT = `
  attribute vec3 aEnd;
  attribute vec4 aR; // x=起飞时间 y=飞行时长 z=尾焰序号 w=随机种子
  uniform float uTime;
  uniform float uPx;
  uniform float uCnt;
  uniform float uUnit;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float j = aR.z;
    float tau = uTime - aR.x - j * 0.019;
    float T = aR.y;
    vAlpha = 0.0;
    vColor = vec3(1.0);
    if (tau < 0.0 || tau > T + 0.3) {
      gl_Position = vec4(9999.0, 9999.0, 0.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    float p = clamp(tau / T, 0.0, 1.0);
    float e = 1.0 - (1.0 - p) * (1.0 - p);
    vec3 pos = mix(position, aEnd, e);
    float wob = (0.15 + j * 0.05) * (1.0 - p * 0.6) * uUnit;
    pos += vec3(sin(tau * 17.0 + aR.w * 40.0), 0.0, cos(tau * 13.0 + aR.w * 30.0)) * wob;
    pos.y -= j * j * 0.006 * uUnit;
    float f = j / uCnt;
    vColor = mix(vec3(1.0, 0.93, 0.7), vec3(1.0, 0.42, 0.1), smoothstep(0.0, 0.55, f));
    vAlpha = (j < 0.5 ? 1.0 : pow(1.0 - f, 1.4) * 0.85) * (1.0 - smoothstep(T, T + 0.3, tau)) * smoothstep(0.0, 0.15, tau);
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    float z = -mv.z;
    if (z < 0.6) { vAlpha = 0.0; gl_Position = vec4(9999.0, 9999.0, 0.0, 1.0); gl_PointSize = 0.0; return; }
    float wsz = (j < 0.5 ? 0.7 : 0.55 * (1.0 - f * 0.7));
    float px = clamp(wsz * 700.0 * uUnit / z * uPx, 2.0 * uPx, 34.0 * uPx);
    gl_PointSize = px;
    vAlpha *= clamp(14.0 / max(px / uPx, 14.0), 0.25, 1.0) * smoothstep(0.6, 2.5, z);
    gl_Position = projectionMatrix * mv;
  }
`;

export const FW_ROCKET_FRAGMENT = `
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 q = (gl_PointCoord - 0.5) * 2.0;
    float d2 = dot(q, q);
    if (d2 > 1.0) discard;
    gl_FragColor = vec4(vColor, exp(-d2 * 4.0) * vAlpha * uOpacity);
  }
`;

export const FW_ROCKET_K = 34; // 每支火箭尾焰点数

// 生成一个烟花的全部粒子(主爆 + 漫天星 + 拖尾副本),返回记录数组,由调用方写入各自的缓冲区。
// o: { shape, palette, accent, core, white, gold, ember, per, pick, rand }  颜色均为 {r,g,b}
// 记录: { vx,vy,vz (未乘 FW_KV*S 的初速度), c1, c2, size, life(寿命占 duration 比例), ph, lag(起爆滞后秒), tsz(尺寸系数), gravity... }
// 与 flythrough.js writeFirework 一致:每个烟花总粒子数固定为 per,柳枝/菊花主爆数量按比例缩小,余量给漫天星
export function fwGenBurst(o) {
  const { shape, palette, accent, core, white, gold, ember, pick, rand } = o;
  const per = o.per;
  const sc = per / 1500;
  const trailed = shape === "willow" || shape === "chrysanthemum";
  const TRAIL = 2;
  const MAIN = Math.round((shape === "willow" ? 240 : shape === "chrysanthemum" ? 300 : 420) * sc);
  const GLIT = Math.max(40, per - MAIN - (trailed ? MAIN * TRAIL : 0) - 6);
  const M = MAIN + GLIT;
  const out = [];
  const mains = [];
  for (let index = 0; index < M; index++) {
    const ph = Math.random();
    const glit = index >= MAIN;
    let vx, vy, vz, size, life = rand(0.7, 1);
    let c1 = Math.random() < 0.12 ? white : pick(palette);
    let c2 = ember;
    if (glit) {
      const ang = rand(0, Math.PI * 2), cosT = rand(-1, 1), sinT = Math.sqrt(1 - cosT * cosT);
      const speed = 4.6 * Math.sqrt(Math.random()) + 0.3;
      vx = Math.cos(ang) * sinT * speed; vy = cosT * speed + 0.3; vz = Math.sin(ang) * sinT * speed;
      c1 = Math.random() < 0.5 ? gold : white; size = rand(0.08, 0.17); life = 1;
    } else if (index < 8) {
      vx = rand(-0.1, 0.1); vy = rand(-0.1, 0.1); vz = rand(-0.1, 0.1);
      c1 = core; c2 = gold; size = rand(0.3, 0.5); life = 0.5;
    } else {
      const ang = rand(0, Math.PI * 2), cosT = rand(-1, 1), sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
      let speed;
      if (shape === "willow") speed = rand(1.2, 3.4);
      else if (shape === "chrysanthemum") speed = rand(2.0, 4.4);
      else speed = index % 2 ? rand(1.9, 2.5) : rand(3.0, 4.2); // 牡丹:内外两层
      vx = Math.cos(ang) * sinT * speed; vy = cosT * speed + 0.2; vz = Math.sin(ang) * sinT * speed;
      if (shape === "willow") { c1 = pick([gold, white, palette[0]]); life = rand(0.85, 1); }
      else if (shape === "peony" && index % 2) c1 = accent;
      size = shape === "willow" ? rand(0.3, 0.5) : speed > 3.2 ? rand(0.3, 0.5) : rand(0.3, 0.45);
    }
    const rec = { vx, vy, vz, c1, c2, size, life, ph, lag: 0, tsz: 1 };
    out.push(rec);
    if (trailed && !glit) mains.push(rec);
  }
  for (const m of mains) {
    for (let j = 0; j < TRAIL; j++) {
      out.push({ vx: m.vx, vy: m.vy, vz: m.vz, c1: m.c1, c2: m.c2, size: m.size, life: Math.max(0.3, m.life * (0.85 - j * 0.12)), ph: Math.random(), lag: 0.05 * (j + 1), tsz: 0.7 - j * 0.2 });
    }
  }
  return out;
}
