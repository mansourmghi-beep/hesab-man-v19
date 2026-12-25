const CACHE = 'hesab-man-v55';
const ASSETS = [
  './',
  './index.html',
  './vendor/html5-qrcode-2.3.9.min.js',
  './vendor/JsBarcode.all.min.js',
  './vendor/qrcode.min.js',
  './src/core/atomic-indexeddb.js',
  './src/core/inventory-cost-v21.js',
  './src/core/stock-ledger-migration.js',
  './src/core/stock-ledger-v21.js',
  './src/core/inventory-cost-layers-v21.js',
  './src/core/sale-settlement-v21.js',
  './src/core/sync-outbox-migration.js',
  './src/core/sync-outbox-v21.js',
  './src/core/purchase-commit-v21.js',
  './src/core/product-commit-v21.js',
  './src/core/sale-commit-v21.js',
  './src/core/return-commit-v21.js',
  './src/core/invoice-lifecycle-v21.js',
  './src/core/party-ledger-v21.js',
  './src/core/financial-ledger-v21.js',
  './src/core/store-financial-report-v21.js',
  './src/core/check-commit-v21.js',
  './src/core/record-commit-v21.js',
  './src/core/party-commit-v21.js',
  './src/core/backup-v21.js',
  './manifest.json',
  './apple-touch-icon.png',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  e.respondWith(
    caches.match(e.request).then((cached) => cached || fetch(e.request).catch(() => caches.match('./index.html')))
  );
});
