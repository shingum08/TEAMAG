// Team AG 서비스 워커: 설치형 앱으로 쓸 수 있게 하고, 서버가 꺼져 있을 때 안내 화면을 보여 준다.
// 화면·데이터는 저장하지 않는다 (늘 최신 서버 내용을 쓴다). 안내 화면과 아이콘만 저장한다.
const CACHE = 'teamag-shell-v1';
const SHELL = ['/offline.html', '/icon-192.png', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  if (SHELL.includes(new URL(req.url).pathname)) {
    e.respondWith(fetch(req).catch(() => caches.match(req)));
  }
});
