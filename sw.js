// 离线缓存(Service Worker):把页面脚本、three.js、音效等缓存在本地。
// - 页面和 src/ 脚本:网络优先,3 秒没回来就先用缓存(网络慢也能秒开),回来后更新缓存
// - vendor/(three.js、MediaPipe)和 assets/:缓存优先,后台更新
// - 手势模型 .task 和 .wasm 由页面自己的 Cache API 管(src/handcore.js),这里不重复缓存
const CACHE = "app-shell-v3";
// 国内 CDN 上的 three.js(版本号写死在网址里,内容不会变):缓存优先
const CDN_HOSTS = ["registry.npmmirror.com", "cdn.staticfile.net", "cdn.jsdelivr.net"]; // jsDelivr 按提交号固定,同样不可变
const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("app-shell-") && k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })()
  )
);

async function put(req, res) {
  if (res && res.ok && (res.type === "basic" || res.type === "cors")) {
    const c = await caches.open(CACHE);
    await c.put(req, res.clone()).catch(() => {});
  }
  return res;
}

async function networkFirst(e) {
  const req = e.request;
  const cache = await caches.open(CACHE);
  const net = fetch(req).then((res) => put(req, res));
  e.waitUntil(net.catch(() => {}));
  const cached = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
  if (!cached) return net;
  const timeout = new Promise((r) => setTimeout(() => r(null), NETWORK_TIMEOUT_MS));
  try {
    return (await Promise.race([net, timeout])) || cached;
  } catch {
    return cached;
  }
}

async function cacheFirst(e) {
  const req = e.request;
  const cached = await caches.match(req);
  const net = fetch(req).then((res) => put(req, res));
  if (cached) {
    e.waitUntil(net.catch(() => {}));
    return cached;
  }
  return net;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  const url = new URL(req.url);
  if (/\.(task|wasm)$/.test(url.pathname) || url.protocol === "blob:") return; // 模型/WASM 由页面自己的 Cache API 管
  if (CDN_HOSTS.includes(url.hostname)) return e.respondWith(cacheFirst(e));
  if (url.origin !== location.origin) return;
  const big = /\/(vendor|assets)\//.test(url.pathname);
  e.respondWith(big ? cacheFirst(e) : networkFirst(e));
});
