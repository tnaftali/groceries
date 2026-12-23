// Offline cache, stale-while-revalidate: answer from cache, refresh it in the background.
// A deploy shows up on the second launch. Bump VERSION to drop the old cache outright.
const VERSION = "v15";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "logic.js",
  "sync.js",
  "manifest.webmanifest",
  "icon.svg",
  "icon-180.png",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "https://cdn.jsdelivr.net/npm/basecoat-css@1.0.2/dist/basecoat.cdn.min.css",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  // Only the app's own files and its CSS. Sync requests must always reach the server: a cached copy would be stale data.
  const url = new URL(e.request.url);
  if (url.origin !== location.origin && url.hostname !== "cdn.jsdelivr.net") return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const fresh = fetch(e.request, { cache: "no-cache" }).then((res) => { // revalidate with the server, not the HTTP cache
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      });
      if (!cached) return fresh;
      e.waitUntil(fresh.catch(() => {})); // offline: keep serving the cached copy
      return cached;
    }),
  );
});
