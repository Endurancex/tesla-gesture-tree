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
function vision_hint() {
  return typeof WebAssembly === "object" ? "wasm可用" : "无wasm";
}
const MODEL_CACHE = "gesture-model-v1";
// 是否真的走了网络下载(命中缓存则为 false),供界面决定是否提示"首次下载"
let fetchedFromNetwork = false;
export function downloadedFromNetwork() {
  return fetchedFromNetwork;
}
async function openCache() {
  try {
    return typeof caches !== "undefined" ? await caches.open(MODEL_CACHE) : null;
  } catch {
    return null;
  }
}
// WASM(约 9MB)同样放进 Cache API:GitHub Pages 的 HTTP 缓存只有 10 分钟,手机上隔一会儿就会重新下载
async function fetchBlobCached(url) {
  const cache = await openCache();
  try {
    const hit = cache && (await cache.match(url));
    if (hit) {
      trace("WASM 命中本地缓存");
      return await hit.blob();
    }
  } catch {
    /* 退回网络 */
  }
  fetchedFromNetwork = true;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (cache) {
    try {
      await cache.put(url, response.clone());
    } catch {
      /* 缓存写入失败不影响本次使用 */
    }
  }
  return await response.blob();
}
const MODEL_TIMEOUT_MS = 30000;

// ======== 加载耗时追踪(页面加 ?debug=1 时在左上角显示,同时写入 console)========
const T0 = performance.now();
export const loadTrace = [];
export function trace(msg) {
  const line = `${((performance.now() - T0) / 1000).toFixed(2)}s  ${msg}`;
  loadTrace.push(line);
  console.log("[load]", line);
  window.dispatchEvent(new Event("loadtrace"));
}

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
        if (hit) {
          trace("模型命中本地缓存");
          return new Uint8Array(await hit.arrayBuffer());
        }
      } catch {
        /* 缓存读取失败则退回网络下载 */
      }
    }
    fetchedFromNetwork = true;
    const t = performance.now();
    trace(`下载 ${url.replace(/^https?:\/\//, "").slice(0, 60)}`);
    const response = await fetch(url, { signal: controller.signal });
    trace(`  响应头 ${(performance.now() - t).toFixed(0)}ms HTTP ${response.status}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (cache) {
      try {
        await cache.put(url, response.clone());
      } catch {
        /* 缓存写入失败不影响本次使用 */
      }
    }
    const buf = new Uint8Array(await response.arrayBuffer());
    const ms = performance.now() - t;
    trace(`  下载完成 ${(buf.length / 1048576).toFixed(1)}MB 用时 ${ms.toFixed(0)}ms (${(buf.length / 1024 / (ms / 1000) / 1024).toFixed(2)}MB/s)`);
    return buf;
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
      const report = (stage) => {
        trace(`阶段: ${stage}`);
        progressCbs.forEach((cb) => cb(stage));
      };
      trace(`开始初始化 hasSIMD引擎=${vision_hint()} 线程=${navigator.hardwareConcurrency} 内存=${navigator.deviceMemory ?? "?"}GB`);
      const modelPromise = loadModel().then((model) => {
        report("model");
        return model;
      });
      const visionPromise = FilesetResolver.forVisionTasks(WASM_BASE).then(async (vision) => {
        report("engine");
        try {
          const tw = performance.now();
          trace(`下载 WASM ${vision.wasmBinaryPath.split("/").pop()}`);
          const blob = await fetchBlobCached(vision.wasmBinaryPath);
          trace(`  WASM 完成 ${(blob.size / 1048576).toFixed(1)}MB 用时 ${(performance.now() - tw).toFixed(0)}ms`);
          const wasmUrl = URL.createObjectURL(blob);
          return { vision: { ...vision, wasmBinaryPath: wasmUrl }, wasmUrl };
        } catch {
          return { vision, wasmUrl: null };
        }
      });
      const [model, { vision, wasmUrl }] = await Promise.all([modelPromise, visionPromise]);
      report("init");
      try {
        const create = async (delegate) => {
          const tc = performance.now();
          trace(`创建识别器 delegate=${delegate}`);
          const lm = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetBuffer: model, delegate },
            runningMode: "VIDEO",
            numHands: 2,
            minHandDetectionConfidence: MIN_DETECTION_CONF,
            minHandPresenceConfidence: MIN_PRESENCE_CONF,
            minTrackingConfidence: MIN_TRACKING_CONF,
          });
          trace(`  识别器就绪 delegate=${delegate} 用时 ${(performance.now() - tc).toFixed(0)}ms`);
          return lm;
        };
        try {
          // 部分车机 GPU 委托会卡住不报错:8 秒没起来就改走 CPU
          landmarker = await Promise.race([
            create("GPU"),
            new Promise((_, rej) => setTimeout(() => rej(new Error("GPU 初始化超时")), 8000)),
          ]);
        } catch (e) {
          trace(`GPU 失败/超时(${e?.message ?? e}),改用 CPU`);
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

let detectCount = 0;
let detectSum = 0;
export function detectHands(video) {
  if (!landmarker) return [];
  const td = performance.now();
  const r = landmarker.detectForVideo(video, td);
  const d = performance.now() - td;
  detectCount++;
  if (detectCount <= 3) trace(`第 ${detectCount} 次推理 ${d.toFixed(0)}ms${detectCount === 1 ? "(含着色器编译)" : ""}`);
  else if (detectCount <= 60) detectSum += d;
  if (detectCount === 60) trace(`第 4-60 次推理平均 ${(detectSum / 57).toFixed(1)}ms/帧`);
  const marks = r.landmarks ?? [];
  const sides = r.handedness ?? r.handednesses ?? [];
  return marks.filter((_, i) => (sides[i]?.[0]?.score ?? 1) >= MIN_HANDEDNESS_SCORE);
}

// 分类/防抖逻辑在无依赖的 gesture.js 中(便于 node 单测),此处保持原导出
export { classifyGesture, createGestureStabilizer, GESTURE_TUNING } from "./gesture.js";
