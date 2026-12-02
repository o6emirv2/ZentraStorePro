'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const {applicationFixture}=require('./helpers/application-fixture.cjs');
const firebaseSdk=require('./helpers/browser-firebase.cjs');
const output=path.resolve(process.env.ADMIN_BROWSER_OUTPUT||'test-results/admin');
async function main(){
 fs.mkdirSync(output,{recursive:true});let app,browser;const errors=[],cases=[],contexts=[],pages=[];
 try{
  app=await applicationFixture({transientStore:'memory',rateLimitStore:'memory'});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.CHROMIUM_EXECUTABLE_PATH}:{channel:'chrome'}),args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'],env:{...process.env,...(process.env.CHROMIUM_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.CHROMIUM_LIBRARY_PATH}:{})}});
  async function context(uid,mobile=false){
   const {publicLimiter,apiLimiter}=require('../server/core/security');await publicLimiter.resetKey('127.0.0.1');await apiLimiter.resetKey('127.0.0.1');
   const ctx=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1050},reducedMotion:'reduce',...(mobile?{isMobile:true,hasTouch:true,deviceScaleFactor:2}:{})});
   await ctx.route('https://www.gstatic.com/firebasejs/**',route=>route.fulfill({contentType:'text/javascript',headers:{'access-control-allow-origin':'*'},body:firebaseSdk}));
   await ctx.route('https://firebasestorage.googleapis.com/**',route=>route.fulfill({contentType:'image/jpeg',body:fs.readFileSync(path.resolve(__dirname,'../public/assets/products/kingmod.jpeg'))}));
   await ctx.route('https://encrypted-tbn0.gstatic.com/images**',route=>route.fulfill({contentType:'image/webp',body:fs.readFileSync(path.resolve(__dirname,'../public/assets/images/zentra-mark.webp'))}));
   await ctx.addInitScript(value=>{globalThis.__qaIdentity=value.identity;globalThis.__qaPassword=value.password;},{identity:{uid,email:app.users.get(uid).email,token:app.idToken(uid)},password:app.password});
   ctx.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));contexts.push(ctx);const page=await ctx.newPage();page.setDefaultTimeout(15000);pages.push(page);return {ctx,page};
  }
  async function gate(page,name){
   await page.goto(app.origin+'/admin/index.html',{waitUntil:'domcontentloaded'});await page.locator('.gate-step[data-step="3"]').waitFor({state:'visible'});
   assert.equal(await page.locator('#stepTrack span').count(),6);
   await page.locator('#firebasePassword').fill(app.password);await page.locator('#firebasePasswordForm button[type=submit]').click();
   await page.locator('#fourthFactor').fill(app.four);await page.locator('#fourthFactorForm button[type=submit]').click();
   await page.locator('#fifthFactor').fill(app.five);await page.locator('#fifthFactorForm button[type=submit]').click();
   await page.locator('.gate-step[data-step="6"]').waitFor({state:'visible'});assert.equal(await page.locator('#adminTotpCode').isVisible(),true);assert.equal(await page.locator('#fifthFactor').isVisible(),false);assert.equal(await page.locator('#adminDashboardRoot').count(),0);
   const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth}));assert(layout.width<=layout.viewport+1);
   await page.screenshot({path:path.join(output,name+'-google-step.png'),fullPage:true});
   await page.locator('#adminTotpCode').fill(app.totp());await page.locator('#sixthFactorForm button[type=submit]').click();await page.locator('[data-panel="products"]').first().waitFor({state:'visible'});await page.locator('#adminLoader.is-hidden').waitFor({state:'attached'});
   cases.push({name:name+'-six-step-gate',separateTOTP:true,noAccessBeforeSixth:true,layout});
  }
  async function approve(page){await page.locator('#reauthLayer').waitFor({state:'visible'});await page.locator('#reauthPassword').fill(app.password);await page.locator('#reauthForm button[type=submit]').click();}
  async function panel(page,name){await page.locator(`[data-panel="${name}"]`).first().click();await page.locator(`[data-admin-panel="${name}"]`).waitFor({state:'visible'});}
  async function role(page,uid,value){
   await panel(page,'staff');await page.locator('#staffUid').fill(uid);await page.locator('#staffEmail').fill(app.users.get(uid).email);await page.locator('#staffRole').selectOption(value);
   const r=page.waitForResponse(r=>r.url().endsWith('/api/admin/store/staff/'+uid)&&r.request().method()==='PUT');
   await page.locator('#staffForm button[type=submit]').click();await approve(page);assert.equal((await r).status(),200);
   await page.waitForFunction(({uid,value})=>document.querySelector(`[data-edit-staff="${uid}"]`)?.parentElement.textContent.includes(value==='admin'?'TAM YETKİLİ':value.toLocaleUpperCase('tr-TR')),{uid,value});
  }
  async function product(page,id,expected,mobile=false){
   await panel(page,'products');await page.locator('#openProductCreate').click();const form=page.locator('#productCreateForm');await form.waitFor({state:'visible'});
   await form.locator('[name="categoryPreset"]').selectOption('pubg-ios');assert.equal(await form.locator('[name="platform"]').inputValue(),'ios');assert.equal(await form.locator('[name="game"]').inputValue(),'pubg');
   await form.locator('[name="id"]').fill(id);await form.locator('[name="name"]').fill('MAGİC');await form.locator('[name="categoryPreset"]').selectOption('oxide-android');await form.locator('[name="description"]').fill('Oxide Android ürünü için test açıklaması.');
   await form.locator('[name="key"]').fill('GÜNLÜK');await form.locator('[name="label"]').fill('Günlük');await form.locator('[name="duration"]').fill('24 Saat');await form.locator('[name="price"]').fill('250');
   await form.locator('[name="id"]').blur();assert.equal(await form.locator('[name="id"]').inputValue(),expected);assert.equal(await form.locator('[name="id"]').evaluate(n=>n.validity.patternMismatch),false);
   await form.locator('[name="id"]').fill('bad/id');let sent=0;const count=r=>{if(r.method()==='POST'&&r.url().endsWith('/api/admin/store/products'))sent++;};page.on('request',count);
   await page.locator('#productCreateSubmit').click();await form.locator('[name="id"][aria-invalid="true"]').waitFor();assert.equal(sent,0);
   await form.locator('[name="id"]').fill(expected);await form.locator('[name="description"]').click();
   const clear=await form.evaluate(n=>({field:n.querySelector('[name="description"]').getBoundingClientRect().bottom,actions:n.querySelector('.reauth-actions').getBoundingClientRect().top}));assert(clear.field<=clear.actions+1,'Focused field must stay clear of submit actions');
   await form.locator('.product-create-body').evaluate(n=>{n.scrollTop=0;});await form.screenshot({path:path.join(output,(mobile?'mobile':'desktop')+'-product-form.png')});
   if(mobile)await form.locator('[name="imageFile"]').setInputFiles(path.resolve(__dirname,'../public/assets/products/kingmod.jpeg'));
   const r=page.waitForResponse(r=>r.url().endsWith('/api/admin/store/products')&&r.request().method()==='POST');await page.locator('#productCreateSubmit').click();await approve(page);
   const saved=await r,data=await saved.json();assert.equal(saved.status(),201,JSON.stringify(data));assert.equal(data.product.id,expected);assert.equal(data.product.name,'MAGİC');assert.equal(data.product.platform,'android');assert.equal(data.product.plans[0].key,'gunluk');if(mobile){assert.match(data.product.image,/^https:\/\/firebasestorage/);assert.equal(app.uploadedImages.size,1);}
   await form.waitFor({state:'hidden'});assert.equal(app.db.records.get('storefrontSettings/main').catalog.customProducts[expected].id,expected);assert.equal(sent,1);page.off('request',count);
   const layout=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth}));assert(layout.width<=layout.viewport+1);
   cases.push({name:(mobile?'mobile':'desktop')+'-product-creation',exactScreenshotKey:!mobile,TurkishKeyCanonicalized:mobile,invalidKeyBlockedBeforePOST:true,persisted:true,focusedFieldClearOfActions:true,normalizedPlanKey:true,categoryPresetSync:true,layout});
  }
  async function categoryCatalog(page,name){
   const expected=require('../public/data/store-products.json').products.filter(p=>p.game==='oxide'&&p.platform==='ios').map(p=>p.id).sort();
   await panel(page,'products');await page.locator('#adminProductCategory').selectOption('oxide-ios');
   await page.waitForFunction(count=>[...document.querySelectorAll('[data-product-form]')].filter(el=>el.getClientRects().length).length===count,expected.length);
   const ids=await page.locator('[data-product-form]:visible').evaluateAll(forms=>forms.map(form=>form.dataset.productForm).sort());assert.deepEqual(ids,expected);
   const options=await page.locator('#adminProductCategory option').evaluateAll(nodes=>nodes.map(n=>n.value).sort());assert.deepEqual(options,['all','gbox-ipad','gbox-iphone','oxide-android','oxide-ios','pubg-android','pubg-ios']);
   await page.locator('#clearProductFilters').click();cases.push({name:name+'-category',exactProducts:true,onlyPermittedCategories:true,clearFilterRestoresCatalog:true});
  }
  async function panelFailure(page){
   // A failed load replaces the panel's "refreshing" status with the error, and the retry recovers.
   const failing=route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:'STORE_STORAGE_UNAVAILABLE'})});
   await page.route('**/api/admin/store/wallet-summary',failing);
   await panel(page,'wallet');await page.locator('#walletMetrics.is-error').waitFor();
   assert.equal(await page.locator('#walletMetrics .fa-spin').count(),0);assert.match(await page.locator('#walletMetrics').innerText(),/Bilgiler yenilenemedi/);
   await page.locator('#walletRecent .list-message.is-error').waitFor();
   await page.unroute('**/api/admin/store/wallet-summary',failing);await page.locator('#walletRecent [data-panel-retry="wallet"]').click();
   await page.waitForFunction(()=>{const s=document.querySelector('#walletMetrics');return s&&!s.classList.contains('is-error')&&!s.classList.contains('is-checking')&&!s.querySelector('.fa-spin');});
   cases.push({name:'panel-load-failure-replaces-refresh-status',spinnerCleared:true,retryRecovers:true});
  }
  async function mobileLayouts(page){
   await panel(page,'products');
   for(const [width,height] of [[320,844],[360,844],[375,844],[390,844],[393,844],[412,844],[414,844],[430,844],[844,390]]){
    await page.setViewportSize({width,height});await page.evaluate(()=>document.fonts.ready);
    const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,scale:visualViewport.scale,rects:['.admin-topbar','[data-admin-panel="products"] .panel-title','#productListControls','#adminProductGrid'].map(selector=>({selector,...document.querySelector(selector).getBoundingClientRect().toJSON()}))}));
    assert(Math.abs(layout.width-width/0.85)<=1);assert(layout.scroll<=layout.width+1);assert(Math.abs(layout.scale-0.85)<0.002);
    for(const rect of layout.rects)assert(rect.x>=-1&&rect.right<=layout.width+1,JSON.stringify(rect));
    cases.push({name:'admin-mobile-layout-'+width+'x'+height,requestedScale:0.85,layout});
   }
   await page.setViewportSize({width:390,height:844});
  }
  async function notificationPanel(page) {
    const endpoint='/api/admin/store/commerce/notification-campaigns';
    const legacyId='legacy-zero-send';
    await app.db.collection('storeSystemAnnouncementJobs').doc(legacyId).set({
      source:'manual',state:'completed',id:legacyId,skipped:30,siteQueued:0,emailQueued:0,
      revision:1,channels:{site:true,email:false},title:'Eski gönderim',createdAt:Date.now(),availableAt:Date.now()
    });
    await panel(page,'content');
    const host=page.locator('#notificationCampaignHost'),form=host.locator('form');
    await form.waitFor();
    assert(await form.locator('[name=site]').isChecked() && await form.locator('[name=email]').isChecked());
    assert.equal(await form.locator('[data-schedule]').isVisible(),false);
    await form.locator('label').filter({has:page.locator('[value=scheduled]')}).click();
    await form.locator('[name=startsAt]').waitFor();
    for(const width of [320,375,390,430,768,1280]) {
      await page.setViewportSize({width,height:850});
      const size=await host.evaluate(el=>({inside:el.scrollWidth-el.clientWidth,document:document.documentElement.scrollWidth-innerWidth,
        buttons:[...el.querySelector('form').querySelectorAll('button')].map(b=>b.getBoundingClientRect().height)}));
      assert(size.inside<=1 && size.document<=1,JSON.stringify({width,...size}));
      assert(size.buttons.every(h=>h>=44));
    }
    await page.setViewportSize({width:390,height:844});
    await form.locator('label').filter({has:page.locator('[value=now]')}).click();
    await host.locator('[data-job="'+legacyId+'"] [data-state=recover]').waitFor();
    assert.equal(await form.locator('[name=audience]').inputValue(), 'subscribed');
    await app.db.collection('storeCommerceProfiles').doc('member').set({preferences:{campaignNotifications:true,emailCampaignNotifications:true}},{merge:true});
    const title='Mağaza fiyat güncellemesi';
    await form.locator('[name=title]').fill(title);
    await form.locator('[name=message]').fill('Mağazamızdaki güncel paket fiyatlarını hesabınızdan inceleyebilirsiniz.');
    await form.screenshot({path:path.join(output,'notification-composer.png')});
    await form.locator('button[value=send]').click();
    const posted=page.waitForResponse(res=>res.url().endsWith(endpoint) && res.request().method()==='POST');
    await page.getByRole('dialog',{name:'Bildirim önizlemesi'}).getByRole('button',{name:'Şimdi gönder',exact:true}).click();
    await approve(page);
    const response=await posted;assert(response.ok(),String(response.status()));const {result}=await response.json();
    const card=host.locator('[data-job="'+result.id+'"]');await card.waitFor();
    await require('../server/core/systemAnnouncements').run();
    await host.locator('[data-refresh]').click();
    await card.getByText('Alıcı taraması tamamlandı').waitFor();
    const counts=(await card.locator('.dispatch-metrics dd').allTextContents()).map(Number);
    assert.deepEqual(counts, [1, 1, app.users.size - 1]);
    await card.locator('[data-trace=email]').click();await card.locator('.dispatch-mail-totals').waitFor();
    assert.equal(await card.locator('.dispatch-mail-totals dd').first().innerText(),String(counts[1]));
    await card.screenshot({path:path.join(output,'notification-results.png')});
    cases.push({name:'verified-member-broadcast',viewports:[320,375,390,430,768,1280],counts,legacyRecovery:true});
    await page.setViewportSize({width:1440,height:1050});
  }
  async function memberTools(page){
   await panel(page,'users');const card=page.locator('#userResult');await page.locator('[data-member-open="member"]').click();await card.getByText('member@zentra.invalid',{exact:false}).first().waitFor();
   for(const width of [320,375,390,430,768,1280]){
    await page.setViewportSize({width,height:860});await page.locator('#memberStatus').click();const modal=page.locator('dialog[open]');await modal.getByText('Güvenlik nedeniyle kilitlendi',{exact:true}).waitFor();
    assert.equal(await modal.locator('input[type=radio]').count(),8);
    const layout=await modal.evaluate(n=>({left:n.getBoundingClientRect().left,right:n.getBoundingClientRect().right,width:innerWidth,scroll:document.documentElement.scrollWidth}));assert(layout.left>=-1&&layout.right<=layout.width+1&&layout.scroll<=layout.width+1,JSON.stringify(layout));
    await page.keyboard.press('Escape');await modal.waitFor({state:'detached'});
   }
   await card.locator('[data-member-action="compose"]').click();let modal=page.locator('dialog[open]');await modal.locator('input[type=radio]').first().waitFor({state:'attached'});assert.equal(await modal.locator('input[type=radio]').count(),13);await modal.locator('[name="reason"]').fill('Hesap bilgisi için test açıklaması.');await modal.getByText('Önizlemeyi Aç',{exact:true}).click();await page.locator('dialog[open] iframe').waitFor();await page.keyboard.press('Escape');await page.locator('dialog[open]').waitFor({state:'detached'});
   await card.locator('[data-member-action="delete"]').click();await page.locator('dialog[open]').getByText('İşlemi engelleyen kayıtlar').waitFor();await page.keyboard.press('Escape');await page.locator('dialog[open]').waitFor({state:'detached'});
   await panel(page,'tools');await page.locator('.tool-group').first().waitFor();assert.equal(await page.locator('.tool-group').count(),9);
   await page.locator('[data-inspect="system"]').click();await page.locator('dialog[open] button[type=submit]').click();await approve(page);await page.locator('.tool-status').getByText(/Çalışma süresi/).waitFor();
   await panel(page,'security');await page.locator('.security-check[data-status]').first().waitFor();assert((await page.locator('.security-check[data-status]').count())>=18);
   await page.setViewportSize({width:1440,height:1050});cases.push({name:'account-control-tools-security',widths:[320,375,390,430,768,1280],states:8,templates:13,toolGroups:9});
  }
  const owner=await context('owneruid');await gate(owner.page,'desktop');await memberTools(owner.page);await notificationPanel(owner.page);await product(owner.page,'oxide-android-magic-yeni','oxide-android-magic-yeni');
  await categoryCatalog(owner.page,'desktop');await panelFailure(owner.page);
  await role(owner.page,'member','admin');assert.equal(app.db.records.get('adminUsers/member').role,'admin');assert.equal(await owner.page.locator('[data-edit-staff="owneruid"]').count(),0);cases.push({name:'owner-role-grant',fullAdminOption:true,passwordProofRequired:true,ownerImmutable:true});
  const delegated=await context('member',true);await gate(delegated.page,'mobile');await mobileLayouts(delegated.page);for(const name of ['orders','inventory','products','users','wallet','content','links','coupons','staff','audit','security'])assert.equal(await delegated.page.locator(`[data-panel="${name}"]`).first().isVisible(),true,name);
  await product(delegated.page,'OXİDE–ANDROİD–MAGİC–MOBİL','oxide-android-magic-mobil',true);await categoryCatalog(delegated.page,'mobile');await role(delegated.page,'viewer','support');
  await delegated.page.locator('[data-edit-staff="viewer"]').click();assert.equal(await delegated.page.locator('#staffUid').inputValue(),'viewer');assert.equal(await delegated.page.locator('#staffRole').inputValue(),'support');await delegated.page.screenshot({path:path.join(output,'mobile-full-authority-staff.png'),fullPage:true});cases.push({name:'delegated-full-authority',allAdminPanels:true,canManageStaff:true,existingRoleEditable:true});
  await role(owner.page,'member','viewer');await delegated.page.reload({waitUntil:'domcontentloaded'});await delegated.page.waitForFunction(()=>!document.querySelector('[data-panel="staff"]')||document.querySelector('[data-panel="staff"]').hidden);cases.push({name:'role-revocation',existingBrowserSessionRejected:true});
  assert.deepEqual(errors,[]);const results={passed:cases.length,failed:0,pageErrors:errors,livePayments:0,liveRefunds:0,cases};fs.writeFileSync(path.join(output,'browser-results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results));
 }catch(error){console.error(JSON.stringify({pageErrors:errors}));for(let i=0;i<pages.length;i++)await pages[i].screenshot({path:path.join(output,`failure-${i}.png`),fullPage:true}).catch(()=>{});throw error;}
 finally{for(const ctx of contexts)await ctx.close().catch(()=>{});if(browser)await browser.close();if(app)await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
