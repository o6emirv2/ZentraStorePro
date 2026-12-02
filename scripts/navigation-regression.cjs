"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("both removed marketing components and caption styles are absent from active presentation", () => {
  const root = path.resolve(__dirname, "..");
  for (const name of [
    "index.html",
    "style.css",
    "public/css/storefront-design.css",
    "public/js/store/account-hub.js",
    "public/js/app/ui.js",
    "server/core/storefrontSeo.js",
  ]) {
    const source = fs.readFileSync(path.join(root, name), "utf8");
    for (const text of [
      "auth-visual",
      "home-hero-template",
      "hero-copy",
      "Senin için<br/>yeni bir başlangıç.",
      "DİJİTAL ÜRÜN MAĞAZASI",
    ])
      assert(!source.includes(text), name + ": " + text);
  }
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert(html.includes("/public/assets/images/apple-touch-icon.png"));
  assert(html.includes("brand__copy"));
});
