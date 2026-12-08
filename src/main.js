// 主逻辑:摄像头 → 手势识别 → 场景控制
import { createTreeScene } from "./tree.js";
import { startCamera } from "./camera.js";
import { initHands, handsReady, detectHands, classifyGesture } from "./hands.js";

const $ = (id) => document.getElementById(id);
const canvas = $("scene");
const video = $("preview");
const statusEl = $("status");
const gestureEl = $("gesture");
const fpsEl = $("fps");

const scene = createTreeScene(canvas);

let stream = null;
let autoDemo = true; // 无摄像头时的自动演示
let lastVideoTime = -1;
let lastDetect = 0;
let stableGesture = "none";
let stableFrames = 0;
let lastTrigger = 0;
let demoTimer = 0;
let fpsAcc = 0;
let fpsT = 0;
let lastT = performance.now();

const GESTURE_TEXT = {
  fist: "✊ 握拳 → 圣诞树",
  palm: "🖐 张手 → 银河",
  pinch: "🤏 捏合 → 烟花",
  none: "🤚 未检测到手",
};

function setStatus(text, ok = true) {
  statusEl.textContent = text;
  statusEl.dataset.ok = ok ? "1" : "0";
}

// 页面加载后立即后台预加载手势模型(几 MB,先下载好)
initHands().catch(() => setStatus("手势模型加载失败(网络不可达?)", false));

async function enableCamera() {
  const btn = $("btn-camera");
  btn.disabled = true;
  // 第一步:摄像头(失败与模型加载分开报告,避免误导)
  let cam;
  try {
    setStatus("请求摄像头权限…");
    cam = await startCamera();
  } catch (e) {
    setStatus(`摄像头不可用: ${e.name ?? "Error"} ${e.message ?? e} → 演示模式`, false);
    autoDemo = true;
    btn.disabled = false;
    return;
  }
  stream = cam.stream;
  video.srcObject = stream;
  await video.play().catch(() => {});
  // 第二步:手势模型
  try {
    if (!handsReady()) {
      setStatus(`摄像头 OK (${cam.width}×${cam.height}) · 加载手势模型中…`);
      await initHands();
    }
    autoDemo = false;
    setStatus(`摄像头已开启 ${cam.width}×${cam.height} · 把手举到舱内摄像头视野内`);
  } catch (e) {
    setStatus(`摄像头 OK,但手势模型加载失败: ${e.message ?? e} → 演示模式`, false);
    autoDemo = true;
  }
  btn.disabled = false;
}

function triggerGesture(g) {
  if (g === "fist") scene.setMode("tree");
  else if (g === "palm") scene.setMode("galaxy");
  else if (g === "pinch") scene.burst();
}

function frame(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  // ---- 手势识别(节流到 ~30fps,手势需连续 3 帧稳定 + 900ms 冷却防抖) ----
  if (stream && now - lastDetect > 33) {
    lastDetect = now;
    if (video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const marks = detectHands(video);
      const raw = marks.length > 0 ? classifyGesture(marks[0]) : "none";
      if (raw === stableGesture) {
        stableFrames++;
      } else {
        stableGesture = raw;
        stableFrames = 1;
      }
      if (stableFrames >= 3 && now - lastTrigger > 900) {
        lastTrigger = now;
        triggerGesture(raw);
      }
      // 诊断信息:区分「没看到手」和「看到手但没匹配上手势」
      gestureEl.textContent =
        marks.length > 0 && raw === "none"
          ? "👋 检测到手,但没匹配上手势(试试更夸张的握拳/张手)"
          : GESTURE_TEXT[raw];
    }
  }

  // ---- 无摄像头时的自动演示:定时切换形态 + 随机烟花 ----
  if (autoDemo) {
    demoTimer += dt;
    if (demoTimer > 7) {
      demoTimer = 0;
      scene.setMode(Math.random() < 0.55 ? "tree" : "galaxy");
    }
    if (Math.random() < dt * 0.25) scene.burst(); // 平均每 4 秒一次
  }

  scene.render(dt);

  fpsAcc++;
  fpsT += dt;
  if (fpsT >= 0.5) {
    fpsEl.textContent = `${Math.round(fpsAcc / fpsT)} FPS`;
    fpsAcc = 0;
    fpsT = 0;
  }

  requestAnimationFrame(frame);
}

$("btn-camera").addEventListener("click", enableCamera);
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
$("btn-burst").addEventListener("click", () => scene.burst());
$("btn-preview").addEventListener("click", () => video.classList.toggle("hidden"));
$("btn-fs").addEventListener("click", () => {
  document.documentElement.requestFullscreen?.().catch(() => {});
});

// 禁止页面拖动/缩放(车机浏览器可能把页面拖走,导致只能看到一部分画面)
document.addEventListener(
  "touchmove",
  (e) => e.preventDefault(),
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
