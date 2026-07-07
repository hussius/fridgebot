// Minimal service worker: makes the app installable (Add to Home Screen).
// All requests go straight to the network — no offline caching, since the
// app is useless without the API anyway.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(clients.claim()));
self.addEventListener("fetch", () => {});
