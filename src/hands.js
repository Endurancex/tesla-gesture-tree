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
      const b = await hit.blob();
      setProg("wasm", 1);
      return b;
    }
  } catch {
    /* 退回网络 */
  }
  fetchedFromNetwork = true;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  let putP = null;
  if (cache) {
    try {
      putP = cache.put(url, response.clone()).catch(() => {});
    } catch {
      /* 缓存写入失败不影响本次使用 */
    }
  }
  const buf = await readWithProgress(response, "wasm", 9.0e6);
  await putP;
  return new Blob([buf], { type: "application/wasm" });
}
const MODEL_TIMEOUT_MS = 30000;
const GPU_WAIT_MS = 25000; // GPU 着色器编译在车机上很慢:最多等这么久,仍未好才先用 CPU 顶上(GPU 后台继续)

// ======== 加载耗时追踪(页面加 ?debug=1 时在左上角显示,同时写入 console)========
const T0 = performance.now();
export const loadTrace = [];
export function trace(msg) {
  const line = `${((performance.now() - T0) / 1000).toFixed(2)}s  ${msg}`;
  loadTrace.push(line);
  console.log("[load]", line);
  window.dispatchEvent(new Event("loadtrace"));
}

// 加载总进度 0..1:模型 40% + WASM 引擎 40% + 初始化 20%,通过 "loadprogress" 事件通知界面
const prog = { model: 0, wasm: 0, init: 0 };
export function loadProgress() {
  return 0.4 * prog.model + 0.4 * prog.wasm + 0.2 * prog.init;
}
function setProg(key, v) {
  prog[key] = Math.max(prog[key], Math.min(1, v));
  window.dispatchEvent(new Event("loadprogress"));
}
// 边下载边读取,按字节上报进度;拿不到 Content-Length(如压缩传输)时按预估大小估算
async function readWithProgress(response, key, guessBytes) {
  // 压缩传输时 Content-Length 是压缩后大小,而读到的是解压后字节,不能混用 → 用预估的原始大小
  const encoded = !!response.headers.get("content-encoding");
  const total = (!encoded && Number(response.headers.get("content-length"))) || guessBytes;
  if (!response.body?.getReader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    setProg(key, 1);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    setProg(key, Math.min(0.99, got / total));
  }
  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  setProg(key, 1);
  return out;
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
          const cached = new Uint8Array(await hit.arrayBuffer());
          setProg("model", 1);
          return cached;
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
    // 缓存写入与下载并行(不 await 在前面,否则进度条会卡住再一下跳满)
    let putP = null;
    if (cache) {
      try {
        putP = cache.put(url, response.clone()).catch(() => {});
      } catch {
        /* 缓存写入失败不影响本次使用 */
      }
    }
    const buf = await readWithProgress(response, "model", 7.8e6);
    await putP;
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
      // 申请持久存储,降低车机浏览器在空间紧张时清掉模型缓存的概率;同时把缓存可用性写进 debug 追踪
      try {
        navigator.storage?.persist?.().then((ok) => trace(`持久存储 ${ok ? "已授予" : "未授予"} · Cache API ${typeof caches !== "undefined" ? "可用" : "不可用"} · 安全上下文 ${window.isSecureContext} · 源 ${location.origin}`));
      } catch {
        /* 忽略 */
      }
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
          setProg("wasm", 1);
          return { vision, wasmUrl: null };
        }
      });
      const [model, { vision, wasmUrl }] = await Promise.all([modelPromise, visionPromise]);
      report("init");
      setProg("init", 0.3);
      let deferRevoke = false;
      try {
        const create = async (delegate) => {
          const tc = performance.now();
          trace(`创建识别器 delegate=${delegate}`);
          const lm = await HandLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetBuffer: model, delegate },
            runningMode: "VIDEO",
            numHands: 1, // 控制逻辑只用第一只手;少算一只手的关键点,车机 CPU 上明显更快
            minHandDetectionConfidence: MIN_DETECTION_CONF,
            minHandPresenceConfidence: MIN_PRESENCE_CONF,
            minTrackingConfidence: MIN_TRACKING_CONF,
          });
          setProg("init", 1);
          usedDelegate = delegate;
          trace(`  识别器就绪 delegate=${delegate} 用时 ${(performance.now() - tc).toFixed(0)}ms`);
          return lm;
        };
        // GPU 在车机上初始化很慢(着色器编译):不再 8 秒就放弃,而是 8 秒没好就先用 CPU 顶上,
        // GPU 后台继续编译,好了再热切换(CPU 版随即关闭释放内存)。GPU 出错则一直用 CPU。
        // CPU 在车机上单次推理 ~76ms,太慢,必须用 GPU;?cpu=1 可强制 CPU(调试用)
        if (new URLSearchParams(location.search).has("cpu")) {
          landmarker = await create("CPU");
          return;
        }
        const gpuP = create("GPU");
        gpuP.catch(() => {});
        const first = await Promise.race([
          gpuP.then((lm) => ({ lm, gpu: true })),
          new Promise((r) => setTimeout(() => r(null), GPU_WAIT_MS)),
        ]).catch((e) => {
          trace(`GPU 失败(${e?.message ?? e}),改用 CPU`);
          return null;
        });
        if (first) {
          landmarker = first.lm;
        } else {
          trace(`GPU ${GPU_WAIT_MS / 1000} 秒未就绪,先用 CPU 顶上,GPU 后台继续编译`);
          landmarker = await create("CPU");
          const cpuLm = landmarker;
          gpuP.then(
            (lm) => {
              landmarker = lm;
              usedDelegate = "GPU";
              detectEma = 0;
              trace("GPU 就绪,已从 CPU 热切换到 GPU");
              try { cpuLm.close(); } catch { /* 忽略 */ }
              if (wasmUrl) URL.revokeObjectURL(wasmUrl);
            },
            (e) => {
              trace(`GPU 最终失败(${e?.message ?? e}),保持 CPU`);
              if (wasmUrl) URL.revokeObjectURL(wasmUrl);
            }
          );
          deferRevoke = true;
          return;
        }
      } finally {
        if (wasmUrl && !deferRevoke) URL.revokeObjectURL(wasmUrl);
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
let detectEma = 0; // 最近推理耗时的滑动平均(ms),?debug=1 面板显示
let usedDelegate = "?";
export function handsPerf() {
  return { delegate: usedDelegate, detectMs: detectEma };
}
export function detectHands(video) {
  if (!landmarker) return [];
  const td = performance.now();
  const r = landmarker.detectForVideo(video, td);
  const d = performance.now() - td;
  detectEma = detectEma ? detectEma * 0.9 + d * 0.1 : d;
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
