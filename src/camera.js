// 摄像头访问封装
// 车机浏览器(2026.26+ 固件、AMD Ryzen 车机、驻车状态)会将舱内摄像头作为标准 webcam 暴露,
// 用法与桌面 Chrome 的 getUserMedia 完全一致。
const ATTEMPT_TIMEOUT_MS = 15000; // 单次请求超时(车机可能不弹权限框,请求会永远挂起)

// 这些错误重试无意义:权限被拒/非安全上下文后,再请求结果一样
const FATAL_ERRORS = new Set([
  "NotAllowedError",
  "PermissionDeniedError",
  "SecurityError",
  "AbortError",
  "TimeoutError",
]);

// 把底层错误翻译成可操作的提示(直接用于状态栏)
export function cameraErrorMessage(e) {
  switch (e?.name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "摄像头权限被拒绝:重新加载页面 → 点「启动摄像头」→ 在权限弹窗选「允许」(需 HTTPS)";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "未找到可用的舱内摄像头(需要 AMD 车机 + 2026.26+ 固件 + 驻车状态)";
    case "NotReadableError":
    case "TrackStartError":
      return "摄像头被占用或无法读取(确认驻车、且没有其他页面占用摄像头)";
    case "AbortError":
    case "TimeoutError":
      return "摄像头请求超时:浏览器没有响应权限询问,请重新加载页面再试";
    default:
      return `摄像头不可用: ${e?.name ?? "Error"} ${e?.message ?? e}`;
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error("摄像头请求超时"), { name: "TimeoutError" })),
      ms
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

// 逐步降级:user(带理想分辨率)→ user → environment → 最简 → 精确 deviceId。
// 部分车机把舱内摄像头标成 environment,或对分辨率约束过敏,逐个降级覆盖。
export async function startCamera({ width = 640, height = 480 } = {}) {
  if (!window.isSecureContext) {
    throw Object.assign(
      new Error("页面不在安全上下文(需 HTTPS 或 localhost),浏览器禁用摄像头 API"),
      { name: "SecurityError" }
    );
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(
      new Error("浏览器不支持 getUserMedia(可能非 2026.26+ 固件或非 AMD 车机)"),
      { name: "NotFoundError" }
    );
  }

  // 未授权时 enumerateDevices 也能拿到 deviceId(标签为空),作为最后的精确回退
  let deviceIds = [];
  try {
    deviceIds = (await navigator.mediaDevices.enumerateDevices())
      .filter((d) => d.kind === "videoinput")
      .map((d) => d.deviceId);
  } catch {
    /* 枚举失败不致命 */
  }

  const attempts = [
    {
      video: { width: { ideal: width }, height: { ideal: height }, facingMode: "user" },
      audio: false,
    },
    { video: { facingMode: "user" }, audio: false },
    { video: { facingMode: "environment" }, audio: false },
    { video: true, audio: false },
  ];
  if (deviceIds.length > 0) {
    attempts.push({ video: { deviceId: { exact: deviceIds[0] } }, audio: false });
  }

  let lastErr = null;
  for (const constraints of attempts) {
    try {
      const stream = await withTimeout(
        navigator.mediaDevices.getUserMedia(constraints),
        ATTEMPT_TIMEOUT_MS
      );
      const track = stream.getVideoTracks()[0];
      const s = track?.getSettings?.() ?? {};
      return {
        stream,
        track,
        width: s.width ?? width,
        height: s.height ?? height,
        frameRate: s.frameRate ?? 0,
        label: track?.label ?? "",
        // 挂挡/权限被收回时轨道会结束,回调通知上层切回演示模式
        onEnded: (cb) => track?.addEventListener("ended", cb),
      };
    } catch (e) {
      lastErr = e;
      if (FATAL_ERRORS.has(e?.name)) break; // 权限/安全问题重试无意义
    }
  }
  throw lastErr ?? Object.assign(new Error("摄像头不可用"), { name: "NotFoundError" });
}

export function stopCamera(stream) {
  stream?.getTracks().forEach((t) => t.stop());
}
