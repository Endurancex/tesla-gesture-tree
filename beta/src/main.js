// 主逻辑:摄像头 → 手势识别 → 场景控制
import { createTreeScene } from "./tree.js";
import { createAudio } from "./audio.js";
import { createViewControl } from "./control.js";
import { gestureFeatures, GESTURE_TUNING } from "./gesture.js";
import { startCamera, cameraErrorMessage } from "./camera.js";
import { cycleMode } from "./modes.js";
import { initHands, handsReady, requestHands, takeHandsResult, loadTrace, downloadedFromNetwork, loadProgress, loadDetail, handsPerf } from "./hands.js";

window.__appStarted = true; // 通知开屏脚本:页面脚本已到位,提示交给 main.js
try {
  sessionStorage.removeItem("threeTried"); // 已加载成功,下次仍从首选来源开始
  sessionStorage.removeItem("appTried");
} catch {
  /* 忽略 */
}
const $ = (id) => document.getElementById(id);
const canvas = $("scene");
const video = $("preview");
const statusEl = $("status");
const gestureEl = $("gesture");
const fpsEl = $("fps");

const audio = createAudio();
let curMode = "tree";
let gestureSpeed = 1; // 手势给出的穿梭速度
let demoClock = 0;
const flyPill = $("fly-speed");
const fwBtn = $("btn-firework");

const GUIDE = {
  tree: [
    ["✊", "握拳", "还原"],
    ["🖐", "张手", "爆炸放大"],
    ["🤏", "捏住移动", "3D 旋转"],
    ["🤘", "食指伸出", "中/无名指弯,小指随意"],
    ["👋", "左右挥动", "切换 树/银河/穿梭"],
    ["🤚", "未检测到", "自动演示"],
  ],
  fly: [
    ["🖐", "张手", "加速"],
    ["✊", "握拳", "慢动作"],
    ["🤏", "捏合", "切换视角"],
    ["👋", "左右挥动", "切换模式"],
    ["🤚", "未检测到", "自动演示"],
  ],
};
GUIDE.galaxy = GUIDE.tree;

function applyModeUI(mode) {
  document.body.dataset.mode = mode;
  window.dispatchEvent(new CustomEvent("modechange", { detail: mode }));
  const ul = document.querySelector("#gesture-guide ul");
  if (ul) {
    ul.textContent = "";
    for (const [ic, b, small] of GUIDE[mode] ?? GUIDE.tree) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="ic">${ic}</span><span><b>${b}</b><small>${small}</small></span>`;
      ul.appendChild(li);
    }
  }
  fwBtn.textContent = mode === "fly" ? "🎥 视角" : "🎆 烟花";
  fwBtn.disabled = mode === "galaxy";
  flyPill.hidden = mode !== "fly";
  gestureSpeed = 1;
}

const scene = createTreeScene(canvas, {
  onMode: (mode) => {
    curMode = mode;
    audio.setMode(mode);
    applyModeUI(mode);
  },
});
applyModeUI("tree");
// 浏览器要求用户操作后才能出声,之后手势触发的音效正常播放
document.addEventListener("pointerdown", audio.unlock);
document.addEventListener("keydown", audio.unlock);
document.addEventListener("touchstart", audio.unlock, { passive: true });
document.addEventListener("click", audio.unlock);
// 开屏就尝试出声:浏览器自动播放策略允许(之前在本站点有过交互)时直接有声音;
// 不允许时显示「点一下开启声音」提示,任意一次点击/触摸即可解锁
audio.unlock();
{
  const pill = document.createElement("div");
  pill.id = "sound-hint";
  pill.textContent = "🔇 浏览器限制自动播放 · 点一下屏幕任意处开启声音";
  pill.style.cssText =
    "position:fixed;left:50%;bottom:86px;transform:translateX(-50%);z-index:60;padding:8px 14px;border-radius:999px;background:rgba(8,14,30,.78);color:#ffd45e;font-size:13px;pointer-events:none;box-shadow:0 4px 18px rgba(0,0,0,.35);transition:opacity .4s";
  document.body.appendChild(pill);
  const check = () => {
    const on = audio.isRunning() || audio.isMuted();
    pill.style.opacity = on ? "0" : "1";
    if (on) {
      clearInterval(iv);
      setTimeout(() => pill.remove(), 500);
    }
  };
  const iv = setInterval(check, 700);
  setTimeout(check, 300);
}

let stream = null;
let lastActionMode = null; // 手势音效只在状态切换瞬间触发一次
let autoDemo = true; // 无摄像头时的自动演示
// 调试:网址加 ?debug=1,手势胶囊多一行实时识别数值(用来排查"某个手势识别不出来")
const DEBUG_GESTURE = new URLSearchParams(location.search).has("debug");
// 版本号:每次改动后手动更新(日期.序号),?debug=1 时显示在右上角,用来确认车机上跑的是不是最新部署
const APP_VERSION = "2026-12-12.15-legacy-beta";
// ?debug=1:左上角显示加载耗时日志(模型/WASM 下载、GPU/CPU 初始化、首帧推理),用来定位车机上哪一步慢
if (DEBUG_GESTURE) {
  const box = document.createElement("pre");
  box.style.cssText =
    "position:fixed;left:6px;top:6px;z-index:99;margin:0;max-width:92vw;max-height:60vh;overflow:auto;padding:6px 8px;border-radius:8px;background:rgba(0,0,0,.72);color:#9ef;font:11px/1.35 monospace;white-space:pre-wrap;pointer-events:none";
  document.body.appendChild(box);
  const nav = performance.getEntriesByType("navigation")[0];
  // 常驻性能行:FPS / 单次手势推理耗时 / 用的是 GPU 还是 CPU / 像素比,用来判断卡在渲染还是识别
  var perfEl = document.createElement("div");
  perfEl.style.cssText =
    "position:fixed;left:6px;bottom:6px;z-index:99;padding:4px 8px;border-radius:8px;background:rgba(0,0,0,.72);color:#ffd45e;font:11px monospace;pointer-events:none";
  document.body.appendChild(perfEl);
  const verEl = document.createElement("div");
  verEl.textContent = `v${APP_VERSION}`;
  verEl.style.cssText =
    "position:fixed;right:6px;top:6px;z-index:99;padding:4px 8px;border-radius:8px;background:rgba(0,0,0,.72);color:#9ef;font:11px monospace;pointer-events:none";
  document.body.appendChild(verEl);
  const draw = () => {
    box.textContent = loadTrace.join("\n");
  };
  window.addEventListener("loadtrace", draw);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.duration > 800) loadTrace.push(`[资源慢] ${e.name.replace(/^https?:\/\//, "").slice(0, 55)} ${e.duration.toFixed(0)}ms ${(e.transferSize / 1024).toFixed(0)}KB`);
    }
    draw();
  }).observe({ type: "resource", buffered: true });
  loadTrace.push(`three.js 来源: ${window.__threeSrc ?? "?"} · 页面代码来源: ${window.__appSrc ?? "?"} ${window.__appBase ?? ""}`);
  loadTrace.push(`页面 DOM 就绪 ${nav ? nav.domContentLoadedEventEnd.toFixed(0) : "?"}ms · UA ${navigator.userAgent.slice(0, 80)}`);
  draw();
}
if (DEBUG_GESTURE) $("gesture").style.whiteSpace = "pre-line";
const DETECT_MIN_GAP_MS = 40; // 推理最小间隔(≈25Hz;手势防抖帧数按 20~25fps 调)
const DETECT_MAX_GAP_MS = 70; // 主线程退路时的最大间隔(≈14Hz)
// Worker 模式:推理不占渲染线程,只按最小间隔 + 「上一帧算完才投下一帧」限流;
// 主线程退路:按推理耗时自适应拉长间隔,把一半帧时间留给渲染
const detectGapMs = (hp) =>
  hp.mode === "worker" ? DETECT_MIN_GAP_MS : Math.min(DETECT_MAX_GAP_MS, Math.max(DETECT_MIN_GAP_MS, hp.detectMs * 1.5));
let lastDetectAt = 0;
const FW_REPEAT_MS = 330; // 保持食指时烟花发射间隔(毫秒)
let nextFwAt = 0;
let detectionFailed = false;
let lastVideoTime = -1;
const viewControl = createViewControl();
let demoTimer = 0;
// 自适应画质:帧率持续偏低就降渲染分辨率(最低 0.5),稳定在高帧率一段时间后再逐步回升
let qScale = 1;
let lowWin = 0;
let highWin = 0;
let lastQDownAt = 0;
let fpsAcc = 0;
let fpsT = 0;
let lastT = performance.now();

const GESTURE_TEXT = {
  fist: "✊ 握拳 → 还原",
  palm: "🖐 张手 → 爆炸放大",
  rotate: "🤏 捏住移动 → 3D 旋转",
  point: "🤘 食指伸出(中/无名指弯,小指随意)→ 持续放烟花",
  none: "🤚 未检测到手",
};
const FLY_TEXT = {
  palm: "🖐 张手 → 加速",
  fist: "✊ 握拳 → 慢动作",
  pinch: "🤏 捏合 → 切换视角",
  point: "🤘 摇滚手势(穿梭模式无效)",
};

// 对渲染侧新接口做防御:方法不存在时静默忽略
const flyCall = (name, ...args) => (typeof scene[name] === "function" ? scene[name](...args) : undefined);
// 声画同步:穿梭模式里每个烟花起爆时,渲染侧通知音频播放对应爆炸声(含距离与左右声像)
flyCall("setFlyBurstHandler", (b) => audio.flyBurst?.(b));
function nextCamera() {
  flyCall("nextFlyCamera");
  updateFlyPill(true);
}
const fmtSpeed = (v) => `${v < 0.8 ? "🐢" : "⚡"} ${v.toFixed(v < 1 ? 2 : 1)}×`;
let pillT = 0;
function updateFlyPill(force = false) {
  if (curMode !== "fly" || (!force && nowMs() - pillT < 150)) return;
  pillT = nowMs();
  const st = typeof scene.getFlyState === "function" ? scene.getFlyState() : null;
  const v = st && Number.isFinite(st.speed) ? st.speed : 1;
  flyPill.textContent = fmtSpeed(v) + (st?.cameraName ? ` · ${st.cameraName}` : "");
  flyPill.title = "穿梭速度 / 当前视角";
}
function nowMs() {
  return performance.now();
}

function setStatus(text, ok = true) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.title = text;
  statusEl.dataset.ok = ok ? "1" : "0";
}

// 界面收起/展开(开关逻辑在 index.html 内联脚本里,这里只发事件)
const uiCollapse = (c) => window.dispatchEvent(new CustomEvent(c ? "ui-collapse" : "ui-expand"));

// 加载进度:模型 / 引擎 / 初始化 三步,状态栏只写「n/3」+ 当前在做什么,保持简短
// 顶部进度条:随 hands.js 的 loadprogress 事件更新,加载完成后淡出;状态胶囊"已就绪"1.5 秒后也隐藏
const loadbar = $("loadbar");
const loadFill = loadbar.firstElementChild;
const loadHint = $("loadhint");
const loadT0 = performance.now();
let shownPct = 0; // 显示用进度:真实进度 + 缓慢爬升(初始化/预热这类没有字节进度的步骤也不会看起来卡死)
let loadDone = false;
const MB = (b) => (b / 1048576).toFixed(1);
function fileLine(name, d, approxMB) {
  if (d.cached) return `${name} ✓ 本地缓存`;
  if (d.total && d.got >= d.total) return `${name} ✓ ${MB(d.total)}MB`;
  if (d.got) return `${name} ${MB(d.got)} / ${MB(d.total)}MB`;
  return `${name} 等待中(约 ${approxMB}MB)`;
}
function showLoadPct() {
  if (loadDone || handsReady()) return;
  const real = loadProgress() * 100;
  shownPct = Math.max(shownPct, real);
  const pct = Math.floor(shownPct);
  loadFill.style.width = pct + "%";
  loadbar.setAttribute("aria-valuenow", String(pct));
  const d = loadDetail();
  const secs = Math.round((performance.now() - loadT0) / 1000);
  const downloading = (!d.model.cached && d.model.got < (d.model.total || 1)) || (!d.wasm.cached && d.wasm.got < (d.wasm.total || 1));
  const step = downloading ? "下载手势识别文件" : d.step || "准备中";
  loadHint.innerHTML =
    `<b>⏳ 手势识别加载中 ${pct}%</b> · ${step} · 已用 ${secs}s` +
    `<small>${fileLine("手势模型", d.model, 7.5)} · ${fileLine("识别引擎", d.wasm, 9)}</small>` +
    (downloading || !(d.model.cached && d.wasm.cached)
      ? "<small>首次打开需下载十几 MB 的手势识别文件,国内网络可能要一两分钟,请耐心等待;下载后会缓存,下次打开很快。</small>"
      : "<small>文件已缓存,正在初始化识别器(GPU 首次编译较慢),请稍候。</small>") +
    "<small>加载期间可以先看自动演示 🎄</small>";
  setStatus(`⏳ 加载 ${pct}% · ${step}`);
}
window.addEventListener("loadprogress", showLoadPct);
// 每 300ms 向「下一个里程碑」缓慢爬升,最多领先真实进度 12%,且不超过 98%
setInterval(() => {
  if (loadDone || handsReady()) return;
  const real = loadProgress() * 100;
  const cap = Math.min(98, real + 12);
  if (shownPct < cap) shownPct += (cap - shownPct) * 0.04;
  showLoadPct();
}, 300);
function finishLoadBar(ok) {
  if (loadDone && ok) return;
  loadDone = true;
  loadbar.classList.toggle("err", !ok);
  loadFill.style.width = "100%";
  if (ok) {
    loadHint.innerHTML = `<b>✅ 手势识别已就绪</b><small>${stream ? "把手举到摄像头前试试" : "点「启动摄像头」即可用手势控制"}</small>`;
    setTimeout(() => {
      loadbar.classList.add("done");
      loadHint.classList.add("done");
    }, 1500);
  } else {
    loadHint.classList.add("done");
  }
}
const loadSteps = new Set();
function renderLoad() {
  showLoadPct();
}
function onStage(stage) {
  loadSteps.add(stage);
  if (!handsReady()) renderLoad();
}

// 摄像头按钮是开关:未开启显示「启动摄像头」,开启后显示「关闭摄像头」,再点即关闭并回到演示模式
function setCamBtn(on) {
  const b = $("btn-camera");
  b.textContent = on ? "📷 关闭摄像头" : "📷 启动摄像头";
  b.setAttribute("aria-pressed", on ? "true" : "false");
}
function disableCamera() {
  const s = stream;
  stream = null; // 先置空:onEnded 回调与帧循环据此判断,不会把主动关闭当成"断开"
  video.srcObject = null;
  s?.getTracks().forEach((t) => t.stop());
  autoDemo = true;
  viewControl.reset?.();
  scene.setExplosion(0);
  gestureEl.textContent = GESTURE_TEXT.none;
  setCamBtn(false);
  setStatus("摄像头已关闭 → 自动演示中");
  uiCollapse(false);
}

async function enableCamera() {
  const btn = $("btn-camera");
  btn.disabled = true;
  // 第一步:摄像头(失败与模型加载分开报告,避免误导)
  let cam;
  try {
    setStatus("⏳ 请求摄像头…");
    cam = await startCamera();
  } catch (e) {
    setStatus(`${cameraErrorMessage(e)} → 演示模式`, false);
    autoDemo = true;
    btn.disabled = false;
    uiCollapse(false);
    return;
  }
  stream = cam.stream;
  // 挂挡/权限被收回时轨道会结束,切回演示模式而不是画面冻结
  cam.onEnded(() => {
    if (stream !== cam.stream) return;
    stream = null;
    video.srcObject = null;
    autoDemo = true;
    setCamBtn(false);
    setStatus("摄像头已断开(可能已挂挡或权限被收回)→ 演示模式", false);
  });
  video.srcObject = stream;
  try {
    await video.play();
  } catch (e) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    autoDemo = true;
    setStatus(`摄像头视频播放失败: ${e.name ?? "Error"} ${e.message ?? e}`, false);
    btn.disabled = false;
    return;
  }
  setCamBtn(true); // 摄像头已在运行:按钮变为「关闭摄像头」(模型加载期间按钮禁用,避免中途关闭)
  // 第二步:手势模型
  try {
    if (!handsReady()) {
      renderLoad();
      await initHands();
    }
    autoDemo = false;
    detectionFailed = false;
    finishLoadBar(true);
    const ready = "✅ 已就绪 · 把手举到摄像头前";
    setStatus(ready);
    setTimeout(() => {
      if (statusEl.textContent === ready) statusEl.hidden = true; // 初始化结束后状态条自动隐藏,出错时会重新显示
    }, 1500);
    uiCollapse(true); // 初始化完成且摄像头已开:收起按钮栏,让出画面
  } catch (e) {
    finishLoadBar(false);
    setStatus(`手势模型加载失败: ${e.message ?? e} → 演示模式`, false);
    autoDemo = true;
    uiCollapse(false);
  }
  btn.disabled = false;
}

function frame(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  // ---- 手势识别:每个新视频帧都推理,连续 2 帧一致即触发;捏合需松开后才能再次触发 ----
  if (stream && handsReady() && !detectionFailed && video.readyState >= 2) {
    // 投递新视频帧去推理(Worker 里异步算;上一帧没算完自动跳过)
    if (video.currentTime !== lastVideoTime && now - lastDetectAt >= detectGapMs(handsPerf()) && requestHands(video, now)) {
      lastVideoTime = video.currentTime;
      lastDetectAt = now;
    }
    // 有新结果才更新手势(时间戳用该帧的采集时刻)
    const res = takeHandsResult();
    if (res) {
      const tsHand = res.ts;
      const marks = res.marks;
      if (res.error) {
        const e = res.error;
        detectionFailed = true;
        autoDemo = true;
        gestureEl.textContent = "手势识别出错";
        setStatus(`手势识别失败: ${e.message ?? e}`, false);
        console.error("手势识别失败", e);
        requestAnimationFrame(frame);
        return;
      }
      // 只锁定第一只进入画面的手;后续第二只手被忽略
      const aspect = video.videoWidth / video.videoHeight || 4 / 3;
      // 分类(带迟滞)与多帧防抖都在 viewControl 内完成
      const action = viewControl.update(marks, null, tsHand, aspect, curMode);

      if (curMode === "fly") {
        if (typeof action.flySpeed === "number") gestureSpeed = action.flySpeed;
        if (action.flyCamera) nextCamera();
        if (action.swipe) scene.setMode(cycleMode(curMode, action.swipe));
        gestureEl.textContent =
          marks.length === 0
            ? GESTURE_TEXT.none
            : (FLY_TEXT[action.gesture] ?? "👋 检测到手,但没匹配上手势") + `  · ${marks.length} 只手`;
      } else {
      if (action.rotate) scene.rotateBy(action.rotate.yaw, action.rotate.pitch);
      // 食指被稳定识别后保持着就持续放烟花(control 只给首发信号,后续按固定间隔重复);
      // 丢帧保持期(held)不继续放,放下食指立刻停
      if (action.kind === "point" && !action.held) {
        if (action.firework || now >= nextFwAt) {
          scene.launchFirework();
          audio.firework();
          nextFwAt = now + FW_REPEAT_MS;
        }
      } else {
        nextFwAt = 0;
      }
      if (action.mode !== lastActionMode) {
        if (action.mode === "explode" || action.mode === "restore") audio.gesture(action.mode);
        lastActionMode = action.mode;
      }
      if (action.mode === "explode") {
        scene.setExplosion(action.strength ?? 1);
      } else if (action.mode === "restore") {
        scene.setExplosion(0);
        scene.resetView();
      } else {
        scene.setExplosion(0);
      }
      if (action.swipe) scene.setMode(cycleMode(curMode, action.swipe));

      const parts = [];
      if (action.kind && GESTURE_TEXT[action.kind]) parts.push(GESTURE_TEXT[action.kind]);
      // 诊断信息:区分「没看到手」和「看到手但没匹配上手势」
      gestureEl.textContent =
        marks.length === 0
          ? GESTURE_TEXT.none
          : parts.length === 0
            ? "👋 检测到手,但没匹配上手势(试试更夸张的握拳/张手)"
            : `${parts.join("  ＋  ")}  · ${marks.length} 只手`;
      }
      if (DEBUG_GESTURE && marks[0]) {
        const f = gestureFeatures(marks[0], aspect);
        if (f) {
          const ok = (b) => (b ? "✓" : "✗");
          const T = GESTURE_TUNING;
          gestureEl.textContent +=
            `\n原始:${f.raw} 稳定:${action.kind ?? "-"}` +
            `\n食指伸直 ${f.index.toFixed(2)} ${ok(f.point.index)}(需>${T.pointIndex})` +
            `\n中/无 ${f.middle.toFixed(2)}/${f.ring.toFixed(2)} ${ok(f.point.others)}(需都<${T.pointOthers})` +
            `\n指尖距掌心 ${f.reach.toFixed(2)} ${ok(f.point.reach)}(需>${T.pointReach})  拇食间距 ${f.gap.toFixed(2)} ${ok(f.point.gap)}(需>0.35)`;
          const rj = viewControl.swipeReject?.();
          if (rj && tsHand - rj.t < 3000) gestureEl.textContent += `\n挥动未触发:${rj.reason}(位移 ${rj.dx.toFixed(2)})`;
        }
      }
    }
  }

  // ---- 自动演示(没摄像头、或模型还在加载时):树/银河缓慢转动,圣诞树随机放烟花,定时切换形态 ----
  if (autoDemo) {
    if (curMode !== "fly") scene.rotateBy(dt * 0.12, Math.sin(demoClock * 0.3) * dt * 0.03);
    if (curMode === "tree" && Math.random() < dt / 2.5) {
      scene.launchFirework(); // 平均每 2.5 秒一发
      audio.firework();
    }
    demoTimer += dt;
    if (demoTimer > 7) {
      demoTimer = 0;
      const others = ["tree", "galaxy", "fly"].filter((m) => m !== curMode);
      scene.setMode(others[Math.floor(Math.random() * others.length)]);
    }
  }

  demoClock += dt;
  // ---- 穿梭速度:手势 > 演示自动变速 ----
  if (curMode === "fly") {
    let v = gestureSpeed;
    if (autoDemo && !stream) {
      const w = Math.sin(demoClock / 4);
      v = w >= 0 ? 1 + 1.2 * w : 1 + 0.8 * w; // 0.2 ~ 2.2 缓慢往复
    }
    flyCall("setFlySpeed", v);
    audio.setSpeed?.(v);
    updateFlyPill();
  }

  scene.render(dt);
  window.__sceneOk = true; // 首帧渲染成功:开屏诊断脚本停止

  fpsAcc++;
  fpsT += dt;
  if (fpsT >= 0.5) {
    fpsEl.textContent = `${Math.round(fpsAcc / fpsT)} FPS`;
    if (DEBUG_GESTURE) {
      const hp = handsPerf();
      perfEl.textContent = `FPS ${Math.round(fpsAcc / fpsT)} · 推理 ${hp.detectMs ? hp.detectMs.toFixed(1) : "-"}ms(${hp.delegate}) 间隔≥${detectGapMs(hp).toFixed(0)}ms · 像素比 ${(Math.min(window.devicePixelRatio || 1, 1.5) * qScale).toFixed(2)} · 画布 ${innerWidth}×${innerHeight}`;
    }
    const fpsNow = fpsAcc / fpsT;
    lowWin = fpsNow < 40 ? lowWin + 1 : 0;
    highWin = fpsNow > 55 ? highWin + 1 : 0;
    if (lowWin >= 3 && qScale > 0.5) {
      qScale = Math.max(0.5, qScale * 0.8);
      scene.setQuality(qScale);
      lastQDownAt = now;
      lowWin = 0;
    } else if (highWin >= 10 && qScale < 1 && now - lastQDownAt > 10000) {
      qScale = Math.min(1, qScale * 1.15);
      scene.setQuality(qScale);
      highWin = 0;
    }
    fpsAcc = 0;
    fpsT = 0;
  }

  requestAnimationFrame(frame);
}

$("btn-camera").addEventListener("click", () => (stream ? disableCamera() : enableCamera()));
$("btn-demo").addEventListener("click", () => {
  autoDemo = true;
  demoTimer = 0;
  setStatus("自动演示模式(无摄像头也可玩)");
});
$("btn-tree").addEventListener("click", () => {
  autoDemo = false;
  scene.setMode("tree");
});
$("btn-galaxy").addEventListener("click", () => {
  autoDemo = false;
  scene.setMode("galaxy");
});
$("btn-fly").addEventListener("click", () => {
  autoDemo = false;
  scene.setMode("fly");
});
$("btn-reset").addEventListener("click", () => scene.resetView());
$("btn-firework").addEventListener("click", () => {
  if (curMode === "fly") return nextCamera();
  scene.launchFirework();
  audio.firework();
});
$("btn-sound").addEventListener("click", (e) => {
  audio.setMuted(!audio.isMuted());
  e.currentTarget.textContent = audio.isMuted() ? "🔇 静音" : "🔊 声音";
});
$("btn-preview").addEventListener("click", () => video.classList.toggle("hidden"));
$("btn-fs").addEventListener("click", () => {
  document.documentElement.requestFullscreen?.().catch(() => {});
});

// 禁止页面拖动/缩放(车机浏览器可能把页面拖走,导致只能看到一部分画面)
document.addEventListener(
  "touchmove",
  (e) => { if (!e.target.closest("#controls")) e.preventDefault(); },
  { passive: false }
);
document.addEventListener("gesturestart", (e) => e.preventDefault());

function onResize() {
  // 优先用 visualViewport(车机浏览器缩放/工具栏会改变实际可视区域)
  const vv = window.visualViewport;
  scene.resize(vv ? vv.width : window.innerWidth, vv ? vv.height : window.innerHeight);
}
window.addEventListener("resize", onResize);
window.visualViewport?.addEventListener("resize", onResize);
onResize();

requestAnimationFrame(frame);

// 页面打开即自动开始:后台加载手势模型 + 请求摄像头(浏览器会弹权限提示);失败则展开按钮栏供手动重试
initHands(onStage).then(() => finishLoadBar(true), () => finishLoadBar(false));
enableCamera();
