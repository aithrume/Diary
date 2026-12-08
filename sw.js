// 인터넷이 되면 최신 파일, 안 되면 저장해 둔 파일로 앱을 엽니다.
const CACHE = 'diary-v1';
const FILES = ['./', 'index.html', 'style.css', 'config.js', 'db.js', 'sync.js', 'app.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then(res => {  // 새 버전을 올리면 바로 받도록 브라우저 캐시를 매번 확인
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
