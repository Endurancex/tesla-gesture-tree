# CLAUDE.md

特斯拉车机手势圣诞树(纯静态页面:three.js + MediaPipe 手势识别,GitHub Pages 部署)。

## 开发与测试
- 无构建步骤,`index.html` + `src/*.js` 直接运行;`vendor/` 内是本地化的 three.js 与 MediaPipe。
- 测试:`for f in tests/*.test.mjs; do node --test $f; done`(没有 `npm test`)。
- 本机静态服务:服务器上 `python3 -m http.server 8791 --bind 127.0.0.1`,经隧道访问。

## 版本号
- `src/main.js` 里的 `APP_VERSION`(格式 `日期.序号`)在 `?debug=1` 时显示在右上角。
- **每次改动代码后都要递增它**,用来确认车机上跑的是不是最新部署(缓存/Pages 延迟会导致跑旧文件)。

## 同步到本地并部署
- 本地 Windows 仓库:`C:\GitHub\tesla-gesture-tree`,通过反向隧道访问:`ssh -p 2222 shengjie@127.0.0.1`(需用户先开隧道;远端是 cmd,`^` 要写成 `^^`)。
- 同步方式:服务器上 `git format-patch -1 --stdout`,`scp -P 2222` 到 `C:/Users/shengjie/`,再 `git am`。补丁应用后提交哈希与服务器不同,内容一致。
- **推送到 GitHub 要用户自己在本机执行 `git push origin main`**(隧道里的远端会话连不上 GitHub,SSL 证书错误)。推完 Pages 部署约 1~2 分钟,车机强制刷新。

## 车机(AMD Ryzen,Chrome)的性能结论
- 手势推理在 Web Worker 里跑(`src/hand-worker.js` + `src/handcore.js`),不占渲染线程;Worker 起不来自动退回主线程。`?noworker` 强制主线程,`?cpu=1` 强制 CPU。
- 车机 CPU 单次推理约 76ms,优先 GPU:GPU 5s 未就绪先用 CPU 顶上,GPU 好了热切换。
- 自适应渲染分辨率在 `main.js`(帧率<40 降分辨率,最低 0.5)。
- 模型/WASM 用 Cache API 缓存,按源(origin)隔离;访问地址变了会重新下载。`?debug=1` 追踪里能看到缓存状态和当前源。
- 手势按帧计的防抖是按约 20fps 调的;平滑系数已按采样间隔折算,推理间隔限 33~70ms。

## 手势引擎
- 默认:老版 MediaPipe Hands(`src/legacyhands.js`),轻量模型,全部文件来自 npmmirror `@mediapipe/hands@0.4.1675469240`(它在 npmmirror 白名单里),主线程 GPU 推理。
- `?engine=tasks`:新版 tasks-vision(Worker 推理,`handcore.js`/`hand-worker.js`),模型 `.task` 无国内源。
- 新版 `.task` 不能用老版 tflite 拼(缺 NormalizationOptions 元数据)。两者关键点在官方示例图上平均相差约 2% 掌长。

## 资源来源与缓存(国内网络)
- 页面代码(src/)和手势模型:jsDelivr `gh/Endurancex/tesla-gesture-tree@<APP_REF>` → Pages。`APP_REF` 在 `index.html`,用 `tools/stamp.sh <sha>` 写入,**必须是 GitHub 上的提交号(PC 推送的那个,不是服务器上的)**;流程:代码提交 → 同步到 PC → 取 PC 的 HEAD → stamp → 再提交同步。`?app=jsd|pages` 指定。
- 代码跨域加载时 Worker 用同源 blob 包一层(`hands.js`)。
- 模型/WASM:多源分块并行下载(384KB 块,每源 3 连接,`cache:no-store` 才能拿到 206),失败退回整文件;Cache API 用固定键(`CACHE_KEYS`),与来源网址无关。
- three.js:`index.html` 内联脚本动态写 importmap,顺序 npmmirror → staticfile → 本站 `vendor/`;加载失败记入 sessionStorage 后刷新换下一个。`?three=cn|sf|local` 指定。
- MediaPipe WASM:npmmirror → 本站(`src/handcore.js` 的 `WASM_BASES`)。手势模型 `.task` 没有国内镜像(npmmirror 只给白名单包;hf-mirror 会跳转 huggingface.co),只能本站 → Google。
- 各来源文件已核对 SHA-1 与本地 `vendor/`、`models/` 一致;升级版本时要同步改网址里的版本号。
- 下载按「20 秒没数据」判卡住换源,不按总时长掐断。
- `sw.js`(Service Worker):页面/src 网络优先(3s 超时用缓存),vendor/assets 及 CDN three.js 缓存优先;`.task`/`.wasm` 不经它(页面 Cache API 管)。改了缓存策略要升 `CACHE` 版本名。

## 手势约定
- 放烟花(内部名 `point`):食指伸出、中指/无名指弯曲,**不判断小指**(常被遮挡)。
- 张手放大幅度由 `src/tree.js` 的 `EXPLODE_GAIN` 与 `src/control.js` 的 `spreadRange`/`strengthSmooth` 控制。
- 穿梭模式:张手加速、握拳慢动作、捏合切视角。

## Beta 测试版(`/beta/`)
- 新功能先放分支(如 `worker-inference`),用 `tools/make-beta.sh <分支>` 在 `main` 上生成 `beta/` 目录,车机访问 `<站点>/beta/?debug=1` 测试,根目录正式版不受影响。
- `beta/` 只含 `index.html` 和 `src/`,vendor/models/assets 引用根目录同一份(模型缓存共用);版本号自动加 `-beta` 后缀。
- 不要手改 `beta/`,改分支后重新生成。确认没问题后把分支合并进 `main`,再删掉 `beta/`。
- 目前没有 beta:`worker-inference`、`legacy-hands` 已于 2026-12-12 并入 `main`。
