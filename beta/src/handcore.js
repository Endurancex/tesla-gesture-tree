// 手势识别核心:模型/WASM 下载缓存 + 创建识别器 + 推理。
// 不依赖 window/document,既能在 Web Worker 里跑(主路径,推理不占渲染线程),也能在主线程跑(Worker 不可用时的退路)。
import { FilesetResolver, HandLandmarker } from "../../vendor/mediapipe/vision_bundle.mjs";

// 来源列表在 init 时按页面地址生成(代码可能来自 jsDelivr,也可能来自本站):
// WASM 引擎(9MB):npmmirror(阿里)→ 代码同源(jsDelivr 或本站)→ 本站
// 手势模型(7.5MB):代码同源(jsDelivr 或本站)→ 本站 → Google 官方。
// 各来源文件逐字节相同。(hf-mirror 会跳转 huggingface.co,国内不通,不用)
function sourceLists(pageBase) {
  const uniq = (a) => [...new Set(a.filter(Boolean))];
  const page = pageBase ? (p) => new URL(p, pageBase).href : () => null;
  return {
    wasmBases: uniq([
      "https://registry.npmmirror.com/@mediapipe/tasks-vision/0.10.14/files/wasm",
      new URL("../../vendor/mediapipe/wasm", import.meta.url).href,
      page("vendor/mediapipe/wasm"),
    ]),
    models: uniq([
      new URL("../../models/hand_landmarker.task", import.meta.url).href,
      page("models/hand_landmarker.task"),
      "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    ]),
  };
}
// Cache API 的固定键:与下载来源无关(jsDelivr 网址带提交号,每次发版都会变,不能用网址当键)。
// 模型/WASM 文件更新时改这里的版本号。
// 文件大小(版本固定):多源分块并行下载用。跨域时读不到 Content-Range,所以直接写死
const FILE_SIZES = { model: 7819105, wasm: 9423986 };
const CHUNK = 384 * 1024; // 分块大小
const PAR_PER_SOURCE = 3; // 每个来源同时下载的分块数
const CACHE_KEYS = {
  model: "https://gesture-cache.local/hand_landmarker-v1.task",
  wasm: "https://gesture-cache.local/vision_wasm_internal-0.10.14.wasm",
};
// 下载卡住判定:这么久一个字节都没收到才放弃换下一个源(不再按总时长掐断,慢网速也能下完)
const STALL_MS = 20000;
// 模型/WASM 用 Cache API 缓存(按源隔离);模型文件更新时记得改版本号
const MODEL_CACHE = "gesture-model-v1";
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

  // 边下载边读取,按字节上报进度;拿不到 Content-Length(如压缩传输)时按预估大小估算。onChunk 用于「卡住」计时复位
  async function readWithProgress(response, key, guessBytes, onChunk) {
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
      onChunk?.();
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
    prog(key, 1, got, got);
    return out;
  }

  // 依次尝试多个等价来源:先查本地 Cache API(任一来源缓存过都算命中),都没有再按顺序下载。
  // 下载只在「STALL_MS 内一个字节都没收到」时才放弃换下一个源,慢但在走的下载不会被掐断。
  async function fetchFirst(urls, key, guessBytes) {
    const label = key === "model" ? "模型" : "WASM";
    const cache = await openCache();
    if (cache) {
      // 先查固定键,再查旧版本按网址存的缓存(兼容之前已缓存的车机)
      for (const url of [CACHE_KEYS[key], ...urls]) {
        try {
          const hit = await cache.match(url);
          if (hit) {
            trace(`${label} 命中本地缓存`);
            const buf = new Uint8Array(await hit.arrayBuffer());
            prog(key, 1, buf.length, buf.length, true);
            if (url !== CACHE_KEYS[key]) cache.put(CACHE_KEYS[key], new Response(buf.slice())).catch(() => {}); // 迁移到固定键
            return { buf, url };
          }
        } catch {
          /* 缓存读取失败则退回网络 */
        }
      }
    }
    fetchedFromNetwork = true;
    // 先试多源分块并行下载(国内到单个 CDN 的单连接常被限速,多连接 + 多来源能快很多);失败再逐个整文件下载
    const parSources = urls.filter((u) => !u.includes("googleapis")).slice(0, 2);
    if (FILE_SIZES[key] && parSources.length) {
      try {
        const t = performance.now();
        trace(`分块并行下载${label}:${parSources.map((u) => new URL(u).hostname).join(" + ")}`);
        const buf = await parallelDownload(parSources, key);
        const ms = performance.now() - t;
        trace(`  下载完成 ${(buf.length / 1048576).toFixed(1)}MB 用时 ${ms.toFixed(0)}ms (${(buf.length / 1048576 / (ms / 1000)).toFixed(2)}MB/s)`);
        if (cache) cache.put(CACHE_KEYS[key], new Response(buf.slice())).catch(() => {});
        return { buf, url: parSources[0] };
      } catch (e) {
        trace(`  分块下载失败(${e?.message ?? e}),改为整文件下载`);
      }
    }
    const errors = [];
    for (const url of urls) {
      const controller = new AbortController();
      let timer = 0;
      const kick = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), STALL_MS);
      };
      kick();
      try {
        const t = performance.now();
        trace(`下载${label} ${url.replace(/^https?:\/\//, "").slice(0, 60)}`);
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        kick();
        const buf = await readWithProgress(response, key, guessBytes, kick);
        const ms = performance.now() - t;
        trace(`  下载完成 ${(buf.length / 1048576).toFixed(1)}MB 用时 ${ms.toFixed(0)}ms (${(buf.length / 1048576 / (ms / 1000)).toFixed(2)}MB/s)`);
        if (cache) cache.put(CACHE_KEYS[key], new Response(buf, { headers: { "content-type": response.headers.get("content-type") || "application/octet-stream" } })).catch(() => {});
        return { buf, url };
      } catch (error) {
        const msg = error.name === "AbortError" ? `${STALL_MS / 1000}s 没有数据` : error.message;
        trace(`  ${label}下载失败(${msg}),换下一个来源`);
        errors.push(`${url}: ${msg}`);
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`${label}下载失败: ${errors.join("; ")}`);
  }

  // 多源分块并行下载:文件切成 CHUNK 大小的块,每个来源开 PAR_PER_SOURCE 条连接从队列里取块;
  // 快的来源自然多下;某块失败/卡住(STALL_MS 没数据)就放回队列换来源重试,同一块最多试 4 次
  async function parallelDownload(sources, key) {
    const size = FILE_SIZES[key];
    const out = new Uint8Array(size);
    const n = Math.ceil(size / CHUNK);
    const queue = [...Array(n).keys()];
    const tries = new Array(n).fill(0);
    const got = new Array(n).fill(0);
    const bad = new Set();
    let total = 0;
    let fatal = null;
    let remaining = n;
    const fetchChunk = async (src, i) => {
      const start = i * CHUNK;
      const end = Math.min(size, start + CHUNK) - 1;
      const controller = new AbortController();
      let timer = 0;
      const kick = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), STALL_MS);
      };
      kick();
      try {
        const res = await fetch(src, { cache: "no-store", headers: { Range: `bytes=${start}-${end}` }, signal: controller.signal });
        if (res.status !== 206) {
          controller.abort();
          throw Object.assign(new Error(`不支持分块(HTTP ${res.status})`), { noRange: true });
        }
        const reader = res.body.getReader();
        let off = start;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          kick();
          if (off + value.length > end + 1) throw new Error("分块长度不对");
          out.set(value, off);
          off += value.length;
          total += value.length;
          got[i] += value.length;
          prog(key, Math.min(0.99, total / size), total, size);
        }
        if (off !== end + 1) throw new Error("分块不完整");
      } catch (e) {
        total -= got[i];
        got[i] = 0;
        throw e;
      } finally {
        clearTimeout(timer);
      }
    };
    const worker = async (src) => {
      // 队列空了但还有块在别的连接上下载时继续等:那些块失败会被放回队列,需要有人接手
      while (remaining > 0 && !fatal) {
        if (bad.has(src)) return;
        if (!queue.length) {
          await new Promise((r) => setTimeout(r, 100));
          continue;
        }
        const i = queue.shift();
        try {
          await fetchChunk(src, i);
          remaining--;
        } catch (e) {
          if (e.noRange) bad.add(src);
          if (++tries[i] >= 4) fatal = new Error(`第 ${i} 块多次失败: ${e.message}`);
          else queue.push(i);
          if (bad.size === sources.length) fatal = new Error("所有来源都不支持分块");
        }
      }
    };
    const workers = [];
    for (const src of sources) for (let k = 0; k < PAR_PER_SOURCE; k++) workers.push(worker(src));
    await Promise.all(workers);
    if (fatal) throw fatal;
    if (total !== size) throw new Error(`下载字节数不对 ${total}/${size}`);
    // 文件头校验:模型是 zip(PK),WASM 以 \0asm 开头
    const magic = key === "model" ? [0x50, 0x4b] : [0x00, 0x61, 0x73, 0x6d];
    if (!magic.every((b, j) => out[j] === b)) throw new Error("文件头校验失败");
    prog(key, 1, size, size);
    return out;
  }

  // Module Worker 里不能用 importScripts,而 MediaPipe 靠它加载 WASM 胶水脚本:
  // 预先取回脚本文本,把 importScripts 换成同步 eval(每次创建识别器 MediaPipe 都会清掉全局 ModuleFactory,所以每次都重新 eval)
  async function patchWorkerLoader(loaderUrls) {
    if (!IN_WORKER) return;
    let code = null;
    for (const u of loaderUrls) {
      try {
        const res = await fetch(u);
        if (res.ok) {
          code = await res.text();
          break;
        }
      } catch {
        /* 换下一个 */
      }
    }
    if (code == null) throw new Error("WASM 胶水脚本下载失败");
    self.importScripts = () => {
      (0, eval)(code);
    };
  }

  async function init({ forceCpu = false, pageBase = null } = {}) {
    const { wasmBases: WASM_BASES, models: MODEL_SOURCES } = sourceLists(pageBase);
    trace(`开始初始化(${IN_WORKER ? "Worker 线程" : "主线程"})`);
    const modelP = fetchFirst(MODEL_SOURCES, "model", 7.8e6).then(({ buf }) => {
      hooks.stage("model");
      return buf;
    });
    const visionP = (async () => {
      const sets = await Promise.all(WASM_BASES.map((b) => FilesetResolver.forVisionTasks(b)));
      hooks.stage("engine");
      const { buf, url } = await fetchFirst(
        sets.map((v) => v.wasmBinaryPath),
        "wasm",
        9.0e6
      );
      const i = Math.max(0, sets.findIndex((v) => v.wasmBinaryPath === url));
      const vision = sets[i];
      // 胶水脚本优先与 WASM 同源,失败再试其它来源(各来源文件逐字节相同)
      await patchWorkerLoader([vision.wasmLoaderPath, ...sets.filter((_, j) => j !== i).map((v) => v.wasmLoaderPath)]);
      const wasmUrl = URL.createObjectURL(new Blob([buf], { type: "application/wasm" }));
      trace(`  WASM 来源 ${url.includes("npmmirror") ? "npmmirror" : url.includes("jsdelivr") ? "jsDelivr" : url.includes("gesture-cache") ? "本地缓存" : "本站"}`);
      return { ...vision, wasmBinaryPath: wasmUrl };
    })();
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
