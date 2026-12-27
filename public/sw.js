// Versioned app shell only. Never cache or replay API calls, raw photos,
// passcodes, personalized responses or other origins.
const CACHE = 'fridgebot-shell-v2';
const SHELL = ['/', '/index.html', '/style.css', '/app.js', '/state.js', '/manifest.webmanifest', '/icons/icon-180.png', '/icons/icon-192.png', '/icons/icon-512.png'];
const PATHS = new Set(SHELL);
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache=await caches.open(CACHE);
  await cache.addAll(SHELL.map(path=>new Request(path,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for(const key of await caches.keys())if(key.startsWith('fridgebot-shell-')&&key!==CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin||!PATHS.has(url.pathname))return;
  event.respondWith((async()=>{
    // Prefer current deployment online; the installation is the coherent
    // offline snapshot. Do not write arbitrary runtime responses into it.
    try {const response=await fetch(request);if(response.ok)return response;}
    catch {}
    const cache=await caches.open(CACHE);
    const fallback=await cache.match(url.pathname);
    return fallback||new Response('FridgeBot is not cached yet. Open it online first.',{status:503,headers:{'Content-Type':'text/plain'}});
  })());
});
