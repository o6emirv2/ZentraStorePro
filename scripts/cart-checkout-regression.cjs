"use strict";
// A cart checkout empties the saved cart on the server together with the order, so a reload
// right after paying cannot bring the bought items back. A direct purchase leaves the cart
// alone, and the flag is a plain boolean in the order contract.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

let f, owner, product, plan, other;
before(async () => {
  f = await applicationFixture();
  owner = await f.openAdmin();
  const catalog = await require("../server/core/storeCatalogService").getEffectiveCatalog({ fresh: true });
  const automatic = catalog.products.filter((row) => row.inventoryType === "license" && row.automaticEnabled !== false && row.fulfillmentMode !== "telegram_only");
  product = automatic[0];
  plan = product.plans[0];
  other = automatic.find((row) => row.id !== product.id);
  assert.ok(product && other, "two automatically delivered products");
});
after(async () => f?.close());

async function stock(count) {
  const imported = await f.adminWrite(owner, "/api/admin/store/inventory/import", "POST", {
    productId: product.id,
    planKey: plan.key,
    keys: Array.from({ length: count }, (_, i) => "CART-CHECKOUT-" + crypto.randomUUID() + "-" + i),
    idempotencyKey: crypto.randomUUID(),
  });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
}
function savedCart(lines) {
  const previous = f.db.records.get("storeCommerceProfiles/member") || {};
  f.db.records.set("storeCommerceProfiles/member", { ...previous, uid: "member", revision: (previous.revision || 0) + 1, cart: lines, updatedAt: Date.now() });
  f.db.records.set("users/member", { ...f.db.records.get("users/member"), storeBalanceKurus: plan.priceKurus * 10 });
}
const line = (row, key) => ({ productId: row.id, planKey: key, quantity: 1, acceptedUnitPriceKurus: row.plans.find((p) => p.key === key).priceKurus });
const order = (extra = {}) => ({
  items: [{ productId: product.id, planKey: plan.key, quantity: 1 }],
  paymentMethod: "wallet",
  idempotencyKey: crypto.randomUUID(),
  ...extra,
});

test("a cart checkout removes only the bought lines from the saved cart before it answers", async () => {
  await stock(1);
  const kept = line(other, other.plans[0].key);
  savedCart([line(product, plan.key), kept]);
  const revision = f.db.records.get("storeCommerceProfiles/member").revision;
  const body = order({ clearCart: true });
  const created = await f.request("/api/store/orders", { uid: "member", method: "POST", body });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  // Read the moment the order was answered: no further request from the page is needed.
  const saved = f.db.records.get("storeCommerceProfiles/member");
  assert.deepEqual(saved.cart, [kept]);
  assert.equal(saved.revision, revision + 1);
  // Replaying the same purchase returns the same order and leaves the cart as it is.
  const replay = await f.request("/api/store/orders", { uid: "member", method: "POST", body });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.order.id, created.body.order.id);
  assert.deepEqual(f.db.records.get("storeCommerceProfiles/member").cart, [kept]);
});

test("a direct purchase does not touch the saved cart", async () => {
  await stock(1);
  const lines = [line(product, plan.key)];
  savedCart(lines);
  const revision = f.db.records.get("storeCommerceProfiles/member").revision;
  const created = await f.request("/api/store/orders", { uid: "member", method: "POST", body: order() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(f.db.records.get("storeCommerceProfiles/member").cart, lines);
  assert.equal(f.db.records.get("storeCommerceProfiles/member").revision, revision);
});

test("a refused order leaves the saved cart unchanged", async () => {
  const lines = [line(product, plan.key)];
  savedCart(lines);
  f.db.records.set("users/member", { ...f.db.records.get("users/member"), storeBalanceKurus: plan.priceKurus - 1 });
  const refused = await f.request("/api/store/orders", { uid: "member", method: "POST", body: order({ clearCart: true }) });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "STORE_INSUFFICIENT_BALANCE");
  assert.deepEqual(f.db.records.get("storeCommerceProfiles/member").cart, lines);
});

test("the order contract accepts only a boolean clear-cart flag", async () => {
  for (const clearCart of ["true", 1, {}, null]) {
    const response = await f.request("/api/store/orders", { uid: "member", method: "POST", body: order({ clearCart }) });
    assert.equal(response.status, 400, JSON.stringify(clearCart));
  }
});
