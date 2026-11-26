// Service worker: guarda o app, as bibliotecas e os modelos no aparelho para funcionar sem internet.
const VERSAO = "shotlab-v3";
const ESSENCIAIS = [
  "./", "index.html", "css/app.css?v=2", "js/app.js?v=2", "js/simulador.js?v=1", "manifest.webmanifest",
  "icones/icone-192.png", "icones/icone-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(ESSENCIAIS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSAO).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const doApp = url.origin === location.origin;
  const cdn = url.hostname === "cdn.jsdelivr.net";
  if (!doApp && !cdn) return;
  // HTML, JS e CSS do próprio app: rede primeiro (pega atualizações, inclusive dos módulos
  // importados sem ?v=, como js/motor/*.js), cai no cache sem internet.
  // Modelos, wasm e bibliotecas do CDN (versões fixas, arquivos grandes): cache primeiro.
  const codigoDoApp = doApp && (req.mode === "navigate" || /\.(html|js|mjs|css|webmanifest)$/.test(url.pathname));
  if (codigoDoApp) {
    e.respondWith(fetch(req).then((r) => { if (r.ok) { const c = r.clone(); caches.open(VERSAO).then((k) => k.put(req, c)); } return r; })
      .catch(() => caches.match(req).then((r) => r || (req.mode === "navigate" ? caches.match("index.html") : Response.error()))));
    return;
  }
  // demais arquivos (modelos, wasm, bibliotecas do CDN): cache primeiro
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => {
    if (r.ok || r.type === "opaque") { const c = r.clone(); caches.open(VERSAO).then((k) => k.put(req, c)); }
    return r;
  })));
});
