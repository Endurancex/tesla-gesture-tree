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

// ======== 检测置信度(MediaPipe 默认均为 0.5)========
// 车机摄像头偏暗/逆光,过高会丢手,过低会误检;检测略提高以压制误检,跟踪保持默认以便手快速移动时不掉。
const MIN_DETECTION_CONF = 0.5; // 手掌检测置信度(与 MediaPipe 默认一致;曾调到 0.6,疑似让竖食指这类小手形丢手,已恢复)
const MIN_PRESENCE_CONF = 0.5; // 手存在置信度
const MIN_TRACKING_CONF = 0.5; // 跟踪置信度
const MIN_HANDEDNESS_SCORE = 0; // 左右手分数过滤已关闭(0=不过滤);疑似会把竖食指的手当误检丢掉,未经真机确认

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
            minHandDetectionConfidence: MIN_DETECTION_CONF,
            minHandPresenceConfidence: MIN_PRESENCE_CONF,
            minTrackingConfidence: MIN_TRACKING_CONF,
          });
        try {
          // 部分车机 GPU 委托会卡住不报错:8 秒没起来就改走 CPU
          landmarker = await Promise.race([
            create("GPU"),
            new Promise((_, rej) => setTimeout(() => rej(new Error("GPU 初始化超时")), 8000)),
          ]);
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
  const marks = r.landmarks ?? [];
  const sides = r.handedness ?? r.handednesses ?? [];
  return marks.filter((_, i) => (sides[i]?.[0]?.score ?? 1) >= MIN_HANDEDNESS_SCORE);
}

// 分类/防抖逻辑在无依赖的 gesture.js 中(便于 node 单测),此处保持原导出
export { classifyGesture, createGestureStabilizer, GESTURE_TUNING } from "./gesture.js";
