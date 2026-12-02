"use strict";
// Development-only preview. Production always starts server.js directly.
process.env.NODE_ENV = "development";
const index = process.argv.indexOf("--port");
process.env.PORT =
  index >= 0 ? process.argv[index + 1] : process.env.PORT || "4173";
process.env.PUBLIC_BASE_URL =
  process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${process.env.PORT}`;
process.env.PUBLIC_BACKEND_ORIGIN = process.env.PUBLIC_BASE_URL;
process.env.PUBLIC_API_BASE = process.env.PUBLIC_BASE_URL;
process.env.CANONICAL_ORIGIN = process.env.PUBLIC_BASE_URL;
const { configureHttpServer } = require("../server/core/requestSecurity");
const { safeStorePath } = require("../public/js/app/routes.mjs");
function requestWrapper(req, res, app) {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/__viewport") {
    const width = Math.min(
      1440,
      Math.max(320, Number(url.searchParams.get("width")) || 375),
    );
    const route = String(url.searchParams.get("page") || "/");
    const target = (
      safeStorePath(route) ||
      ([
        "/admin/",
        "/404.html",
        "/offline.html",
        "/unavailable.html",
      ].includes(route.split("?")[0])
        ? route
        : "/")
    )
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    });
    return res.end(
      `<!doctype html><html lang="tr"><head><meta name="viewport" content="width=device-width, initial-scale=0.85, minimum-scale=0.85, maximum-scale=0.85, viewport-fit=cover" /><title>Responsive preview</title><style>body{background:#e9ecf2;font:14px system-ui;margin:0}header{text-align:center;padding:14px}header button{margin:0 5px;padding:5px 8px;border:1px solid #8995a5;background:white;border-radius:5px;color:#24394b;cursor:pointer}iframe{display:block;margin:auto;width:${width}px;height:850px;border:1px solid #ccd1dc;background:#04121b;box-shadow:0 10px 35px #2235}</style></head><body><header><span id="preview-width">Test genişliği: ${width}px</span> · ${[320, 375, 390, 414, 768, 1024, 1280].map((w) => '<button type="button" data-width="' + w + '">' + w + "</button>").join("")} · <button type="button" data-preview-scale="100">Metin %100</button><button type="button" data-preview-scale="200">Metin %200</button></header><iframe title="Zentra Store responsive preview" src="${target}"></iframe><script>document.querySelector('header').addEventListener('click',event=>{const scaleButton=event.target.closest('[data-preview-scale]');if(scaleButton){const root=document.querySelector('iframe').contentDocument.documentElement;root.dataset.textScale=scaleButton.dataset.previewScale;root.style.setProperty('--reading-scale',Number(scaleButton.dataset.previewScale)/100);return;}const button=event.target.closest('[data-width]');if(!button)return;const width=Number(button.dataset.width);document.querySelector('iframe').style.width=width+'px';document.querySelector('#preview-width').textContent='Test genişliği: '+width+'px';});</script></body></html>`,
    );
  }
  const setHeader = res.setHeader;
  res.setHeader = function (name, value) {
    if (String(name).toLowerCase() === "cache-control") value = "no-store";
    if (String(name).toLowerCase() === "content-security-policy")
      value = String(value).replace(
        "frame-ancestors 'none'",
        "frame-ancestors 'self'",
      );
    if (String(name).toLowerCase() === "x-frame-options") value = "SAMEORIGIN";
    return setHeader.call(this, name, value);
  };
  app(req, res);
}
async function start() {
  if (process.argv.includes("--fixture")) {
    const fixture =
      await require("./helpers/application-fixture.cjs").applicationFixture({
        port: Number(process.env.PORT),
        host: "0.0.0.0",
        rateLimitStore: "memory",
        transientStore: "memory",
        requestWrapper,
      });
    const products = (await fixture.request("/api/store/catalog")).body.catalog
      .products;
    const product = products[0];
    fixture.db.records.set("storeReviews/development-review", {
      productId: product.id,
      uid: "member",
      orderId: "development-order",
      status: "published",
      verifiedPurchase: true,
      displayName: "Görünüm kontrolü",
      rating: 5,
      title: "Örnek değerlendirme",
      message:
        "Bu içerik yalnızca yerel görünüm testinde kullanılır; canlı müşteri değerlendirmesi değildir.",
      createdAt: Date.now(),
    });
    const community = require("../server/commerce/community"), crypto = require("node:crypto");
    await community.like(product.id, { uid: "member" }, { liked: true, expectedRevision: 0, mutationId: crypto.randomUUID() });
    await community.like(product.id, { visitorToken: community.issueVisitor().visitorToken }, { liked: true, expectedRevision: 0, mutationId: crypto.randomUUID() });
    process.once("SIGTERM", () => fixture.close().then(() => process.exit(0)));
    console.log(
      "Local integration fixture: real Express services with isolated in-memory Firebase adapters. No production data or email.",
    );
  } else {
    const { app } = require("../server");
    const server = require("node:http").createServer((req, res) =>
      requestWrapper(req, res, app),
    );
    configureHttpServer(server);
    server.listen(Number(process.env.PORT), "0.0.0.0");
    process.once("SIGTERM", () => server.close(() => process.exit(0)));
  }
}
start().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
