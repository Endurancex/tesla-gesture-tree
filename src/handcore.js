// 手势识别核心:模型/WASM 下载缓存 + 创建识别器 + 推理。
// 不依赖 window/document,既能在 Web Worker 里跑(主路径,推理不占渲染线程),也能在主线程跑(Worker 不可用时的退路)。
import { FilesetResolver, HandLandmarker } from "../vendor/mediapipe/vision_bundle.mjs";

const WASM_BASE = new URL("../vendor/mediapipe/wasm", import.meta.url).href;
// 模型源按顺序尝试:本地 → HF 国内镜像 → Google 官方 CDN
const MODEL_SOURCES = [
  new URL("../models/hand_landmarker.task", import.meta.url).href,
  "https://hf-mirror.com/litert-community/MediaPipe-HandLandmarker-Full/resolve/main/hand_landmarker.task",
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
];
// 模型/WASM 用 Cache API 缓存(按源隔离);模型文件更新时记得改版本号
const MODEL_CACHE = "gesture-model-v1";
const MODEL_TIMEOUT_MS = 30000;
// GPU 初始化(含着色器编译)在车机上很慢:等这么久还没好就先起 CPU 顶上,GPU 好了再热切换。
// 在 Worker 里 CPU 推理不占渲染线程,所以不必干等 GPU。
const GPU_WAIT_MS = 5000;

// ======== 检测置信度(MediaPipe 默认均为 0.5)========
const MIN_DETECTION_CONF = 0.5;
const MIN_PRESENCE_CONF = 0.5;
const MIN_TRACKING_CONF = 0.5;

const IN_WORKER = typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope;

// hooks: { trace(msg), prog(key, v, got?, total?), step(text), stage(name), delegateChanged(delegate) }
export function createHandCore(hooks) {
  const trace = hooks.trace;
  const prog = hooks.prog;
  const step = (t) => hooks.step?.(t);
  let landmarker = null;
  let delegate = "?";
  let fetchedFromNetwork = false;
  let count = 0;
  let sum = 0;

  async function openCache() {
    try {
      return typeof caches !== "undefined" ? await caches.open(MODEL_CACHE) : null;
    } catch {
      return null;
    }
  }

  // 边下载边读取,按字节上报进度;拿不到 Content-Length(如压缩传输)时按预估大小估算
  async function readWithProgress(response, key, guessBytes) {
    const encoded = !!response.headers.get("content-encoding");
    const total = (!encoded && Number(response.headers.get("content-length"))) || guessBytes;
    if (!response.body?.getReader) {
      const buf = new Uint8Array(await response.arrayBuffer());
      prog(key, 1);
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
      prog(key, Math.min(0.99, got / total), got, total);
    }
    const out = new Uint8Array(got);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    prog(key, 1);
    return out;
  }

  // 先查 Cache API,未命中再下载并写入缓存
  async function fetchCached(url, key, guessBytes, timeoutMs) {
    const cache = await openCache();
    try {
      const hit = cache && (await cache.match(url));
      if (hit) {
        trace(`${key === "model" ? "模型" : "WASM"} 命中本地缓存`);
        const buf = new Uint8Array(await hit.arrayBuffer());
        prog(key, 1, buf.length, buf.length, true);
        return buf;
      }
    } catch {
      /* 缓存读取失败则退回网络 */
    }
    fetchedFromNetwork = true;
    const controller = new AbortController();
    const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : 0;
    try {
      const t = performance.now();
      trace(`下载 ${url.replace(/^https?:\/\//, "").slice(0, 60)}`);
      const response = await fetch(url, { signal: controller.signal });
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
      const buf = await readWithProgress(response, key, guessBytes);
      await putP;
      const ms = performance.now() - t;
      trace(`  下载完成 ${(buf.length / 1048576).toFixed(1)}MB 用时 ${ms.toFixed(0)}ms (${(buf.length / 1048576 / (ms / 1000)).toFixed(2)}MB/s)`);
      return buf;
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadModel() {
    const errors = [];
    for (const url of MODEL_SOURCES) {
      try {
        return await fetchCached(url, "model", 7.8e6, MODEL_TIMEOUT_MS);
      } catch (error) {
        errors.push(`${url}: ${error.name === "AbortError" ? "下载超时" : error.message}`);
      }
    }
    throw new Error(`模型下载失败: ${errors.join("; ")}`);
  }

  // Module Worker 里不能用 importScripts,而 MediaPipe 靠它加载 WASM 胶水脚本:
  // 预先取回脚本文本,把 importScripts 换成同步 eval(每次创建识别器 MediaPipe 都会清掉全局 ModuleFactory,所以每次都重新 eval)
  async function patchWorkerLoader(vision) {
    if (!IN_WORKER) return;
    const res = await fetch(vision.wasmLoaderPath);
    if (!res.ok) throw new Error(`WASM 胶水脚本 HTTP ${res.status}`);
    const code = await res.text();
    self.importScripts = () => {
      (0, eval)(code);
    };
  }

  async function init({ forceCpu = false } = {}) {
    trace(`开始初始化(${IN_WORKER ? "Worker 线程" : "主线程"})`);
    const modelP = loadModel().then((m) => {
      hooks.stage("model");
      return m;
    });
    const visionP = FilesetResolver.forVisionTasks(WASM_BASE).then(async (vision) => {
      hooks.stage("engine");
      await patchWorkerLoader(vision);
      try {
        const tw = performance.now();
        const bytes = await fetchCached(vision.wasmBinaryPath, "wasm", 9.0e6, 0);
        trace(`  WASM 就绪 ${(bytes.length / 1048576).toFixed(1)}MB 用时 ${(performance.now() - tw).toFixed(0)}ms`);
        const wasmUrl = URL.createObjectURL(new Blob([bytes], { type: "application/wasm" }));
        return { ...vision, wasmBinaryPath: wasmUrl };
      } catch (e) {
        trace(`WASM 缓存/下载失败(${e?.message ?? e}),交给 MediaPipe 直接加载`);
        prog("wasm", 1);
        return vision;
      }
    });
    const [model, vision] = await Promise.all([modelP, visionP]);
    hooks.stage("init");
    prog("init", 0.1);

    const create = async (d) => {
      const tc = performance.now();
      step(d === "GPU" ? "初始化 GPU 识别器" : "初始化 CPU 识别器");
      trace(`创建识别器 delegate=${d}`);
      const lm = await HandLandmarker.createFromOptions(vision, {
        // 模型字节会被 MediaPipe 接管,GPU/CPU 各用一份拷贝
        baseOptions: { modelAssetBuffer: model.slice(), delegate: d },
        runningMode: "VIDEO",
        numHands: 1, // 控制逻辑只用第一只手
        minHandDetectionConfidence: MIN_DETECTION_CONF,
        minHandPresenceConfidence: MIN_PRESENCE_CONF,
        minTrackingConfidence: MIN_TRACKING_CONF,
      });
      trace(`  识别器就绪 delegate=${d} 用时 ${(performance.now() - tc).toFixed(0)}ms`);
      prog("init", 0.6);
      // 预热:先用空白帧推理一次,把 GPU 着色器编译(车机上要好几秒)放在加载阶段,
      // 否则「已就绪」后第一次举手会卡几秒没反应
      try {
        step(d === "GPU" ? "GPU 预热(编译着色器,首次较慢)" : "CPU 预热");
        const tw = performance.now();
        lm.detectForVideo(new ImageData(64, 48), performance.now());
        trace(`  预热推理(${d}) ${(performance.now() - tw).toFixed(0)}ms`);
      } catch (e) {
        trace(`  预热失败(${e?.message ?? e}),忽略`);
      }
      return lm;
    };
    const use = (lm, d) => {
      const old = landmarker;
      landmarker = lm;
      delegate = d;
      count = 0;
      sum = 0;
      prog("init", 1);
      hooks.delegateChanged(d);
      if (old && old !== lm) {
        try {
          old.close();
        } catch {
          /* 忽略 */
        }
      }
    };

    if (forceCpu) {
      use(await create("CPU"), "CPU");
      return;
    }
    const gpuP = create("GPU");
    gpuP.catch(() => {});
    const first = await Promise.race([gpuP, new Promise((r) => setTimeout(() => r(null), GPU_WAIT_MS))]).catch((e) => {
      trace(`GPU 失败(${e?.message ?? e}),改用 CPU`);
      return null;
    });
    if (first) {
      use(first, "GPU");
      return;
    }
    trace(`GPU ${GPU_WAIT_MS / 1000} 秒未就绪,先用 CPU 顶上,GPU 后台继续`);
    let gpuDone = false;
    gpuP.then(
      (lm) => {
        gpuDone = true;
        use(lm, "GPU");
        trace("GPU 就绪,已从 CPU 热切换到 GPU");
      },
      (e) => trace(`GPU 最终失败(${e?.message ?? e}),保持 CPU`)
    );
    const cpu = await create("CPU");
    if (gpuDone) cpu.close();
    else use(cpu, "CPU");
  }

  function detect(image, ts) {
    if (!landmarker) return { marks: [], ms: 0 };
    const t = performance.now();
    const r = landmarker.detectForVideo(image, ts);
    const ms = performance.now() - t;
    count++;
    if (count <= 3) trace(`第 ${count} 次推理(${delegate}) ${ms.toFixed(0)}ms${count === 1 ? "(含着色器编译)" : ""}`);
    else if (count <= 60) sum += ms;
    if (count === 60) trace(`第 4-60 次推理平均(${delegate}) ${(sum / 57).toFixed(1)}ms`);
    // 只取坐标,便于跨线程传回
    const marks = (r.landmarks ?? []).map((hand) => hand.map((p) => ({ x: p.x, y: p.y, z: p.z })));
    return { marks, ms };
  }

  return {
    init,
    detect,
    ready: () => !!landmarker,
    delegate: () => delegate,
    downloaded: () => fetchedFromNetwork,
  };
}
