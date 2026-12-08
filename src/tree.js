// 粒子圣诞树渲染(Three.js + 自定义点着色器)
import * as THREE from "three";

const N_PARTICLES = 8000; // 粒子总数(车机 AMD Ryzen 轻松带动)
const N_SNOW = 550;
const TREE_H = 4.2;
const TREE_R = 2.0;
const LAYERS = 5; // 分层裙摆,更像真实圣诞树

function makePointsMaterial() {
  return new THREE.ShaderMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    },
    vertexShader: `
      attribute float aSize;
      attribute float aPhase;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vPhase;
      void main() {
        vColor = color;
        vPhase = aPhase;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * uPixelRatio * (200.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vColor;
      varying float vPhase;
      void main() {
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv);
        float alpha = smoothstep(0.5, 0.1, d);
        float tw = 0.72 + 0.28 * sin(uTime * 1.6 + vPhase * 6.28318);
        gl_FragColor = vec4(vColor, alpha * tw);
      }
    `,
  });
}

function makeRadialTexture(stops) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [pos, color] of stops) g.addColorStop(pos, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export function createTreeScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 60);
  camera.position.set(0, 2.1, 8.2);
  camera.lookAt(0, 1.9, 0);

  const group = new THREE.Group();
  scene.add(group);

  // ---------- 粒子数据 ----------
  const treePos = new Float32Array(N_PARTICLES * 3);
  const galaxyPos = new Float32Array(N_PARTICLES * 3);
  const treeCol = new Float32Array(N_PARTICLES * 3);
  const galaxyCol = new Float32Array(N_PARTICLES * 3);
  const baseSizes = new Float32Array(N_PARTICLES);
  const phases = new Float32Array(N_PARTICLES);
  const vel = new Float32Array(N_PARTICLES * 3); // 烟花速度
  const energy = new Float32Array(N_PARTICLES); // 烟花能量(0..1)
  const burstColors = []; // 每个粒子的烟花颜色

  const cGreen1 = new THREE.Color("#0a3520");
  const cGreen2 = new THREE.Color("#3ee27c");
  const cGold = new THREE.Color("#ffd166");
  const cRed = new THREE.Color("#ef476f");
  const cBlue = new THREE.Color("#4cc9f0");
  const cSilver = new THREE.Color("#dce9ff");
  const cWhite = new THREE.Color("#eaf6ff");
  const cPurple = new THREE.Color("#9d8dff");
  const cTrunk1 = new THREE.Color("#6b4a26");
  const cTrunk2 = new THREE.Color("#8a6132");
  const cStrandWarm = new THREE.Color("#ffe9a8");
  const cStrandCool = new THREE.Color("#bfe8ff");

  const FIREWORK_COLORS = [
    cGold, cWhite, new THREE.Color("#ff5d73"), cBlue,
    cPurple, new THREE.Color("#ff9e4f"), cSilver,
  ];

  const rand = (a, b) => a + Math.random() * (b - a);

  // 分层圣诞树坐标:layer 层, tLocal 层内 0(底)→1(顶)
  function layeredTreePos(out, i3, flare = 0) {
    const t = Math.random();
    const layer = Math.min(LAYERS - 1, Math.floor(t * LAYERS));
    const tLocal = (t * LAYERS) % 1;
    const rLayer = (1 - layer / LAYERS) * TREE_R;
    const rr = rLayer * (1.28 - 1.0 * tLocal) + flare;
    const y = (layer + tLocal) * (TREE_H / LAYERS) + rand(-0.04, 0.04);
    const a = Math.random() * Math.PI * 2;
    out[i3] = Math.cos(a) * rr;
    out[i3 + 1] = y;
    out[i3 + 2] = Math.sin(a) * rr;
    return { t, rr };
  }

  for (let i = 0; i < N_PARTICLES; i++) {
    const i3 = i * 3;
    const kind = Math.random();
    const ct = new THREE.Color();
    let isLight = false;

    if (kind < 0.06) {
      // ---- 树干 ----
      const a = Math.random() * Math.PI * 2;
      const rad = 0.42 * Math.sqrt(Math.random());
      treePos[i3] = Math.cos(a) * rad;
      treePos[i3 + 1] = rand(0, 0.62);
      treePos[i3 + 2] = Math.sin(a) * rad;
      ct.copy(cTrunk1).lerp(cTrunk2, Math.random());
      baseSizes[i] = rand(0.5, 0.8);
    } else if (kind < 0.18) {
      // ---- 螺旋灯带 ----
      const t = Math.random();
      const y = t * TREE_H;
      const rBase = (1 - t) * TREE_R;
      const a = t * 16 * Math.PI + rand(-0.25, 0.25);
      treePos[i3] = Math.cos(a) * rBase * 0.92;
      treePos[i3 + 1] = y;
      treePos[i3 + 2] = Math.sin(a) * rBase * 0.92;
      ct.copy(Math.random() < 0.5 ? cStrandWarm : cStrandCool);
      baseSizes[i] = rand(1.0, 1.9);
      isLight = true;
    } else if (kind < 0.30) {
      // ---- 装饰球(贴在层表面) ----
      layeredTreePos(treePos, i3, 0.04);
      ct.copy([cGold, cRed, cBlue, cSilver][Math.floor(Math.random() * 4)]);
      baseSizes[i] = rand(0.85, 1.5);
    } else {
      // ---- 树体(表面为主 + 少量内部填充) ----
      layeredTreePos(treePos, i3, 0);
      const t = treePos[i3 + 1] / TREE_H;
      ct.copy(cGreen1).lerp(cGreen2, t * rand(0.55, 1.0));
      baseSizes[i] = rand(0.26, 0.62);
    }

    // ---- 银河分布:螺旋盘 + 光晕 ----
    const halo = Math.random() < 0.2;
    let gx, gy, gz;
    if (halo) {
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      const rad = rand(2.8, 4.6);
      gx = rad * Math.sin(ph) * Math.cos(th);
      gy = rad * Math.cos(ph) * 0.6 + 1.9;
      gz = rad * Math.sin(ph) * Math.sin(th);
    } else {
      const rad = Math.sqrt(Math.random()) * 4.3;
      const a = rad * 2.1 + Math.random() * 0.6;
      gx = Math.cos(a) * rad;
      gz = Math.sin(a) * rad;
      gy = (Math.random() - 0.5) * 1.0 * Math.max(0.15, 1 - rad / 4.5) + 1.9;
    }
    galaxyPos[i3] = gx;
    galaxyPos[i3 + 1] = gy;
    galaxyPos[i3 + 2] = gz;

    // ---- 银河颜色(灯带粒子在银河里也保持亮色) ----
    const cg = new THREE.Color();
    if (isLight) cg.copy(ct);
    else cg.copy(cBlue).lerp(cWhite, Math.random() * 0.6).lerp(cPurple, Math.random() * 0.25);

    treeCol[i3] = ct.r; treeCol[i3 + 1] = ct.g; treeCol[i3 + 2] = ct.b;
    galaxyCol[i3] = cg.r; galaxyCol[i3 + 1] = cg.g; galaxyCol[i3 + 2] = cg.b;
    burstColors.push(FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)]);
    phases[i] = Math.random();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(treePos.slice(), 3));
  geo.setAttribute("color", new THREE.BufferAttribute(treeCol.slice(), 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(baseSizes.slice(), 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

  const mat = makePointsMaterial();
  const points = new THREE.Points(geo, mat);
  group.add(points);

  // ---------- 树顶星 + 光晕 ----------
  const star = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.42, 0),
    new THREE.MeshBasicMaterial({ color: 0xffd166 })
  );
  star.position.set(0, TREE_H + 0.45, 0);
  group.add(star);

  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: makeRadialTexture([
        [0, "rgba(255,224,140,1)"],
        [0.25, "rgba(255,196,96,0.55)"],
        [1, "rgba(255,180,70,0)"],
      ]),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  glow.position.copy(star.position);
  glow.scale.setScalar(3.4);
  group.add(glow);

  // ---------- 烟花闪光 ----------
  const flash = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: makeRadialTexture([
        [0, "rgba(255,255,255,1)"],
        [0.3, "rgba(255,255,255,0.65)"],
        [1, "rgba(255,255,255,0)"],
      ]),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  flash.visible = false;
  group.add(flash);

  // ---------- 雪花 ----------
  const snowGeo = new THREE.BufferGeometry();
  const snowPos = new Float32Array(N_SNOW * 3);
  const snowSpeed = new Float32Array(N_SNOW);
  const snowSizes = new Float32Array(N_SNOW);
  const snowPhases = new Float32Array(N_SNOW);
  for (let i = 0; i < N_SNOW; i++) {
    snowPos[i * 3] = (Math.random() - 0.5) * 17;
    snowPos[i * 3 + 1] = Math.random() * 9.5 - 1;
    snowPos[i * 3 + 2] = (Math.random() - 0.5) * 17;
    snowSpeed[i] = rand(0.35, 1.15);
    snowSizes[i] = rand(0.35, 1.1);
    snowPhases[i] = Math.random();
  }
  snowGeo.setAttribute("position", new THREE.BufferAttribute(snowPos, 3));
  snowGeo.setAttribute(
    "color",
    new THREE.BufferAttribute(new Float32Array(N_SNOW * 3).fill(0.82), 3)
  );
  snowGeo.setAttribute("aSize", new THREE.BufferAttribute(snowSizes, 1));
  snowGeo.setAttribute("aPhase", new THREE.BufferAttribute(snowPhases, 1));
  const snowMat = makePointsMaterial();
  const snow = new THREE.Points(snowGeo, snowMat);
  scene.add(snow);

  // ---------- 状态 ----------
  let u = 1; // 1=圣诞树 0=银河
  let uTarget = 1;
  let rotVel = 0;
  let timeSec = 0;
  let dragLast = null;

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
    rotVel += (e.clientX - dragLast[0]) * 0.004;
    dragLast = [e.clientX, e.clientY];
  });
  const endDrag = () => {
    dragLast = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  function update(dt) {
    timeSec += dt;
    u += (uTarget - u) * Math.min(1, dt * 3.5);
    rotVel *= Math.exp(-3 * dt);
    group.rotation.y += (0.2 + rotVel) * dt;

    // 烟花能量衰减 + 重力
    for (let p = 0; p < N_PARTICLES; p++) {
      const e = energy[p];
      if (e > 0.003) {
        energy[p] = e * Math.exp(-1.6 * dt);
        vel[p * 3 + 1] -= 5.5 * dt; // 重力
      }
    }

    const pos = geo.attributes.position.array;
    const col = geo.attributes.color.array;
    const sizeAttr = geo.attributes.aSize.array;
    const k = Math.min(1, dt * 6);
    const vDecay = Math.exp(-2.2 * dt);
    for (let p = 0; p < N_PARTICLES; p++) {
      const i3 = p * 3;
      // 位置:向目标形态插值 + 烟花速度
      pos[i3] += (galaxyPos[i3] + (treePos[i3] - galaxyPos[i3]) * u - pos[i3]) * k + vel[i3] * dt;
      pos[i3 + 1] += (galaxyPos[i3 + 1] + (treePos[i3 + 1] - galaxyPos[i3 + 1]) * u - pos[i3 + 1]) * k + vel[i3 + 1] * dt;
      pos[i3 + 2] += (galaxyPos[i3 + 2] + (treePos[i3 + 2] - galaxyPos[i3 + 2]) * u - pos[i3 + 2]) * k + vel[i3 + 2] * dt;
      vel[i3] *= vDecay;
      vel[i3 + 1] *= vDecay;
      vel[i3 + 2] *= vDecay;
      // 颜色:形态混合 + 烟花颜色按能量混入
      const e = energy[p];
      const bc = burstColors[p];
      col[i3] = galaxyCol[i3] + (treeCol[i3] - galaxyCol[i3]) * u + (bc.r - (galaxyCol[i3] + (treeCol[i3] - galaxyCol[i3]) * u)) * e;
      col[i3 + 1] = galaxyCol[i3 + 1] + (treeCol[i3 + 1] - galaxyCol[i3 + 1]) * u + (bc.g - (galaxyCol[i3 + 1] + (treeCol[i3 + 1] - galaxyCol[i3 + 1]) * u)) * e;
      col[i3 + 2] = galaxyCol[i3 + 2] + (treeCol[i3 + 2] - galaxyCol[i3 + 2]) * u + (bc.b - (galaxyCol[i3 + 2] + (treeCol[i3 + 2] - galaxyCol[i3 + 2]) * u)) * e;
      // 粒子在爆发中变大
      sizeAttr[p] = baseSizes[p] * (1 + 1.7 * e);
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.attributes.aSize.needsUpdate = true;

    // 树顶星
    star.visible = u > 0.15;
    star.rotation.y += dt * 2;
    const pulse = 1 + 0.12 * Math.sin(timeSec * 4);
    star.scale.setScalar((0.55 + 0.45 * u) * pulse);
    glow.material.opacity = (0.2 + 0.6 * u) * (0.8 + 0.2 * Math.sin(timeSec * 3.5));

    // 烟花闪光衰减
    if (flash.visible) {
      flash.material.opacity *= Math.exp(-3.2 * dt);
      flash.scale.setScalar(flash.scale.x + dt * 11);
      if (flash.material.opacity < 0.02) flash.visible = false;
    }

    // 雪花
    const sp = snowGeo.attributes.position.array;
    for (let i = 0; i < N_SNOW; i++) {
      sp[i * 3 + 1] -= snowSpeed[i] * dt;
      if (sp[i * 3 + 1] < -1.5) sp[i * 3 + 1] = 9;
    }
    snowGeo.attributes.position.needsUpdate = true;
  }

  function burst() {
    // 爆发中心 = 当前粒子质心,从质心向外爆开
    const pos = geo.attributes.position.array;
    let cx = 0, cy = 0, cz = 0;
    for (let p = 0; p < N_PARTICLES; p++) {
      cx += pos[p * 3];
      cy += pos[p * 3 + 1];
      cz += pos[p * 3 + 2];
    }
    cx /= N_PARTICLES; cy /= N_PARTICLES; cz /= N_PARTICLES;

    for (let p = 0; p < N_PARTICLES; p++) {
      const i3 = p * 3;
      const dx = pos[i3] - cx;
      const dy = pos[i3 + 1] - cy;
      const dz = pos[i3 + 2] - cz;
      const len = Math.hypot(dx, dy, dz) || 1;
      const s = rand(9, 24);
      vel[i3] = (dx / len) * s + rand(-1.5, 1.5);
      vel[i3 + 1] = (dy / len) * s + rand(0, 4);
      vel[i3 + 2] = (dz / len) * s + rand(-1.5, 1.5);
      energy[p] = 1;
    }
    flash.position.set(cx, cy, cz);
    flash.visible = true;
    flash.material.opacity = 0.95;
    flash.scale.setScalar(3);
  }

  function render(dt) {
    update(dt);
    mat.uniforms.uTime.value = timeSec;
    snowMat.uniforms.uTime.value = timeSec;
    renderer.render(scene, camera);
  }

  // 自适应取景:根据屏幕宽高比调整视场角,保证整棵树(含树顶星)始终完整可见
  const FIT_H = 2.75; // 树高一半 + 树顶星 + 余量
  const FIT_R = 2.15; // 树半径 + 余量
  const CAM_DIST = 8.2;
  function resize(w, h) {
    const pr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    const a = Math.max(0.2, w / h);
    const fovV = (2 * Math.atan(FIT_H / CAM_DIST) * 180) / Math.PI; // 高度方向所需
    const fovH = (2 * Math.atan(FIT_R / (CAM_DIST * a)) * 180) / Math.PI; // 宽度方向所需
    camera.fov = Math.max(26, Math.min(60, Math.max(fovV, fovH)));
    camera.aspect = a;
    camera.updateProjectionMatrix();
    mat.uniforms.uPixelRatio.value = pr;
    snowMat.uniforms.uPixelRatio.value = pr;
  }

  return {
    render,
    resize,
    burst,
    setMode: (m) => {
      uTarget = m === "tree" ? 1 : 0;
    },
  };
}
