'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const { applicationFixture } = require('./helpers/application-fixture.cjs');
const firebaseSdk = require('./helpers/browser-firebase.cjs');
const output = path.resolve(process.env.STOREFRONT_BROWSER_OUTPUT || 'test-results/storefront');
async function main() {
  fs.mkdirSync(output, { recursive: true });
  let app, browser;
  const pageErrors = [], assetFailures = [], cases = [];
  const results = { livePayments: 0, liveRefunds: 0, productsChecked: 0, plansChecked: 0, cases };
  try {
    app = await applicationFixture({ transientStore: 'memory', rateLimitStore: 'memory' });
    browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : { channel: 'chrome' }), args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'], env: { ...process.env, ...(process.env.CHROMIUM_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.CHROMIUM_LIBRARY_PATH } : {}) } });
    const resetLimits = async () => { const { publicLimiter, apiLimiter, strictLimiter } = require('../server/core/security'); await publicLimiter.resetKey('127.0.0.1'); await apiLimiter.resetKey('127.0.0.1'); await strictLimiter.resetKey('127.0.0.1'); };
    let ctx, page;
    for (const width of [320, 390, 768, 1440]) {
      await resetLimits();
      ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', ...(width < 500 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
      await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: firebaseSdk }));
      await ctx.route('https://encrypted-tbn0.gstatic.com/images**', r => r.fulfill({ contentType: 'image/webp', body: fs.readFileSync(path.resolve(__dirname, '../public/assets/images/zentra-mark.webp')) }));
      await ctx.addInitScript(identity => { globalThis.__qaIdentity = identity; }, { uid: 'member', email: 'member@zentra.invalid', token: app.idToken('member') });
      ctx.on('page', p => {
        p.on('pageerror', e => pageErrors.push(e.message));
        p.on('response', r => { if (r.url().startsWith(app.origin + '/public/') && r.status() >= 400) assetFailures.push(new URL(r.url()).pathname); });
      });
      page = await ctx.newPage();
      await page.goto(app.origin, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.documentElement.dataset.storefrontStatus === 'ready');
      const layout = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth, meta: document.querySelector('meta[name=viewport]').content, textSelection: getComputedStyle(document.querySelector('#productSearchHint')).userSelect, contextMenuAllowed: document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) }));
      assert(layout.width <= layout.viewport + 1); assert(Math.abs(layout.viewport-(width<500?width/0.85:width))<=1); for(const key of ['initial-scale','minimum-scale','maximum-scale']) assert.ok(layout.meta.includes(key+'=0.85')); assert.equal(layout.textSelection, 'none'); assert.equal(layout.contextMenuAllowed, false);
      await page.locator('#shoppingGuide summary').focus(); await page.keyboard.press('Enter'); assert.equal(await page.locator('#shoppingGuide').getAttribute('open'), '');
      await page.locator('#productSearch').fill('olmayan-urun-987'); await page.waitForFunction(() => !document.querySelector('[data-store-product]'));
      await page.locator('#clearSearch').click(); await page.locator('[data-store-product]').first().waitFor();
      await page.screenshot({ path: path.join(output, 'home-' + width + '.png') });
      cases.push({ name: 'home-' + width, requestedScale:0.85, keyboardGuide: true, searchRecovery: true, layout });
      if (width !== 1440) await ctx.close();
    }
    const catalog = (await app.request('/api/store/catalog')).body.catalog;
    const allowedFilters=['oxide-ios','oxide-android','pubg-ios','pubg-android','gbox-ipad','gbox-iphone'];
    const categoryControls=await page.locator('#gameCategories [data-category-platform]').evaluateAll(nodes=>nodes.map(node=>node.dataset.filter).sort());
    assert.deepEqual(categoryControls,[...allowedFilters].sort());
    for(const key of allowedFilters){
      const expected=catalog.products.filter(product=>(product.categoryKey || (product.game==="gbox" ? product.id : product.game+"-"+product.platform))===key).map(product=>product.id).sort();
      await page.locator(`[data-filter="${key}"]`).click();
      await page.waitForFunction(count=>document.querySelectorAll('[data-store-product]').length===count,expected.length);
      assert.deepEqual((await page.locator('[data-store-product]').evaluateAll(nodes=>nodes.map(node=>node.dataset.storeProduct))).sort(),expected);
    }
    await page.locator('[data-filter="all"]').click();
    await page.waitForFunction(count=>document.querySelectorAll('[data-store-product]').length===count,catalog.products.length);
    cases.push({name:'permitted-categories',exactProducts:true,gamesAndGbox:true});
    for (const product of catalog.products) {
      await page.evaluate(id => { location.hash = '#product/' + id; }, product.id);
      await page.waitForFunction(id => document.querySelector('[data-product-gallery]')?.dataset.productGallery === id, product.id);
      for (const plan of product.plans) {
        await page.locator(`[data-purchase-plan="${plan.key}"]`).click();
        await page.waitForFunction(label => document.getElementById('purchaseFooterPlan').textContent.includes(label), plan.label);
        assert.equal(Number((await page.locator('#purchaseFooterPrice').innerText()).replace(/\D/g,'')),plan.priceKurus);
        assert.equal(await page.locator('#addToCartButton').isVisible(), true);
        results.plansChecked++;
      }
      results.productsChecked++;
    }
    cases.push({ name: 'all-products-and-plans', products: results.productsChecked, plans: results.plansChecked });
    // The error reporter sends only failures that persist: a genuinely missing file, and an
    // external host by name. A load aborted once, a recovered fallback or an image the page
    // removed is not a site problem. Runs in its own context so the 404 below stays out of
    // the asset-failure check above.
    await resetLimits();
    const reporter = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await reporter.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: firebaseSdk }));
    await reporter.route('https://encrypted-tbn0.gstatic.com/**', r => r.abort());
    const reports = []; let abortedOnce = false;
    await reporter.route('**/api/client-errors', async r => { reports.push(JSON.parse(r.request().postData())); await r.fulfill({ status: 202, contentType: 'application/json', body: '{"ok":true}' }); });
    await reporter.route(url => url.pathname === '/public/assets/products/aspect.jpeg' && url.search === '?qa=aborted', async r => {
      if (r.request().method() === 'GET' && !abortedOnce) { abortedOnce = true; return r.abort(); }
      return r.continue();
    });
    const reportPage = await reporter.newPage();
    await reportPage.goto(app.origin, { waitUntil: 'domcontentloaded' });
    await reportPage.waitForFunction(() => document.documentElement.dataset.storefrontStatus === 'ready');
    await reportPage.evaluate(() => {
      const add = (src) => { const img = new Image(); img.alt = ''; img.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0'; img.src = src; document.body.append(img); return img; };
      add('/public/assets/products/qa-missing-asset.png');
      const recovered = add('/public/assets/products/qa-missing-first.png');
      recovered.addEventListener('error', () => { recovered.src = '/public/assets/products/aspect-optimized.webp'; }, { once: true });
      add('/public/assets/products/aspect.jpeg?qa=aborted');
      const removed = add('/public/assets/products/qa-removed-asset.png');
      removed.addEventListener('error', () => removed.remove(), { once: true });
      add('https://encrypted-tbn0.gstatic.com/images?q=qa');
    });
    await reportPage.waitForTimeout(4500);
    const sources = reports.filter(row => row.code === 'BROWSER_ASSET_FAILED').map(row => row.source).sort();
    assert.ok(abortedOnce, 'the aborted load was exercised');
    assert.deepEqual(sources, ['/public/assets/products/qa-missing-asset.png', '//encrypted-tbn0.gstatic.com'].sort(), JSON.stringify(reports));
    // An unhandled rejection is reported with its kind (error name and provider code, or the
    // type of a non-error value) so it can be traced, never with its message.
    await reportPage.evaluate(() => {
      Promise.reject(Object.assign(new Error('qa-private-message@example.test'), { name: 'FirebaseError', code: 'auth/network-request-failed' }));
      Promise.reject('qa-private-text');
    });
    for (let i = 0; i < 40 && reports.filter(row => row.code === 'BROWSER_PROMISE_REJECTION').length < 2; i++) await reportPage.waitForTimeout(100);
    const rejections = reports.filter(row => row.code === 'BROWSER_PROMISE_REJECTION').map(row => row.reason).sort();
    assert.deepEqual(rejections, ['FirebaseError:auth/network-request-failed', 'string'], JSON.stringify(reports));
    assert.ok(!JSON.stringify(reports).includes('qa-private'), 'no message text leaves the page');
    await reporter.close();
    cases.push({ name: 'error-reporter-accuracy', reported: sources, rejectionKinds: rejections });
    // A sleeping server answers its first requests with 503 while it wakes. The first
    // visitor sees the catalog load by itself with a note that explains the wait, never
    // the error state or an error notice.
    await resetLimits();
    const cold = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await cold.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: firebaseSdk }));
    let catalogCalls = 0;
    await cold.route('**/api/store/catalog**', async r => {
      if (++catalogCalls <= 2) return r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"SERVICE_UNAVAILABLE"}' });
      return r.continue();
    });
    const coldPage = await cold.newPage();
    await coldPage.goto(app.origin, { waitUntil: 'domcontentloaded' });
    await coldPage.locator('[data-server-waking]').waitFor({ timeout: 10000 });
    await coldPage.locator('[data-store-product]').first().waitFor({ timeout: 30000 });
    const coldState = await coldPage.evaluate(() => ({
      errorShown: /Ürünler şu anda yüklenemedi/.test(document.getElementById('catalogLoading')?.textContent || ''),
      loadingHidden: document.getElementById('catalogLoading')?.hidden === true,
      errorNotice: /Ürünleri şu anda gösteremiyoruz/.test(document.querySelector('.notification-center')?.textContent || ''),
    }));
    assert.equal(catalogCalls >= 3, true, String(catalogCalls));
    assert.deepEqual(coldState, { errorShown: false, loadingHidden: true, errorNotice: false });
    await cold.close();
    cases.push({ name: 'cold-start-loads-without-error', catalogCalls });
    // Sections below the first screen ease in as they scroll into view; nothing on the
    // first screen is ever held back, and reduced motion holds nothing back at all.
    await resetLimits();
    const reveal = {};
    for (const [mode, reducedMotion] of [['motion', 'no-preference'], ['reduced', 'reduce']]) {
      const revealContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion });
      await revealContext.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: firebaseSdk }));
      const revealPage = await revealContext.newPage();
      await revealPage.goto(app.origin, { waitUntil: 'domcontentloaded' });
      await revealPage.waitForFunction(() => document.documentElement.dataset.storefrontStatus === 'ready');
      const snapshot = () => revealPage.evaluate(() => [...document.querySelectorAll('[data-reveal]')].map(el => ({ firstScreen: el.getBoundingClientRect().top <= innerHeight, pending: el.classList.contains('reveal-pending'), opacity: Number(getComputedStyle(el).opacity) })));
      const top = await snapshot();
      await revealPage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await revealPage.waitForTimeout(900);
      const bottom = await snapshot();
      assert.ok(top.filter(row => row.firstScreen).every(row => !row.pending && row.opacity === 1), JSON.stringify(top));
      if (mode === 'motion') assert.ok(top.some(row => row.pending), JSON.stringify(top));
      else assert.ok(top.every(row => !row.pending), JSON.stringify(top));
      assert.ok(bottom.every(row => !row.pending && row.opacity === 1), JSON.stringify(bottom));
      reveal[mode] = top.filter(row => row.pending).length;
      await revealContext.close();
    }
    cases.push({ name: 'sections-ease-in-without-hiding-the-first-screen', heldBack: reveal });
    await resetLimits();
    assert.deepEqual(pageErrors, []); assert.deepEqual(assetFailures, []);
    Object.assign(results, { pageErrors, assetFailures, passed: cases.length, failed: 0 });
    fs.writeFileSync(path.join(output, 'browser-results.json'), JSON.stringify(results, null, 2)); console.log(JSON.stringify(results));
  } catch (error) {
    for (const context of browser?.contexts() || []) for (const p of context.pages()) if (p.url().startsWith(app?.origin || 'invalid')) await p.screenshot({ path: path.join(output, 'failure-' + context.pages().indexOf(p) + '.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally { if (browser) await browser.close(); if (app) await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
