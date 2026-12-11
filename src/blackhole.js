// 银河中心黑洞:一个面向相机的 billboard 四边形 + fragment 内逐像素光线步进。
// 每个像素发出一条相机光线,在黑洞局部坐标里用 Schwarzschild 近似的光线弯折
//   a = -1.5 * h^2 * p / r^5   (h = p x v 为角动量,事件视界半径 rs = 1)
// 逐步积分,于是:穿过视界的光线被吸收(中心全黑)、紧贴 r=1.5 的光线绕圈形成光子环、
// 吸积盘(y=0 平面)被弯折到球的上下方形成第二影像。
// 盘面:差速旋转的湍流条纹 + 多普勒增亮/变色 + 引力红移;两极可选细喷流。
// 思路借鉴 rantonels "Raymarching a black hole"(光线弯折公式)与 Interstellar Gargantua 类 WebGL 教程。
import * as THREE from "three";

// ---- 配色(集中在此,便于调) ----
// 只用 3 个锚点,全部取自银河现有色调(银河核心 #fff0d6、旋臂外缘/年轻星 #8cb8ff),
// 黑洞所有层(盘、光子环、透镜影像、薄雾、喷流)都从这三色取,不引入银河里没有的色相:
//   warm  暖白:盘内缘最亮处、光子环
//   mid   香槟淡金(低饱和过渡色):盘中段
//   cool  银河蓝:盘外缘(暗、渐隐)、喷流、多普勒"近侧"微偏
export const BH_COLORS = {
  warm: "#fff0d6",
  mid: "#d8c7a6",
  cool: "#8cb8ff",
};
// 多普勒:亮度不对称为主(g^N),色偏只占很小比例
const DOPPLER_BEAM = 2.4; // 亮度指数(越大两侧越不对称)
const DOPPLER_TINT = 0.12; // 色偏混合上限
const DISK_GAIN = 0.95; // 盘整体亮度(内缘最亮,向外按 (RIN/r)^2.3 快速衰减)

const hexVec = (h) => {
  const n = parseInt(h.slice(1), 16);
  return new THREE.Vector3((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};
const RB = 12; // 包围球半径(黑洞单位,视界=1)

export function createBlackHole({ steps = 72, jets = true } = {}) {
  const uniforms = {
    uM: { value: new THREE.Matrix3() }, // 视图空间 -> 黑洞局部
    uRo: { value: new THREE.Vector3() }, // 相机在黑洞局部的位置
    uCenterV: { value: new THREE.Vector3() },
    uHalf: { value: 1 },
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uSteps: { value: steps },
    uJet: { value: jets ? 1 : 0 },
    uBoost: { value: 0 }, // 放大(爆炸)时增亮
    uCWarm: { value: hexVec(BH_COLORS.warm) },
    uCMid: { value: hexVec(BH_COLORS.mid) },
    uCCool: { value: hexVec(BH_COLORS.cool) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    defines: { MAXS: 96, RB: RB.toFixed(1) },
    vertexShader: `
      uniform vec3 uCenterV;
      uniform float uHalf;
      varying vec3 vV;
      varying vec2 vUv;
      void main() {
        vUv = position.xy;
        vec3 pv = uCenterV + vec3(position.xy * uHalf, 0.0);
        vV = pv;
        gl_Position = projectionMatrix * vec4(pv, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform mat3 uM;
      uniform vec3 uRo;
      uniform float uTime, uOpacity, uSteps, uJet, uBoost;
      uniform vec3 uCWarm, uCMid, uCCool;
      varying vec3 vV;
      varying vec2 vUv;
      const float DBEAM = ${DOPPLER_BEAM.toFixed(2)};
      const float DTINT = ${DOPPLER_TINT.toFixed(2)};
      const float DGAIN = ${DISK_GAIN.toFixed(2)};
      const float PI = 3.14159265;
      const float RIN = 2.5;   // 吸积盘内缘
      const float ROUT = 8.0;  // 外缘

      float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      // 方位向周期噪声(避免 atan 接缝)
      float pn(vec2 p, float N) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float x0 = mod(i.x, N), x1 = mod(i.x + 1.0, N);
        float a = h21(vec2(x0, i.y)), b = h21(vec2(x1, i.y));
        float c = h21(vec2(x0, i.y + 1.0)), d = h21(vec2(x1, i.y + 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      // 三锚点色阶:t 小=外缘银河蓝(暗),t 大=内缘暖白
      vec3 ramp(float t) {
        vec3 c = mix(uCCool * 0.55, uCMid, smoothstep(0.0, 0.45, t));
        return mix(c, uCWarm, smoothstep(0.4, 0.95, t));
      }
      float streaks(float ang, float rr, float t) {
        float om = 1.9 / (rr * sqrt(rr));
        float a2 = ang - t * om;
        float s = 0.6 * pn(vec2(a2 / (2.0 * PI) * 32.0, rr * 5.0), 32.0)
                + 0.4 * pn(vec2(a2 / (2.0 * PI) * 96.0, rr * 14.0 + 3.0), 96.0);
        return s;
      }

      void main() {
        vec3 rd = normalize(uM * normalize(vV));
        vec3 ro = uRo;
        float b = dot(ro, rd);
        float c = dot(ro, ro) - float(RB) * float(RB);
        float disc = b * b - c;
        if (disc < 0.0) discard;
        float t0 = max(-b - sqrt(disc), 0.0);
        vec3 p = ro + rd * t0;
        vec3 v = rd;

        vec3 col = vec3(0.0);
        float acc = 0.0;       // 已被遮挡的不透明度
        float glowA = 0.0;     // 仅加亮(不遮挡)的部分
        vec3 pg = vec3(0.0);   // 光子环:只给最终逃逸的光线
        bool hit = false;
        float stepScale = 72.0 / max(uSteps, 8.0);
        // 盘面周期混合,避免差速剪切无限缠绕
        const float PER = 36.0;
        float t1 = mod(uTime, PER), t2 = mod(uTime + PER * 0.5, PER);
        float w1 = 0.5 - 0.5 * cos(2.0 * PI * t1 / PER);

        for (int i = 0; i < MAXS; i++) {
          if (float(i) >= uSteps) break;
          float r = length(p);
          if (r < 1.0) { hit = true; break; }
          if (r > float(RB) * 1.01 && dot(p, v) > 0.0) break;
          float dt = clamp(0.07 * (r - 0.9) + 0.05, 0.05, 1.3) * stepScale;
          vec3 h = cross(p, v);
          float h2 = dot(h, h);
          float r2 = r * r;
          v = normalize(v - 1.5 * h2 * p / (r2 * r2 * r) * dt);
          vec3 pn_ = p + v * dt;

          // 光子环:紧贴 r=1.5 的光线停留步数多 -> 细亮环
          float pr = exp(-pow((r - 1.5) * 14.0, 2.0));
          pg += (1.0 - acc) * uCWarm * pr * dt * 0.7;

          // 盘面薄雾:给吸积盘一点体积厚度
          float rxz = length(p.xz);
          if (rxz > RIN * 0.9 && rxz < ROUT) {
            float th = 0.1 + 0.05 * rxz;
            float dn = exp(-pow(p.y / th, 2.0));
            float tt = pow(RIN / rxz, 0.75);
            col += (1.0 - acc) * ramp(tt * 0.8) * dn * dt * 0.05 * pow(RIN / rxz, 1.6) * DGAIN;
          }

          // 穿过盘面平面
          if (p.y * pn_.y < 0.0) {
            vec3 q = mix(p, pn_, p.y / (p.y - pn_.y));
            float rr = length(q.xz);
            if (rr > RIN && rr < ROUT) {
              float ang = atan(q.z, q.x);
              float st = mix(streaks(ang, rr, t2), streaks(ang, rr, t1), w1);
              float vo = min(0.62, sqrt(0.5 / max(rr - 1.0, 0.5)));
              vec3 tang = vec3(-q.z, 0.0, q.x) / rr;
              float bd = vo * dot(tang, -v);        // 朝向相机的速度分量
              float g = sqrt(1.0 - vo * vo) / (1.0 - bd) * sqrt(max(1.0 - 1.0 / rr, 0.1));
              float T = pow(RIN / rr, 1.0);
              float inten = pow(g, DBEAM) * pow(RIN / rr, 2.3) * (0.3 + 1.3 * st) * DGAIN * 2.0;
              float edge = smoothstep(RIN, RIN + 0.3, rr) * (1.0 - smoothstep(ROUT - 3.5, ROUT, rr));
              float a = edge * clamp(0.3 + 0.9 * st, 0.0, 0.92);
              vec3 dc = ramp(T);
              float sh = clamp((g - 1.0) * 1.3, -1.0, 1.0);
              dc = mix(dc, sh > 0.0 ? mix(uCWarm, uCCool, 0.4) : uCMid * 0.8, abs(sh) * DTINT);
              col += (1.0 - acc) * a * dc * inten;
              acc += (1.0 - acc) * a;
            }
          }

          // 两极喷流
          if (uJet > 0.5) {
            float ay = abs(p.y);
            if (ay > 1.2) {
              float w = 0.12 + 0.035 * ay;
              float jd = exp(-dot(p.xz, p.xz) / (w * w)) * exp(-ay * 0.16);
              vec3 jc = uCCool * (1.0 - 0.4 * smoothstep(1.0, 9.0, ay));
              col += (1.0 - acc) * jc * jd * dt * 0.12;
              glowA += jd * dt * 0.02;
            }
          }
          p = pn_;
          if (acc > 0.985) break;
        }

        // 引力透镜下的背景星:只在偏折明显的光线上出现,形成爱因斯坦环状星点
        if (!hit) {
          col += pg;
          float defl = 1.0 - dot(v, rd);
          vec3 sd = v * 46.0;
          vec3 cell = floor(sd);
          float hs = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          vec3 fr = fract(sd) - 0.5;
          float star = step(0.9, hs) * exp(-dot(fr, fr) * 40.0) * smoothstep(0.004, 0.08, defl);
          col += (1.0 - acc) * vec3(0.9, 0.93, 1.0) * star * 0.9;
        }

        // 色调压缩:亮部泛白而不是截断
        col = (1.0 - exp(-col * (1.0 + uBoost * 0.3))) * (1.0 + uBoost * 0.15);
        float alpha = hit ? 1.0 : clamp(max(acc, max(glowA, dot(col, vec3(0.3, 0.5, 0.2)) * 0.6)), 0.0, 1.0);
        if (hit) alpha = 1.0;
        // 四边形外缘平滑归零,保证不出现方框边界(盘/光晕全部落在 0.8 以内)
        float fade = 1.0 - smoothstep(0.80, 0.97, length(vUv));
        gl_FragColor = vec4(col * uOpacity * fade, alpha * uOpacity * fade);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  const mv = new THREE.Matrix4();
  const tmp = new THREE.Vector3();
  mesh.onBeforeRender = (_r, _s, camera) => {
    mv.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
    const e = mv.elements;
    const sx = Math.hypot(e[0], e[1], e[2]) || 1;
    const cv = uniforms.uCenterV.value.set(e[12], e[13], e[14]);
    uniforms.uM.value.set(e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]).multiplyScalar(1 / sx);
    // 相机在局部(黑洞单位)= M * (-center) / sx
    tmp.copy(cv).negate().applyMatrix3(uniforms.uM.value).divideScalar(sx); // uM 为纯旋转
    uniforms.uRo.value.copy(tmp);
    const dU = cv.length() / sx;
    // 包围球在中心深度平面上的切线半宽;相机进入球内时铺满
    const half = dU > RB * 1.06 ? (RB * dU) / Math.sqrt(dU * dU - RB * RB) : 400;
    uniforms.uHalf.value = half * sx * 1.08;
  };

  return {
    mesh,
    uniforms,
    setSteps(n, jetOn) {
      uniforms.uSteps.value = n;
      uniforms.uJet.value = jetOn ? 1 : 0;
    },
  };
}
