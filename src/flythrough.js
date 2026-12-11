// "穿梭"视图:无人机第一视角在夜空中穿梭于大量烟花之间
// 性能要点:烟花粒子位置完全由 uTime 与每粒子属性在顶点着色器里闭式求解,CPU 只在烟花"出生"时写一次属性;
// 所有烟花共用一个 Points / BufferGeometry(固定数量的槽位循环复用),无逐帧分配。
import * as THREE from "three";
import { FW_THEMES, FW_SHAPES, FW_PARAMS, FW_KV, FW_EMBER, FW_GOLD, FW_FRAGMENT, fwHeart } from "./fireworkfx.js";

const nav = typeof navigator !== "undefined" ? navigator : {};
const LOW = (nav.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory || 8) <= 4;

const SLOTS = LOW ? 18 : 36; // 同屏烟花槽位
const PER = 1500; // 每个烟花的粒子数(主爆+漫天星+拖尾副本)
const N_FW = SLOTS * PER; // 桌面 54000 / 降级 27000
const N_STARS = LOW ? 1200 : 2600;
const N_STREAK = LOW ? 50 : 90;

const CRUISE = 12; // 正常巡航速度(单位/秒)
const SEG = 26; // 航线控制点间距
const GROUND_Y = -40; // 地面高度(世界坐标)
const LAUNCH_DUR = 5.2; // 升空序列时长(秒,按速度倍率缩放,倍率在 0.5~2 之间生效)
const N_ROCK = LOW ? 8 : 14; // 同时存在的火箭数
const ROCK_K = 34; // 每支火箭的尾焰点数
const N_RADIAL = LOW ? 36 : 72; // 周边径向速度线
const HUD_DEFAULT = true; // 第一人称极简 HUD(准星/地平线刻度),可 setHud(false) 关闭
const SPEED_MIN = 0.12;
const SPEED_MAX = 3;
const CAMERA_NAMES = ["第一人称", "尾随", "侧视", "俯视", "仰视", "回望", "环绕", "低空"];
const CAMERA_FOV = [60, 62, 55, 58, 66, 60, 58, 86]; // 各镜头基础 FOV
const FW_SCALE_UNIT = 1.15; // tree 模式牡丹外层最终半径(树场景单位)

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (l) => l[Math.floor(Math.random() * l.length)];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------------------------------------------------------------- 着色器
// 与 tree.js 的 FIREWORK_VERTEX 同一套包络/配色/闪烁;区别仅在于位置由闭式解直接算出
const FW_VERT = `
  attribute vec3 aDir;   // 初速度向量(世界单位)
  attribute vec3 aColor2; // 余烬色
  attribute vec4 aA;     // x=起爆时间 y=寿命(秒) z=阻力系数k w=尺寸
  attribute vec2 aB;     // x=闪烁相位 y=重力
  uniform float uTime;
  uniform float uPx;
  uniform float uOpacity;
  uniform float uImm; // 沉浸度 0..1:相机在爆炸球内部时压低近处粒子亮度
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
    // 阻力下闭式解: x = x0 + v0*(1-e^-kt)/k ; y 额外含重力项 (g/k)*((1-e^-kt)/k) - g*t/k
    vec3 p = position + aDir * (e / k);
    p.y += g * e / (k * k) - g * t / k;
    float localP = t / life;
    // 颜色渐变:出膛主色 -> 余烬色(暖橙),随寿命推进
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
    // 尺寸比例与 tree 模式一致(树场景 200/z;此处按爆炸半径比放大),远处小点保底 1.6px 并按比例降亮度防闪烁
    // 近处粒子按距离放大(上限 46px),并随点变大压低 alpha、近裁剪淡出,避免白屏/突兀闪现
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

const FW_FRAG = FW_FRAGMENT;

const STAR_VERT = `
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  uniform float uPx;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = color;
    vAlpha = (0.55 + 0.45 * sin(uTime * (0.8 + aPhase * 2.0) + aPhase * 40.0)) * smoothstep(0.0, 0.32, position.y / 420.0); // 近地平线被光污染冲淡
    gl_PointSize = aSize * uPx;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 夜间城市地面:整块地面一个全屏着色器,世界 xz 程序化生成(无限延伸、世界锚定、有视差)。
// 道路网格(次级街道+主干道+斜向大道)、街灯/窗灯、车灯流、高楼光团(红色障碍灯)、片区密度与河流/公园暗洞;
// 用 fwidth 做距离细节分级:近处是清晰灯点,远处退化为细线/光斑/片区辉光,避免锯齿与闪烁。
const CITY_VERT = `
  varying vec3 vW;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;
const CITY_FRAG = `
  uniform float uTime;
  uniform vec3 uCam;
  uniform float uOpacity;
  uniform float uGain;
  uniform float uDetail; // 降级设备减细节
  varying vec3 vW;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  vec2 hash2(vec2 p) { return vec2(hash(p), hash(p + 17.7)); }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) { return vn(p) * 0.55 + vn(p * 2.1 + 5.0) * 0.3 + vn(p * 4.3 + 11.0) * 0.15; }
  // 随机朝向 + 噪声扭曲的细碎光点层:单元格随像素足迹放大,保证远处也是 1~2px 的细小光斑
  vec3 glitter(vec2 q, float cs0, float fw, float prob, float rot, float seed) {
    float c = cos(rot), s = sin(rot);
    q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    float cs = max(cs0, fw * 2.0);
    vec2 g = q / cs;
    vec2 cell = floor(g);
    vec2 h2 = hash2(cell + seed);
    float hh = hash(cell * 1.7 + seed + 3.3);
    vec2 lc = (fract(g) - 0.5 - (h2 - 0.5) * 0.7) * cs;
    float r0 = max(0.3, fw * 0.8);
    float spot = exp(-dot(lc, lc) / (r0 * r0));
    float lit = step(1.0 - prob, hh * 0.5 + h2.x * 0.5);
    float b = 0.25 + 1.5 * pow(h2.y, 5.0); // 多数暗淡,少数略亮
    float tcol = fract(hh * 53.7);
    vec3 cc = tcol < 0.62 ? vec3(1.0, 0.72, 0.36) : tcol < 0.82 ? vec3(1.0, 0.86, 0.62) : tcol < 0.985 ? vec3(1.0, 0.58, 0.24) : vec3(1.0, 0.22, 0.1);
    return cc * spot * lit * b;
  }
  void main() {
    vec2 p = vW.xz;
    float fw = max(length(fwidth(p)), 0.002);
    vec3 rel = vW - uCam;
    float dist = length(rel);
    // 大尺度扭曲:所有结构都弯曲不规则
    vec2 wp = p + 90.0 * vec2(fbm(p * 0.0022 + 1.0), fbm(p * 0.0022 + 8.0)) - 45.0;
    // 片区密度:多层噪声,市中心(起飞点附近)高密度亮斑,郊区稀疏
    float dn = fbm(wp * 0.0016 + 3.0) * 0.7 + fbm(p * 0.0006 + 11.0) * 0.5;
    float dens = max(smoothstep(0.22, 0.68, dn), 0.16);
    dens = max(dens, 0.9 * exp(-pow(length(p) / 520.0, 2.0)));
    // 蜿蜒暗区:河流(山脊线反转)与大块公园/山体
    float rv = abs(fbm(wp * 0.0026 + 20.0) - 0.5);
    float river = 1.0 - smoothstep(0.01, 0.034, rv);
    float park = smoothstep(0.68, 0.76, fbm(wp * 0.0034 + 40.0));
    float solid = (1.0 - river) * (1.0 - park * 0.95);
    float core = smoothstep(0.55, 0.95, dens);
    dens *= solid;
    // 发光脉络(主干道):弯曲、不等长、亮度不均的丝带 -- 山脊噪声,不是直线网格
    float rA = 1.0 - abs(2.0 * fbm(wp * 0.0036 + 60.0) - 1.0);
    float rB = 1.0 - abs(2.0 * fbm(wp * 0.0075 + 90.0) - 1.0);
    float wA = max(fw * 0.5, 0.9) * 0.0035;
    float veinA = smoothstep(0.972 - wA, 0.992, rA) * smoothstep(0.35, 0.65, fbm(p * 0.0013 + 70.0)); // 不等长
    float veinB = smoothstep(0.985 - wA, 0.996, rB) * smoothstep(0.45, 0.7, fbm(p * 0.002 + 33.0)) * smoothstep(0.25, 0.7, dens);
    float vein = max(veinA, veinB * 0.6) * (0.4 + 0.9 * fbm(p * 0.01 + 5.0)) * (1.0 - river);
    float ribbon = smoothstep(0.93, 1.0, rA); // 丝带附近灯点更密
    vec3 col = vec3(0.011, 0.013, 0.028);
    // 远处/整体辉光:密度越高越亮
    col += vec3(1.0, 0.55, 0.22) * dens * (0.04 + 0.06 * core) * (0.7 + 0.6 * fbm(p * 0.01));
    // 细碎灯点云:两层不同朝向/尺度叠加,概率由密度场控制,丝带附近加密
    float far = mix(1.0, 0.55, smoothstep(1.0, 6.0, fw));
    float pr = (dens * (0.5 + 0.5 * core) + ribbon * 0.28 * smoothstep(0.1, 0.5, dens)) * uDetail * far;
    col += glitter(wp, 2.6, fw, pr, 0.4, 1.0) * (1.0 + 0.9 * core);
    col += glitter(wp * 0.9 + 17.0, 4.4, fw, pr * 0.8, 1.1, 7.0) * 1.3;
    // 发光脉络
    col += vec3(1.0, 0.8, 0.5) * vein * 0.42 * min(1.0, 1.0 / max(fw * 0.9, 1.0)) * (0.35 + 0.65 * smoothstep(0.1, 0.5, dens + 0.3));
    // 高楼群光团 + 红色航空障碍灯(稀少)
    vec2 tid = floor(p / 520.0);
    float th = hash(tid + 7.0);
    if (th > 0.86) {
      vec2 ct = (tid + 0.25 + 0.5 * hash2(tid + 2.0)) * 520.0;
      float dt = length(p - ct);
      col += vec3(1.0, 0.85, 0.62) * exp(-pow(dt / (20.0 + 22.0 * th), 2.0)) * 0.35 * (0.4 + dens);
      for (int k = 0; k < 2; k++) {
        vec2 bp = ct + (hash2(tid + float(k) * 5.0) - 0.5) * 40.0;
        float r1 = max(1.2, fw * 1.0);
        float bl = step(0.55, sin(uTime * 2.2 + th * 40.0 + float(k) * 2.0));
        col += vec3(1.0, 0.1, 0.06) * exp(-dot(p - bp, p - bp) / (r1 * r1)) * bl * 0.9 * min(1.0, 1.2 / r1);
      }
    }
    col += vec3(0.015, 0.02, 0.045) * river * 0.5;
    // 距离雾:被光污染染成暖橙灰,远处汇成连续的暖色辉光
    float fogK = 1.0 - exp(-dist / 1100.0);
    vec3 haze = vec3(0.3, 0.15, 0.06) * (0.3 + 0.8 * dens);
    col = mix(col, haze, fogK * 0.6);
    gl_FragColor = vec4(col * (0.55 + 0.45 * uGain), uOpacity);
  }
`;

// 天际线:近处楼群剪影环(低空/起飞时可见,升高后淡出以免遮住远处城区)
const SKYLINE_VERT = `
  varying vec3 vPos;
  void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const SKYLINE_FRAG = `
  uniform float uOpacity;
  uniform float uAlpha;
  uniform float uTime;
  varying vec3 vPos;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  void main() {
    float ang = atan(vPos.x, vPos.z);
    vec2 cell = vec2(floor(ang * 180.0), floor(vPos.y / 2.6));
    vec2 f = fract(vec2(ang * 180.0, vPos.y / 2.6));
    float lit = step(0.8, hash(cell)) * step(0.2, f.x) * step(f.x, 0.7) * step(0.25, f.y) * step(f.y, 0.7);
    vec3 col = vec3(0.012, 0.012, 0.024) + vec3(1.0, 0.75, 0.4) * lit * 0.6;
    float beacon = step(0.985, hash(vec2(cell.x, 3.0))) * step(vPos.y, 100.0) * step(0.5, sin(uTime * 2.0 + cell.x));
    col += vec3(1.0, 0.1, 0.05) * beacon * step(f.y, 0.3) * 0.0;
    gl_FragColor = vec4(col, uAlpha * uOpacity);
  }
`;

const SOFT_FRAG = `
  uniform float uOpacity;
  uniform float uGain;
  uniform float uBase;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 q = (gl_PointCoord - 0.5) * 2.0;
    float d2 = dot(q, q);
    if (d2 > 1.0) discard;
    gl_FragColor = vec4(vColor, exp(-d2 * 6.0) * vAlpha * uBase * uGain * uOpacity);
  }
`;

const STREAK_VERT = `
  attribute float aEnd;
  uniform vec3 uTan;
  uniform float uLen;
  uniform vec3 uCam;
  varying float vAlpha;
  void main() {
    vec3 p = position - uTan * uLen * aEnd;
    float d = distance(p, uCam);
    vAlpha = (1.0 - aEnd * 0.9) * smoothstep(110.0, 30.0, d) * smoothstep(1.5, 5.0, d);
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;
const STREAK_FRAG = `
  uniform float uOpacity;
  uniform float uAmt;
  varying float vAlpha;
  void main() {
    gl_FragColor = vec4(0.7, 0.85, 1.0, vAlpha * uAmt * uOpacity);
  }
`;

const GLOW_VERT = `
  varying vec3 vPos;
  void main() {
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const GLOW_FRAG = `
  uniform float uOpacity;
  uniform float uGain;
  varying vec3 vPos;
  void main() {
    float elev = vPos.y / 1450.0; // 相对地面的高度(圆柱中心在地面,半径 1450)
    float ang = atan(vPos.x, vPos.z);
    float sector = 0.55 + 0.45 * sin(ang * 3.0 + 1.0) * sin(ang * 5.0 + 2.0);
    float warm = exp(-pow((elev - 0.004) / 0.012, 2.0));
    float haze = exp(-pow((elev - 0.03) / 0.07, 2.0));
    vec3 c = vec3(1.0, 0.48, 0.17) * warm * sector * 0.2 + vec3(0.5, 0.26, 0.14) * haze * (0.04 + 0.04 * sector);
    gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)) * uOpacity * uGain);
  }
`;

const DRONE_VERT = `
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  uniform float uPx;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = color;
    float blink = (aPhase > 1.5 && aPhase < 2.5) ? 0.35 + 0.65 * step(0.0, sin(uTime * 7.0 + aPhase * 3.0)) : 1.0;
    vAlpha = (aPhase > 2.95 ? clamp(4.0 - aPhase, 0.0, 1.0) : 1.0) * blink;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * 260.0 / -mv.z, 3.0, 40.0) * uPx;
    gl_Position = projectionMatrix * mv;
  }
`;

// 火箭:位置由闭式解给出(起点->爆点 先快后慢),每支火箭 ROCK_K 个尾焰点,第 j 点滞后 j*0.045 秒
const ROCK_VERT = `
  attribute vec3 aEnd;
  attribute vec4 aR; // x=起飞时间 y=飞行时长 z=尾焰序号 w=随机种子
  uniform float uTime;
  uniform float uPx;
  uniform float uCnt;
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
    float wob = (0.15 + j * 0.05) * (1.0 - p * 0.6);
    pos += vec3(sin(tau * 17.0 + aR.w * 40.0), 0.0, cos(tau * 13.0 + aR.w * 30.0)) * wob;
    pos.y -= j * j * 0.006;
    float f = j / uCnt;
    vColor = mix(vec3(1.0, 0.93, 0.7), vec3(1.0, 0.42, 0.1), smoothstep(0.0, 0.55, f));
    vAlpha = (j < 0.5 ? 1.0 : pow(1.0 - f, 1.4) * 0.85) * (1.0 - smoothstep(T, T + 0.3, tau)) * smoothstep(0.0, 0.15, tau);
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    float z = -mv.z;
    if (z < 0.6) { vAlpha = 0.0; gl_Position = vec4(9999.0, 9999.0, 0.0, 1.0); gl_PointSize = 0.0; return; }
    float wsz = (j < 0.5 ? 0.7 : 0.55 * (1.0 - f * 0.7));
    float px = clamp(wsz * 700.0 / z * uPx, 2.0 * uPx, 34.0 * uPx);
    gl_PointSize = px;
    vAlpha *= clamp(14.0 / max(px / uPx, 14.0), 0.25, 1.0) * smoothstep(0.6, 2.5, z);
    gl_Position = projectionMatrix * mv;
  }
`;

// 屏幕空间径向速度线:从屏幕中心向外拉伸的光点(曲速感),克制
const RADIAL_VERT = `
  attribute float aEnd;
  attribute vec4 aP; // x=角度 y=相位 z=速率 w=长度
  uniform float uTime;
  uniform float uAmt;
  uniform float uOpacity;
  varying float vA;
  void main() {
    float ph = fract(aP.y + uTime * aP.z);
    float r = 0.16 + ph * 1.3;
    float len = aP.w * (0.03 + ph * 0.3) * (0.4 + uAmt);
    float rr = r - aEnd * len;
    vec2 d = vec2(cos(aP.x), sin(aP.x));
    gl_Position = vec4(d * rr, 0.0, 1.0);
    vA = (1.0 - aEnd * 0.85) * smoothstep(0.2, 0.55, r) * (1.0 - smoothstep(1.15, 1.45, r)) * uAmt * uOpacity;
  }
`;
const RADIAL_FRAG = `
  varying float vA;
  void main() { gl_FragColor = vec4(0.72, 0.87, 1.0, vA); }
`;

// 云层:程序化 fBm 大平面,多层(低层云底被城市灯光染暖、边缘微亮;高层薄云/卷云),缓慢漂移与形变,有缝隙透星
// 烟花爆点就近照亮云底(uBp 位置+强度、uBc 颜色)
const FOG_VERT = `
  varying vec3 vW;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vW = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;
const FOG_FRAG = `
  uniform float uOpacity;
  uniform float uTime;
  uniform vec3 uCam;
  uniform float uY;
  uniform float uAmt;
  uniform float uSeed;
  uniform float uScale;
  uniform float uThr;
  uniform vec2 uDrift;
  uniform vec2 uStretch;
  uniform vec3 uUnder; // 云底色(城市灯光染色)
  uniform vec3 uRim;
  uniform float uOct;
  uniform vec4 uBp[4];
  uniform vec3 uBc[4];
  varying vec3 vW;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7)) + uSeed) * 43758.5453); }
  float n(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = n(p) * 0.5 + n(p * 2.03 + 7.0) * 0.28 + n(p * 4.1 + 3.0) * 0.14;
    if (uOct > 3.5) v += n(p * 8.3 + 1.0) * 0.08;
    return v;
  }
  void main() {
    vec2 q = (vW.xz * uStretch + uDrift * uTime) * uScale;
    q += 0.35 * vec2(n(q * 0.7 + uTime * 0.01), n(q * 0.7 + 9.0 - uTime * 0.01)); // 缓慢形变
    float f = fbm(q) * 0.72 + fbm(q * 0.25 + 30.0) * 0.45 - 0.08;
    float d = smoothstep(uThr, uThr + 0.3, f);
    float edge = d * (1.0 - smoothstep(0.0, 0.7, d)) ;
    float thick = smoothstep(uThr, uThr + 0.5, f);
    float dist = length(vW - uCam);
    float dy = abs(uCam.y - uY);
    float a = d * (0.55 + 0.45 * thick) * uAmt * (1.0 - smoothstep(900.0, 2300.0, dist));
    a *= mix(0.3, 1.0, smoothstep(2.0, 16.0, dy)) * (1.0 - smoothstep(30.0, 90.0, uCam.y - uY) * step(0.0, uCam.y - uY) * 0.0);
    float mod1 = 0.55 + 0.45 * n(q * 0.4 + 20.0);
    vec3 col = uUnder * (0.3 + 1.1 * (1.0 - thick)) * mod1;
    col += uRim * edge * 1.4;
    // 烟花映亮云底
    for (int i = 0; i < 4; i++) {
      float inten = uBp[i].w;
      if (inten > 0.001) {
        vec3 dv = vW - uBp[i].xyz;
        float k = inten / (1.0 + dot(dv, dv) / 3600.0);
        col += uBc[i] * min(k, 1.2) * 1.5;
        a = min(1.0, a * (1.0 + k * 0.6));
      }
    }
    gl_FragColor = vec4(col, a * uOpacity);
  }
`;

// 全屏闪光(沉浸):三角形覆盖屏幕,中心略强
const FLASH_VERT = `
  varying vec2 vUv;
  void main() { vUv = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const FLASH_FRAG = `
  uniform vec3 uCol;
  uniform float uAmt;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() { gl_FragColor = vec4(uCol, uAmt * uOpacity * (0.55 + 0.45 * (1.0 - min(1.0, length(vUv))))); }
`;

// 极简 HUD:中心准星 + 随机体滚转/俯仰的地平线刻度
const HUD_VERT = `
  attribute float aKind; // 0=准星(固定) 1=地平线(随滚转)
  uniform float uRoll;
  uniform float uShift;
  uniform float uAspect;
  void main() {
    vec2 p = position.xy;
    if (aKind > 0.5) {
      float c = cos(uRoll), s = sin(uRoll);
      p = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + vec2(-sin(uRoll), cos(uRoll)) * uShift;
    }
    p.x /= uAspect;
    gl_Position = vec4(p, 0.0, 1.0);
  }
`;
const HUD_FRAG = `
  uniform float uOpacity;
  uniform float uAmt;
  void main() { gl_FragColor = vec4(0.7, 0.95, 1.0, 0.2 * uAmt * uOpacity); }
`;

function additive(extra) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    ...extra,
  });
}

// ---------------------------------------------------------------- 烟花配色(与 tree 模式共用 fireworkfx.js)
const THEMES = FW_THEMES.map((p) => p.map((c) => new THREE.Color(c)));
const EMBER = new THREE.Color(FW_EMBER);
const GOLD = new THREE.Color(FW_GOLD);
const WHITE = new THREE.Color("#ffffff");
const cTmp = new THREE.Color();

export function createFlythrough() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 3200);
  scene.add(camera);

  let vScale = 1, baseFov = 60, aspectCur = 1;
  const gain = () => 0.55 + 0.45 * vScale * vScale;
  const uOpacity = { value: 0 };
  const uPx = { value: 1 };
  const uGain = { value: 1 };
  const uImm = { value: 0 };
  const lastAccent = new THREE.Color();
  let lastR = 8, lastDur = 4;
  let hudOn = HUD_DEFAULT;

  // ---------------- 航线:Catmull-Rom 样条,滚动生成控制点 ----------------
  const pts = []; // 全局下标 base 起的控制点
  let base = 0;
  let yaw = 0, pitch = 0, yawRate = 0, ptCount = 0;
  const cur = new THREE.Vector3(0, 0, 0);
  function genPoint() {
    // 转向角速度做平滑随机游走,得到有起伏的大弧度转弯;俯仰起伏稍大,形成缓慢爬升/下降
    yawRate += (rand(-0.5, 0.5) - yawRate) * 0.45;
    yaw += yawRate;
    const target = 0.26 * Math.sin(ptCount * 0.55 + 1.3) + clamp(-cur.y / 55, -0.3, 0.3);
    pitch += (target - pitch) * 0.6;
    cur.x += Math.sin(yaw) * Math.cos(pitch) * SEG;
    cur.y += Math.sin(pitch) * SEG;
    cur.z -= Math.cos(yaw) * Math.cos(pitch) * SEG;
    pts.push(cur.clone());
    ptCount++;
  }
  const P = (i) => pts[clamp(i - base, 0, pts.length - 1)];
  function pathAt(s, out) {
    const i = Math.floor(s), f = s - i;
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const f2 = f * f, f3 = f2 * f;
    const c = (a, b, cc, d) => 0.5 * (2 * b + (-a + cc) * f + (2 * a - 5 * b + 4 * cc - d) * f2 + (-a + 3 * b - 3 * cc + d) * f3);
    return out.set(c(p0.x, p1.x, p2.x, p3.x), c(p0.y, p1.y, p2.y, p3.y), c(p0.z, p1.z, p2.z, p3.z));
  }
  const tA = new THREE.Vector3(), tB = new THREE.Vector3();
  function tangentAt(s, out) {
    pathAt(s - 0.01, tA);
    pathAt(s + 0.01, tB);
    return out.subVectors(tB, tA).normalize();
  }
  function ensurePath(sAhead) {
    while (base + pts.length < Math.floor(sAhead) + 9) genPoint();
  }
  function recyclePath() {
    while (Math.floor(s) - 4 > base) { pts.shift(); base++; } // 飞过的航段回收
  }
  // 路径起点从 s=1 开始(要求 p0 存在)
  let s = 1;
  let dist = 0; // 累计飞行距离
  const UP = new THREE.Vector3(0, 1, 0);

  // ---------------- 状态 ----------------
  let speedTarget = 1, speedCur = 1;
  let camMode = 0;
  let fwClock = 0; // 烟花动画时钟:随速度倍率缩放(慢动作时爆炸同样变慢)
  let realTime = 0;
  let nextSpawnDist = 0;
  let launchProg = 0; // 升空进度 0..1
  let lastWall = 0;
  let thrust = 0, prevSpeed = 1;
  let imm = 0, flashAmt = 0, streakClock = 0;
  const radialAmt = { value: 0 };

  // ---------------- 烟花:所有槽位共用一个 Points ----------------
  const geo = new THREE.BufferGeometry();
  const attrs = {
    position: new THREE.BufferAttribute(new Float32Array(N_FW * 3), 3),
    color: new THREE.BufferAttribute(new Float32Array(N_FW * 3), 3),
    aDir: new THREE.BufferAttribute(new Float32Array(N_FW * 3), 3),
    aColor2: new THREE.BufferAttribute(new Float32Array(N_FW * 3), 3),
    aA: new THREE.BufferAttribute(new Float32Array(N_FW * 4), 4),
    aB: new THREE.BufferAttribute(new Float32Array(N_FW * 2), 2),
  };
  for (const k in attrs) {
    attrs[k].setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(k, attrs[k]);
  }
  for (let i = 0; i < N_FW; i++) attrs.aA.array[i * 4 + 1] = 0; // 寿命 0 = 死
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const fwMat = new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx, uOpacity, uImm },
    vertexShader: FW_VERT,
    fragmentShader: FW_FRAG,
  });
  const fwPoints = new THREE.Points(geo, fwMat);
  fwPoints.frustumCulled = false;
  fwPoints.renderOrder = 5;
  scene.add(fwPoints);

  const slots = Array.from({ length: SLOTS }, () => ({ end: -1, t0: 0, R: 8, dur: 4, col: new THREE.Color(), center: new THREE.Vector3(), busy: false, sounded: true, size: 0.5 }));
  // 声画同步:每个烟花到起爆时间时通知外部(音频),参数 {distance, pan, size};未设置则不通知
  let onBurst = null;
  const burstRight = new THREE.Vector3(), burstDelta = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();
  const tmpV = new THREE.Vector3();
  const nrm = new THREE.Vector3(), spT = new THREE.Vector3();
  const bu = new THREE.Vector3(), bv = new THREE.Vector3();

  // 在槽位 si 里生成一个烟花:center 为爆点,t0 为起爆时间(fwClock)。
  // 形态/速度分布/阻力/重力/配色/粒子构成逐项对齐 tree.js 的 launchFirework(树场景单位 × S 放大到世界单位);
  // 为保证每个烟花总粒子数固定为 PER,柳枝/菊花的主爆数量和漫天星数量按比例缩小。
  function writeFirework(si, center, t0, tangent, sMul) {
    const o0 = si * PER;
    const P3 = attrs.position.array, C3 = attrs.color.array, C23 = attrs.aColor2.array, D3 = attrs.aDir.array, A4 = attrs.aA.array, B2 = attrs.aB.array;
    const shape = pick(FW_SHAPES);
    const { drag, gravity, duration } = FW_PARAMS[shape];
    const trailed = shape === "willow" || shape === "chrysanthemum";
    const TRAIL = 2; // 与 tree 一致:每个拖尾粒子带 2 个跟随点
    const MAIN = shape === "willow" ? 240 : shape === "chrysanthemum" ? 300 : 420;
    const GLIT = PER - MAIN - (trailed ? MAIN * TRAIL : 0) - 6; // 漫天星:长寿命细小闪烁点
    const S = rand(6.5, 9) * sMul * (LOW ? 0.9 : 1) / FW_SCALE_UNIT; // 树场景单位 -> 世界单位
    const palette = pick(THEMES);
    const accent = pick(palette);
    lastAccent.copy(accent); lastR = S * 1.05; lastDur = duration;

    // 环/心形所在平面:大致朝向飞行方向,让镜头迎面看到完整图案
    nrm.copy(tangent).applyAxisAngle(UP, rand(-0.7, 0.7));
    bu.crossVectors(UP, nrm).normalize();
    bv.crossVectors(nrm, bu).normalize();
    bv.applyAxisAngle(nrm, rand(-0.5, 0.5));
    bu.crossVectors(bv, nrm).normalize();

    let w = 0;
    const put = (vx, vy, vz, c1, c2, size, lifeFrac, ph, lag, tsz) => {
      const i = o0 + w++;
      P3[i * 3] = center.x; P3[i * 3 + 1] = center.y; P3[i * 3 + 2] = center.z;
      C3[i * 3] = c1.r; C3[i * 3 + 1] = c1.g; C3[i * 3 + 2] = c1.b;
      C23[i * 3] = c2.r; C23[i * 3 + 1] = c2.g; C23[i * 3 + 2] = c2.b;
      const k = FW_KV * S;
      D3[i * 3] = vx * k; D3[i * 3 + 1] = vy * k; D3[i * 3 + 2] = vz * k;
      A4[i * 4] = t0 + lag;
      A4[i * 4 + 1] = Math.max(0.1, duration * lifeFrac - lag);
      A4[i * 4 + 2] = drag;
      A4[i * 4 + 3] = size * 0.55 * tsz * (S * FW_SCALE_UNIT / 9) * 1.0;
      B2[i * 2] = ph;
      B2[i * 2 + 1] = gravity * S;
    };
    const M = MAIN + GLIT;
    const mainStore = [];
    for (let index = 0; index < M; index++) {
      const ph = Math.random();
      const glit = index >= MAIN;
      let vx, vy, vz, size, life = rand(0.7, 1);
      let c1 = Math.random() < 0.12 ? WHITE : pick(palette);
      let c2 = EMBER;
      if (glit) {
        const ang = rand(0, Math.PI * 2), cosT = rand(-1, 1), sinT = Math.sqrt(1 - cosT * cosT);
        const speed = 4.6 * Math.sqrt(Math.random()) + 0.3;
        vx = Math.cos(ang) * sinT * speed; vy = cosT * speed + 0.3; vz = Math.sin(ang) * sinT * speed;
        c1 = Math.random() < 0.5 ? GOLD : WHITE; size = rand(0.08, 0.17); life = 1;
      } else if (index < 8) {
        // 中心核心闪光:近乎静止的大亮点
        vx = rand(-0.1, 0.1); vy = rand(-0.1, 0.1); vz = rand(-0.1, 0.1);
        c1 = cTmp.copy(accent).lerp(WHITE, 0.35); c2 = GOLD; size = rand(0.3, 0.5); life = 0.5;
      } else if (shape === "ring" || shape === "heart") {
        const a = ((index - 8) / (MAIN - 8)) * Math.PI * 2 + rand(-0.02, 0.02);
        let px_, py_;
        if (shape === "ring") {
          const sp = (index % 3 === 0 ? 2.0 : 2.7) * rand(0.97, 1.03);
          px_ = Math.cos(a) * sp; py_ = Math.sin(a) * sp;
        } else {
          const [hx, hy] = fwHeart(a);
          const sp = (index % 3 === 0 ? 0.1 : 0.14) * rand(0.97, 1.03);
          px_ = hx * sp; py_ = hy * sp;
        }
        vx = bu.x * px_ + bv.x * py_; vy = bu.y * px_ + bv.y * py_; vz = bu.z * px_ + bv.z * py_;
        c1 = index % 3 === 0 ? cTmp.copy(accent).lerp(WHITE, 0.3) : accent;
        size = rand(0.4, 0.6); life = rand(0.85, 1);
      } else {
        const ang = rand(0, Math.PI * 2), cosT = rand(-1, 1), sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
        let speed;
        if (shape === "willow") speed = rand(1.2, 3.4);
        else if (shape === "chrysanthemum") speed = rand(2.0, 4.4);
        else speed = index % 2 ? rand(1.9, 2.5) : rand(3.0, 4.2); // 牡丹:内外两层
        vx = Math.cos(ang) * sinT * speed; vy = cosT * speed + 0.2; vz = Math.sin(ang) * sinT * speed;
        if (shape === "willow") { c1 = pick([GOLD, WHITE, palette[0]]); life = rand(0.85, 1); }
        else if (shape === "peony" && index % 2) c1 = accent;
        size = shape === "willow" ? rand(0.3, 0.5) : speed > 3.2 ? rand(0.3, 0.5) : rand(0.3, 0.45);
      }
      const at = w;
      put(vx, vy, vz, c1, c2, size, life, ph, 0, 1);
      if (trailed && !glit) mainStore.push(at);
    }
    // 拖尾粒子:与主粒子同速度,但起爆时间滞后 0.05*(j+1) 秒,闭式解下天然落在主粒子轨迹后方
    for (const mi of mainStore) {
      const m = o0 + mi;
      for (let j = 0; j < TRAIL; j++) {
        const lag = 0.05 * (j + 1);
        const i = o0 + w++;
        P3[i * 3] = center.x; P3[i * 3 + 1] = center.y; P3[i * 3 + 2] = center.z;
        for (let q = 0; q < 3; q++) { C3[i * 3 + q] = C3[m * 3 + q]; C23[i * 3 + q] = C23[m * 3 + q]; D3[i * 3 + q] = D3[m * 3 + q]; }
        A4[i * 4] = A4[m * 4] + lag;
        const aFrac = A4[m * 4 + 1] / duration;
        A4[i * 4 + 1] = Math.max(0.1, duration * Math.max(0.3, aFrac * (0.85 - j * 0.12)) - lag);
        A4[i * 4 + 2] = drag;
        A4[i * 4 + 3] = A4[m * 4 + 3] * (0.7 - j * 0.2);
        B2[i * 2] = Math.random();
        B2[i * 2 + 1] = gravity * S;
      }
    }
    for (; w < PER; w++) A4[(o0 + w) * 4 + 1] = 0; // 剩余粒子置死
    for (const k in attrs) attrs[k].addUpdateRange(o0 * attrs[k].itemSize, PER * attrs[k].itemSize);
    for (const k in attrs) attrs[k].needsUpdate = true;
    return t0 + duration;
  }

  // 在空闲槽位生成一个烟花:center 为爆点,t0 为起爆时间(fwClock)
  function spawnBurst(center, t0, tangent, sMul) {
    const si = slots.findIndex((sl) => !sl.busy);
    if (si < 0) return false;
    const slot = slots[si];
    slot.center.copy(center);
    slot.end = writeFirework(si, slot.center, t0, tangent, sMul);
    slot.t0 = t0; slot.R = lastR; slot.dur = lastDur; slot.col.copy(lastAccent);
    slot.busy = true;
    slot.sounded = false;
    slot.size = THREE.MathUtils.clamp((sMul - 0.8) / 0.5, 0, 1); // 近处大烟花 → 更低沉更响
    return true;
  }

  // ---------------- 火箭 ----------------
  const rGeo = new THREE.BufferGeometry();
  const rPos = new Float32Array(N_ROCK * ROCK_K * 3), rEnd = new Float32Array(N_ROCK * ROCK_K * 3), rR = new Float32Array(N_ROCK * ROCK_K * 4);
  const rockets = Array.from({ length: N_ROCK }, () => ({ end: -1 }));
  for (let r = 0; r < N_ROCK; r++) for (let j = 0; j < ROCK_K; j++) { rR[(r * ROCK_K + j) * 4 + 1] = 1; rR[(r * ROCK_K + j) * 4] = -1e6; rR[(r * ROCK_K + j) * 4 + 2] = j; }
  rGeo.setAttribute("position", new THREE.BufferAttribute(rPos, 3).setUsage(THREE.DynamicDrawUsage));
  rGeo.setAttribute("aEnd", new THREE.BufferAttribute(rEnd, 3).setUsage(THREE.DynamicDrawUsage));
  rGeo.setAttribute("aR", new THREE.BufferAttribute(rR, 4).setUsage(THREE.DynamicDrawUsage));
  const rMat = additive({
    uniforms: { uTime: { value: 0 }, uPx, uCnt: { value: ROCK_K } },
    vertexShader: ROCK_VERT,
    fragmentShader: `
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec2 q = (gl_PointCoord - 0.5) * 2.0;
        float d2 = dot(q, q);
        if (d2 > 1.0) discard;
        gl_FragColor = vec4(vColor, exp(-d2 * 4.0) * vAlpha * uOpacity);
      }`,
  });
  rMat.uniforms.uOpacity = uOpacity;
  const rocketPts = new THREE.Points(rGeo, rMat);
  rocketPts.frustumCulled = false;
  rocketPts.renderOrder = 6;
  scene.add(rocketPts);
  // 发射一支火箭:从 L 升到 A,于 tEnd(fwClock)到达;返回是否成功
  function spawnRocket(L, A, tEnd) {
    const ri = rockets.findIndex((r) => r.end < fwClock);
    if (ri < 0) return false;
    const T = clamp((A.y - L.y) / 26, 1.5, 3);
    const seed = Math.random();
    for (let j = 0; j < ROCK_K; j++) {
      const i = ri * ROCK_K + j;
      rPos[i * 3] = L.x; rPos[i * 3 + 1] = L.y; rPos[i * 3 + 2] = L.z;
      rEnd[i * 3] = A.x; rEnd[i * 3 + 1] = A.y; rEnd[i * 3 + 2] = A.z;
      rR[i * 4] = tEnd - T; rR[i * 4 + 1] = T; rR[i * 4 + 2] = j; rR[i * 4 + 3] = seed;
    }
    rockets[ri].end = tEnd + 0.5;
    rGeo.attributes.position.needsUpdate = true;
    rGeo.attributes.aEnd.needsUpdate = true;
    rGeo.attributes.aR.needsUpdate = true;
    return true;
  }

  // 常规烟花:大部分爆心落在航线上/附近(相机真的穿进爆炸球),少量侧旁远景
  const Lr = new THREE.Vector3();
  function spawnFirework(aheadDist) {
    const sT = s + aheadDist / SEG;
    ensurePath(sT + 2);
    pathAt(sT, tmpV);
    tangentAt(sT, spT);
    side.crossVectors(spT, UP).normalize();
    const near = Math.random() < 0.72;
    const lateral = near ? rand(0, 4) * (Math.random() < 0.5 ? -1 : 1) : rand(14, 30) * (Math.random() < 0.5 ? -1 : 1);
    const c = tmpV.addScaledVector(side, lateral);
    c.y += near ? rand(-2.5, 3.5) : rand(-6, 14);
    const lead = near ? rand(18, 32) : rand(34, 52); // 相机距爆点还有 lead 单位时起爆
    const t0 = fwClock + Math.max(0, aheadDist - lead) / CRUISE;
    if (!spawnBurst(c, t0, spT, near ? 1.15 : 0.95)) return false;
    // 约一半烟花有火箭从下方地面升起,在爆点炸开
    if (t0 - fwClock > 2.6 && Math.random() < 0.55) spawnRocket(Lr.set(c.x + rand(-4, 4), GROUND_Y, c.z + rand(-4, 4)), c, t0);
    return true;
  }

  // 擦身火箭:从航线侧下方地面斜向升起,在相机经过时掠过身旁,在航线前上方爆开
  const Ar = new THREE.Vector3(), pp = new THREE.Vector3(), pt = new THREE.Vector3();
  function spawnPassRocket(aheadDist) {
    const sT = s + aheadDist / SEG;
    ensurePath(sT + 2);
    pathAt(sT, pp);
    tangentAt(sT, pt);
    const sd = new THREE.Vector3().crossVectors(pt, UP).normalize();
    const lat = rand(3, 7) * (Math.random() < 0.5 ? -1 : 1);
    Ar.copy(pp).addScaledVector(sd, lat * 0.3).addScaledVector(pt, 8);
    Ar.y += rand(11, 17);
    Lr.copy(pp).addScaledVector(sd, lat).addScaledVector(pt, -14);
    Lr.y = GROUND_Y;
    const T = clamp((Ar.y - GROUND_Y) / 26, 1.5, 3);
    const h = clamp((pp.y - GROUND_Y) / (Ar.y - GROUND_Y), 0.05, 0.95);
    const pStar = 1 - Math.pow(1 - h, 0.5); // e=1-(1-p)^2 的反函数
    const tPass = fwClock + aheadDist / CRUISE;
    const tl = tPass - 0.3 - pStar * T;
    if (tl < fwClock + 0.1) return false;
    if (!spawnBurst(Ar, tl + T, pt, 1.05)) return false;
    spawnRocket(Lr, Ar, tl + T);
    return true;
  }

  // ---------------- 背景:星空 / 城市灯光 / 地面 / 山丘 / 地平线光晕 / 雾带 ----------------
  const bgRoot = new THREE.Group(); // 随相机整体平移(无限远)
  scene.add(bgRoot);
  const groundRoot = new THREE.Group(); // 只随相机 xz 平移,y 固定在地面
  groundRoot.position.y = GROUND_Y;
  scene.add(groundRoot);

  function makeDots(n, fill, vert, size0, base0, extraU) {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), sz = new Float32Array(n), ph = new Float32Array(n);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      fill(i, pos, c);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      sz[i] = rand(size0[0], size0[1]);
      ph[i] = Math.random();
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(sz, 1));
    g.setAttribute("aPhase", new THREE.BufferAttribute(ph, 1));
    const m = additive({
      vertexColors: true,
      uniforms: { uTime: { value: 0 }, uPx, uGain, uOpacity, uBase: { value: base0 }, ...extraU },
      vertexShader: vert,
      fragmentShader: SOFT_FRAG,
    });
    const p = new THREE.Points(g, m);
    p.frustumCulled = false;
    return p;
  }

  const stars = makeDots(N_STARS, (i, pos, c) => {
    const th = rand(0, Math.PI * 2), y = rand(-0.05, 1), r = Math.sqrt(1 - y * y);
    pos[i * 3] = Math.cos(th) * r * 420; pos[i * 3 + 1] = y * 420; pos[i * 3 + 2] = Math.sin(th) * r * 420;
    c.setHSL(rand(0.55, 0.65), rand(0, 0.4), rand(0.7, 1));
  }, STAR_VERT, [1.0, 2.4], 0.8);
  stars.renderOrder = 0;
  bgRoot.add(stars);

  // 地面:整块城市地面着色器(见 CITY_FRAG);山丘:远处山脉剪影,在城市光带之后;天际线楼群:低空时可见
  const uCam = { value: new THREE.Vector3() };
  const uTimeG = { value: 0 };
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(3000, 3000),
    new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { uTime: uTimeG, uCam, uOpacity, uGain, uDetail: { value: LOW ? 0.7 : 1 } },
      vertexShader: CITY_VERT,
      fragmentShader: CITY_FRAG,
    }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.frustumCulled = false;
  ground.renderOrder = 1;
  groundRoot.add(ground);
  const hillSeg = 128;
  const hillGeo = new THREE.BufferGeometry();
  const hv = new Float32Array((hillSeg + 1) * 2 * 3);
  const hi = [];
  for (let i = 0; i <= hillSeg; i++) {
    const a = (i / hillSeg) * Math.PI * 2;
    const hgt = 25 + 70 * Math.pow(Math.abs(Math.sin(a * 2 + 0.7) * Math.sin(a * 5 + 2.1)), 1.3) + 25 * Math.abs(Math.sin(a * 11 + 4.0)) + (i % 2 ? 4 : 0);
    hv.set([Math.cos(a) * 1420, -10, Math.sin(a) * 1420, Math.cos(a) * 1420, hgt, Math.sin(a) * 1420], i * 6);
    if (i < hillSeg) hi.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  hillGeo.setAttribute("position", new THREE.BufferAttribute(hv, 3));
  hillGeo.setIndex(hi);
  const hills = new THREE.Mesh(hillGeo, new THREE.MeshBasicMaterial({ color: 0x03030a, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
  hills.frustumCulled = false;
  hills.renderOrder = 0.5; // 在地面之前画:山脚被地面/城市灯光覆盖
  groundRoot.add(hills);

  // 天际线楼群剪影环(半径 520)
  const colN = 200, skyV = [], skyI = [];
  for (let i = 0; i < colN; i++) {
    const a0 = (i / colN) * Math.PI * 2, a1 = ((i + 1) / colN) * Math.PI * 2;
    const grp = Math.floor(i / 6);
    const hgt = 5 + 22 * (0.35 + 0.65 * Math.abs(Math.sin(grp * 12.9898) * 43758.5453 % 1)) * (0.4 + 0.6 * Math.abs(Math.sin(i * 7.7 + 3)));
    const b = skyV.length / 3;
    skyV.push(Math.cos(a0) * 520, -2, Math.sin(a0) * 520, Math.cos(a1) * 520, -2, Math.sin(a1) * 520, Math.cos(a0) * 520, hgt, Math.sin(a0) * 520, Math.cos(a1) * 520, hgt, Math.sin(a1) * 520);
    skyI.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  const skyGeo = new THREE.BufferGeometry();
  skyGeo.setAttribute("position", new THREE.Float32BufferAttribute(skyV, 3));
  skyGeo.setIndex(skyI);
  const uSkyAlpha = { value: 1 };
  const skyline = new THREE.Mesh(skyGeo, new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uOpacity, uAlpha: uSkyAlpha, uTime: uTimeG },
    vertexShader: SKYLINE_VERT,
    fragmentShader: SKYLINE_FRAG,
  }));
  skyline.frustumCulled = false;
  skyline.renderOrder = 1.5;
  groundRoot.add(skyline);

  const glowGeo = new THREE.CylinderGeometry(1450, 1450, 1200, 64, 1, true);
  const glowMat = additive({ side: THREE.BackSide, uniforms: { uOpacity, uGain }, vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG });
  const horizon = new THREE.Mesh(glowGeo, glowMat);
  horizon.frustumCulled = false;
  horizon.renderOrder = 2;
  groundRoot.add(horizon);

  // 云层:低层薄雾(城市上方)/低云(云底暖橙)/高云/卷云;降级设备减层减倍频
  const uBp = { value: Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 0, 0)) };
  const uBc = { value: Array.from({ length: 4 }, () => new THREE.Color(1, 0.8, 0.5)) };
  const CLOUD_LAYERS = [
    { y: -24, scale: 0.0045, thr: 0.58, amt: 0.2, under: [0.26, 0.14, 0.08], rim: [0.12, 0.08, 0.06], drift: [3, 1.2], stretch: [1, 1] },
    { y: 48, scale: 0.0028, thr: 0.46, amt: 0.92, under: [0.68, 0.3, 0.12], rim: [0.3, 0.38, 0.62], drift: [-2.2, 1.0], stretch: [1, 1] },
    { y: 76, scale: 0.002, thr: 0.5, amt: 0.8, under: [0.42, 0.2, 0.1], rim: [0.26, 0.34, 0.56], drift: [1.6, -0.8], stretch: [1, 1] },
    { y: 230, scale: 0.0034, thr: 0.5, amt: 0.5, under: [0.14, 0.17, 0.3], rim: [0.22, 0.28, 0.45], drift: [4, 0.5], stretch: [1, 3.2] },
  ];
  const fogs = [];
  const cloudSel = LOW ? [0, 1, 3] : [0, 1, 2, 3];
  for (const ci of cloudSel) {
    const L = CLOUD_LAYERS[ci];
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
      uniforms: {
        uOpacity, uCam, uTime: uTimeG, uBp, uBc,
        uY: { value: L.y }, uAmt: { value: L.amt }, uSeed: { value: ci * 17.3 }, uScale: { value: L.scale }, uThr: { value: L.thr },
        uDrift: { value: new THREE.Vector2(...L.drift) }, uStretch: { value: new THREE.Vector2(...L.stretch) },
        uUnder: { value: new THREE.Vector3(...L.under) }, uRim: { value: new THREE.Vector3(...L.rim) }, uOct: { value: LOW ? 3 : 4 },
      },
      vertexShader: FOG_VERT,
      fragmentShader: FOG_FRAG,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), m);
    mesh.rotation.x = -Math.PI / 2;
    mesh.frustumCulled = false;
    mesh.renderOrder = 4.5;
    mesh.userData.y = L.y;
    scene.add(mesh);
    fogs.push(mesh);
  }

  // 速度光点:沿航线两侧飞掠的细短光线,锚点滚动回收
  const stGeo = new THREE.BufferGeometry();
  const stPos = new Float32Array(N_STREAK * 6), stEnd = new Float32Array(N_STREAK * 2);
  for (let i = 0; i < N_STREAK; i++) { stEnd[i * 2] = 0; stEnd[i * 2 + 1] = 1; }
  stGeo.setAttribute("position", new THREE.BufferAttribute(stPos, 3));
  stGeo.setAttribute("aEnd", new THREE.BufferAttribute(stEnd, 1));
  const stMat = additive({
    uniforms: { uTan: { value: new THREE.Vector3(0, 0, -1) }, uLen: { value: 1 }, uCam: { value: new THREE.Vector3() }, uOpacity, uAmt: { value: 0.3 } },
    vertexShader: STREAK_VERT,
    fragmentShader: STREAK_FRAG,
  });
  const streaks = new THREE.LineSegments(stGeo, stMat);
  streaks.frustumCulled = false;
  streaks.renderOrder = 6;
  scene.add(streaks);
  const stA = new THREE.Vector3(), stS = new THREE.Vector3(), stT = new THREE.Vector3();
  function placeStreak(i, aheadMin, aheadMax) {
    const ss = s + rand(aheadMin, aheadMax) / SEG;
    ensurePath(ss + 1);
    pathAt(ss, stA);
    tangentAt(ss, stT);
    stS.crossVectors(stT, UP).normalize();
    const ang = rand(0, Math.PI * 2), r = rand(2.5, 16);
    stA.addScaledVector(stS, Math.cos(ang) * r);
    stA.y += Math.sin(ang) * r * 0.8;
    stPos[i * 6] = stPos[i * 6 + 3] = stA.x;
    stPos[i * 6 + 1] = stPos[i * 6 + 4] = stA.y;
    stPos[i * 6 + 2] = stPos[i * 6 + 5] = stA.z;
  }

  // 屏幕空间径向速度线
  const rdGeo = new THREE.BufferGeometry();
  const rdEnd = new Float32Array(N_RADIAL * 2), rdP = new Float32Array(N_RADIAL * 8), rdPos = new Float32Array(N_RADIAL * 6);
  for (let i = 0; i < N_RADIAL; i++) {
    rdEnd[i * 2] = 0; rdEnd[i * 2 + 1] = 1;
    const v = [rand(0, Math.PI * 2), Math.random(), rand(0.5, 1.2), rand(0.5, 1)];
    rdP.set(v, i * 8); rdP.set(v, i * 8 + 4);
  }
  rdGeo.setAttribute("position", new THREE.BufferAttribute(rdPos, 3));
  rdGeo.setAttribute("aEnd", new THREE.BufferAttribute(rdEnd, 1));
  rdGeo.setAttribute("aP", new THREE.BufferAttribute(rdP, 4));
  const rdMat = additive({
    uniforms: { uTime: { value: 0 }, uAmt: radialAmt, uOpacity },
    vertexShader: RADIAL_VERT,
    fragmentShader: RADIAL_FRAG,
  });
  const radial = new THREE.LineSegments(rdGeo, rdMat);
  radial.frustumCulled = false;
  radial.renderOrder = 7;
  scene.add(radial);

  // 穿云薄雾:相机靠近云层时的整体淡雾(普通混合,画在烟花之前,不遮挡烟花)
  const mistMat = new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, uniforms: { uCol: { value: new THREE.Color(0.55, 0.42, 0.36) }, uAmt: { value: 0 }, uOpacity }, vertexShader: FLASH_VERT, fragmentShader: FLASH_FRAG });
  const mistQuad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)), mistMat);
  mistQuad.frustumCulled = false;
  mistQuad.renderOrder = 4.9;
  scene.add(mistQuad);

  // 沉浸闪光(全屏三角形)
  const flGeo = new THREE.BufferGeometry();
  flGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const flMat = additive({ uniforms: { uCol: { value: new THREE.Color(1, 0.9, 0.7) }, uAmt: { value: 0 }, uOpacity }, vertexShader: FLASH_VERT, fragmentShader: FLASH_FRAG });
  const flash = new THREE.Mesh(flGeo, flMat);
  flash.frustumCulled = false;
  flash.renderOrder = 9;
  scene.add(flash);

  // 第一人称极简 HUD
  const hudV = [], hudK = [];
  const seg = (x0, y0, x1, y1, k) => { hudV.push(x0, y0, 0, x1, y1, 0); hudK.push(k, k); };
  seg(-0.035, 0, -0.012, 0, 0); seg(0.012, 0, 0.035, 0, 0); seg(0, 0.012, 0, 0.03, 0); seg(0, -0.012, 0, -0.03, 0);
  seg(-0.34, 0, -0.14, 0, 1); seg(0.14, 0, 0.34, 0, 1);
  seg(-0.34, 0, -0.34, -0.02, 1); seg(0.34, 0, 0.34, -0.02, 1);
  const hudGeo = new THREE.BufferGeometry();
  hudGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(hudV), 3));
  hudGeo.setAttribute("aKind", new THREE.BufferAttribute(new Float32Array(hudK), 1));
  const hudMat = additive({ uniforms: { uRoll: { value: 0 }, uShift: { value: 0 }, uAspect: { value: 1 }, uOpacity, uAmt: { value: 1 } }, vertexShader: HUD_VERT, fragmentShader: HUD_FRAG });
  const hud = new THREE.LineSegments(hudGeo, hudMat);
  hud.frustumCulled = false;
  hud.renderOrder = 10;
  scene.add(hud);

  // ---------------- 无人机机身光点 + 尾迹 ----------------
  const N_TRAIL = 10;
  const dGeo = new THREE.BufferGeometry();
  const dPos = new Float32Array((3 + N_TRAIL) * 3), dCol = new Float32Array((3 + N_TRAIL) * 3);
  const dSize = new Float32Array(3 + N_TRAIL), dPhase = new Float32Array(3 + N_TRAIL);
  const setD = (i, r, g, b, sz, ph) => { dCol.set([r, g, b], i * 3); dSize[i] = sz; dPhase[i] = ph; };
  setD(0, 1, 0.92, 0.75, 0.6, 0.5); // 机身
  setD(1, 1, 0.15, 0.1, 0.34, 2.2); // 红色航行灯(闪)
  setD(2, 0.2, 1, 0.4, 0.34, 2.3); // 绿色航行灯
  for (let i = 0; i < N_TRAIL; i++) setD(3 + i, 0.6, 0.8, 1, 0.3 * (1 - i / N_TRAIL), 3 + i / N_TRAIL * 0.9);
  dGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
  dGeo.setAttribute("color", new THREE.BufferAttribute(dCol, 3));
  dGeo.setAttribute("aSize", new THREE.BufferAttribute(dSize, 1));
  dGeo.setAttribute("aPhase", new THREE.BufferAttribute(dPhase, 1));
  const droneMat = additive({
    vertexColors: true,
    uniforms: { uTime: { value: 0 }, uPx, uGain, uOpacity, uBase: { value: 1 } },
    vertexShader: DRONE_VERT,
    fragmentShader: SOFT_FRAG,
  });
  const drone = new THREE.Points(dGeo, droneMat);
  drone.frustumCulled = false;
  drone.renderOrder = 8;
  scene.add(drone);

  // ---------------- 相机状态 ----------------
  const offPos = new THREE.Vector3(0, 0, 0); // 相机相对机身的位置(局部坐标:x=侧 y=上 z=前)
  const offLook = new THREE.Vector3(0, 0, 20); // 注视点相对机身的位置
  const wPos = new THREE.Vector3(), wLook = new THREE.Vector3();
  const mtx = new THREE.Matrix4(), posD = new THREE.Vector3(), posAhead = new THREE.Vector3();
  const T0 = new THREE.Vector3(), T1 = new THREE.Vector3(), upv = new THREE.Vector3(), lp = new THREE.Vector3(), ll = new THREE.Vector3();
  const rollQ = new THREE.Quaternion(), fwd = new THREE.Vector3(0, 0, -1), shakeE = new THREE.Euler();
  let bank = 0, shakeAmt = 1, fovCur = 60, firstFrame = true;

  // ---------------- 重置 / 升空序列 ----------------
  function clearAll() {
    for (const sl of slots) sl.busy = false;
    const A4 = attrs.aA.array;
    for (let i = 0; i < N_FW; i++) A4[i * 4 + 1] = 0;
    attrs.aA.needsUpdate = true;
    for (const r of rockets) r.end = -1;
    for (let i = 0; i < N_ROCK * ROCK_K; i++) rR[i * 4] = -1e6;
    rGeo.attributes.aR.needsUpdate = true;
  }
  function restart() {
    pts.length = 0; base = 0; yaw = 0; pitch = 0; yawRate = 0; ptCount = 0; cur.set(0, 0, 0);
    for (let i = 0; i < 10; i++) genPoint();
    s = 1; dist = 0;
    clearAll();
    launchProg = 0;
    imm = 0; flashAmt = 0;
    firstFrame = true;
    bank = 0;
    ensurePath(s);
    tangentAt(s, tan);
    // 升空序列:火箭从地面升起,在头顶/前方依次炸开;烟花按时间(而非距离)排期
    const n = LOW ? 7 : 12;
    for (let k = 0; k < n; k++) {
      const tb = 2.0 + (k / n) * 3.8 + rand(0, 0.4);
      const sT = s + rand(12, 62) / SEG;
      ensurePath(sT + 2);
      pathAt(sT, tmpV);
      tangentAt(sT, spT);
      side.crossVectors(spT, UP).normalize();
      const c = tmpV.addScaledVector(side, rand(-16, 16));
      c.y += rand(1, 15);
      if (!spawnBurst(c, fwClock + tb, spT, 1.0)) continue;
      spawnRocket(Lr.set(c.x + rand(-3, 3), GROUND_Y, c.z + rand(-3, 3)), c, fwClock + tb);
    }
    // 起飞前后几支近处火箭(无爆点之外的纯视觉:落在相机附近升起)
    for (let k = 0; k < (LOW ? 2 : 4); k++) {
      const sT = s + rand(0.3, 1.2);
      pathAt(sT, tmpV);
      tangentAt(sT, spT);
      side.crossVectors(spT, UP).normalize();
      const c = tmpV.clone().addScaledVector(side, rand(5, 12) * (k % 2 ? 1 : -1)).addScaledVector(spT, rand(8, 24));
      c.y += rand(2, 14);
      const tb = 1.8 + k * 0.9;
      if (!spawnBurst(c, fwClock + tb, spT, 0.85)) continue;
      spawnRocket(Lr.set(c.x + rand(-1, 1), GROUND_Y, c.z + rand(-1, 1)), c, fwClock + tb);
    }
    for (let i = 0; i < N_STREAK; i++) placeStreak(i, -10, 100);
    stGeo.attributes.position.needsUpdate = true;
    nextSpawnDist = 30; // 升空完成前后才开始常规烟花
  }
  ensurePath(s);
  for (let i = 0; i < 10; i++) if (pts.length < 10) genPoint();
  restart();

  // 各镜头的目标位置/注视点(局部坐标:x=侧 y=上 z=前),单位=世界单位
  function cameraGoal(mode, outP, outL) {
    switch (mode) {
      case 0: outP.set(0, 0, 0); outL.set(0, 0, 20); break; // 第一人称:机头前视
      case 1: outP.set(0, 2.6, -11); outL.set(0, 0, 7); break; // 尾随:后上方
      case 2: outP.set(15, 1.5, -2); outL.set(0, 0, 4); break; // 侧视:航线侧方平行跟随
      case 3: outP.set(4, 24, -9); outL.set(0, 0, 8); break; // 俯视:从上方斜下俯瞰
      case 4: outP.set(2, -24, -3); outL.set(0, 9, 15); break; // 仰视:贴低处向上看烟花绽放
      case 5: outP.set(3, 2.5, 14); outL.set(0, 0, -9); break; // 回望:相机在前方回头看机身与身后烟花
      case 6: { // 环绕:绕机身缓慢旋转
        const a = realTime * 0.4;
        outP.set(Math.sin(a) * 14, 4 + Math.sin(a * 0.7) * 2.5, Math.cos(a) * 14);
        outL.set(0, 0, 0);
        break;
      }
      default: outP.set(3, -12, -2); outL.set(0, 2, 22); break; // 低空:广角低空掠过
    }
  }

  const smooth = (x) => x * x * (3 - 2 * x);
  const CAM_FX = [1, 0.7, 0.45, 0.45, 0.6, 0.5, 0.45, 0.8]; // 各镜头倾侧/动态强度

  function update(dt) {
    const wall = performance.now();
    // 自包含的"每次切入重播升空":视图被隐藏(不再 update)一段时间后重新出现即重置
    if (lastWall && wall - lastWall > 400 && uOpacity.value < 0.3) restart();
    lastWall = wall;

    realTime += dt;
    const k = 1 - Math.exp(-dt * 3);
    speedCur += (speedTarget - speedCur) * k;
    thrust += ((speedCur - prevSpeed) / Math.max(dt, 1e-3) * 0.35 - thrust) * (1 - Math.exp(-dt * 4));
    thrust = clamp(thrust, -1.2, 1.2);
    prevSpeed = speedCur;
    const launching = launchProg < 1;
    const eff = launching ? clamp(speedCur, 0.5, 2) : speedCur;
    if (launching) launchProg = Math.min(1, launchProg + (dt * eff) / LAUNCH_DUR);
    const lE = smooth(launchProg); // 升空缓动 0..1
    fwClock += dt * eff;
    fwMat.uniforms.uTime.value = fwClock;
    rMat.uniforms.uTime.value = fwClock;

    // 沿航线前进:升空阶段从近乎悬停缓慢加速
    pathAt(s, posD);
    pathAt(s + 0.02, posAhead);
    const segLen = posD.distanceTo(posAhead) / 0.02 || SEG;
    const step = CRUISE * eff * dt * (launching ? 0.22 + 0.78 * Math.pow(launchProg, 1.4) : 1);
    s += step / segLen;
    dist += step;
    ensurePath(s);
    recyclePath();

    // 烟花生成:沿航线前方持续补充;slot 到期或被飞过后回收
    tangentAt(s, tan);
    pathAt(s, camPos);
    camPos.y = THREE.MathUtils.lerp(GROUND_Y + 3.5, camPos.y, lE); // 升空:从近地拉升到航线高度
    for (const sl of slots) {
      if (!sl.busy) continue;
      if (!sl.sounded && fwClock >= sl.t0) {
        sl.sounded = true;
        if (onBurst) {
          try {
            burstDelta.subVectors(sl.center, camPos);
            const d = burstDelta.length();
            burstRight.crossVectors(tan, UP).normalize();
            const pan = d > 1e-3 ? THREE.MathUtils.clamp(burstDelta.dot(burstRight) / d, -1, 1) : 0;
            onBurst({ distance: d, pan, size: sl.size });
          } catch { /* 音频回调失败不影响画面 */ }
        }
      }
      if (fwClock > sl.end || (fwClock > sl.t0 && tmpV.subVectors(sl.center, camPos).dot(tan) < -38)) sl.busy = false;
    }
    if (launchProg > 0.55 && dist >= nextSpawnDist) {
      const r = Math.random();
      if (r < 0.2 && spawnPassRocket(rand(60, 90))) nextSpawnDist = dist + rand(4.5, 7);
      else if (spawnFirework(rand(62, 98))) nextSpawnDist = dist + rand(3.5, 6.5);
      else nextSpawnDist = dist + 3;
    }

    // 沉浸度:相机在某个爆炸球内部时,按"离爆心越近越强 × 爆炸正处于盛放期"取最大
    let immT = 0, immCol = null;
    for (const sl of slots) {
      if (!sl.busy) continue;
      const age = fwClock - sl.t0;
      if (age < 0.15 || age > sl.dur) continue;
      const d = camera.position.distanceTo(sl.center);
      const rr = Math.min(sl.R, 0.35 * sl.R + 3.5 * age);
      if (d > rr) continue;
      const v = Math.pow(1 - d / rr, 1.5) * smooth(clamp(age / 0.6, 0, 1)) * (1 - smooth(clamp((age - sl.dur * 0.55) / (sl.dur * 0.45), 0, 1)));
      if (v > immT) { immT = v; immCol = sl.col; }
    }
    imm += (immT - imm) * (1 - Math.exp(-dt * (immT > imm ? 6 : 2.5)));
    uImm.value = imm;
    if (immCol) flMat.uniforms.uCol.value.copy(immCol).lerp(WHITE, 0.5);
    flMat.uniforms.uAmt.value = imm * 0.16 * vScale * vScale * (speedCur < 0.4 ? 0.6 : 1);

    // 速度光点(世界空间)
    for (let i = 0; i < N_STREAK; i++) {
      const ax = stPos[i * 6], ay = stPos[i * 6 + 1], az = stPos[i * 6 + 2];
      if ((ax - camPos.x) * tan.x + (ay - camPos.y) * tan.y + (az - camPos.z) * tan.z < -6) placeStreak(i, 70, 115);
    }
    stGeo.attributes.position.needsUpdate = true;
    stMat.uniforms.uTan.value.copy(tan);
    stMat.uniforms.uCam.value.copy(camPos);
    stMat.uniforms.uLen.value = 0.25 + 0.55 * Math.max(0, speedCur - 0.5);
    stMat.uniforms.uAmt.value = 0.08 + 0.12 * clamp((speedCur - 1) / 2, 0, 1);

    // 机身与尾迹
    side.crossVectors(tan, UP).normalize();
    dPos[0] = camPos.x; dPos[1] = camPos.y; dPos[2] = camPos.z;
    dPos[3] = camPos.x - side.x * 0.5; dPos[4] = camPos.y - side.y * 0.5; dPos[5] = camPos.z - side.z * 0.5;
    dPos[6] = camPos.x + side.x * 0.5; dPos[7] = camPos.y + side.y * 0.5; dPos[8] = camPos.z + side.z * 0.5;
    for (let i = 0; i < N_TRAIL; i++) {
      pathAt(s - (i + 1) * 0.022, tmpV);
      tmpV.y = THREE.MathUtils.lerp(GROUND_Y + 3.5, tmpV.y, lE);
      dPos.set([tmpV.x, tmpV.y, tmpV.z], (3 + i) * 3);
    }
    dGeo.attributes.position.needsUpdate = true;
    drone.visible = camMode !== 0;

    // 转弯倾侧(转弯内倾:右转 → 右翼下沉,bank>0 为顺时针):由航向变化率得到
    tangentAt(s + 0.08, T1);
    tangentAt(s, T0);
    upv.crossVectors(side, T0).normalize();
    const turn = (T1.x - T0.x) * side.x + (T1.y - T0.y) * side.y + (T1.z - T0.z) * side.z;
    const fx = CAM_FX[camMode];
    const calm = clamp(0.25 + speedCur * 0.75, 0.2, 1.2); // 慢动作时更沉静
    const bankTarget = clamp(turn * 6.5, -0.45, 0.45) * fx * Math.min(1, calm) + (launching ? 0 : 0);
    bank += (bankTarget - bank) * (1 - Math.exp(-dt * 2.6));
    shakeAmt += (fx - shakeAmt) * (1 - Math.exp(-dt * 3));
    const shake = (0.004 + 0.002 * clamp(speedCur - 1, 0, 2)) * shakeAmt * calm;
    const gust = shakeAmt * calm;
    const sx = Math.sin(realTime * 1.9) * shake + Math.sin(realTime * 5.3) * shake * 0.5 + Math.sin(realTime * 0.55) * shake * 2.0 * gust;
    const sy = Math.sin(realTime * 1.3 + 1) * shake + Math.sin(realTime * 4.1) * shake * 0.4;
    const sr = Math.sin(realTime * 0.9 + 2) * 0.012 * gust + Math.sin(realTime * 3.3) * 0.004 * gust;

    // 目标位姿(局部坐标)→ 指数趋近;切换镜头时位置/注视点连续过渡,不跳变
    cameraGoal(camMode, lp, ll);
    const climb = T0.y;
    ll.y += climb * 20 * 0.6 * (camMode === 0 ? 1 : 0.4); // 爬升/下降时抬头/低头(俯仰放大)
    ll.y += thrust * 2.4 * (camMode === 0 ? 1 : 0.5); // 加速后仰
    lp.z -= thrust * 0.5; // 推力感:加速时机位略后移
    if (launching) ll.y += 20 * Math.pow(1 - lE, 1.2) * 0.32; // 升空:抬头看火箭
    const kc = firstFrame ? 1 : 1 - Math.exp(-dt * 3.2);
    firstFrame = false;
    offPos.lerp(lp, kc);
    offLook.lerp(ll, kc);
    wPos.copy(camPos).addScaledVector(side, offPos.x).addScaledVector(upv, offPos.y).addScaledVector(T0, offPos.z);
    wLook.copy(camPos).addScaledVector(side, offLook.x).addScaledVector(upv, offLook.y).addScaledVector(T0, offLook.z);
    if (camMode === 0) wPos.addScaledVector(side, Math.sin(realTime * 0.7) * 0.18 * gust).addScaledVector(upv, Math.sin(realTime * 0.53 + 1) * 0.14 * gust);
    wPos.y = Math.max(wPos.y, GROUND_Y + 2);
    camera.position.copy(wPos);
    mtx.lookAt(wPos, wLook, UP);
    camera.quaternion.setFromRotationMatrix(mtx);
    rollQ.setFromAxisAngle(fwd, bank + sr);
    camera.quaternion.multiply(rollQ);
    if (shakeAmt > 0.01) camera.quaternion.multiply(rollQ.setFromEuler(shakeE.set(sx, sy, 0)));

    // FOV:镜头基础值平滑过渡;越快越宽、加速推进、慢动作略收窄、穿过爆炸时轻微脉冲
    const spdFov = speedCur >= 1 ? 16 * clamp((speedCur - 1) / 2, 0, 1) : -3 * (1 - speedCur) / 0.88;
    const fovTarget = (baseFov + (CAMERA_FOV[camMode] - 60)) + spdFov + 4 * clamp(thrust, -1, 1) + 6 * imm;
    fovCur += (fovTarget - fovCur) * (1 - Math.exp(-dt * 3));
    if (Math.abs(camera.fov - fovCur) > 0.01) {
      camera.fov = fovCur;
      camera.updateProjectionMatrix();
    }

    // 径向速度线:速度越快越明显,慢动作消失;第一人称最强
    streakClock += dt * (0.35 + 0.65 * speedCur);
    rdMat.uniforms.uTime.value = streakClock;
    const spdAmt = 0.14 * smooth(clamp((speedCur - 0.25) / 0.75, 0, 1)) + 0.7 * clamp((speedCur - 1) / 2, 0, 1);
    radialAmt.value = (spdAmt + (launching ? 0.25 * Math.sin(launchProg * Math.PI) : 0) + 0.18 * imm) * (camMode === 0 ? 1 : 0.4);
    // HUD
    hud.visible = hudOn && camMode === 0;
    hudMat.uniforms.uRoll.value = bank + sr;
    hudMat.uniforms.uShift.value = clamp(-Math.tan(Math.asin(clamp(climb, -1, 1))) / Math.tan((fovCur * Math.PI) / 360), -0.8, 0.8);
    hudMat.uniforms.uAspect.value = aspectCur;

    // 背景:星空跟随相机(无限远);地面/山丘/光晕只跟随 xz;雾带跟随 xz;城市世界锚定
    bgRoot.position.copy(camera.position);
    groundRoot.position.set(camera.position.x, GROUND_Y, camera.position.z);
    uCam.value.copy(camera.position);
    for (const f of fogs) f.position.set(camera.position.x, f.userData.y, camera.position.z);
    uTimeG.value = realTime;
    let mist = 0;
    for (const f of fogs) mist = Math.max(mist, 1 - smooth(clamp(Math.abs(camera.position.y - f.userData.y) / 13, 0, 1)));
    mistMat.uniforms.uAmt.value = mist * 0.2;
    uSkyAlpha.value = 1 - smooth(clamp((camera.position.y - GROUND_Y - 10) / 50, 0, 1));
    // 烟花映亮云底:取最亮的 4 个爆点(强度=盛放包络)
    let nb = 0;
    for (let i = 0; i < 4; i++) uBp.value[i].w = 0;
    for (const sl of slots) {
      if (!sl.busy) continue;
      const age = fwClock - sl.t0;
      if (age < 0 || age > sl.dur) continue;
      const env = smooth(clamp(age / 0.25, 0, 1)) * Math.pow(1 - age / sl.dur, 1.6) * (0.7 + 0.5 * sl.size);
      let slotI = -1, minV = env;
      for (let i = 0; i < 4; i++) if (uBp.value[i].w < minV) { minV = uBp.value[i].w; slotI = i; }
      if (slotI < 0) continue;
      uBp.value[slotI].set(sl.center.x, sl.center.y, sl.center.z, env);
      uBc.value[slotI].copy(sl.col).lerp(WHITE, 0.25);
      nb++;
    }
    stars.material.uniforms.uTime.value = realTime;
    droneMat.uniforms.uTime.value = realTime;
  }

  function resize(aspect, pxScale, vs) {
    vScale = vs;
    aspectCur = aspect;
    uPx.value = pxScale;
    uGain.value = gain();
    camera.aspect = aspect;
    baseFov = 60 + Math.max(0, 1.5 - aspect) * 22;
    fovCur = baseFov;
    camera.fov = baseFov;
    camera.updateProjectionMatrix();
  }

  let wasHidden = true;
  return {
    scene,
    camera,
    update,
    resize,
    setOpacity(v) {
      // 由隐藏变显示:重播升空(与 update 里的间隔检测互为补充)
      if (wasHidden && v > 0.002 && lastWall) restart();
      wasHidden = v <= 0.002;
      uOpacity.value = v;
    },
    reset: restart,
    start: restart,
    setHud(on) { hudOn = !!on; },
    setBurstHandler(fn) { onBurst = typeof fn === "function" ? fn : null; },
    setSpeed(x) { speedTarget = clamp(Number.isFinite(+x) ? +x : 1, SPEED_MIN, SPEED_MAX); },
    nextCamera() { camMode = (camMode + 1) % CAMERA_NAMES.length; return camMode; },
    getState() { return { speed: speedTarget, camera: camMode, cameraName: CAMERA_NAMES[camMode], launch: launchProg, hud: hudOn }; },
    stats: { slots: SLOTS, particles: N_FW, low: LOW, rockets: N_ROCK },
  };
}
