// 粒子场景:圣诞树 / 多星系银河(Three.js + 自定义点着色器),支持手势 3D 自由旋转与缩放
import * as THREE from "three";
import { createGalaxy } from "./galaxy.js";

const N_PARTICLES = 16000; // 圣诞树粒子,切到银河时飞散淡出
const N_SNOW = 600;
const TREE_H = 4.6;
const FOLIAGE_BASE = 1.2; // 树叶从这个高度开始,下面露出树干
const TREE_R = 2.0;
const LAYERS = 6;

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

// GPU-driven lifecycle vertex shader — Bruno Simon / Three.js Journey pattern
const FIREWORK_VERTEX = `
  attribute float aSize;
  attribute float aPhase;
  attribute float aAlpha;
  uniform float uPixelRatio;
  uniform float uProgress;
  uniform float uTime;
  varying vec3 vColor;
  varying float vFade;

  void main() {
    vColor = color;

    // aAlpha repurposed as per-particle lifetime fraction (0.25=dies fast, 1.0=full life)
    float localP = clamp(uProgress / max(aAlpha, 0.25), 0.0, 1.0);

    // Size envelope: fast bloom (0→0.1), hold, shrink (0.58→1.0)
    float szOpen  = smoothstep(0.0, 0.1, localP);
    float szClose = 1.0 - smoothstep(0.58, 1.0, localP);
    float szEnv   = min(szOpen, szClose);

    // Twinkle: begins at mid-life, intensifies as stars die — matches real firework glitter
    float twAmt = smoothstep(0.42, 0.78, localP);
    float tw    = 1.0 - twAmt * (0.65 + 0.35 * sin(uTime * 26.0 + aPhase * 6.28318 * 11.0));
    tw = max(0.01, tw);

    vFade = szEnv * tw;

    // Push dead particles off-screen (avoids Windows' 1px min-PointSize clamp)
    if (vFade < 0.015) {
      gl_Position = vec4(9999.0, 9999.0, 0.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }

    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = min(aSize * szEnv * uPixelRatio * (200.0 / -mv.z), 240.0 * uPixelRatio);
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
    },
    vertexShader: POINT_VERTEX,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uTwinkle;
      varying vec3 vColor;
      varying float vPhase;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float glow = smoothstep(0.5, 0.0, d);
        float tw = 1.0 - uTwinkle * (0.5 + 0.5 * sin(uTime * 2.2 + vPhase * 6.28318));
        gl_FragColor = vec4(vColor, glow * glow * tw * vAlpha * uOpacity);
      }
    `,
  });
}

function makeFireworkMaterial() {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime:      { value: 0 },
      uPixelRatio: { value: 1 },
      uProgress:  { value: 0 },
    },
    vertexShader: FIREWORK_VERTEX,
    // 8-ray sparkle star pattern — matches real firework star shape
    fragmentShader: `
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
    `,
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
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
  camera.position.set(0, 2.2, 8.2);
  camera.lookAt(0, 2.3, 0);
  scene.add(camera);
  const fireworks = [];

  // 树绕 y=2 的中心做 3D 翻转,避免树根被甩出画面;树自身的缓慢自转在 group 上
  const pivot = new THREE.Group();
  pivot.position.set(0, 2, 0);
  scene.add(pivot);
  const group = new THREE.Group();
  group.position.set(0, -2, 0);
  pivot.add(group);

  const galaxy = createGalaxy();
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
    treeSize[i] = size;
    treeAlpha[i] = alpha;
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
    } else if (kind < 0.11) {
      treeAccent[i] = 1;
      const t = Math.random();
      const a = t * 14 * Math.PI;
      const r = (1 - t) * TREE_R * 1.02 + 0.08;
      treePos[i3] = Math.cos(a) * r;
      treePos[i3 + 1] = FOLIAGE_BASE + t * (TREE_H - FOLIAGE_BASE);
      treePos[i3 + 2] = Math.sin(a) * r;
      setTree(i, pick(LIGHT_COLORS), rand(0.6, 0.95), 0.9);
    } else if (kind < 0.125) {
      treeAccent[i] = 1;
      layeredTreePos(i3, 0.05, 1);
      setTree(i, pick(ORNAMENT_COLORS), rand(0.8, 1.15), 0.95);
    } else {
      const depth = Math.random() < 0.75 ? rand(0.85, 1) : rand(0.3, 0.85);
      const giftPoint = i % 30 === 0;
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
  for (let i = 0; i < N_PARTICLES; i++) geo.attributes.aPhase.array[i] = Math.random();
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
  const aura = makeGlow(0x2bd45a, 0, 2.3, 0, 6.5, 6.5);
  const snowFloor = makeGlow(0xbfe4ff, 0, 0.35, 0, 7, 1.5);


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
    explosionTarget = value;
  }

  // 烟花主题配色方案:每次随机一个主题
  const FW_THEMES = [
    ["#ffe94d", "#ffb300", "#fff5a0", "#ffcc00"],   // 金色
    ["#ff5577", "#ff99bb", "#ff2255", "#ffddee"],   // 玫瑰
    ["#44eeff", "#00bbdd", "#aaf8ff", "#0088cc"],   // 冰蓝
    ["#cc55ff", "#ee88ff", "#ff33dd", "#ddaaff"],   // 紫粉
    ["#55ff99", "#00dd66", "#aaffcc", "#00ffaa"],   // 翠绿
    ["#ff8800", "#ffcc44", "#ff5500", "#ffdd99"],   // 橙焰
    ["#ffffff", "#ddeeff", "#aaccff", "#ffeecc"],   // 银白
  ];

  function launchFirework() {
    if (uTarget !== 1 || fireworks.length >= 6) return;
    const count = 340;
    const geometry = makePointGeometry(count);
    const positions = geometry.attributes.position.array;
    const colors = geometry.attributes.color.array;
    const sizes = geometry.attributes.aSize.array;
    const alpha = geometry.attributes.aAlpha.array;
    const velocity = new Float32Array(count * 3);
    const phases = geometry.attributes.aPhase.array;

    const theme = FW_THEMES[Math.floor(Math.random() * FW_THEMES.length)];
    const palette = theme.map((c) => new THREE.Color(c));
    const white = new THREE.Color("#ffffff");

    // 靠近镜头,粒子显示更大;高度偏上方
    const depth = 3.5;
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * depth;
    const cx = rand(-0.55, 0.55) * halfHeight * camera.aspect;
    const cy = rand(0.48, 0.88) * halfHeight;   // 画面上半部分
    const center = [cx, cy, -depth];

    for (let index = 0; index < count; index++) {
      const offset = index * 3;
      phases[index] = Math.random();

      // 前 10 个粒子是明亮的核心闪光粒子(速度极慢,超大)
      if (index < 10) {
        velocity[offset] = rand(-0.1, 0.1);
        velocity[offset + 1] = rand(-0.1, 0.1);
        velocity[offset + 2] = 0;
        positions.set(center, offset);
        colors.set([white.r, white.g, white.b], offset);
        sizes[index] = rand(1.0, 1.8);
        alpha[index] = 1;
        continue;
      }

      // 其余粒子:球形爆炸,带轻微上扬
      const angle = rand(0, Math.PI * 2);
      const cosTheta = rand(-1, 1);
      const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));

      // 分层速度:快粒子拉出长弧,慢粒子近处密集
      const speedBand = Math.random();
      const speed = speedBand < 0.3
        ? rand(0.4, 1.2)   // 慢:核心密集火花
        : speedBand < 0.8
          ? rand(1.5, 3.2)  // 中:主弧线
          : rand(3.0, 4.8); // 快:长拖尾

      velocity[offset]     = Math.cos(angle) * sinTheta * speed;
      velocity[offset + 1] = cosTheta * speed + rand(0.1, 0.4); // 轻微上扬
      velocity[offset + 2] = Math.sin(angle) * sinTheta * speed * 0.25;

      positions.set(center, offset);

      // 颜色:70% 主题色,15% 白色闪光,15% 第二主题色
      const rnd = Math.random();
      const color = rnd < 0.15 ? white : pick(palette);
      colors.set([color.r, color.g, color.b], offset);

      // 粒子大小分布:大中小混合,快粒子更细(拖尾感)
      sizes[index] = speed > 3.0
        ? rand(0.1, 0.22)   // 快速细长粒子
        : rand(0.28, 0.65); // 主体大粒子
      alpha[index] = 1;
    }

    const material = makeFireworkMaterial();
    material.depthTest = false;
    material.uniforms.uPixelRatio.value = renderer.getPixelRatio();
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = 20;
    camera.add(points);
    fireworks.push({ points, velocity, age: 0, duration: 3.8 });
  }

  function removeFirework(index) {
    const firework = fireworks[index];
    camera.remove(firework.points);
    firework.points.geometry.dispose();
    firework.points.material.dispose();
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
      const firework = fireworks[index];
      firework.age += dt;
      const dur = firework.duration ?? 3.8;
      if (firework.age >= dur) {
        removeFirework(index);
        continue;
      }
      const t = firework.age / dur; // 0→1
      const positions = firework.points.geometry.attributes.position;
      // 空气阻力:速度随时间衰减
      const drag = Math.exp(-dt * 1.1);
      for (let offset = 0; offset < positions.array.length; offset += 3) {
        firework.velocity[offset]     *= drag;
        firework.velocity[offset + 2] *= drag;
        firework.velocity[offset + 1] = firework.velocity[offset + 1] * drag - 1.2 * dt;
        positions.array[offset]     += firework.velocity[offset] * dt;
        positions.array[offset + 1] += firework.velocity[offset + 1] * dt;
        positions.array[offset + 2] += firework.velocity[offset + 2] * dt;
      }
      positions.needsUpdate = true;
      // 淡出曲线:前 15% 保持全亮,之后平滑衰减到 0
      const fadeIn = Math.min(1, t / 0.15);
      const fadeOut = t < 0.15 ? 1.0 : Math.max(0, 1 - (t - 0.15) / 0.85);
      firework.points.material.uniforms.uOpacity.value = fadeIn * fadeOut * fadeOut;
      firework.points.material.uniforms.uTime.value = timeSec;
    }
    u += (uTarget - u) * Math.min(1, dt * 2.2);
    explosion += (explosionTarget - explosion) * Math.min(1, dt * 12);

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
    group.scale.setScalar(1 + explosion * morph * 0.08);
    for (let p = 0; p < N_PARTICLES; p++) {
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
      // 彩色装饰点按手掌张开程度持续向外炸开
      const burst = accent * explosion * 4.5;
      const burstX = tx / radial * burst;
      const burstY = (ty - 2) / radial * burst;
      const burstZ = tz / radial * burst;
      const particleEase = accent ? Math.min(1, dt * 14) : k;
      pos[i3] += (tx + flowX + burstX - pos[i3]) * particleEase;
      pos[i3 + 1] += (ty + flowY + burstY - pos[i3 + 1]) * particleEase;
      pos[i3 + 2] += (tz + flowZ + burstZ - pos[i3 + 2]) * particleEase;
      col[i3] = galaxyCol[i3] + (treeCol[i3] - galaxyCol[i3]) * u;
      col[i3 + 1] = galaxyCol[i3 + 1] + (treeCol[i3 + 1] - galaxyCol[i3 + 1]) * u;
      col[i3 + 2] = galaxyCol[i3 + 2] + (treeCol[i3 + 2] - galaxyCol[i3 + 2]) * u;
      size[p] = galaxySize[p] + (treeSize[p] - galaxySize[p]) * u;
      size[p] *= 1 + accent * explosion * 3.2;
      alpha[p] = galaxyAlpha[p] + (treeAlpha[p] - galaxyAlpha[p]) * u;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.attributes.aSize.needsUpdate = true;
    geo.attributes.aAlpha.needsUpdate = true;

    const treeVisible = THREE.MathUtils.smoothstep(u, 0.3, 1);

    star.visible = treeVisible > 0.01;
    star.rotation.z = Math.sin(timeSec * 0.8) * 0.18;
    star.rotation.y = -group.rotation.y;
    star.scale.setScalar(treeVisible * 0.72 * (1 + 0.04 * Math.sin(timeSec * 3)));
    glow.material.opacity = 0.55 * treeVisible * (0.85 + 0.15 * Math.sin(timeSec * 2.5));
    glow.material.rotation += dt * 0.15;
    aura.material.opacity = 0.14 * treeVisible;
    snowFloor.material.opacity = 0.22 * treeVisible;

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
      2.2 + Math.sin(timeSec * 0.037) * 0.8 * g,
      8.2 - 1.0 * g + Math.sin(timeSec * 0.021) * 2.0 * g
    );
    camera.lookAt(0, 2.3, -6 * g);
    galaxy.setView(shown.q);
    galaxy.setExplosion(explosion);
    galaxy.update(dt, g);
  }

  function render(dt) {
    update(dt);
    for (const m of [mat, snowMat, starMat]) m.uniforms.uTime.value = timeSec;
    renderer.render(scene, camera);
  }

  // 自适应取景:根据屏幕宽高比调整视场角,保证整棵树(含树顶星)始终完整可见
  const FIT_H = 3.15;
  const FIT_R = 2.15;
  const CAM_DIST = 8.2;
  function resize(w, h) {
    const pr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    const a = Math.max(0.2, w / h);
    const fovV = (2 * Math.atan(FIT_H / CAM_DIST) * 180) / Math.PI;
    const fovH = (2 * Math.atan(FIT_R / (CAM_DIST * a)) * 180) / Math.PI;
    camera.fov = Math.max(26, Math.min(85, Math.max(fovV, fovH)));
    camera.aspect = a;
    camera.updateProjectionMatrix();
    for (const m of [mat, snowMat]) m.uniforms.uPixelRatio.value = pr;
    galaxy.setPixelRatio(pr);
  }

  return {
    render,
    resize,
    rotateBy,
    resetView,
    setExplosion,
    launchFirework,
    setMode: (m) => {
      const nextTarget = m === "tree" ? 1 : 0;
      if (nextTarget !== uTarget) resetView();
      uTarget = nextTarget;
      if (nextTarget === 0) {
        while (fireworks.length) removeFirework(fireworks.length - 1);
      }
      hooks.onMode?.(m);
    },
  };
}
