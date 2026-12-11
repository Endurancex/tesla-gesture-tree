// 主逻辑:摄像头 → 手势识别 → 场景控制
import { createTreeScene } from "./tree.js";
import { createAudio } from "./audio.js";
import { createViewControl } from "./control.js";
import { startCamera, cameraErrorMessage } from "./camera.js";
import { initHands, handsReady, detectHands, classifyGesture } from "./hands.js";

const $ = (id) => document.getElementById(id);
const canvas = $("scene");
const video = $("preview");
const statusEl = $("status");
const gestureEl = $("gesture");
const fpsEl = $("fps");

const audio = createAudio();
const scene = createTreeScene(canvas, {
  onMode: (mode) => {
    audio.setMode(mode);
    $("btn-firework").disabled = mode !== "tree";
  },
});
// 浏览器要求用户操作后才能出声,之后手势触发的音效正常播放
document.addEventListener("pointerdown", audio.unlock);
document.addEventListener("keydown", audio.unlock);

let stream = null;
let autoDemo = true; // 无摄像头时的自动演示
let detectionFailed = false;
let lastVideoTime = -1;
const viewControl = createViewControl();
let demoTimer = 0;
let fpsAcc = 0;
let fpsT = 0;
let lastT = performance.now();

const GESTURE_TEXT = {
  fist: "✊ 握拳 → 还原",
  palm: "🖐 张手 → 爆炸放大",
  rotate: "🤏 捏住移动 → 3D 旋转",
  point: "☝️ 竖起食指 → 圣诞树烟花",
  none: "🤚 未检测到手",
};

function setStatus(text, ok = true) {
  statusEl.textContent = text;
  statusEl.title = text;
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
    setStatus(`${cameraErrorMessage(e)} → 演示模式`, false);
    autoDemo = true;
    btn.disabled = false;
    return;
  }
  stream = cam.stream;
  // 挂挡/权限被收回时轨道会结束,切回演示模式而不是画面冻结
  cam.onEnded(() => {
    if (stream !== cam.stream) return;
    stream = null;
    video.srcObject = null;
    autoDemo = true;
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
  // 第二步:手势模型
  try {
    if (!handsReady()) {
      setStatus(`摄像头 OK (${cam.width}×${cam.height}) · 加载手势模型中…`);
      const slowTimer = setTimeout(() => {
        setStatus("摄像头 OK · 首次加载需下载约 17MB,请继续等待…");
      }, 12000);
      try {
        await initHands((stage) => {
          if (stage === "init") {
            setStatus("摄像头 OK · 初始化手势识别…");
          } else {
            const which = stage === "model" ? "手势模型" : "识别引擎";
            setStatus(`摄像头 OK · ${which}已就绪,继续下载剩余部分…`);
          }
        });
      } finally {
        clearTimeout(slowTimer);
      }
    }
    autoDemo = false;
    detectionFailed = false;
    setStatus(
      `摄像头已开启 ${cam.width}×${cam.height}${cam.label ? ` (${cam.label})` : ""} · 把手举到舱内摄像头视野内`
    );
  } catch (e) {
    setStatus(`摄像头 OK,但手势模型加载失败: ${e.message ?? e} → 演示模式`, false);
    autoDemo = true;
  }
  btn.disabled = false;
}

function frame(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  // ---- 手势识别:每个新视频帧都推理,连续 2 帧一致即触发;捏合需松开后才能再次触发 ----
  if (stream && handsReady() && !detectionFailed && video.readyState >= 2) {
    if (video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      let marks;
      try {
        marks = detectHands(video);
      } catch (e) {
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
      const gestures = marks.map((hand) => classifyGesture(hand, aspect));
      const action = viewControl.update(marks, gestures, now);

      if (action.rotate) scene.rotateBy(action.rotate.yaw, action.rotate.pitch);
      if (action.firework) scene.launchFirework();
      if (action.mode === "explode") {
        scene.setExplosion(action.strength ?? 1);
      } else if (action.mode === "restore") {
        scene.setExplosion(0);
        scene.resetView();
      } else {
        scene.setExplosion(0);
      }
      if (action.swipe === "left") scene.setMode("tree");
      if (action.swipe === "right") scene.setMode("galaxy");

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
  }

  // ---- 无摄像头时的自动演示:定时切换形态 ----
  if (autoDemo) {
    demoTimer += dt;
    if (demoTimer > 7) {
      demoTimer = 0;
      scene.setMode(Math.random() < 0.55 ? "tree" : "galaxy");
    }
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
$("btn-reset").addEventListener("click", () => scene.resetView());
$("btn-firework").addEventListener("click", () => scene.launchFirework());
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
