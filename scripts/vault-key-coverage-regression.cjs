"use strict";
// After a vault key rotation, deliveries and stock encrypted with the previous key
// stay readable only while that key is retained in STORE_KEY_DECRYPTION_KEYS_JSON.
// The coverage report names any missing key id with the affected counts, so the
// administrator never has to guess which old secret is needed.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { applicationFixture } = require("./helpers/application-fixture.cjs");

let app, admin, env, vault, inventory, original;
before(async () => {
  app = await applicationFixture();
  admin = await app.openAdmin();
  env = require("../server/config/env");
  vault = require("../server/core/storeKeyVault");
  inventory = require("../server/core/storeInventoryService");
  // The configuration object is frozen; its key section is swapped in place to simulate a rotation.
  original = { ...env.storeKeys };
});
const restore = () => Object.assign(env.storeKeys, original);
after(async () => {
  restore();
  await app?.close();
});

const delivery = { recordType: "delivery", recordId: "item-1", productId: "demo-product", planKey: "monthly", orderId: "order-old-key", uid: "member" };
const stock = { recordType: "inventory", recordId: "item-2", productId: "demo-product", planKey: "monthly", sku: "demo-sku" };
// A new active key, as a migration to a new server would create, optionally keeping old ones.
function rotateTo(keyId, { retain = {} } = {}) {
  const secret = crypto.randomBytes(48).toString("base64url");
  Object.assign(env.storeKeys, {
    activeKeyId: keyId,
    encryptionSecret: secret,
    decryptionSecrets: Object.freeze({ ...retain, [keyId]: secret }),
  });
  return secret;
}

test("a delivery encrypted before a key rotation needs the retained old key", () => {
  const oldId = original.activeKeyId;
  const oldSecret = original.encryptionSecret;
  const payload = vault.encryptSecret("LICENSE-OLD-0001", delivery);
  assert.equal(vault.payloadKeyId(payload), oldId);
  rotateTo("vault-20261130-test");
  assert.throws(() => vault.decryptSecret(payload, delivery), { code: "STORE_KEY_DECRYPTION_KEY_MISSING" });
  rotateTo("vault-20261130-test", { retain: { [oldId]: oldSecret } });
  assert.equal(vault.decryptSecret(payload, delivery), "LICENSE-OLD-0001");
  restore();
});

test("the coverage report names the missing key and the affected deliveries and stock", async () => {
  const oldId = original.activeKeyId;
  const oldSecret = original.encryptionSecret;
  const delivered = vault.encryptSecret("LICENSE-OLD-0002", delivery);
  const stockRow = (id, status, extra = {}) => ({
    id, sku: "demo-sku", productId: "demo-product", planKey: "monthly", inventoryType: "license", status,
    fingerprint: vault.fingerprintSecret("LICENSE-OLD-" + id),
    secret: vault.encryptSecret("LICENSE-OLD-" + id, { ...stock, recordId: id }),
    ...extra,
  });
  // Parent documents are deliberately absent, as in production.
  app.db.records.set("storeDeliveries/order-old-key/items/item-1", { id: "item-1", uid: "member", orderId: "order-old-key", secret: delivered });
  app.db.records.set("storeInventory/demo-sku/items/item-2", stockRow("item-2", "available"));
  app.db.records.set("storeInventory/demo-sku/items/item-3", stockRow("item-3", "delivered", { orderId: "order-other" }));

  rotateTo("vault-20261130-test");
  let coverage = await inventory.vaultKeyCoverage();
  assert.equal(coverage.ready, false);
  assert.deepEqual(coverage.missing, [oldId]);
  const row = coverage.keys.find((key) => key.keyId === oldId);
  assert.equal(row.deliveries, 1);
  assert.equal(row.stockAvailable, 1);
  assert.equal(row.affectedOrders, 2);
  assert.deepEqual(row.affectedOrderIds, ["order-old-key", "order-other"]);
  assert.equal(JSON.stringify(coverage).includes(oldSecret), false);

  rotateTo("vault-20261130-test", { retain: { [oldId]: oldSecret } });
  coverage = await inventory.vaultKeyCoverage();
  assert.equal(coverage.ready, true);
  assert.deepEqual(coverage.missing, []);
  assert.ok(coverage.keys.every((key) => key.affectedOrders === 0));
  restore();
});

test("only inventory staff can read the coverage report", async () => {
  const allowed = await app.request("/api/admin/store/inventory/key-coverage", admin);
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  assert.equal(typeof allowed.body.coverage.ready, "boolean");
  const member = await app.request("/api/admin/store/inventory/key-coverage", { uid: "member" });
  assert.ok([401, 403].includes(member.status), String(member.status));
});

// A new STORE_KEY_FINGERPRINT_SECRET without the old one kept in
// STORE_KEY_PREVIOUS_FINGERPRINT_SECRETS stops every sale of older stock and hides it
// from duplicate checks. Retaining the old secret restores both, through real routes.
test("stock registered before a fingerprint rotation stays sellable and duplicate-protected with the old secret retained", async () => {
  const base = require("../public/data/store-products.json").products[0];
  const product = { id: "rotation-product", name: "Rotation product", description: "Controlled catalog record.", platform: "android", game: "pubg", categoryKey: "pubg-android", category: "PUBG Android", inventoryType: "license", fulfillmentMode: "automatic", image: base.image, features: ["Anahtar rotasyonu"], badgeKey: "premium", featured: false, plans: [{ key: "daily", label: "Günlük", duration: "24 Saat", priceKurus: 25000 }] };
  assert.equal((await app.adminWrite(admin, "/api/admin/store/products", "POST", product)).status, 201);
  const stock = { productId: product.id, planKey: "daily", keys: ["ROTATION-KEY-ONE"], idempotencyKey: "rotation-import-0001" };
  assert.equal((await app.adminWrite(admin, "/api/admin/store/inventory/import", "POST", stock)).status, 201);

  const oldFingerprintSecret = original.fingerprintSecret;
  Object.assign(env.storeKeys, { fingerprintSecret: crypto.randomBytes(48).toString("base64url"), previousFingerprintSecrets: Object.freeze([]) });
  try {
    // Every sellable record was registered with the old secret, so none matches now.
    let coverage = await inventory.vaultKeyCoverage();
    assert.ok(coverage.fingerprints.checked >= 1);
    assert.equal(coverage.fingerprints.mismatched, coverage.fingerprints.checked);
    assert.equal(coverage.ready, false);
    const order = (key) => ({ items: [{ productId: product.id, planKey: "daily", quantity: 1, expectedUnitPriceKurus: 25000 }], paymentMethod: "wallet", promotionCode: "", idempotencyKey: key });
    const before = app.db.records.get("users/member").storeBalanceKurus;
    const blocked = await app.request("/api/store/orders", { uid: "member", method: "POST", body: order("rotation-purchase-0001") });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error, "STORE_STOCK_CONFLICT");
    assert.equal(app.db.records.get("users/member").storeBalanceKurus, before);

    Object.assign(env.storeKeys, { previousFingerprintSecrets: Object.freeze([oldFingerprintSecret]) });
    coverage = await inventory.vaultKeyCoverage();
    assert.equal(coverage.fingerprints.mismatched, 0);
    assert.equal(coverage.fingerprints.secrets, 2);
    assert.equal(coverage.ready, true);
    const check = await app.request("/api/admin/store/inventory/import-check", { ...admin, method: "POST", body: { ...stock, idempotencyKey: "rotation-import-0002" } });
    assert.equal(check.status, 200);
    assert.equal(check.body.result.duplicateCount, 1, JSON.stringify(check.body));
    const again = await app.adminWrite(admin, "/api/admin/store/inventory/import", "POST", { ...stock, idempotencyKey: "rotation-import-0003" });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "STORE_INVENTORY_DUPLICATE_KEY");

    const bought = await app.request("/api/store/orders", { uid: "member", method: "POST", body: order("rotation-purchase-0002") });
    assert.equal(bought.status, 201, JSON.stringify(bought.body));
    const delivery = await app.request(`/api/store/orders/${bought.body.order.id}/delivery`, { uid: "member" });
    assert.equal(delivery.status, 200);
    assert.ok(JSON.stringify(delivery.body).includes("ROTATION-KEY-ONE"));
  } finally {
    restore();
  }
});
