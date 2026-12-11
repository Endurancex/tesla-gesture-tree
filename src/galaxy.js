// 银河形态:占满画面的大型旋涡星系(四条旋臂、亮核、暗尘埃带、粉色星云),
// 主星系占据画面中央，整体缓慢自转，镜头在其中缓慢推拉漂移。
import * as THREE from "three";

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const normal = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(TAU * Math.random());
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// R 半径, arms 旋臂数, wind 缠绕度, h 盘面指数标长, thick 盘厚占比, size 星点大小系数
const MAIN = { R: 19, arms: 4, wind: 3.2, h: 6.5, thick: 0.03, size: 1, inner: "#fff0d6", outer: "#8cb8ff" };

const armAngle = (p, arm, r) => (arm * TAU) / p.arms + p.wind * Math.log(1 + r / (0.12 * p.R));

function makeStarMaterial(blending) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uOpacity: { value: 0 },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = min(aSize * uPixelRatio * (220.0 / -mv.z), 14.0 * uPixelRatio);
        gl_Position = projectionMatrix * mv;
        vColor = aColor;
        float twinkle = 1.0 - smoothstep(0.3, 0.6, aSize) * 0.35 * (0.5 + 0.5 * sin(uTime * 2.3 + aPhase * 40.0));
        vAlpha = aAlpha * uOpacity * twinkle;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        gl_FragColor = vec4(vColor, exp(-d * d * 20.0) * step(d, 0.5) * vAlpha);
      }
    `,
  });
}

function buildStars(n, fill, blending = THREE.AdditiveBlending) {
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
  const points = new THREE.Points(geo, makeStarMaterial(blending));
  points.frustumCulled = false;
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
      s.x = normal() * p.R * 0.09;
      s.z = normal() * p.R * 0.09;
      s.y = normal() * p.R * 0.05;
      s.color.copy(cBulge).lerp(cIn, Math.random() * 0.5);
      s.size = rand(0.15, 0.4) * p.size;
      s.alpha = 0.2;
      return;
    }
    const r = -p.h * Math.log(1 - Math.random() * norm);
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
    s.alpha = diffuse ? 0.3 : rand(0.45, 0.85);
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
    const r = p.R * rand(0.14, 0.8);
    const a = armAngle(p, Math.floor(Math.random() * p.arms), r) - 0.2 + normal() * 0.06;
    s.x = Math.cos(a) * r;
    s.z = Math.sin(a) * r;
    s.y = normal() * 0.02 * p.R;
    s.color.copy(cDust);
    s.size = rand(0.5, 1.1) * p.size;
    s.alpha = 0.16;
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
    s.alpha = 0.2;
  };
}

function skyFill(s) {
  s.x = rand(-70, 70);
  s.y = rand(-40, 50);
  s.z = rand(-90, -28);
  s.color.set(pick(["#ffffff", "#dfe8ff", "#ffeedd", "#c4d4ff"]));
  const bright = Math.random() < 0.03;
  s.size = bright ? rand(0.45, 0.75) : rand(0.1, 0.28);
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

export function createGalaxy() {
  const root = new THREE.Group();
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
    parent.add(pts);
    points.push(pts);
    return pts;
  }

  function addGalaxy(p, position, tilt, counts, spin) {
    // rig 绕星系中心做视角翻转,holder 保持原有的倾斜
    const rig = new THREE.Group();
    rig.position.set(...position);
    const holder = new THREE.Group();
    holder.rotation.set(...tilt);
    rig.add(holder);
    const spinner = new THREE.Group();
    holder.add(spinner);
    const body = addPoints(spinner, buildStars(counts.stars, spiralFill(p)), 2);
    if (counts.halo) addPoints(spinner, buildStars(counts.halo, haloFill(p)), 2);
    if (counts.dust) addPoints(spinner, buildStars(counts.dust, dustFill(p), THREE.NormalBlending), 3);
    spinners.push({ spinner, spin });
    root.add(rig);
    return { rig, holder, spinner, body };
  }

  const main = addGalaxy(MAIN, [0, 2, -14], [0.85, 0, 0.25], { stars: 130000, halo: 6000, dust: 12000 }, 0.05);

  // 旋臂上的大片彩色星云与明亮的星系核
  const cNebula = ["#b5bfff", "#8a6bff", "#4fb6ff"].map((c) => new THREE.Color(c));
  for (let i = 0; i < 36; i++) {
    const r = MAIN.R * rand(0.3, 0.95);
    const a = armAngle(MAIN, Math.floor(Math.random() * MAIN.arms), r) + normal() * 0.1;
    addSprite(main.spinner, glow, [Math.cos(a) * r, normal() * 0.15, Math.sin(a) * r], MAIN.R * rand(0.12, 0.28), pick(cNebula), rand(0.05, 0.1), THREE.AdditiveBlending, 1);
  }
  addSprite(main.spinner, glow, [0, 0, 0], MAIN.R * 0.5, new THREE.Color("#ffbe7a"), 0.28, THREE.AdditiveBlending, 4);
  addSprite(main.spinner, glow, [0, 0, 0], MAIN.R * 0.14, new THREE.Color("#fff2dd"), 0.32, THREE.AdditiveBlending, 4);

  // 远景只保留随机点状星空，不再放固定的小椭圆星系。

  const sky = addPoints(root, buildStars(7000, skyFill), 0);

  let time = 0;
  let explosion = 0;
  let explosionTarget = 0;

  return {
    root,
    update(dt, visibility) {
      time += dt;
      explosion += (explosionTarget - explosion) * Math.min(1, dt * 12);
      root.visible = visibility > 0.005;
      if (!root.visible) return;
      for (const { spinner, spin } of spinners) spinner.rotation.y += spin * dt * (1 + explosion * 2.5);
      sky.rotation.z += (0.003 + explosion * 0.018) * dt;
      main.holder.scale.setScalar((0.85 + 0.15 * visibility) * (1 + explosion * 2.8));
      for (const pts of points) {
        pts.material.uniforms.uTime.value = time;
        pts.material.uniforms.uOpacity.value = visibility;
      }
      for (const s of sprites) s.material.opacity = s.userData.base * visibility / (1 + explosion * 1.5);
      root.scale.setScalar(1 + explosion * 2.2);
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
