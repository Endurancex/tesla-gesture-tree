// 银河形态:占满画面的大型旋涡星系(四条旋臂、亮核、暗尘埃带、粉色星云),
// 主星系占据画面中央，整体缓慢自转，镜头在其中缓慢推拉漂移。
import * as THREE from "three";
import { createBlackHole } from "./blackhole.js";

const TAU = Math.PI * 2;
// 车机/低端设备降级:按核数与内存估算粒子倍率
const nav = typeof navigator !== "undefined" ? navigator : {};
const LOW = (nav.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory || 8) <= 4;
const QUALITY = LOW ? 0.5 : 1;
const rand = (a, b) => a + Math.random() * (b - a);
const normal = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(TAU * Math.random());
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// R 半径, arms 旋臂数, wind 缠绕度, h 盘面指数标长, thick 盘厚占比, size 星点大小系数
const MAIN = { R: 19, arms: 4, wind: 3.2, h: 6.5, thick: 0.03, size: 1, hole: 0, inner: "#fff0d6", outer: "#8cb8ff" };

const armAngle = (p, arm, r) => (arm * TAU) / p.arms + p.wind * Math.log(1 + r / (0.12 * p.R));

function makeStarMaterial(blending, swirl = 0) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uOpacity: { value: 0 },
      uSwirl: { value: swirl },
      uSizeGain: { value: 1 },
      uAlphaGain: { value: 1 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uOpacity;
      uniform float uSwirl;
      uniform float uSizeGain;
      uniform float uAlphaGain;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        // 差速自转:内圈转得快,外圈慢(借鉴 Three.js Journey 在 shader 中按半径旋转)
        float rad = length(position.xz);
        float ang = uSwirl * uTime / (1.0 + rad * 0.35);
        float cs = cos(ang), sn = sin(ang);
        vec3 pp = vec3(position.x * cs - position.z * sn, position.y, position.x * sn + position.z * cs);
        vec4 mv = modelViewMatrix * vec4(pp, 1.0);
        gl_PointSize = min(aSize * uSizeGain * uPixelRatio * (220.0 / -mv.z), 14.0 * uPixelRatio);
        gl_Position = projectionMatrix * mv;
        vColor = aColor;
        float twinkle = 1.0 - smoothstep(0.3, 0.6, aSize) * 0.35 * (0.5 + 0.5 * sin(uTime * 2.3 + aPhase * 40.0));
        vAlpha = aAlpha * uOpacity * twinkle * uAlphaGain;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        // 亮核 + 柔和光晕
        float a = (exp(-d * d * 28.0) + 0.5 * exp(-d * d * 120.0)) * step(d, 0.5);
        gl_FragColor = vec4(vColor * (1.0 + 0.6 * exp(-d * d * 150.0)), a * vAlpha);
      }
    `,
  });
}

// extra:额外"显现星"比例。额外的点排在缓冲区尾部,默认不绘制(drawRange),
// 放大时随 strength 连续增加绘制数量(N -> N*(1+extra))。
function buildStars(n, fill, blending = THREE.AdditiveBlending, swirl = 0, extra = 0) {
  const base = Math.max(1, Math.round(n * QUALITY));
  n = base + Math.round(base * extra);
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const size = new Float32Array(n);
  const alpha = new Float32Array(n);
  const phase = new Float32Array(n);
  const s = { x: 0, y: 0, z: 0, size: 0, alpha: 0, color: new THREE.Color() };
  for (let i = 0; i < n; i++) {
    fill(s);
    pos[i * 3] = s.x;
    pos[i * 3 + 1] = s.y;
    pos[i * 3 + 2] = s.z;
    col[i * 3] = s.color.r;
    col[i * 3 + 1] = s.color.g;
    col[i * 3 + 2] = s.color.b;
    size[i] = s.size;
    alpha[i] = s.alpha;
    phase[i] = Math.random();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
  geo.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
  const points = new THREE.Points(geo, makeStarMaterial(blending, swirl));
  points.frustumCulled = false;
  points.userData.base = base;
  geo.setDrawRange(0, base);
  return points;
}

// 星盘:亮核球 + 指数盘 + 对数旋臂,旋臂上点缀蓝色年轻星团和粉色电离氢区
function spiralFill(p) {
  const cIn = new THREE.Color(p.inner);
  const cOut = new THREE.Color(p.outer);
  const cBulge = new THREE.Color("#ffd9a0");
  const cYoung = new THREE.Color("#b8d2ff");
  const cHII = new THREE.Color("#c5bfff");
  const norm = 1 - Math.exp(-p.R / p.h);
  return (s) => {
    if (Math.random() < 0.16) {
      const th = Math.random() * TAU, ph = Math.acos(rand(-1, 1));
      const br = p.hole + Math.abs(normal()) * p.R * 0.09;
      s.x = Math.sin(ph) * Math.cos(th) * br;
      s.z = Math.sin(ph) * Math.sin(th) * br;
      s.y = Math.cos(ph) * br * 0.55;
      s.color.copy(cBulge).lerp(cIn, Math.random() * 0.5);
      s.size = rand(0.15, 0.4) * p.size;
      s.alpha = 0.16;
      return;
    }
    const r = Math.max(-p.h * Math.log(1 - Math.random() * norm), p.hole * (1 + Math.random() * 0.6));
    const diffuse = Math.random() < 0.3;
    const a = diffuse
      ? Math.random() * TAU
      : armAngle(p, Math.floor(Math.random() * p.arms), r) + normal() * (0.15 + 0.14 * (r / p.R));
    const rr = r + normal() * 0.02 * p.R;
    s.x = Math.cos(a) * rr;
    s.z = Math.sin(a) * rr;
    s.y = normal() * p.thick * p.R * (1.3 - r / p.R);
    s.color.copy(cIn).lerp(cOut, Math.pow(Math.min(1, (r / p.R) * 1.25), 0.9));
    s.size = (diffuse ? rand(0.1, 0.25) : rand(0.12, 0.34)) * p.size;
    s.alpha = (diffuse ? 0.26 : rand(0.4, 0.75)) * (p.alpha || 1);
    if (!diffuse) {
      const k = Math.random();
      if (k < 0.012) {
        s.color.copy(cHII);
        s.size = rand(0.4, 0.7) * p.size;
        s.alpha = 0.7;
      } else if (k < 0.05) {
        s.color.copy(cYoung);
        s.size = rand(0.35, 0.6) * p.size;
        s.alpha = 0.95;
      }
    }
  };
}

// 暗尘埃带:贴着旋臂内侧,用普通混合压暗背后的星光
function dustFill(p) {
  const cDust = new THREE.Color("#111525");
  return (s) => {
    const r = p.R * rand(0.16, 0.95);
    const a = armAngle(p, Math.floor(Math.random() * p.arms), r) - 0.2 + normal() * 0.06;
    s.x = Math.cos(a) * r;
    s.z = Math.sin(a) * r;
    s.y = normal() * 0.02 * p.R;
    s.color.copy(cDust);
    s.size = rand(0.6, 1.5) * p.size;
    s.alpha = 0.15;
  };
}

// 暗弱的球形晕,让星系边缘有层次
function haloFill(p) {
  const c = new THREE.Color("#ffe2b8");
  return (s) => {
    const r = p.R * rand(0.3, 1.1);
    s.x = normal() * r * 0.7;
    s.y = normal() * r * 0.45;
    s.z = normal() * r * 0.7;
    s.color.copy(c);
    s.size = rand(0.1, 0.22);
    s.alpha = 0.18;
  };
}

// 外围旋臂延展:越过主盘边缘继续沿旋臂向外,稀疏、偏蓝,带轻微翘曲
function outerFill(p) {
  const cOut = new THREE.Color("#7fa6ff");
  const cTip = new THREE.Color("#5b78d8");
  return (s) => {
    const r = p.R * rand(0.8, 1.75);
    const a = armAngle(p, Math.floor(Math.random() * p.arms), r) + normal() * (0.22 + 0.1 * (r / p.R));
    s.x = Math.cos(a) * r;
    s.z = Math.sin(a) * r;
    s.y = normal() * p.thick * p.R * 1.2 + Math.sin(a * 1) * 0.05 * (r - p.R);
    s.color.copy(cOut).lerp(cTip, Math.min(1, (r / p.R - 0.8) / 0.95));
    s.size = rand(0.1, 0.3) * p.size;
    s.alpha = rand(0.25, 0.6) * (p.alpha || 1);
  };
}

// 外盘铺星:0.45R~1.4R 的环带按面积均匀撒小而暗的星,六成贴旋臂(更宽的弥散)、
// 四成落在臂间,把亮核以外的盘面填满;小尺寸 + 低 alpha,叠加混合下不会糊成白团
function skirtFill(p) {
  const cA = new THREE.Color("#a9c4ff");
  const cB = new THREE.Color("#e8eeff");
  const cWarm = new THREE.Color("#ffe6c8");
  const r0 = 0.45 * p.R, r1 = 1.4 * p.R;
  return (s) => {
    const r = Math.sqrt(r0 * r0 + Math.random() * (r1 * r1 - r0 * r0));
    const onArm = Math.random() < 0.6;
    const a = onArm
      ? armAngle(p, Math.floor(Math.random() * p.arms), r) + normal() * (0.3 + 0.15 * (r / p.R))
      : Math.random() * TAU;
    s.x = Math.cos(a) * r;
    s.z = Math.sin(a) * r;
    s.y = normal() * p.thick * p.R * 1.1 + Math.sin(a) * 0.04 * Math.max(0, r - p.R);
    const k = Math.random();
    s.color.copy(k < 0.15 ? cWarm : cA).lerp(cB, Math.random() * 0.5);
    s.size = rand(0.07, 0.2) * p.size;
    const fadeOut = 1 - 0.5 * Math.max(0, (r - p.R) / (r1 - p.R));
    s.alpha = (onArm ? rand(0.25, 0.5) : rand(0.15, 0.32)) * fadeOut * (p.alpha || 1);
  };
}

// 球状星团:外晕里的稀疏致密暖色星球团
function clusterFill(p, count) {
  const centers = [];
  for (let i = 0; i < count; i++) {
    const r = p.R * rand(0.35, 1.5);
    const th = Math.random() * TAU, ph = Math.acos(rand(-1, 1));
    centers.push({ x: r * Math.sin(ph) * Math.cos(th), y: r * Math.cos(ph) * 0.75, z: r * Math.sin(ph) * Math.sin(th), sig: rand(0.25, 0.7), warm: Math.random() });
  }
  const cA = new THREE.Color("#ffd9a0"), cB = new THREE.Color("#fff3df");
  return (s) => {
    const c = pick(centers);
    const k = c.sig * (0.6 + Math.random());
    s.x = c.x + normal() * k;
    s.y = c.y + normal() * k;
    s.z = c.z + normal() * k;
    s.color.copy(cA).lerp(cB, c.warm * Math.random());
    s.size = rand(0.08, 0.2);
    s.alpha = rand(0.5, 0.9);
  };
}

// 椭圆/矮星系:远景点缀
function ellipticalFill(rad, c1, c2) {
  const a = new THREE.Color(c1), b = new THREE.Color(c2);
  return (s) => {
    const u = Math.pow(Math.random(), 1.7) * rad;
    const th = Math.random() * TAU, ph = Math.acos(rand(-1, 1));
    s.x = u * Math.sin(ph) * Math.cos(th);
    s.y = u * Math.cos(ph) * 0.55;
    s.z = u * Math.sin(ph) * Math.sin(th) * 0.8;
    s.color.copy(a).lerp(b, u / rad);
    s.size = rand(0.12, 0.3);
    s.alpha = 0.35 * (1 - 0.5 * u / rad);
  };
}

function skyFill(s) {
  s.x = rand(-110, 110);
  s.y = rand(-60, 70);
  s.z = rand(-95, -28);
  s.color.set(pick(["#ffffff", "#dfe8ff", "#ffeedd", "#c4d4ff", "#ffc9a8", "#a9c0ff"]));
  const bright = Math.random() < 0.04;
  s.size = bright ? rand(0.45, 0.95) : rand(0.08, 0.28);
  s.alpha = bright ? 1 : rand(0.3, 0.85);
}

function makeGlowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.4, "rgba(255,255,255,0.4)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

// 放大时额外显现的星占默认数量的比例:峰值星数约为默认的 2.2 倍(天空 2.6 倍)
const EXTRA = 1.2;
const SEA_COUNT = 90000; // 前景星海上限(放大峰值)
const BH_POS = [0, 2, -14];
const BH_UNIT = 0.24; // 视界半径(星系坐标);盘外径 = 8 * BH_UNIT // 黑洞单位(视界半径=1)对应的星系坐标长度

export function createGalaxy() {
  const root = new THREE.Group();
  // 远景层(天空、小星系):抵消 root 的放大/位移,保持原位,放大时不飞出远裁剪面
  const deco = new THREE.Group();
  root.add(deco);
  const points = [];
  const spinners = [];
  const sprites = [];
  const glow = makeGlowTexture();

  function addSprite(parent, texture, position, scale, color, opacity, blending, order, rotation = 0) {
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: texture, color, transparent: true, depthWrite: false, blending, opacity: 0, rotation })
    );
    sprite.position.set(...position);
    sprite.scale.setScalar(scale);
    sprite.renderOrder = order;
    sprite.userData.base = opacity;
    parent.add(sprite);
    sprites.push(sprite);
  }

  function addPoints(parent, pts, order) {
    pts.renderOrder = order;
    pts.userData.base = pts.userData.base || pts.geometry.attributes.position.count;
    pts.userData.extra = pts.geometry.attributes.position.count - pts.userData.base;
    parent.add(pts);
    points.push(pts);
    return pts;
  }

  function addGalaxy(p, position, tilt, counts, spin, parent = root) {
    // rig 绕星系中心做视角翻转,holder 保持原有的倾斜
    const rig = new THREE.Group();
    rig.position.set(...position);
    const holder = new THREE.Group();
    holder.rotation.set(...tilt);
    rig.add(holder);
    const spinner = new THREE.Group();
    holder.add(spinner);
    const body = addPoints(spinner, buildStars(counts.stars, spiralFill(p), THREE.AdditiveBlending, 0.5, EXTRA), 2);
    if (counts.outer) addPoints(spinner, buildStars(counts.outer, outerFill(p), THREE.AdditiveBlending, 0.5, EXTRA), 2);
    if (counts.skirt) addPoints(spinner, buildStars(counts.skirt, skirtFill(p), THREE.AdditiveBlending, 0.5, EXTRA), 2);
    if (counts.halo) addPoints(spinner, buildStars(counts.halo, haloFill(p), THREE.AdditiveBlending, 0, EXTRA), 2);
    if (counts.clusters) addPoints(spinner, buildStars(counts.clusters, clusterFill(p, 16), THREE.AdditiveBlending, 0, EXTRA), 2);
    if (counts.dust) addPoints(spinner, buildStars(counts.dust, dustFill(p), THREE.NormalBlending, 0.5), 3);
    spinners.push({ spinner, spin });
    parent.add(rig);
    return { rig, holder, spinner, body };
  }

  // 主星系:约 27 万点(LOW 自动减半)。新增的点集中在外盘(skirt)、外旋臂(outer)和暗晕(halo),
  // 亮核部分不加,避免叠加混合把中心糊成白团
  const main = addGalaxy(
    { ...MAIN, hole: 2.5, alpha: 0.78 },
    BH_POS,
    [0.85, 0, 0.25],
    { stars: 140000, skirt: 40000, outer: 52000, halo: 20000, clusters: 6000, dust: 18000 },
    0.05
  );

  // 旋臂上的大片彩色星云
  const cNebula = ["#b5bfff", "#8a6bff", "#4fb6ff", "#ff7ab8", "#ff9a5c"].map((c) => new THREE.Color(c));
  for (let i = 0; i < (LOW ? 28 : 64); i++) {
    const r = MAIN.R * rand(0.25, 1.25);
    const a = armAngle(MAIN, Math.floor(Math.random() * MAIN.arms), r) + normal() * 0.1;
    addSprite(main.spinner, glow, [Math.cos(a) * r, normal() * 0.15, Math.sin(a) * r], MAIN.R * rand(0.1, 0.26), pick(cNebula), rand(0.04, 0.085), THREE.AdditiveBlending, 1);
  }
  // 沿旋臂内侧的大号暗尘埃遮挡(普通混合的深色精灵)
  for (let i = 0; i < (LOW ? 16 : 36); i++) {
    const r = MAIN.R * rand(0.2, 0.85);
    const a = armAngle(MAIN, Math.floor(Math.random() * MAIN.arms), r) - 0.22 + normal() * 0.05;
    addSprite(main.spinner, glow, [Math.cos(a) * r, 0.05, Math.sin(a) * r], MAIN.R * rand(0.07, 0.16), new THREE.Color("#04050c"), rand(0.12, 0.22), THREE.NormalBlending, 3);
  }
  // 核球外围的暖色弥散光(中心已是黑洞,不再放亮核精灵)
  addSprite(main.spinner, glow, [0, 0, 0], MAIN.R * 0.5, new THREE.Color("#fff0d6"), 0.06, THREE.AdditiveBlending, 1);
  addSprite(main.spinner, glow, [0, 0, 0], MAIN.R * 0.95, new THREE.Color("#6a7dff"), 0.05, THREE.AdditiveBlending, 1);

  // 黑洞:billboard + fragment 光线步进;LOW 设备步数减半且无喷流
  const bhSteps = LOW ? 40 : 72;
  const bh = createBlackHole({ steps: bhSteps, jets: !LOW });
  const bhHolder = new THREE.Group();
  bhHolder.rotation.set(0.28, 0, 0.14);
  bh.mesh.scale.setScalar(BH_UNIT);
  bhHolder.add(bh.mesh);
  main.rig.add(bhHolder);

  // 远景:两个小旋涡星系 + 一个椭圆星系,增加纵深(不随放大飞散)
  addGalaxy({ R: 7, arms: 2, wind: 2.4, h: 2.6, thick: 0.04, size: 1, hole: 0, alpha: 0.8, inner: "#ffe9c8", outer: "#9fb8ff" }, [-46, 14, -66], [1.1, 0.3, 0.5], { stars: 20000, outer: 3000, halo: 1500, dust: 1500 }, 0.07, deco);
  addGalaxy({ R: 5, arms: 3, wind: 3.0, h: 1.8, thick: 0.05, size: 1, hole: 0, alpha: 0.8, inner: "#ffd8b0", outer: "#c0a8ff" }, [52, -9, -74], [0.4, 0, -0.5], { stars: 12000, outer: 1500, halo: 800 }, 0.09, deco);
  addPoints(deco, buildStars(7000, (() => { const f = ellipticalFill(5, "#ffd9a8", "#ff9a6a"); return (s) => { f(s); s.x += 30; s.y += 22; s.z -= 80; }; })(), THREE.AdditiveBlending, 0, EXTRA), 2);

  // 前景星海:默认完全不绘制(drawRange=1),张手放大时随 strength 连续显现,
  // 分布在相机周围的大体积里,与 root 放大无关,所以放大时画面里星数反而增多(像冲进星海)
  const seaColors = ["#ffffff", "#dfe8ff", "#fff0d6", "#c4d4ff", "#b8d2ff", "#c5bfff"];
  const sea = buildStars(1, (s) => {
    s.x = rand(-46, 46);
    s.y = rand(-26, 30);
    s.z = rand(-75, 6);
    s.color.set(pick(seaColors));
    const bright = Math.random() < 0.05;
    s.size = bright ? rand(0.4, 0.8) : rand(0.1, 0.3);
    s.alpha = bright ? 0.9 : rand(0.3, 0.7);
  }, THREE.AdditiveBlending, 0, Math.round(SEA_COUNT * QUALITY));
  addPoints(deco, sea, 0);

  const sky = addPoints(deco, buildStars(20000, skyFill, THREE.AdditiveBlending, 0, EXTRA + 0.4), 0);

  let time = 0;
  let explosion = 0;
  let explosionTarget = 0;
  // 自适应降级:帧时间持续偏高时,逐级减少绘制点数 / 黑洞步数 / 关闭喷流(只降不升)
  const LEVELS = [{ f: 1, s: 1 }, { f: 0.7, s: 0.75 }, { f: 0.45, s: 0.5, jet: false }];
  let level = 0;
  let ema = 0.016;
  let slowFor = 0;
  let curL = LEVELS[0];
  let shown = -1;
  // 绘制数 = (默认数 + 额外数 * 放大量) * 降级系数;降级时显现上限同步减少
  function applyDraw() {
    for (const pts of points) {
      const { base, extra } = pts.userData;
      pts.geometry.setDrawRange(0, Math.max(1, Math.floor((base + extra * explosion) * curL.f)));
    }
    shown = explosion;
  }
  function applyLevel() {
    const L = LEVELS[level];
    curL = L;
    applyDraw();
    bh.setSteps(Math.round(bhSteps * L.s), !LOW && L.jet !== false);
  }

  return {
    root,
    get perfLevel() {
      return level;
    },
    update(dt, visibility) {
      time += dt;
      explosion += (explosionTarget - explosion) * Math.min(1, dt * 20);
      root.visible = visibility > 0.03;
      if (!root.visible) return;
      if (dt > 0 && dt < 0.5 && !globalThis.__galaxyNoAdapt) {
        ema += (dt - ema) * 0.05;
        slowFor = ema > 0.045 ? slowFor + dt : 0;
        if (slowFor > 2.5 && level < LEVELS.length - 1) {
          level++;
          slowFor = 0;
          applyLevel();
        }
      }
      for (const { spinner, spin } of spinners) spinner.rotation.y += spin * dt * (1 + explosion * 2.5);
      sky.rotation.z += (0.003 + explosion * 0.018) * dt;
      main.holder.scale.setScalar((0.85 + 0.15 * visibility) * (1 + explosion * 1.4));
      if (Math.abs(explosion - shown) > 0.004) applyDraw();
      const fade = visibility * visibility; // 平方曲线:切走时比线性更快消失
      for (const pts of points) {
        pts.material.uniforms.uSizeGain.value = 1 + explosion * 0.5;
        pts.material.uniforms.uAlphaGain.value = 1 / (1 + explosion * 0.7);
        pts.material.uniforms.uTime.value = time;
        pts.material.uniforms.uOpacity.value = fade;
      }
      for (const s of sprites) s.material.opacity = s.userData.base * fade / (1 + explosion * 1.2);
      // root 放大时以黑洞中心为不动点:黑洞始终停在画面中央,星系从四周铺开
      const rs = 1 + explosion * 1.0;
      root.scale.setScalar(rs);
      root.position.set(BH_POS[0] * (1 - rs), BH_POS[1] * (1 - rs), BH_POS[2] * (1 - rs));
      deco.scale.setScalar(1 / rs);
      deco.position.copy(root.position).multiplyScalar(-1 / rs);
      bh.mesh.scale.setScalar(BH_UNIT * (1 + explosion * 0.7));
      bh.uniforms.uTime.value = time;
      // 黑洞亮度高,按立方曲线比星点更快淡出(切走后约 1 秒内基本不可见)
      const bhOp = Math.pow(Math.min(1, visibility * 1.2), 3);
      bh.uniforms.uOpacity.value = bhOp;
      bh.uniforms.uBoost.value = explosion;
      bh.mesh.visible = bhOp > 0.004;
    },
    setPixelRatio(pr) {
      for (const pts of points) pts.material.uniforms.uPixelRatio.value = pr;
    },
    setExplosion(strength) {
      explosionTarget = THREE.MathUtils.clamp(strength, 0, 1);
    },
    setView(quaternion) {
      main.rig.quaternion.copy(quaternion);
    },
    // 主星系中随机取 n 个世界坐标点,供树粒子飞散时作为目标
    sample(n) {
      root.updateMatrixWorld(true);
      const pos = main.body.geometry.attributes.position.array;
      const count = pos.length / 3;
      const out = new Float32Array(n * 3);
      const v = new THREE.Vector3();
      for (let i = 0; i < n; i++) {
        const j = Math.floor(Math.random() * count) * 3;
        v.set(pos[j], pos[j + 1], pos[j + 2]).applyMatrix4(main.body.matrixWorld);
        out[i * 3] = v.x;
        out[i * 3 + 1] = v.y;
        out[i * 3 + 2] = v.z;
      }
      return out;
    },
  };
}
