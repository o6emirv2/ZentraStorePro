"use strict";
// The store's main path, end to end through the real interface:
//   1. the owner adds a licence key in Admin → Stok Kasası (password confirmed),
//   2. a member buys that package with store balance from the home page cart,
//   3. the member opens the delivery from "Siparişlerim" and sees the key.
// The server state is checked after each step: stock, balance and order status.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const { applicationFixture } = require("./helpers/application-fixture.cjs");
const firebaseSdk = require("./helpers/browser-firebase.cjs");
const output = path.resolve(process.env.PURCHASE_BROWSER_OUTPUT || "test-results/purchase-flow");

async function main() {
  fs.mkdirSync(output, { recursive: true });
  // E-mail stays on, with the provider replaced at its HTTP boundary: every message the store
  // sends is recorded here and nothing leaves this machine.
  process.env.RESEND_API_KEY = "re_" + require("node:crypto").randomBytes(24).toString("base64url");
  process.env.EMAIL_NOTIFICATIONS_ENABLED = "true";
  const sent = [], networkFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (!String(url).startsWith("https://api.resend.com/")) return networkFetch(url, options);
    sent.push(JSON.parse(options.body));
    return { ok: true, status: 200, json: async () => ({ id: require("node:crypto").randomUUID() }) };
  };
  const app = await applicationFixture({ transientStore: "memory", rateLimitStore: "memory" });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : { channel: "chrome" }), args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  const cases = [], errors = [], pages = [];
  const record = (name, detail = {}) => { cases.push({ name, ...detail }); console.log("PASS " + name); };
  const resetLimits = () => Promise.all(["publicLimiter", "apiLimiter", "strictLimiter"].map((name) => require("../server/core/security")[name]?.resetKey("127.0.0.1")));
  async function open(uid, viewport) {
    const ctx = await browser.newContext({ viewport, ...(viewport.width < 500 ? { isMobile: true, hasTouch: true } : {}), reducedMotion: "reduce", serviceWorkers: "block" });
    await ctx.route("https://www.gstatic.com/firebasejs/**", (route) => route.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: firebaseSdk }));
    await ctx.route("https://encrypted-tbn0.gstatic.com/**", (route) => route.fulfill({ contentType: "image/webp", body: fs.readFileSync(path.resolve(__dirname, "../public/assets/images/zentra-mark.webp")) }));
    await ctx.addInitScript(({ identity, password }) => { globalThis.__qaIdentity = identity; globalThis.__qaPassword = password; }, { identity: { uid, email: app.users.get(uid).email, token: app.idToken(uid) }, password: app.password });
    const page = await ctx.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", (error) => errors.push(error.message));
    pages.push(page);
    return page;
  }
  const authorize = async (page) => {
    await page.locator("#reauthPassword").fill(app.password);
    await page.locator("#reauthForm button[type=submit]").click();
  };
  try {
    const catalog = await require("../server/core/storeCatalogService").getEffectiveCatalog({ fresh: true });
    const balance = app.db.records.get("users/member").storeBalanceKurus;
    // A product delivered automatically from the vault whose cheapest package the member can afford.
    const product = catalog.products.find((row) => row.inventoryType === "license" && row.automaticEnabled !== false
      && row.fulfillmentMode !== "telegram_only" && row.plans.some((plan) => plan.priceKurus <= balance));
    assert.ok(product, "an automatically delivered product within the member's balance");
    const plan = product.plans.filter((row) => row.priceKurus <= balance).sort((a, b) => a.priceKurus - b.priceKurus)[0];
    const key = "E2E-LICENSE-" + Date.now();

    // 1. Owner adds the key from the vault panel.
    await resetLimits();
    const admin = await open("owneruid", { width: 1280, height: 900 });
    await admin.goto(app.origin + "/admin/");
    await admin.locator("#firebasePassword").fill(app.password); await admin.locator("#firebasePasswordForm button[type=submit]").click();
    await admin.locator("#fourthFactor").fill(app.four); await admin.locator("#fourthFactorForm button[type=submit]").click();
    await admin.locator("#fifthFactor").fill(app.five); await admin.locator("#fifthFactorForm button[type=submit]").click();
    await admin.locator("#adminTotpCode").fill(app.totp()); await admin.locator("#sixthFactorForm button[type=submit]").click();
    await admin.locator("#adminLoader.is-hidden").waitFor({ state: "attached" });
    await admin.locator('[data-panel="inventory"]').first().click();
    await admin.locator("#inventoryImportForm").waitFor();
    await admin.locator(`#inventoryProduct option[value="${product.id}"]`).waitFor({ state: "attached" });
    await admin.locator("#inventoryProduct").selectOption(product.id);
    await admin.locator(`#inventoryPlan option[value="${plan.key}"]`).waitFor({ state: "attached" });
    await admin.locator("#inventoryPlan").selectOption(plan.key);
    await admin.locator("#inventoryKeys").fill(key);
    const imported = admin.waitForResponse((res) => new URL(res.url()).pathname === "/api/admin/store/inventory/import" && res.request().method() === "POST");
    await admin.locator("#inventoryImportButton").click();
    await authorize(admin);
    assert.equal((await imported).status(), 201);
    const stock = [...app.db.records.entries()].filter(([id, row]) => id.startsWith("storeInventory/") && row.productId === product.id && row.planKey === plan.key && row.status === "available");
    assert.equal(stock.length, 1, "one available key in the vault");
    assert.ok(!JSON.stringify(stock[0][1]).includes(key), "the key is stored encrypted");
    record("owner-adds-a-key-from-the-vault-panel", { product: product.id, plan: plan.key });

    // 2. Member buys the package with store balance from the home page cart.
    await resetLimits();
    const member = await open("member", { width: 390, height: 844 });
    await member.goto(app.origin + "/", { waitUntil: "domcontentloaded" });
    await member.waitForFunction(() => document.documentElement.dataset.storefrontStatus === "ready");
    await member.locator(`[data-store-buy="${product.id}"]`).first().click();
    await member.locator(`[data-product-gallery="${product.id}"]`).waitFor();
    await member.locator(`[data-purchase-plan="${plan.key}"]`).click();
    await member.locator("#addToCartButton").click();
    // The confirmation offers the cart directly, as a shopper would continue.
    await member.locator(".notification-center button", { hasText: "Sepetimi aç" }).first().click();
    await member.locator("#checkoutButton").waitFor({ state: "visible" });
    await member.waitForFunction(() => !document.getElementById("checkoutButton").disabled);
    const ordered = member.waitForResponse((res) => new URL(res.url()).pathname === "/api/store/orders" && res.request().method() === "POST");
    await member.locator("#checkoutButton").click();
    const orderResponse = await ordered;
    assert.equal(orderResponse.status(), 201, await orderResponse.text());
    const order = (await orderResponse.json()).order;
    assert.equal(app.db.records.get("users/member").storeBalanceKurus, balance - plan.priceKurus, "balance charged once");
    assert.equal([...app.db.records.entries()].filter(([id, row]) => id.startsWith("storeInventory/") && row.productId === product.id && row.planKey === plan.key && row.status === "available").length, 0, "the key left the vault");
    // The saved cart is already empty when the order is answered, so leaving or reloading the
    // page right away cannot bring the bought item back.
    assert.deepEqual(app.db.records.get("storeCommerceProfiles/member")?.cart || [], [], "the cart was emptied with the order");
    record("member-buys-with-store-balance-from-the-cart", { order: order.orderNumber || order.id, chargedKurus: plan.priceKurus, cartEmptiedWithOrder: true });

    // 3. Member opens the delivery from the orders screen and sees the key.
    await resetLimits();
    await member.goto(app.origin + "/?devam=" + encodeURIComponent("/siparisler"), { waitUntil: "domcontentloaded" });
    const deliveryButton = member.locator(`[data-order-delivery="${order.id}"]`).first();
    await deliveryButton.waitFor();
    await deliveryButton.click();
    // "Teslimatlarım" lists the delivered order with its key and a copy button.
    await member.getByText(key, { exact: true }).first().waitFor({ state: "visible" });
    assert.equal(await member.getByRole("button", { name: /Anahtarı kopyala/ }).first().isVisible(), true);
    await member.screenshot({ path: path.join(output, "delivery.png") });
    const stored = app.db.records.get("storeOrders/" + order.id);
    assert.equal(stored.status, "delivered", "the order is delivered");
    record("member-opens-the-delivery-and-sees-the-key", { status: stored.status });

    // The error and retry paths below are checked the same way: through the interface, then
    // against the stored balance, orders and vault.
    // The vault panel above already used this 30-second TOTP code; the fixture's code may be
    // used again only after its replay record is cleared, as the admin suites do.
    for (const id of [...app.db.records.keys()]) if (id.startsWith("storeAdminTotpState/")) app.db.records.delete(id);
    const ownerSession = await app.openAdmin();
    const stockKey = async (label) => {
      const result = await app.adminWrite(ownerSession, "/api/admin/store/inventory/import", "POST",
        { productId: product.id, planKey: plan.key, keys: ["E2E-" + label + "-" + Date.now()], idempotencyKey: require("node:crypto").randomUUID() });
      assert.equal(result.status, 201, JSON.stringify(result.body));
    };
    const available = () => [...app.db.records.entries()].filter(([id, row]) => id.startsWith("storeInventory/") && row.productId === product.id && row.planKey === plan.key && row.status === "available").length;
    const orderCount = () => [...app.db.records.keys()].filter((id) => id.startsWith("storeOrders/")).length;
    const memberBalance = () => app.db.records.get("users/member").storeBalanceKurus;
    const setBalance = (kurus) => app.db.records.set("users/member", { ...app.db.records.get("users/member"), storeBalanceKurus: kurus });
    const addToCart = async () => {
      await member.goto(app.origin + "/", { waitUntil: "domcontentloaded" });
      await member.waitForFunction(() => document.documentElement.dataset.storefrontStatus === "ready");
      await member.locator(`[data-store-buy="${product.id}"]`).first().click();
      await member.locator(`[data-purchase-plan="${plan.key}"]`).click();
      await member.locator("#addToCartButton").click();
      await member.locator(".notification-center button", { hasText: "Sepetimi aç" }).first().click();
      await member.locator("#checkoutButton").waitFor({ state: "visible" });
      await member.waitForFunction(() => !document.getElementById("checkoutButton").disabled);
    };
    const orderPosts = [];
    member.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/store/orders") orderPosts.push(JSON.parse(request.postData() || "{}"));
    });

    // 4. Error: the balance was spent on another device after this page loaded. The page still
    //    offers checkout; the server refuses it and nothing is charged, ordered or taken from the
    //    vault.
    await resetLimits();
    await stockKey("REFUSED");
    setBalance(plan.priceKurus * 4);
    await addToCart();
    setBalance(plan.priceKurus - 1);
    const ordersBeforeRefusal = orderCount();
    const refused = member.waitForResponse((res) => new URL(res.url()).pathname === "/api/store/orders" && res.request().method() === "POST");
    await member.locator("#checkoutButton").click();
    const refusal = await refused;
    assert.equal(refusal.status(), 409);
    assert.equal((await refusal.json()).error, "STORE_INSUFFICIENT_BALANCE");
    await member.locator(".notification-center", { hasText: "Sipariş tamamlanamadı" }).first().waitFor();
    assert.equal(orderCount(), ordersBeforeRefusal, "no order was stored");
    assert.equal(memberBalance(), plan.priceKurus - 1, "nothing was charged");
    assert.equal(available(), 1, "the key stayed in the vault");
    record("server-refuses-a-stale-balance-without-charging", { error: "STORE_INSUFFICIENT_BALANCE" });

    // 5. Retry after a lost reply: the server completes the order but the answer never reaches
    //    the phone. The page checks the same purchase key, finds the order and shows it; the
    //    balance is charged once and one key leaves the vault.
    await resetLimits();
    setBalance(plan.priceKurus * 4);
    await member.goto(app.origin + "/?devam=" + encodeURIComponent("/sepet"), { waitUntil: "domcontentloaded" });
    await member.locator("#checkoutButton").waitFor({ state: "visible" });
    await member.waitForFunction(() => !document.getElementById("checkoutButton").disabled);
    let reached = 0;
    await member.route("**/api/store/orders", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      reached += 1;
      await route.fetch();
      await route.abort("connectionreset");
    }, { times: 1 });
    const ordersBeforeLostReply = orderCount(), postsBeforeLostReply = orderPosts.length;
    const knownOrders = new Set([...app.db.records.keys()].filter((id) => id.startsWith("storeOrders/")));
    await member.locator("#checkoutButton").click();
    await member.locator(".notification-center", { hasText: "Sipariş kaydı doğrulandı" }).first().waitFor();
    assert.equal(reached, 1);
    assert.equal(orderPosts.length - postsBeforeLostReply, 1, "the page did not send the order twice");
    assert.equal(orderCount() - ordersBeforeLostReply, 1, "exactly one order was stored");
    assert.equal(memberBalance(), plan.priceKurus * 3, "charged exactly once");
    assert.equal(available(), 0, "exactly one key left the vault");
    const lostReplyOrder = [...app.db.records.keys()].filter((id) => id.startsWith("storeOrders/")).find((id) => !knownOrders.has(id));
    knownOrders.add(lostReplyOrder);
    record("lost-reply-is-recovered-without-a-second-charge", { reachedServer: reached });

    // 6. Retry after a request that never arrived: the check finds no order, the page offers to
    //    send the same order with the same purchase key, and the resend completes it once.
    await resetLimits();
    await stockKey("RESEND");
    await addToCart();
    await member.route("**/api/store/orders", (route) => route.request().method() === "POST" ? route.abort("connectionreset") : route.continue(), { times: 1 });
    const ordersBeforeResend = orderCount(), postsBeforeResend = orderPosts.length;
    await member.locator("#checkoutButton").click();
    await member.locator(".notification-center button", { hasText: "Aynı siparişi yeniden gönder" }).first().click();
    await member.locator(".notification-center", { hasText: "Sipariş kaydı doğrulandı" }).first().waitFor();
    const resent = orderPosts.slice(postsBeforeResend);
    assert.equal(resent.length, 2, "the first attempt and one resend");
    assert.equal(resent[0].idempotencyKey, resent[1].idempotencyKey, "the resend reuses the purchase key");
    assert.equal(orderCount() - ordersBeforeResend, 1, "exactly one order was stored");
    assert.equal(memberBalance(), plan.priceKurus * 2, "charged exactly once");
    assert.equal(available(), 0, "exactly one key left the vault");
    const resentOrder = [...app.db.records.keys()].filter((id) => id.startsWith("storeOrders/")).find((id) => !knownOrders.has(id));
    record("unsent-order-is-resent-once-with-the-same-key", { sameKey: true });

    // 7. External effect, checked at the provider boundary: each stored order produced one
    //    payment e-mail and the provider received it once, also after both retries.
    await require("../server/email/service").run();
    const orders = ["storeOrders/" + order.id, lostReplyOrder, resentOrder];
    for (const id of orders) {
      const jobs = [...app.db.records.entries()].filter(([key, row]) => key.startsWith("storeEmailOutbox/") && row.type === "paid_delivered" && row.data?.orderId === id.slice("storeOrders/".length));
      assert.equal(jobs.length, 1, "one payment e-mail queued for " + id);
      assert.equal(jobs[0][1].state, "accepted", "the provider accepted it");
    }
    const paymentMails = sent.filter((message) => /Ödemeniz onaylandı/.test(String(message.text || "")));
    assert.equal(paymentMails.length, orders.length, "the provider received each payment e-mail once");
    record("each-order-sends-one-payment-email-even-after-retries", { orders: orders.length, providerMessages: paymentMails.length });

    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(output, "browser-results.json"), JSON.stringify({ passed: cases.length, failed: 0, browser: await browser.version(), livePayments: 0, pageErrors: errors, cases }, null, 2));
    console.log(JSON.stringify({ passed: cases.length, failed: 0 }));
  } catch (error) {
    for (const [i, page] of pages.entries()) await page.screenshot({ path: path.join(output, "failure-" + i + ".png") }).catch(() => {});
    throw error;
  } finally { await browser.close(); await app.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
