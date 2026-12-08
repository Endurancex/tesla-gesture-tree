// 摄像头访问封装
// 车机浏览器(2026.26+ 固件、AMD Ryzen 车机、驻车状态)会将舱内摄像头作为标准 webcam 暴露,
// 用法与桌面 Chrome 的 getUserMedia 完全一致。
export async function startCamera({ width = 1280, height = 720 } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("浏览器不支持 getUserMedia");
  }
  // 逐步降级:完整约束 → 只要 video → 最简请求(部分设备对 facingMode/分辨率过敏)
  const attempts = [
    {
      video: { width: { ideal: width }, height: { ideal: height }, facingMode: "user" },
      audio: false,
    },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false },
  ];
  let lastErr = null;
  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = stream.getVideoTracks()[0];
      const s = track?.getSettings?.() ?? {};
      return { stream, track, width: s.width ?? width, height: s.height ?? height };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error("摄像头不可用");
}

export function stopCamera(stream) {
  stream?.getTracks().forEach((t) => t.stop());
}
