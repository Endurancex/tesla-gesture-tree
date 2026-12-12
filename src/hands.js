// 手势识别对外接口 —— 纯本地 WASM 推理,视频画面不上传。
// 主路径:推理放在 Web Worker(src/hand-worker.js),模型加载、GPU 着色器编译、每帧推理都不占渲染线程;
// Worker 起不来时退回主线程推理(老路径,会卡渲染)。
// 用法:每帧调用 requestHands(video, ts) 投递一帧(上一帧还没算完会自动跳过),再用 takeHandsResult() 取新结果。

// ======== 加载耗时追踪(页面加 ?debug=1 时在左上角显示,同时写入 console)========
const T0 = performance.now();
export const loadTrace = [];
export function trace(msg) {
  const line = `${((performance.now() - T0) / 1000).toFixed(2)}s  ${msg}`;
  loadTrace.push(line);
  console.log("[load]", line);
  if (typeof window !== "undefined") window.dispatchEvent(new Event("loadtrace"));
}

// 加载总进度 0..1:模型 35% + WASM 引擎 35% + 初始化/预热 30%,通过 "loadprogress" 事件通知界面
const prog = { model: 0, wasm: 0, init: 0 };
export function loadProgress() {
  return 0.35 * prog.model + 0.35 * prog.wasm + 0.3 * prog.init;
}
// 加载细节(界面提示用):各文件已下载/总字节、是否命中缓存、当前步骤
const detail = { model: { got: 0, total: 0, cached: false }, wasm: { got: 0, total: 0, cached: false }, step: "" };
export function loadDetail() {
  return detail;
}
const notify = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("loadprogress"));
};
function setProg(key, v, got, total, cached) {
  prog[key] = Math.max(prog[key], Math.min(1, v));
  if (detail[key] && got != null) Object.assign(detail[key], { got, total, cached: !!cached });
  notify();
}
function setStep(text) {
  detail.step = text;
  trace(`步骤: ${text}`);
  notify();
}

let fetchedFromNetwork = false;
export function downloadedFromNetwork() {
  return fetchedFromNetwork;
}

let ready = false;
let delegate = "?";
let detectEma = 0; // 最近推理耗时的滑动平均(ms),?debug=1 面板显示
let mode = "?"; // "worker" | "main" | "legacy"
let legacy = null;
export function handsPerf() {
  return { delegate: `${delegate}${mode === "worker" ? "·Worker" : mode === "main" ? "·主线程" : ""}`, detectMs: detectEma, mode };
}
export function handsReady() {
  return ready;
}

let initPromise = null;
const progressCbs = [];
const stage = (name) => {
  trace(`阶段: ${name}`);
  progressCbs.forEach((cb) => cb(name));
};
const opts = () => ({
  forceCpu: typeof location !== "undefined" && new URLSearchParams(location.search).has("cpu"),
  // 页面所在地址(GitHub Pages):代码从 jsDelivr 加载时,模型/WASM 的「本站」备用源用它
  pageBase: typeof location !== "undefined" ? new URL(".", location.href).href : null,
});

// ---- Worker 路径 ----
let worker = null;
let busy = false;
let pending = null; // 最新一次未被取走的结果
let lastTs = -Infinity;

function onResult(marks, ms, ts) {
  detectEma = detectEma ? detectEma * 0.85 + ms * 0.15 : ms;
  if (ts > lastTs) {
    lastTs = ts;
    pending = { marks, ts };
  }
}

function initWorker() {
  return new Promise((resolve, reject) => {
    let w;
    try {
      const url = new URL("./hand-worker.js", import.meta.url);
      // 代码从 jsDelivr 加载时与页面不同源,浏览器不允许直接创建跨源 Worker:用同源 blob 包一层再 import
      if (url.origin === location.origin) w = new Worker(url, { type: "module" });
      else {
        const blob = new Blob([`import ${JSON.stringify(url.href)};`], { type: "text/javascript" });
        w = new Worker(URL.createObjectURL(blob), { type: "module" });
      }
    } catch (e) {
      reject(e);
      return;
    }
    w.onerror = (e) => {
      e.preventDefault?.();
      if (!ready) reject(new Error(`Worker 加载失败: ${e.message || "未知错误"}`));
      else trace(`Worker 出错: ${e.message}`);
    };
    w.onmessage = (e) => {
      const m = e.data;
      switch (m.type) {
        case "trace":
          trace(m.line);
          break;
        case "prog":
          setProg(m.key, m.v, m.got, m.total, m.cached);
          break;
        case "step":
          setStep(m.text);
          break;
        case "stage":
          stage(m.name);
          break;
        case "delegate":
          delegate = m.delegate;
          detectEma = 0;
          break;
        case "ready":
          fetchedFromNetwork = m.downloaded;
          worker = w;
          ready = true;
          resolve();
          break;
        case "initError":
          w.terminate();
          reject(new Error(m.message));
          break;
        case "result":
          busy = false;
          onResult(m.marks, m.ms, m.ts);
          break;
        case "detectError":
          busy = false;
          pending = { error: new Error(m.message), ts: m.ts };
          break;
      }
    };
    w.postMessage({ type: "init", opts: opts() });
  });
}

// ---- 主线程退路 ----
let core = null;
async function initMain() {
  const { createHandCore } = await import("./handcore.js");
  core = createHandCore({
    trace,
    prog: setProg,
    step: setStep,
    stage,
    delegateChanged: (d) => {
      delegate = d;
      detectEma = 0;
    },
  });
  await core.init(opts());
  fetchedFromNetwork = core.downloaded();
  ready = true;
}

export function initHands(onProgress) {
  if (typeof onProgress === "function") progressCbs.push(onProgress);
  if (!initPromise) {
    initPromise = (async () => {
      // 申请持久存储,降低车机浏览器在空间紧张时清掉模型缓存的概率;同时把缓存可用性写进 debug 追踪
      try {
        navigator.storage?.persist?.().then((ok) =>
          trace(`持久存储 ${ok ? "已授予" : "未授予"} · Cache API ${typeof caches !== "undefined" ? "可用" : "不可用"} · 安全上下文 ${self.isSecureContext} · 源 ${location.origin}`)
        );
      } catch {
        /* 忽略 */
      }
      trace(`线程=${navigator.hardwareConcurrency} 内存=${navigator.deviceMemory ?? "?"}GB OffscreenCanvas=${typeof OffscreenCanvas !== "undefined"}`);
      // 默认用老版 MediaPipe Hands(全部文件走 npmmirror);?engine=tasks 换回新版 tasks-vision
      if (new URLSearchParams(location.search).get("engine") !== "tasks") {
        mode = "legacy";
        const { createLegacyHands } = await import("./legacyhands.js");
        legacy = createLegacyHands({
          trace,
          prog: setProg,
          step: setStep,
          stage,
          delegateChanged: (d) => {
            delegate = d;
            detectEma = 0;
          },
        });
        legacy.setOnResult((marks, ts) => onResult(marks, performance.now() - ts, ts));
        await legacy.init();
        fetchedFromNetwork = legacy.downloaded();
        ready = true;
        return;
      }
      const noWorker = typeof Worker === "undefined" || new URLSearchParams(location.search).has("noworker");
      if (!noWorker) {
        try {
          mode = "worker";
          await initWorker();
          return;
        } catch (e) {
          trace(`Worker 不可用(${e?.message ?? e}),改在主线程推理`);
        }
      }
      mode = "main";
      await initMain();
    })().catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

// 投递一帧去推理;上一帧还没算完时返回 false(自然按推理速度限流)
export function requestHands(video, ts) {
  if (!ready || busy) return false;
  if (legacy) {
    busy = true;
    legacy.send(video, ts).then(
      () => {
        busy = false;
      },
      (e) => {
        busy = false;
        pending = { error: e, ts };
      }
    );
    return true;
  }
  if (worker) {
    busy = true;
    createImageBitmap(video).then(
      (bitmap) => worker.postMessage({ type: "frame", bitmap, ts }, [bitmap]),
      () => {
        busy = false;
      }
    );
    return true;
  }
  try {
    const { marks, ms } = core.detect(video, ts);
    onResult(marks, ms, ts);
  } catch (e) {
    pending = { error: e, ts };
  }
  return true;
}

// 取走最新结果:{ marks, ts } / { error, ts } / null(没有新结果)
export function takeHandsResult() {
  const r = pending;
  pending = null;
  return r;
}

// 分类/防抖逻辑在无依赖的 gesture.js 中(便于 node 单测),此处保持原导出
export { classifyGesture, createGestureStabilizer, GESTURE_TUNING } from "./gesture.js";
