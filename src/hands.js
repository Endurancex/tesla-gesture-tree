// MediaPipe 手势识别封装 —— 纯本地 WASM 推理,视频画面不上传
import {
  FilesetResolver,
  HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";

const WASM_BASE =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
// 模型源按顺序尝试:本地 → HF 国内镜像 → Google 官方 CDN
const MODEL_SOURCES = [
  "models/hand_landmarker.task",
  "https://hf-mirror.com/litert-community/MediaPipe-HandLandmarker-Full/resolve/main/hand_landmarker.task",
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
];

let landmarker = null;
let initPromise = null;

async function pickModelUrl() {
  for (const url of MODEL_SOURCES) {
    try {
      const r = await fetch(url, { method: "HEAD" });
      if (r.ok) return url;
    } catch {
      /* 换下一个源 */
    }
  }
  return MODEL_SOURCES[MODEL_SOURCES.length - 1];
}

export function initHands() {
  if (!initPromise) {
    initPromise = (async () => {
      const model = await pickModelUrl();
      const vision = await FilesetResolver.forVisionTasks(WASM_BASE);
      landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: model, delegate: "CPU" }, // 车机用 CPU 更稳
        runningMode: "VIDEO",
        numHands: 2,
      });
    })();
  }
  return initPromise;
}

export function handsReady() {
  return !!landmarker;
}

export function detectHands(video) {
  if (!landmarker) return [];
  try {
    const r = landmarker.detectForVideo(video, performance.now());
    return r.landmarks ?? [];
  } catch {
    return [];
  }
}

// MediaPipe 手部 21 关键点索引
const FINGER_TIP = [8, 12, 16, 20]; // 食/中/无名/小指指尖
const FINGER_PIP = [6, 10, 14, 18]; // 对应近节指骨关节

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// 分类单只手的姿势: 'fist' | 'palm' | 'pinch' | 'none'
export function classifyGesture(lm) {
  if (!lm || lm.length < 21) return "none";

  // 捏合:拇指尖(4)与食指尖(8)距离很近
  if (dist(lm[4], lm[8]) < 0.07) return "pinch";

  // 握拳:四个指尖都弯到指节以下 + 食指尖到手腕距离小
  const fistFold = FINGER_TIP.every((tip, i) => lm[tip].y > lm[FINGER_PIP[i]].y + 0.015);
  const fistCompact = dist(lm[0], lm[8]) < 0.28;
  if (fistFold && fistCompact) return "fist";

  // 张手:四个指尖都高于指节 + 食指到小指展开
  const palmOpen = FINGER_TIP.every((tip, i) => lm[tip].y < lm[FINGER_PIP[i]].y - 0.015);
  const palmSpread = dist(lm[8], lm[20]) > 0.22;
  if (palmOpen && palmSpread) return "palm";

  return "none";
}
