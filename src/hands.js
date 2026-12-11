// MediaPipe 手势识别封装 —— 纯本地 WASM 推理,视频画面不上传
import {
  FilesetResolver,
  HandLandmarker,
} from "../vendor/mediapipe/vision_bundle.mjs";

const WASM_BASE = new URL("../vendor/mediapipe/wasm", import.meta.url).href;
// 模型源按顺序尝试:本地 → HF 国内镜像 → Google 官方 CDN
const MODEL_SOURCES = [
  new URL("../models/hand_landmarker.task", import.meta.url).href,
  "https://hf-mirror.com/litert-community/MediaPipe-HandLandmarker-Full/resolve/main/hand_landmarker.task",
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
];

// 模型用 Cache API 缓存:第二次加载直接本地读取,不再下载 7.8MB。
// 模型文件更新时记得改版本号,避免车机读到旧模型。
const MODEL_CACHE = "gesture-model-v1";
const MODEL_TIMEOUT_MS = 30000;

let landmarker = null;
let initPromise = null;
let progressCbs = [];

async function fetchBytes(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let cache = null;
    if (typeof caches !== "undefined") {
      try {
        cache = await caches.open(MODEL_CACHE);
      } catch {
        cache = null;
      }
    }
    if (cache) {
      try {
        const hit = await cache.match(url);
        if (hit) return new Uint8Array(await hit.arrayBuffer());
      } catch {
        /* 缓存读取失败则退回网络下载 */
      }
    }
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (cache) {
      try {
        cache.put(url, response.clone());
      } catch {
        /* 缓存写入失败不影响本次使用 */
      }
    }
    return new Uint8Array(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function loadModel() {
  const errors = [];
  for (const url of MODEL_SOURCES) {
    try {
      return await fetchBytes(url, MODEL_TIMEOUT_MS);
    } catch (error) {
      errors.push(`${url}: ${error.name === "AbortError" ? "下载超时" : error.message}`);
    }
  }
  throw new Error(`模型下载失败: ${errors.join("; ")}`);
}

export function initHands(onProgress) {
  if (typeof onProgress === "function") progressCbs.push(onProgress);
  if (!initPromise) {
    initPromise = (async () => {
      const report = (stage) => progressCbs.forEach((cb) => cb(stage));
      const modelPromise = loadModel().then((model) => {
        report("model");
        return model;
      });
      const visionPromise = FilesetResolver.forVisionTasks(WASM_BASE).then(async (vision) => {
        report("engine");
        try {
          const response = await fetch(vision.wasmBinaryPath);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const wasmUrl = URL.createObjectURL(await response.blob());
          return { vision: { ...vision, wasmBinaryPath: wasmUrl }, wasmUrl };
        } catch {
          return { vision, wasmUrl: null };
        }
      });
      const [model, { vision, wasmUrl }] = await Promise.all([modelPromise, visionPromise]);
      report("init");
      try {
        const create = (delegate) =>
          HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetBuffer: model, delegate },
            runningMode: "VIDEO",
            numHands: 2,
          });
        try {
          landmarker = await create("GPU");
        } catch {
          landmarker = await create("CPU");
        }
      } finally {
        if (wasmUrl) URL.revokeObjectURL(wasmUrl);
      }
    })().catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

export function handsReady() {
  return !!landmarker;
}

export function detectHands(video) {
  if (!landmarker) return [];
  const r = landmarker.detectForVideo(video, performance.now());
  return r.landmarks ?? [];
}

// 每根手指按 [指根, 近节, 中节, 指尖] 的关键点索引分组(食/中/无名/小指)
const FINGERS = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];

// 阈值由 100 余只真实手部照片(握拳/OK/捏合)的关键点统计得出
const GAP_OPEN = 0.32; // 其余三指伸直时,拇指食指间距小于它就算捏合(OK 手势)
const GAP_STRICT = 0.22; // 其余手指也弯曲时,要求拇指食指贴得更紧
const STRAIGHT = 0.75; // 手指伸直度高于它算伸直
const FIST_CURL = 0.7; // 中/无名/小指平均伸直度低于它算蜷起

// 分类单只手的姿势: 'fist' | 'palm' | 'pinch' | 'none'
// aspect = 画面宽/高。关键点 x、z 按宽归一化、y 按高归一化,必须换算后才能算真实距离
export function classifyGesture(lm, aspect = 4 / 3) {
  if (!lm || lm.length < 21) return "none";

  const P = (j) => ({ x: lm[j].x * aspect, y: lm[j].y, z: lm[j].z * aspect });
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  const palmSize = (d(P(0), P(9)) + d(P(5), P(17)) * 1.1) / 2;
  if (palmSize === 0) return "none";
  const center = { x: 0, y: 0, z: 0 };
  for (const j of [0, 5, 9, 13, 17]) {
    const p = P(j);
    center.x += p.x / 5;
    center.y += p.y / 5;
    center.z += p.z / 5;
  }

  // 伸直度 = 指根到指尖的直线距离 / 三节指骨总长:伸直接近 1,弯曲越多越小。
  // 手指自身的比值不受手朝向、远近和手腕是否入镜影响
  const straight = FINGERS.map(([m, p, di, t]) => d(P(m), P(t)) / (d(P(m), P(p)) + d(P(p), P(di)) + d(P(di), P(t))));
  const [index, middle, ring, pinky] = straight;
  const others = [middle, ring, pinky];
  const gap = d(P(4), P(8)) / palmSize;
  const indexPalm = d(P(8), center) / palmSize;
  const thumbPalm = d(P(4), center) / palmSize;

  // 捏合:拇指和食指指尖相碰。握拳时拇指也常贴着食指,区别在于另外三指:
  // OK 手势它们伸直,握拳时它们蜷进掌心
  if (gap < GAP_OPEN && others.filter((v) => v > STRAIGHT).length >= 2) return "pinch";
  // 另外三指也弯着的捏合(如捏小东西):食指不能蜷起,且指尖要离开掌心
  if (gap < GAP_STRICT && index > 0.65 && thumbPalm > 0.75 && indexPalm > 0.8) return "pinch";

  if (index > 0.85 && others.every((value) => value < 0.7) && indexPalm > 1.1 && gap > 0.35) return "point";
  if ((middle + ring + pinky) / 3 < FIST_CURL && index < 0.9) return "fist";
  if (straight.filter((v) => v > 0.8).length >= 3 && gap > 0.4) return "palm";

  return "none";
}
