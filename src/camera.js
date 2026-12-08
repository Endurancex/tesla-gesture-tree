// 摄像头访问封装
// 车机浏览器(2026.26+ 固件、AMD Ryzen 车机、驻车状态)会将舱内摄像头作为标准 webcam 暴露,
// 用法与桌面 Chrome 的 getUserMedia 完全一致。
export async function startCamera({ width = 1280, height = 720 } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("浏览器不支持 getUserMedia");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      width: { ideal: width },
      height: { ideal: height },
      facingMode: "user",
    },
  });
  const track = stream.getVideoTracks()[0];
  const s = track?.getSettings?.() ?? {};
  return { stream, track, width: s.width ?? width, height: s.height ?? height };
}

export function stopCamera(stream) {
  stream?.getTracks().forEach((t) => t.stop());
}
