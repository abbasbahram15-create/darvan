// Minimal service worker: makes the site installable as an app.
// It does NOT cache anything, so every update you publish on Netlify shows up immediately.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => { /* network only — let the browser handle every request */ });
