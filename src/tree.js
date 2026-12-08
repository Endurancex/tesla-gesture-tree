// 粒子圣诞树渲染(Three.js + 自定义点着色器)
import * as THREE from "three";

const N_PARTICLES = 3600;
const N_SNOW = 450;
const TREE_H = 3.4;
const TREE_R = 1.55;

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
        gl_PointSize = aSize * uPixelRatio * (190.0 / -mv.z);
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

function makeGlowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,220,130,1)");
  g.addColorStop(0.25, "rgba(255,190,90,0.55)");
  g.addColorStop(1, "rgba(255,170,60,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export function createTreeScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 60);
  camera.position.set(0, 1.9, 7.4);
  camera.lookAt(0, 1.6, 0);

  const group = new THREE.Group();
  scene.add(group);

  // ---------- 粒子数据:两套目标位形(圣诞树 / 银河) ----------
  const treePos = new Float32Array(N_PARTICLES * 3);
  const galaxyPos = new Float32Array(N_PARTICLES * 3);
  const treeCol = new Float32Array(N_PARTICLES * 3);
  const galaxyCol = new Float32Array(N_PARTICLES * 3);
  const sizes = new Float32Array(N_PARTICLES);
  const phases = new Float32Array(N_PARTICLES);
  const vel = new Float32Array(N_PARTICLES * 3); // 烟花爆发速度

  const cGreen1 = new THREE.Color("#0b3d24");
  const cGreen2 = new THREE.Color("#3ee27c");
  const cGold = new THREE.Color("#ffd166");
  const cRed = new THREE.Color("#ef476f");
  const cBlue = new THREE.Color("#4cc9f0");
  const cWhite = new THREE.Color("#eaf6ff");
  const cPurple = new THREE.Color("#9d8dff");

  for (let i = 0; i < N_PARTICLES; i++) {
    // -- 圣诞树:螺旋枝 + 锥体填充,部分粒子作为装饰球 --
    const isOrnament = Math.random() < 0.14;
    const t = Math.random(); // 0 底部 → 1 顶部
    const y = t * TREE_H;
    const rBase = (1 - t) * TREE_R;
    const angle = t * 10 * Math.PI + Math.random() * 0.9;
    let rr = rBase * (0.8 + 0.35 * Math.sin(angle * 3 + i));
    if (isOrnament) rr = rBase * 1.04 + 0.04;

    treePos[i * 3] = Math.cos(angle) * rr + (Math.random() - 0.5) * 0.24;
    treePos[i * 3 + 1] = y + (Math.random() - 0.5) * 0.06;
    treePos[i * 3 + 2] = Math.sin(angle) * rr + (Math.random() - 0.5) * 0.24;

    // -- 银河:螺旋盘 + 少量光晕 --
    const halo = Math.random() < 0.2;
    let gx, gy, gz;
    if (halo) {
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      const rad = 2.4 + Math.random() * 1.6;
      gx = rad * Math.sin(ph) * Math.cos(th);
      gy = rad * Math.cos(ph) * 0.6 + 1.6;
      gz = rad * Math.sin(ph) * Math.sin(th);
    } else {
      const rad = Math.sqrt(Math.random()) * 3.6;
      const a = rad * 2.1 + Math.random() * 0.6;
      gx = Math.cos(a) * rad;
      gz = Math.sin(a) * rad;
      gy = (Math.random() - 0.5) * 0.9 * Math.max(0.15, 1 - rad / 4) + 1.6;
    }
    galaxyPos[i * 3] = gx;
    galaxyPos[i * 3 + 1] = gy;
    galaxyPos[i * 3 + 2] = gz;

    // -- 颜色 --
    const ct = new THREE.Color();
    const cg = new THREE.Color();
    if (isOrnament) {
      ct.copy([cGold, cRed, cBlue, cWhite][Math.floor(Math.random() * 4)]);
      cg.copy(ct);
    } else {
      ct.copy(cGreen1).lerp(cGreen2, t * (0.6 + Math.random() * 0.4));
      cg.copy(cBlue).lerp(cWhite, Math.random() * 0.6).lerp(cPurple, Math.random() * 0.25);
    }
    treeCol[i * 3] = ct.r;
    treeCol[i * 3 + 1] = ct.g;
    treeCol[i * 3 + 2] = ct.b;
    galaxyCol[i * 3] = cg.r;
    galaxyCol[i * 3 + 1] = cg.g;
    galaxyCol[i * 3 + 2] = cg.b;

    sizes[i] = isOrnament ? 0.7 + Math.random() * 0.6 : 0.22 + Math.random() * 0.5;
    phases[i] = Math.random();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(treePos.slice(), 3));
  geo.setAttribute("color", new THREE.BufferAttribute(treeCol.slice(), 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

  const mat = makePointsMaterial();
  const points = new THREE.Points(geo, mat);
  group.add(points);

  // ---------- 树顶星 + 光晕 ----------
  const star = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.3, 0),
    new THREE.MeshBasicMaterial({ color: 0xffd166 })
  );
  star.position.set(0, TREE_H + 0.38, 0);
  group.add(star);

  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: makeGlowTexture(),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  glow.position.copy(star.position);
  glow.scale.setScalar(2.4);
  group.add(glow);

  // ---------- 雪花 ----------
  const snowGeo = new THREE.BufferGeometry();
  const snowPos = new Float32Array(N_SNOW * 3);
  const snowSpeed = new Float32Array(N_SNOW);
  const snowSizes = new Float32Array(N_SNOW);
  const snowPhases = new Float32Array(N_SNOW);
  for (let i = 0; i < N_SNOW; i++) {
    snowPos[i * 3] = (Math.random() - 0.5) * 15;
    snowPos[i * 3 + 1] = Math.random() * 9 - 1;
    snowPos[i * 3 + 2] = (Math.random() - 0.5) * 15;
    snowSpeed[i] = 0.35 + Math.random() * 0.8;
    snowSizes[i] = 0.3 + Math.random() * 0.7;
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

    const pos = geo.attributes.position.array;
    const col = geo.attributes.color.array;
    const k = Math.min(1, dt * 6);
    for (let i = 0; i < N_PARTICLES * 3; i++) {
      const target = galaxyPos[i] + (treePos[i] - galaxyPos[i]) * u;
      pos[i] += (target - pos[i]) * k + vel[i] * dt;
      vel[i] *= Math.exp(-2.5 * dt);
      col[i] = galaxyCol[i] + (treeCol[i] - galaxyCol[i]) * u;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;

    star.visible = u > 0.15;
    star.rotation.y += dt * 2;
    const pulse = 1 + 0.12 * Math.sin(timeSec * 4);
    star.scale.setScalar((0.55 + 0.45 * u) * pulse);
    glow.material.opacity = (0.2 + 0.6 * u) * (0.8 + 0.2 * Math.sin(timeSec * 3.5));

    const sp = snowGeo.attributes.position.array;
    for (let i = 0; i < N_SNOW; i++) {
      sp[i * 3 + 1] -= snowSpeed[i] * dt;
      if (sp[i * 3 + 1] < -1.5) sp[i * 3 + 1] = 8.5;
    }
    snowGeo.attributes.position.needsUpdate = true;
  }

  function burst() {
    const pos = geo.attributes.position.array;
    for (let i = 0; i < N_PARTICLES; i++) {
      const dx = pos[i * 3];
      const dy = pos[i * 3 + 1] - 1.7;
      const dz = pos[i * 3 + 2];
      const len = Math.hypot(dx, dy, dz) || 1;
      const s = 5 + Math.random() * 9;
      vel[i * 3] += (dx / len) * s + (Math.random() - 0.5) * 2;
      vel[i * 3 + 1] += (dy / len) * s + Math.random() * 2.5;
      vel[i * 3 + 2] += (dz / len) * s + (Math.random() - 0.5) * 2;
    }
  }

  function render(dt) {
    update(dt);
    mat.uniforms.uTime.value = timeSec;
    snowMat.uniforms.uTime.value = timeSec;
    renderer.render(scene, camera);
  }

  // 自适应取景:根据屏幕宽高比调整视场角,保证整棵树(含树顶星)始终完整可见
  const FIT_H = 2.45; // 树高一半 + 树顶星 + 余量
  const FIT_R = 1.75; // 树半径 + 余量
  const CAM_DIST = 7.4;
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
