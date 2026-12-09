# 🎄 Tesla 手势圣诞树

车机浏览器 Web App:舱内摄像头 + MediaPipe 手势识别 + Three.js 粒子圣诞树。
无需越狱、无需安装、无需外接硬件。

## 文件结构

```
index.html          手势圣诞树主页面
test.html           车机能力检测页(上车先测这个)
src/main.js         主逻辑:摄像头 → 手势 → 场景
src/tree.js         Three.js 粒子渲染(圣诞树/银河)+ 3D 视角
src/hands.js        MediaPipe 手势识别(握拳/张手/捏合)
src/control.js      单手锁定、左右挥动、捏住旋转控制
src/camera.js       getUserMedia 封装
models/             (可选)放 hand_landmarker.task,代码自动优先使用
```

## 手势

| 手势 | 效果 |
|------|------|
| ✊ 握拳 | 还原场景并关闭放大/爆炸 |
| 🖐 张手 | 放大并触发银河爆炸或圣诞树配件向外展开 |
| 🖐 向左挥动 | 切换圣诞树 |
| 🖐 向右挥动 | 切换银河 |
| 🤏 单手捏住移动 | 3D 自由旋转(往哪个方向移就往哪个方向翻) |

拖动画面可旋转视角;无摄像头时自动进入演示模式,也可用按钮控制。

## 本地测试(电脑上)

```bash
cd C:\Workspace\Tesla
npx serve .        # 或: python -m http.server 8000
```

浏览器打开 `http://localhost:8000` —— localhost 属于安全上下文,桌面摄像头可以直接测手势。
(电脑摄像头拍到你自己的手即可,逻辑与车上完全一致。)

## 上车测试

1. 先部署到静态托管(见下),拿到 **https** 地址
2. 驻车 → 车机浏览器 → 输入地址
3. **先打开 `test.html`**:确认「舱内摄像头」一项是 ✅
4. 打开 `index.html` → 点「📷 启动摄像头」→ 允许权限
5. 把手举到舱内摄像头视野内(摄像头在车内后视镜上方)做手势

## 部署(纯静态文件,免费托管即可)

| 渠道 | 说明 |
|------|------|
| GitHub Pages | 推仓库 → Settings → Pages 启用 |
| Cloudflare Pages / Netlify / Vercel | 直接拖目录上传 |
| Gitee Pages / 自有服务器 / 对象存储 | 国内访问更稳,需要能绑 https 域名 |

> ⚠️ 摄像头 API 强制要求 HTTPS;车机浏览器只能访问公网地址,访问不了局域网 IP。

## 手势模型自托管(推荐国内用户)

MediaPipe 模型默认从 Google CDN 加载,国内可能慢或失败。下载后放进 `models/` 目录,
代码会自动优先使用本地模型:

```bash
mkdir models
curl -L -o models/hand_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
```

## 已知限制

- **摄像头仅驻车可用**:挂 D 挡自动断流(特斯拉安全限制),行驶中无法使用手势
- **仅 AMD Ryzen 车机**:2022 年后 Model 3/Y、新款 S/X(焕新 Model Y ✅);Intel 车机浏览器没有摄像头权限
- **国行车机**:是否推送了浏览器摄像头能力,以 `test.html` 实测为准
- 浏览器可能保留地址栏;全屏可用 ABetterTheater 等 YouTube 跳转技巧(可能随固件失效)
- three.js / MediaPipe 从 jsdelivr CDN 加载;若加载失败可下载到本地 `vendor/` 目录并修改 importmap
