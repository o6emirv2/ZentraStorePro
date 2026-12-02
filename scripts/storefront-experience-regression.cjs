"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../public/data/store-products.json");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

test("server category HTML and sitemap expose the same combined destinations as the real storefront", async () => {
  const f = await applicationFixture();
  try {
    for (const id of ["pubg-ios", "pubg-android", "oxide-ios", "oxide-android"]) {
      const res = await fetch(f.origin + "/kategori/" + id), html = await res.text();
      assert.equal(res.status, 200);
      const [, platform] = id.split("-"), correct = catalog.products.filter(p => p.game + "-" + p.platform === id);
      const main = /<main[^]*?<\/main>/.exec(html)[0];
      assert(correct.every(p => main.includes("/urun/" + p.id)));
      const other = catalog.products.filter(p => p.game === id.split("-")[0] && p.platform !== platform);
      assert(other.every(p => !main.includes("/urun/" + p.id + '"')));
    }
    const sitemap = await fetch(f.origin + "/sitemap.xml").then(res => res.text());
    assert(sitemap.includes("/kategori/pubg-ios")); assert(sitemap.includes("/kategori/oxide-android"));
  } finally { await f.close(); }
});
