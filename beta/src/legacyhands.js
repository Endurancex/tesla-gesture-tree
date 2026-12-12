// 备选手势引擎:MediaPipe 老版 @mediapipe/hands(Solutions API),全部文件走 npmmirror(阿里,国内快)。
// 与新版 tasks-vision 相比:模型可用轻量版(关键点 2MB),所有文件都有国内源;但只能在主线程跑(GPU/WebGL)。
// 文件先自己下载(本地 Cache API 缓存 + 进度),再用 blob 网址交给 MediaPipe,刷新后不用重下。
const VER = "0.4.1675469240";
const BASE = `https://registry.npmmirror.com/@mediapipe/hands/${VER}/files/`;
const CACHE = "gesture-legacy-v1";
// [文件名, 进度归类, 大致字节数]
const FILES = [
  ["hands_solution_simd_wasm_bin.js", "wasm", 276479],
  ["hands_solution_simd_wasm_bin.wasm", "wasm", 6026259],
  ["hands_solution_packed_assets_loader.js", "model", 8327],
  ["hands_solution_packed_assets.data", "model", 4326731],
  ["hands.binarypb", "model", 550],
  ["hand_landmark_lite.tflite", "model", 2071408],
];
const STALL_MS = 20000;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.crossOrigin = "anonymous";
    s.onload = resolve;
    s.onerror = () => reject(new Error(`脚本加载失败 ${src.split("/").pop()}`));
    document.head.appendChild(s);
  });
}

// hooks: { trace, prog(key, v, got, total, cached), step, stage, delegateChanged }
export function createLegacyHands(hooks) {
  let hands = null;
  let fetchedFromNetwork = false;
  let onResult = null;
  let pendingTs = 0;

  async function getFile(name, expect, onBytes) {
    const url = BASE + name;
    let cache = null;
    try {
      cache = typeof caches !== "undefined" ? await caches.open(CACHE) : null;
      const hit = cache && (await cache.match(url));
      if (hit) {
        const b = await hit.blob();
        onBytes(b.size, true);
        return b;
      }
    } catch {
      /* 缓存不可用则下载 */
    }
    fetchedFromNetwork = true;
    const controller = new AbortController();
    let timer = 0;
    const kick = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), STALL_MS);
    };
    kick();
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        kick();
        chunks.push(value);
        got += value.length;
        onBytes(got, false);
      }
      const b = new Blob(chunks, { type: res.headers.get("content-type") || "application/octet-stream" });
      if (cache) cache.put(url, new Response(b)).catch(() => {});
      return b;
    } catch (e) {
      throw new Error(`${name} 下载失败(${e.name === "AbortError" ? `${STALL_MS / 1000}s 没有数据` : e.message})`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function init() {
    hooks.trace("手势引擎:老版 MediaPipe Hands(npmmirror,轻量模型,主线程)");
    hooks.step("下载手势识别文件");
    // 按归类汇总字节进度
    const totals = { wasm: 0, model: 0 };
    for (const [, k, sz] of FILES) totals[k] += sz;
    const got = Object.fromEntries(FILES.map(([n]) => [n, 0]));
    const cachedAll = { wasm: true, model: true };
    const report = () => {
      for (const k of ["wasm", "model"]) {
        const g = FILES.filter(([, kk]) => kk === k).reduce((a, [n]) => a + got[n], 0);
        hooks.prog(k, Math.min(0.99, g / totals[k]), g, totals[k], cachedAll[k]);
      }
    };
    const t = performance.now();
    const [blobs] = await Promise.all([
      Promise.all(
        FILES.map(([n, k]) =>
          getFile(n, 0, (bytes, cached) => {
            got[n] = bytes;
            if (!cached) cachedAll[k] = false;
            report();
          })
        )
      ),
      loadScript(BASE + "hands.js"),
    ]);
    for (const k of ["wasm", "model"]) hooks.prog(k, 1, totals[k], totals[k], cachedAll[k]);
    hooks.trace(`  文件就绪 用时 ${(performance.now() - t).toFixed(0)}ms${fetchedFromNetwork ? "" : "(全部命中本地缓存)"}`);
    hooks.stage("model");
    hooks.stage("engine");
    const urls = Object.fromEntries(FILES.map(([n], i) => [n, URL.createObjectURL(blobs[i])]));
    if (!window.Hands) throw new Error("hands.js 加载后找不到 Hands");
    hooks.stage("init");
    hooks.prog("init", 0.2);
    hooks.step("初始化识别器(GPU)");
    const tc = performance.now();
    hands = new window.Hands({ locateFile: (f) => urls[f.split("/").pop()] ?? BASE + f });
    hands.setOptions({ maxNumHands: 1, modelComplexity: 0, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5, selfieMode: false });
    hands.onResults((r) => {
      const marks = (r.multiHandLandmarks ?? []).map((h) => h.map((p) => ({ x: p.x, y: p.y, z: p.z })));
      onResult?.(marks, pendingTs);
    });
    await hands.initialize();
    hooks.prog("init", 0.6);
    // 预热:着色器编译放在加载阶段
    hooks.step("GPU 预热(编译着色器,首次较慢)");
    try {
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 48;
      c.getContext("2d").fillRect(0, 0, 64, 48);
      const saved = onResult;
      onResult = null;
      await hands.send({ image: c });
      onResult = saved;
    } catch (e) {
      hooks.trace(`  预热失败(${e?.message ?? e}),忽略`);
    }
    hooks.trace(`  识别器就绪 用时 ${(performance.now() - tc).toFixed(0)}ms`);
    hooks.prog("init", 1);
    hooks.delegateChanged("GPU·老版");
  }

  // 推理一帧(异步,结果经 setOnResult 回调)
  async function send(image, ts) {
    pendingTs = ts;
    await hands.send({ image });
  }

  return {
    init,
    send,
    setOnResult: (fn) => (onResult = fn),
    downloaded: () => fetchedFromNetwork,
  };
}
