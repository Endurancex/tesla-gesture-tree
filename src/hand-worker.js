// 手势推理 Worker:模型加载、GPU 着色器编译、每帧推理都在这里,渲染线程不再被卡住
import { createHandCore } from "./handcore.js";

const post = (m) => self.postMessage(m);
const core = createHandCore({
  trace: (line) => post({ type: "trace", line }),
  prog: (key, v, got, total, cached) => post({ type: "prog", key, v, got, total, cached }),
  step: (text) => post({ type: "step", text }),
  stage: (name) => post({ type: "stage", name }),
  delegateChanged: (delegate) => post({ type: "delegate", delegate }),
});

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === "init") {
    try {
      await core.init(m.opts);
      post({ type: "ready", delegate: core.delegate(), downloaded: core.downloaded() });
    } catch (err) {
      post({ type: "initError", message: String(err?.message ?? err) });
    }
  } else if (m.type === "frame") {
    try {
      const { marks, ms } = core.detect(m.bitmap, m.ts);
      post({ type: "result", marks, ms, ts: m.ts, delegate: core.delegate() });
    } catch (err) {
      post({ type: "detectError", message: String(err?.message ?? err), ts: m.ts });
    } finally {
      m.bitmap.close?.();
    }
  }
};
