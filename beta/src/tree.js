// 粒子场景:圣诞树 / 多星系银河(Three.js + 自定义点着色器),支持手势 3D 自由旋转与缩放
import * as THREE from "three";
import { createGalaxy } from "./galaxy.js";
import { createFlythrough } from "./flythrough.js";
import { FW_THEMES, FW_SHAPES, FW_PARAMS, FW_KV, FW_EMBER, FW_GOLD, FW_FRAGMENT, FW_BURST_VERT, FW_ROCKET_VERT, FW_ROCKET_FRAGMENT, FW_ROCKET_K, fwGenBurst } from "./fireworkfx.js";

// 圣诞树粒子数:桌面 48000(原 16000);低配(<=4 核或 <=4GB 内存)降为一半
const LOW_END = typeof navigator !== "undefined" && ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4);
// 张手放大的整体幅度倍数(1=原来;调小则最大放大程度更温和,树和银河共用)
const EXPLODE_GAIN = 0.7;
const N_PARTICLES = LOW_END ? 24000 : 48000;
// 点数变多后加法混合会变亮:按点数比例压低单点 alpha / size(以 16000 为基准)
const DENSITY = 16000 / N_PARTICLES;
const ALPHA_K = Math.pow(DENSITY, 0.8);
const SIZE_K = Math.pow(DENSITY, 0.3);
const GIFT_STEP = Math.round(30 * Math.sqrt(N_PARTICLES / 16000));
const LIGHT_FRAC = 0.35 + 0.65 * DENSITY; // 彩灯/装饰占比随点数缩小,数量只增约 1.5 倍,避免满树过亮
const N_SNOW = 600;
const TREE_H = 4.6;
const FOLIAGE_BASE = 1.2; // 树叶从这个高度开始,下面露出树干
const TREE_R = 2.0;
const LAYERS = 6;
// 烟花:树模式爆点离镜头 ~3.5,穿梭模式 ~25~60 且半径 ~7.7;按 角尺寸 一致折算,烟花总体比树小(直径约树高 0.5~0.7 倍)
const FW_UNIT = 0.14; // 穿梭世界单位 -> 树场景单位
const FW_PER = LOW_END ? 800 : 1500; // 每个烟花粒子数(与穿梭一致;低配减量)
const FW_MAX = LOW_END ? 3 : 5; // 同屏烟花上限

const POINT_VERTEX = `
  attribute float aSize;
  attribute float aPhase;
  attribute float aAlpha;
  uniform float uPixelRatio;
  varying vec3 vColor;
  varying float vPhase;
  varying float vAlpha;
  void main() {
    vColor = color;
    vPhase = aPhase;
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = min(aSize * uPixelRatio * (200.0 / -mv.z), 64.0 * uPixelRatio);
    gl_Position = projectionMatrix * mv;
  }
`;

function makePointsMaterial(twinkle) {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uOpacity: { value: 1 },
      uTwinkle: { value: twinkle },
      uGain: { value: 1 },
    },
    vertexShader: POINT_VERTEX,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uTwinkle;
      uniform float uGain;
      varying vec3 vColor;
      varying float vPhase;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float glow = smoothstep(0.5, 0.0, d);
        // aPhase >= 2 表示彩灯/装饰球:独立的呼吸闪烁 + 更亮的高光核心
        float lt = step(1.5, vPhase);
        float ph = vPhase - 2.0 * lt;
        float tw = 1.0 - uTwinkle * (0.5 + 0.5 * sin(uTime * 2.2 + ph * 6.28318));
        float lw = 0.55 + 0.45 * sin(uTime * 2.6 + ph * 40.0);
        tw = mix(tw, lw, lt);
        float g2 = glow * glow;
        float core = lt * pow(glow, 7.0) * 1.4;
        gl_FragColor = vec4(vColor + core * 0.5, (g2 * tw + core * tw) * vAlpha * uOpacity * uGain);
      }
    `,
  });
}

// 烟花材质:与穿梭模式共用同一套闭式解着色器(fireworkfx.js);uSz 把穿梭的像素尺寸换算到树场景的近距离
function makeFireworkMaterial() {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx: { value: 1 }, uOpacity: { value: 1 }, uImm: { value: 0 } },
    vertexShader: FW_BURST_VERT,
    fragmentShader: FW_FRAGMENT,
  });
}

function makeRocketMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx: { value: 1 }, uCnt: { value: FW_ROCKET_K }, uUnit: { value: FW_UNIT }, uOpacity: { value: 1 } },
    vertexShader: FW_ROCKET_VERT,
    fragmentShader: FW_ROCKET_FRAGMENT,
  });
}

function makeSnowMaterial(map) {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uOpacity: { value: 1 },
      uMap: { value: map },
    },
    vertexShader: POINT_VERTEX,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform sampler2D uMap;
      varying vec3 vColor;
      varying float vPhase;
      varying float vAlpha;
      void main() {
        float a = vPhase * 6.2832 + uTime * (vPhase - 0.5);
        float c = cos(a);
        float s = sin(a);
        vec2 p = mat2(c, -s, s, c) * (gl_PointCoord - 0.5) + 0.5;
        gl_FragColor = vec4(vColor, texture2D(uMap, p).a * vAlpha * uOpacity);
      }
    `,
  });
}

function makeSnowflakeTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d");
  ctx.translate(32, 32);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.shadowColor = "rgba(200,230,255,0.9)";
  ctx.shadowBlur = 5;
  for (let k = 0; k < 6; k++) {
    ctx.save();
    ctx.rotate((k * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -26);
    for (const [y, w] of [[-11, 7], [-18, 5]]) {
      ctx.moveTo(0, y);
      ctx.lineTo(-w, y - w);
      ctx.moveTo(0, y);
      ctx.lineTo(w, y - w);
    }
    ctx.stroke();
    ctx.restore();
  }
  return new THREE.CanvasTexture(c);
}

function makeFlareTexture() {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.translate(s / 2, s / 2);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, s / 2);
  g.addColorStop(0, "rgba(255,244,210,1)");
  g.addColorStop(0.1, "rgba(255,214,120,0.65)");
  g.addColorStop(0.35, "rgba(255,170,60,0.12)");
  g.addColorStop(1, "rgba(255,160,60,0)");
  ctx.fillStyle = g;
  ctx.fillRect(-s / 2, -s / 2, s, s);
  ctx.globalCompositeOperation = "lighter";
  for (let k = 0; k < 8; k++) {
    const len = k % 2 ? s * 0.26 : s * 0.48;
    ctx.save();
    ctx.rotate((k * Math.PI) / 4);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, "rgba(255,246,215,0.95)");
    lg.addColorStop(1, "rgba(255,200,120,0)");
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -3);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, 3);
    ctx.fill();
    ctx.restore();
  }
  return new THREE.CanvasTexture(c);
}

function makeGlowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.45, "rgba(255,255,255,0.35)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function makePointGeometry(n) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array(n), 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(new Float32Array(n), 1));
  geo.setAttribute("aAlpha", new THREE.BufferAttribute(new Float32Array(n), 1));
  return geo;
}

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export function createTreeScene(canvas, hooks = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true });
  let qScale = 1; // 自适应画质:帧率低时降低渲染分辨率
  let lastW = 0, lastH = 0;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
  camera.position.set(0, 2.2, 8.2);
  camera.lookAt(0, 2.3, 0);
  scene.add(camera);
  const fireworks = [];
  let pxScale = 1, vScale = 1;

  // 树绕 y=2 的中心做 3D 翻转,避免树根被甩出画面;树自身的缓慢自转在 group 上
  const pivot = new THREE.Group();
  pivot.position.set(0, 2, 0);
  scene.add(pivot);
  const group = new THREE.Group();
  group.position.set(0, -2, 0);
  pivot.add(group);

  const galaxy = createGalaxy();
  const fly = createFlythrough(); // 第三个视图"穿梭":独立场景/相机,与 tree/galaxy 淡入淡出
  let flyMix = 0, flyTarget = 0;
  scene.add(galaxy.root);

  // ---------- 树粒子 / 飞散到主星系的目标数据 ----------
  const treePos = new Float32Array(N_PARTICLES * 3);
  const galaxyPos = galaxy.sample(N_PARTICLES);
  const treeCol = new Float32Array(N_PARTICLES * 3);
  const galaxyCol = new Float32Array(N_PARTICLES * 3);
  const treeSize = new Float32Array(N_PARTICLES);
  const galaxySize = new Float32Array(N_PARTICLES);
  const treeAlpha = new Float32Array(N_PARTICLES);
  const galaxyAlpha = new Float32Array(N_PARTICLES);
  const treeAccent = new Uint8Array(N_PARTICLES);
  const treeLight = new Uint8Array(N_PARTICLES);
  const pSeed = new Float32Array(N_PARTICLES); // 每粒子随机数:展开时决定飞散距离/螺旋相位
  for (let i = 0; i < N_PARTICLES; i++) pSeed[i] = Math.random();

  // 绿色压低红/蓝分量,叠加混合时保持绿色而不发白
  const cNeedleDark = new THREE.Color("#08772a");
  const cNeedle = new THREE.Color("#17b449");
  const cNeedleTip = new THREE.Color("#5ee24f");
  const cTrunk1 = new THREE.Color("#7a4a22");
  const cTrunk2 = new THREE.Color("#b8803c");
  const LIGHT_COLORS = ["#ffc35a", "#ff4d5e", "#ffb347", "#ffd98a"].map((c) => new THREE.Color(c));
  const ORNAMENT_COLORS = ["#d7263d", "#d7263d", "#f4b942", "#f4b942", "#3a6cf4"].map((c) => new THREE.Color(c));

  const tmp = new THREE.Color();

  function layeredTreePos(i3, flare, depth) {
    // 下层面积更大,让粒子偏向下层,各层密度才接近
    const t = Math.random() ** 1.35;
    const layer = Math.min(LAYERS - 1, Math.floor(t * LAYERS));
    const tLocal = (t * LAYERS) % 1;
    const rLayer = (1 - layer / LAYERS) * TREE_R;
    const rr = (rLayer * (1.25 - 0.95 * tLocal) + flare) * depth;
    // 每层外缘向下垂,样子更像真树的树枝
    const droop = 0.22 * (1 - tLocal) ** 2 * (rLayer / TREE_R);
    const y = FOLIAGE_BASE + (layer + tLocal) * ((TREE_H - FOLIAGE_BASE) / LAYERS) - tLocal * 0.08 * (1 - depth) - droop;
    const a = Math.random() * Math.PI * 2;
    treePos[i3] = Math.cos(a) * rr;
    treePos[i3 + 1] = y;
    treePos[i3 + 2] = Math.sin(a) * rr;
    return tLocal;
  }

  function setTree(i, color, size, alpha) {
    const i3 = i * 3;
    treeCol[i3] = color.r; treeCol[i3 + 1] = color.g; treeCol[i3 + 2] = color.b;
    // 彩灯/装饰(accent)与树干保持原亮度,针叶按点数压低
    const k = treeAccent[i] ? 1 : ALPHA_K;
    treeSize[i] = treeAccent[i] ? size : size * SIZE_K;
    treeAlpha[i] = alpha * k;
  }

  for (let i = 0; i < N_PARTICLES; i++) {
    const i3 = i * 3;
    const kind = Math.random();

    // ---- 圣诞树:绿色针叶为主,少量彩灯与彩球 ----
    if (kind < 0.09) {
      // 树干:粗一些、根部向外张开;只稍微伸进树叶,伸进去的部分调暗避免透过树叶发亮
      const a = Math.random() * Math.PI * 2;
      const h = Math.random();
      const y = h * (FOLIAGE_BASE + 0.3);
      const rad = (0.34 + 0.2 * (1 - h) ** 2) * Math.sqrt(Math.random());
      treePos[i3] = Math.cos(a) * rad;
      treePos[i3 + 1] = y;
      treePos[i3 + 2] = Math.sin(a) * rad;
      setTree(i, tmp.copy(cTrunk1).lerp(cTrunk2, Math.random()), rand(0.7, 1.1), y > FOLIAGE_BASE ? 0.25 : 0.85);
    } else if (kind < 0.09 + 0.035 * LIGHT_FRAC) {
      // 双螺旋彩灯串:两条反向相位的灯带绕树而上
      treeAccent[i] = 1;
      treeLight[i] = 1;
      const t = Math.random();
      const a = t * 14 * Math.PI + (i % 2) * Math.PI;
      const r = (1 - t) * TREE_R * 1.02 + 0.08;
      treePos[i3] = Math.cos(a) * r;
      treePos[i3 + 1] = FOLIAGE_BASE + t * (TREE_H - FOLIAGE_BASE);
      treePos[i3 + 2] = Math.sin(a) * r;
      setTree(i, pick(LIGHT_COLORS), rand(0.75, 1.15), 0.95);
    } else if (kind < 0.09 + 0.052 * LIGHT_FRAC) {
      treeAccent[i] = 1;
      treeLight[i] = 1;
      layeredTreePos(i3, 0.05, 1);
      setTree(i, pick(ORNAMENT_COLORS), rand(1.1, 1.6), 0.95);
    } else {
      const depth = Math.random() < 0.75 ? rand(0.85, 1) : rand(0.3, 0.85);
      const giftPoint = i % GIFT_STEP === 0;
      const tLocal = giftPoint ? Math.random() : layeredTreePos(i3, 0, depth);
      if (giftPoint) {
        const y = rand(FOLIAGE_BASE + 0.6, TREE_H * 0.76);
        const r = (1 - y / TREE_H) * TREE_R * rand(0.58, 0.82);
        const a = Math.random() * Math.PI * 2;
        treePos[i3] = Math.cos(a) * r;
        treePos[i3 + 1] = y;
        treePos[i3 + 2] = Math.sin(a) * r;
      }
      const yNorm = treePos[i3 + 1] / TREE_H;
      const topFade = THREE.MathUtils.smoothstep(yNorm, 0.68, 0.94);
      // 顶部只保留轮廓和少量针叶,避免点子堆成一团
      if (topFade > 0.25 && Math.random() < topFade * 0.82) {
        treePos[i3 + 1] = rand(TREE_H * 0.72, TREE_H * 0.86);
        treePos[i3] = Math.cos(Math.random() * Math.PI * 2) * rand(0.05, 0.16);
        treePos[i3 + 2] = Math.sin(Math.random() * Math.PI * 2) * rand(0.05, 0.16);
      }
      if (giftPoint) {
        treeAccent[i] = 1;
        const giftColors = [new THREE.Color("#e84a58"), new THREE.Color("#ffd166"), new THREE.Color("#5b86ff"), new THREE.Color("#f08ac2")];
        setTree(i, giftColors[Math.floor(Math.random() * giftColors.length)], rand(0.31, 0.42), 0.95);
      } else {
        tmp.copy(cNeedleDark).lerp(cNeedle, Math.random());
        if (depth > 0.9 && Math.random() < 0.5) tmp.lerp(cNeedleTip, (1 - tLocal) * 0.5);
        setTree(i, tmp, rand(0.5, 0.9) * (1 - topFade * 0.35), 0.7 * (1 - topFade * 0.45));
      }
    }
    galaxySize[i] = treeSize[i] * 0.5;
  }
  galaxyCol.set(treeCol);

  const geo = makePointGeometry(N_PARTICLES);
  geo.attributes.position.array.set(treePos);
  geo.attributes.color.array.set(treeCol);
  geo.attributes.aSize.array.set(treeSize);
  geo.attributes.aAlpha.array.set(treeAlpha);
  for (let i = 0; i < N_PARTICLES; i++) geo.attributes.aPhase.array[i] = Math.random() + (treeLight[i] ? 2 : 0);
  const mat = makePointsMaterial(0.3);
  group.add(new THREE.Points(geo, mat));

  // ---------- 树顶规则五角星点云 ----------
  const STAR_POINTS = 88;
  const starPos = new Float32Array(STAR_POINTS * 3);
  const starCol = new Float32Array(STAR_POINTS * 3);
  const starSize = new Float32Array(STAR_POINTS);
  const starPhase = new Float32Array(STAR_POINTS);
  const verts = [];
  for (let k = 0; k < 10; k++) {
    const angle = Math.PI / 2 - k * Math.PI / 5;
    const r = k % 2 === 0 ? 0.28 : 0.12;
    verts.push({ x: Math.cos(angle) * r, y: Math.sin(angle) * r });
  }

  let pi = 0;
  // 外轮廓和内凹轮廓都只用确定坐标,保证星形清晰
  for (let edge = 0; edge < 10 && pi < STAR_POINTS; edge++) {
    const next = (edge + 1) % 10;
    for (let k = 0; k < 3 && pi < STAR_POINTS; k++) {
      const t = k / 6;
      const i3 = pi * 3;
      starPos[i3] = verts[edge].x + (verts[next].x - verts[edge].x) * t;
      starPos[i3 + 1] = verts[edge].y + (verts[next].y - verts[edge].y) * t;
      starPos[i3 + 2] = rand(-0.012, 0.012);
      starCol[i3] = 1;
      starCol[i3 + 1] = rand(0.78, 0.94);
      starCol[i3 + 2] = rand(0.38, 0.62);
      starSize[pi] = rand(0.85, 1.55);
      starPhase[pi] = rand(0, 1);
      pi++;
    }
  }

  // 向星形内部填点,形成真正的五角星面而不是圆形光斑
  while (pi < STAR_POINTS) {
    const i3 = pi * 3;
    const arm = pi % 5;
    const angle = Math.PI / 2 - arm * Math.PI * 2 / 5;
    const r = Math.sqrt(Math.random()) * 0.14;
    starPos[i3] = Math.cos(angle) * r;
    starPos[i3 + 1] = Math.sin(angle) * r;
    starPos[i3 + 2] = rand(-0.012, 0.012);
    starCol[i3] = 1;
    starCol[i3 + 1] = rand(0.72, 0.92);
    starCol[i3 + 2] = rand(0.32, 0.58);
    starSize[pi] = rand(0.35, 0.78);
    starPhase[pi] = rand(0, 1);
    pi++;
  }
  const starGeo = makePointGeometry(STAR_POINTS);
  starGeo.attributes.position.array.set(starPos);
  starGeo.attributes.color.array.set(starCol);
  starGeo.attributes.aSize.array.set(starSize);
  starGeo.attributes.aPhase.array.set(starPhase);
  starGeo.attributes.aAlpha.array.fill(1);
  const starMat = makePointsMaterial(0);
  const star = new THREE.Points(starGeo, starMat);
  star.position.set(0, TREE_H + 0.12, 0);
  group.add(star);
    scene.add(new THREE.AmbientLight(0xffffff, 1.2));
    const giftKey = new THREE.PointLight(0xffebbd, 18, 12);
    giftKey.position.set(-2.5, 4.5, 5);
    scene.add(giftKey);
  const starLight = new THREE.PointLight(0xfff0d0, 10, 8);
  starLight.position.set(0, TREE_H + 0.8, 2.5);
  scene.add(starLight);

  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: makeFlareTexture(),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  glow.position.copy(star.position);
  glow.scale.setScalar(1.0);
  group.add(glow);

  // 树后的柔和绿光晕和树下雪地的微光,让树从背景里立起来
  const glowMap = makeGlowTexture();
  const makeGlow = (color, x, y, z, sx, sy) => {
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glowMap, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 })
    );
    sprite.position.set(x, y, z);
    sprite.scale.set(sx, sy, 1);
    group.add(sprite);
    return sprite;
  };
  // 放大时树心爆出的冲击波光环:一圈水平粒子,半径随时间外扩并渐隐
  const SHOCK_N = 420;
  const shockGeo = makePointGeometry(SHOCK_N);
  for (let i = 0; i < SHOCK_N; i++) {
    const a = (i / SHOCK_N) * Math.PI * 2;
    shockGeo.attributes.position.array.set([Math.cos(a), 0, Math.sin(a)], i * 3);
    shockGeo.attributes.color.array.set([1, 0.78 + 0.15 * Math.random(), 0.42 + 0.2 * Math.random()], i * 3);
    shockGeo.attributes.aSize.array[i] = 0.55 + Math.random() * 0.5;
    shockGeo.attributes.aPhase.array[i] = Math.random();
    shockGeo.attributes.aAlpha.array[i] = 0.9;
  }
  const shockMat = makePointsMaterial(0);
  shockMat.uniforms.uOpacity.value = 0;
  const shock = new THREE.Points(shockGeo, shockMat);
  shock.position.set(0, 2.4, 0);
  shock.frustumCulled = false;
  shock.visible = false;
  group.add(shock);
  let shockT = 1; // 0..1 冲击波进度,1=不显示
  let shockArmed = true; // 张手越过阈值触发一次,收拢到低位后重新待命
  let starFlash = 0;
  const aura = makeGlow(0x2bd45a, 0, 2.3, 0, 6.5, 6.5);
  const snowFloor = makeGlow(0xbfe4ff, 0, 0.35, 0, 7, 1.5);
  const warmFloor = makeGlow(0xffb85a, 0, 0.3, 0, 4.2, 0.9);
  const warmAura = makeGlow(0xffc86a, 0, 3.6, 0, 3.4, 3.4);


  const snowGeo = makePointGeometry(N_SNOW);
  const snowPos = snowGeo.attributes.position.array;
  const snowSpeed = new Float32Array(N_SNOW);
  const snowSway = new Float32Array(N_SNOW);
  for (let i = 0; i < N_SNOW; i++) {
    snowPos[i * 3] = rand(-9, 9);
    snowPos[i * 3 + 1] = rand(-1.5, 9);
    // 雪花不进入镜头前 6 个单位内,避免近大远小放大成突兀的大片
    snowPos[i * 3 + 2] = rand(-8, 2);
    const big = Math.random() < 0.05;
    snowSpeed[i] = big ? rand(0.8, 1.1) : rand(0.4, 0.9);
    snowSway[i] = rand(0.15, 0.45);
    snowGeo.attributes.aSize.array[i] = big ? rand(0.65, 0.9) : rand(0.25, 0.6);
    snowGeo.attributes.aPhase.array[i] = Math.random();
    snowGeo.attributes.aAlpha.array[i] = rand(0.45, 0.9);
  }
  snowGeo.attributes.color.array.fill(0.95);
  const snowMat = makeSnowMaterial(makeSnowflakeTexture());
  scene.add(new THREE.Points(snowGeo, snowMat));

  // ---------- 状态 ----------
  let u = 1; // 1=圣诞树 0=银河
  let uTarget = 1;
  let lastWallT = performance.now();
  let timeSec = 0;
  let treeSpin = 0;
  let explosion = 0;
  let explosionTarget = 0;
  let dragLast = null;

  // 视角:view 是手势/鼠标写入的目标,shown 缓动跟随;树和银河共用同一个姿态
  const view = { q: new THREE.Quaternion(), zoom: 1 };
  const shown = { q: new THREE.Quaternion(), zoom: 1 };
  const dq = new THREE.Quaternion();
  const axis = new THREE.Vector3();

  // 轨迹球式翻转:向哪个方向拖,就绕垂直于拖动方向的轴转,角度不受限,可以翻到背面或倒过来
  function rotateBy(dYaw, dPitch) {
    const angle = Math.hypot(dYaw, dPitch);
    if (angle < 1e-6) return;
    dq.setFromAxisAngle(axis.set(dPitch, dYaw, 0).normalize(), angle);
    view.q.premultiply(dq).normalize();
  }

  function resetView() {
    view.q.identity();
    view.zoom = 1;
    setExplosion(0);
  }

  function setExplosion(strength) {
    const value = THREE.MathUtils.clamp(strength, 0, 1);
    explosionTarget = value * EXPLODE_GAIN;
  }

  const EMBER = new THREE.Color(FW_EMBER);
  const GOLD = new THREE.Color(FW_GOLD);
  const WHITE = new THREE.Color("#ffffff");
  const FW_RISE_T = 1.15; // 火箭升空时长(爆炸在此之后)
  const FW_THEMES_C = FW_THEMES.map((pal) => pal.map((c) => new THREE.Color(c)));

  // 与穿梭模式 writeFirework/spawnRocket 同一套:粒子由 fwGenBurst 生成,位置/大小/颜色/闪烁全部在 GPU 按 uTime 闭式求解
  function launchFirework() {
    if (uTarget !== 1 || fireworks.length >= FW_MAX) return;
    const shape = pick(FW_SHAPES);
    const { drag, gravity, duration } = FW_PARAMS[shape];
    const palette = pick(FW_THEMES_C);
    const accent = pick(palette);
    const core = accent.clone().lerp(WHITE, 0.35);
    const recs = fwGenBurst({ shape, palette, accent, core, white: WHITE, gold: GOLD, ember: EMBER, per: FW_PER, pick, rand });
    const n = recs.length;
    const S = rand(1.0, 1.35); // 爆炸半径系数:牡丹外层约 1.15*S 树单位 -> 直径 2.3~3.1 = 树高的 0.5~0.68
    const geometry = new THREE.BufferGeometry();
    const P3 = new Float32Array(n * 3), C3 = new Float32Array(n * 3), C23 = new Float32Array(n * 3), D3 = new Float32Array(n * 3);
    const A4 = new Float32Array(n * 4), B2 = new Float32Array(n * 2);

    const depth = 3.5;
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth;
    // 避开树身:树边缘在该深度平面的归一化横坐标
    const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const treeEdge = Math.min(0.8, (FIT_R + 0.3) / (CAM_DIST * tanH * camera.aspect));
    const side = Math.random() < 0.5 ? -1 : 1;
    let nx, ny;
    if (Math.random() < 0.25) { nx = side * rand(treeEdge * 0.6, treeEdge + 0.1); ny = rand(0.72, 0.85); } // 树斜上方(树顶两侧)
    else { nx = side * rand(Math.min(0.62, treeEdge + 0.15), Math.min(0.74, treeEdge + 0.28)); ny = rand(0.1, 0.65); }
    const cx = nx * halfHeight * camera.aspect;
    const cy = ny * halfHeight;
    const center = [cx, cy, -depth];
    const start = [cx * 0.6 + rand(-0.2, 0.2), -halfHeight * 0.95, -depth]; // 从画面下方升空

    for (let i = 0; i < n; i++) {
      const r = recs[i];
      const kv = FW_KV * S;
      P3[i * 3] = center[0]; P3[i * 3 + 1] = center[1]; P3[i * 3 + 2] = center[2];
      C3[i * 3] = r.c1.r; C3[i * 3 + 1] = r.c1.g; C3[i * 3 + 2] = r.c1.b;
      C23[i * 3] = r.c2.r; C23[i * 3 + 1] = r.c2.g; C23[i * 3 + 2] = r.c2.b;
      D3[i * 3] = r.vx * kv; D3[i * 3 + 1] = r.vy * kv; D3[i * 3 + 2] = r.vz * kv;
      A4[i * 4] = r.lag;
      A4[i * 4 + 1] = Math.max(0.1, duration * r.life - r.lag);
      A4[i * 4 + 2] = drag;
      A4[i * 4 + 3] = r.size * 0.55 * r.tsz * 0.98 * FW_UNIT * S; // 与穿梭同一公式,按距离比折算
      B2[i * 2] = r.ph;
      B2[i * 2 + 1] = gravity * S;
    }
    for (const [k, arr, sz] of [["position", P3, 3], ["color", C3, 3], ["aColor2", C23, 3], ["aDir", D3, 3], ["aA", A4, 4], ["aB", B2, 2]]) {
      geometry.setAttribute(k, new THREE.BufferAttribute(arr, sz));
    }
    const material = makeFireworkMaterial();
    material.uniforms.uPx.value = pxScale;
    material.uniforms.uTime.value = -1;
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = 20;
    camera.add(points);

    // 升空火箭:ROCK_K 个尾焰点,位置由着色器闭式求解(先快后慢,带摆动)
    const K = FW_ROCKET_K;
    const rGeo = new THREE.BufferGeometry();
    const rPos = new Float32Array(K * 3), rEnd = new Float32Array(K * 3), rR = new Float32Array(K * 4);
    const seed = Math.random();
    for (let j = 0; j < K; j++) {
      rPos.set(start, j * 3); rEnd.set(center, j * 3);
      rR[j * 4] = 0; rR[j * 4 + 1] = FW_RISE_T; rR[j * 4 + 2] = j; rR[j * 4 + 3] = seed;
    }
    rGeo.setAttribute("position", new THREE.BufferAttribute(rPos, 3));
    rGeo.setAttribute("aEnd", new THREE.BufferAttribute(rEnd, 3));
    rGeo.setAttribute("aR", new THREE.BufferAttribute(rR, 4));
    const rMat = makeRocketMaterial();
    rMat.uniforms.uPx.value = pxScale;
    const rocket = new THREE.Points(rGeo, rMat);
    rocket.frustumCulled = false;
    rocket.renderOrder = 20;
    camera.add(rocket);

    fireworks.push({ points, rocket, age: 0, duration: duration + FW_RISE_T + 0.4 });
  }

  function removeFirework(index) {
    const firework = fireworks[index];
    for (const p of [firework.points, firework.rocket]) {
      camera.remove(p);
      p.geometry.dispose();
      p.material.dispose();
    }
    fireworks.splice(index, 1);
  }


  canvas.addEventListener("pointerdown", (e) => {
    dragLast = [e.clientX, e.clientY];
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragLast) return;
    rotateBy((e.clientX - dragLast[0]) * 0.006, (e.clientY - dragLast[1]) * 0.006);
    dragLast = [e.clientX, e.clientY];
  });
  const endDrag = () => {
    dragLast = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  function update(dt) {
    timeSec += dt;
    for (let index = fireworks.length - 1; index >= 0; index--) {
      const fw = fireworks[index];
      fw.age += dt;
      if (fw.age >= fw.duration) {
        removeFirework(index);
        continue;
      }
      // 闭式解:爆炸粒子 uTime=age-升空时长(<0 时全部隐藏),火箭 uTime=age
      fw.points.material.uniforms.uTime.value = fw.age - FW_RISE_T;
      fw.rocket.material.uniforms.uTime.value = fw.age;
      if (fw.age > FW_RISE_T + 0.4) fw.rocket.visible = false;
    }
    // 模式切换(树↔银河↔穿梭)按真实时间推进:dt 被 main.js 限制在 0.05s,低帧率下按 dt 淡出会被拖长数倍,
    // 上一个画面的图层会残留很久。接近目标时直接吸附,保证到时间就彻底切干净。
    const nowW = performance.now();
    const dtw = Math.min(0.25, Math.max(0, (nowW - lastWallT) / 1000));
    lastWallT = nowW;
    const kMix = Math.min(1, dtw * 4.0); // 约 1 秒内到 98%
    u += (uTarget - u) * kMix;
    if (Math.abs(uTarget - u) < 0.012) u = uTarget;
    flyMix += (flyTarget - flyMix) * kMix;
    if (Math.abs(flyTarget - flyMix) < 0.012) flyMix = flyTarget;
    const vis = 1 - flyMix; // 穿梭模式下树/银河淡出
    const treeLive = flyMix < 0.999;
    explosion += (explosionTarget - explosion) * Math.min(1, dt * 22); // 跟手:时间常数约 45ms

    const ease = 1 - Math.exp(-dt * 10);
    shown.q.slerp(view.q, ease);
    shown.zoom += (view.zoom - shown.zoom) * ease;
    pivot.quaternion.copy(shown.q);
    treeSpin += 0.18 * u * dt;
    group.rotation.y = treeSpin;
    camera.zoom = 1;
    camera.updateProjectionMatrix();

    const pos = geo.attributes.position.array;
    const col = geo.attributes.color.array;
    const size = geo.attributes.aSize.array;
    const alpha = geo.attributes.aAlpha.array;
    const k = Math.min(1, dt * 7);
    const morph = u * u * (3 - 2 * u);
    const eM = explosion * morph;
    group.scale.setScalar(1 + eM * 0.1);
    // 冲击波/星爆触发:张手越过 0.4 触发一次,回落到 0.12 以下重新待命
    if (shockArmed && explosionTarget > 0.4 * EXPLODE_GAIN) { shockArmed = false; shockT = 0; starFlash = 1; }
    else if (!shockArmed && explosionTarget < 0.12 * EXPLODE_GAIN) shockArmed = true;
    starFlash = Math.max(0, starFlash - dt * 1.6);
    if (shockT < 1) shockT = Math.min(1, shockT + dt / 1.1);
    const exploding = eM > 0.003 || Math.abs(explosionTarget - explosion) > 0.003;
    if (treeLive) for (let p = 0; p < N_PARTICLES; p++) {
      const i3 = p * 3;
      const tx = galaxyPos[i3] + (treePos[i3] - galaxyPos[i3]) * morph;
      const ty = galaxyPos[i3 + 1] + (treePos[i3 + 1] - galaxyPos[i3 + 1]) * morph;
      const tz = galaxyPos[i3 + 2] + (treePos[i3 + 2] - galaxyPos[i3 + 2]) * morph;
      const radial = Math.hypot(tx, ty - 2, tz) || 1;
      const pulse = Math.sin(Math.PI * morph) * (0.65 + (p % 7) * 0.05);
      const flowX = (tx / radial) * pulse * (1 - morph) * 0.9;
      const flowY = ((ty - 2) / radial) * pulse * (1 - morph) * 0.7;
      const flowZ = (tz / radial) * pulse * (1 - morph) * 0.9;
      const accent = treeAccent[p] * morph;
      let ox = 0, oy = 0, oz = 0, sizeK = 1, alphaK = 1, particleEase = accent ? Math.min(1, dt * 14) : k;
      if (exploding) {
        const sd = pSeed[p];
        const hn = Math.min(1, Math.max(0, ty / TREE_H));
        const rad = Math.hypot(tx, tz) || 1e-3;
        if (accent) {
          // 彩灯/装饰球:绕树螺旋甩出,压扁成多层光环(半径 3~7),随即缓动跟随
          const R = 2.4 + sd * 3.6 + hn * 0.6;
          const ang = eM * (2.2 + sd * 1.6);
          const c = Math.cos(ang), sn = Math.sin(ang);
          const ux = tx / rad, uz = tz / rad;
          const rx = ux * c - uz * sn, rz = ux * sn + uz * c;
          ox = rx * R * explosion + (rx - ux) * rad;
          oz = rz * R * explosion + (rz - uz) * rad;
          oy = -(ty - 2.4) * 0.55 * explosion + (sd - 0.5) * 1.1 * explosion;
          sizeK = 1 + explosion * 0.35;
          alphaK = 1 - explosion * 0.4;
          particleEase = Math.min(1, dt * (10 + sd * 8)); // 彩灯跟随爆炸的缓动(原 5~11 偏慢,放大缩小显得拖)
        } else {
          // 树冠针叶:只做微微绽放,偏移与离树干距离成比例且上限小,锥形外轮廓保持
          const rel = Math.min(1, rad / TREE_R);
          const ang = eM * (0.12 + 0.18 * hn + sd * 0.06);
          const c = Math.cos(ang), sn = Math.sin(ang);
          const gx = tx * c - tz * sn, gz = tx * sn + tz * c;
          const push = 1 + eM * rel * (0.06 + 0.06 * sd);
          ox = gx * push - tx; oz = gz * push - tz;
          oy = (sd - 0.5) * eM * 0.12 * rel;
          particleEase = k * (1 - 0.35 * Math.min(1, eM * 2) * (0.5 + 0.5 * sd));
          sizeK = 1 + eM * 0.12;
          alphaK = 1 - eM * 0.15;
        }
      }
      pos[i3] += (tx + flowX + ox - pos[i3]) * particleEase;
      pos[i3 + 1] += (ty + flowY + oy - pos[i3 + 1]) * particleEase;
      pos[i3 + 2] += (tz + flowZ + oz - pos[i3 + 2]) * particleEase;
      col[i3] = galaxyCol[i3] + (treeCol[i3] - galaxyCol[i3]) * u;
      col[i3 + 1] = galaxyCol[i3 + 1] + (treeCol[i3 + 1] - galaxyCol[i3 + 1]) * u;
      col[i3 + 2] = galaxyCol[i3 + 2] + (treeCol[i3 + 2] - galaxyCol[i3 + 2]) * u;
      size[p] = (galaxySize[p] + (treeSize[p] - galaxySize[p]) * u) * sizeK;
      alpha[p] = (galaxyAlpha[p] + (treeAlpha[p] - galaxyAlpha[p]) * u) * alphaK;
    }
    if (treeLive) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
      geo.attributes.aAlpha.needsUpdate = true;
    }
    mat.uniforms.uOpacity.value = vis;
    starMat.uniforms.uOpacity.value = vis;

    const treeVisible = THREE.MathUtils.smoothstep(u, 0.3, 1) * vis;

    star.visible = treeVisible > 0.01;
    star.rotation.z = Math.sin(timeSec * 0.8) * 0.18;
    star.rotation.y = -group.rotation.y;
    star.scale.setScalar(treeVisible * 0.72 * (1 + 0.04 * Math.sin(timeSec * 3) + eM * 0.35 + starFlash * 0.6));
    glow.material.opacity = Math.min(0.95, (0.55 + eM * 0.2 + starFlash * 0.4) * treeVisible * (0.85 + 0.15 * Math.sin(timeSec * 2.5)));
    glow.scale.setScalar(1 + eM * 0.8 + starFlash * 2.2);
    glow.material.rotation += dt * 0.15;
    aura.material.opacity = 0.14 * treeVisible;
    snowFloor.material.opacity = 0.22 * treeVisible;
    warmFloor.material.opacity = (0.16 + 0.04 * Math.sin(timeSec * 1.7)) * treeVisible;
    warmAura.material.opacity = (0.05 + 0.02 * Math.sin(timeSec * 2.1)) * treeVisible;

    // 冲击波光环:半径外扩、先亮后淡;树随 group 自转,光环水平对称不受影响
    shock.visible = shockT < 1 && treeVisible > 0.01;
    if (shock.visible) {
      const e = 1 - (1 - shockT) ** 3;
      shock.scale.setScalar(0.4 + e * 7.5);
      shockMat.uniforms.uOpacity.value = (1 - shockT) ** 1.5 * 0.9 * treeVisible * ALPHA_K ** 0.3;
    }
    snowMat.uniforms.uOpacity.value = 0.7 * treeVisible;
    const snowPhase = snowGeo.attributes.aPhase.array;
    for (let i = 0; i < N_SNOW; i++) {
      snowPos[i * 3] += Math.sin(timeSec * 0.9 + snowPhase[i] * 20) * snowSway[i] * dt;
      snowPos[i * 3 + 1] -= snowSpeed[i] * dt;
      if (snowPos[i * 3 + 1] < -1.5) snowPos[i * 3 + 1] = 9;
    }
    snowGeo.attributes.position.needsUpdate = true;

    // 银河形态下镜头缓慢漂移并前后推拉,和星系自转一起产生纵深感
    const g = 1 - u;
    camera.position.set(
      Math.sin(timeSec * 0.05) * 2.0 * g,
      2.2 + Math.sin(timeSec * 0.037) * 0.8 * g + eM * 0.6,
      8.2 - 1.0 * g + Math.sin(timeSec * 0.021) * 2.0 * g - eM * 0.25
    );
    camera.lookAt(0, 2.3, -6 * g);
    galaxy.setView(shown.q);
    galaxy.setExplosion(explosion);
    galaxy.update(dt, g * vis);
  }

  function render(dt) {
    update(dt);
    for (const m of [mat, snowMat, starMat, shockMat]) m.uniforms.uTime.value = timeSec;
    const showFly = flyMix > 0.002;
    if (!showFly) {
      renderer.render(scene, camera);
      return;
    }
    // 穿梭视图叠加渲染:主场景(淡出中)+ 穿梭场景(淡入中)
    fly.setOpacity(flyMix);
    fly.update(dt);
    renderer.autoClear = false;
    renderer.clear();
    if (flyMix < 0.998) renderer.render(scene, camera);
    renderer.render(fly.scene, fly.camera);
    renderer.autoClear = true;
  }

  // 自适应取景:根据屏幕宽高比调整视场角,保证整棵树(含树顶星)始终完整可见
  const FIT_H = 3.15;
  const FIT_R = 2.15;
  const CAM_DIST = 8.2;
  function resize(w, h) {
    // 小视口:按高度缩小粒子像素尺寸并降低叠加亮度,避免加法混合糊成一团
    const vs = Math.max(0.45, Math.min(1, h / 720));
    vScale = vs;
    lastW = w; lastH = h;
    const pr = Math.min(window.devicePixelRatio || 1, 1.5) * qScale;
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    const a = Math.max(0.2, w / h);
    const fovV = (2 * Math.atan(FIT_H / CAM_DIST) * 180) / Math.PI;
    const fovH = (2 * Math.atan(FIT_R / (CAM_DIST * a)) * 180) / Math.PI;
    camera.fov = Math.max(26, Math.min(85, Math.max(fovV, fovH)));
    camera.aspect = a;
    camera.updateProjectionMatrix();
    pxScale = pr * vs;
    for (const f of fireworks) { f.points.material.uniforms.uPx.value = pxScale; f.rocket.material.uniforms.uPx.value = pxScale; }
    for (const m of [mat, snowMat, shockMat]) m.uniforms.uPixelRatio.value = pxScale;
    mat.uniforms.uGain.value = 0.55 + 0.45 * vs * vs;
    shockMat.uniforms.uGain.value = mat.uniforms.uGain.value;
    galaxy.setPixelRatio(pxScale);
    fly.resize(a, pxScale, vs);
  }

  return {
    render,
    resize,
    setQuality(s) {
      qScale = s;
      if (lastW) resize(lastW, lastH);
    },
    rotateBy,
    resetView,
    setExplosion,
    launchFirework,
    setFlySpeed: (x) => fly.setSpeed(x),
    nextFlyCamera: () => fly.nextCamera(),
    getFlyState: () => fly.getState(),
    setFlyBurstHandler: (fn) => fly.setBurstHandler(fn),
    setMode: (m) => {
      const nextTarget = m === "tree" ? 1 : 0;
      if (nextTarget !== uTarget) resetView();
      uTarget = nextTarget;
      flyTarget = m === "fly" ? 1 : 0;
      if (nextTarget === 0) {
        while (fireworks.length) removeFirework(fireworks.length - 1);
      }
      hooks.onMode?.(m);
    },
  };
}
