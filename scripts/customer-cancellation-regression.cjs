'use strict';
// Customers cancel their own unpaid Telegram orders and paid wallet orders. The
// cancellation must complete end to end: order status, wallet refund, loyalty
// reversal and the order timeline are written in the same transaction.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { applicationFixture } = require('./helpers/application-fixture.cjs');

let app, store, catalog;
before(async () => {
  app = await applicationFixture();
  store = require('../server/core/storeService');
});
after(async () => { await app.close(); });
beforeEach(async () => {
  for (const [path] of app.db.records) if (!path.startsWith('users/') && !path.startsWith('adminUsers/')) app.db.records.delete(path);
  app.db.records.get('users/member').storeBalanceKurus = 50000;
  require('../server/core/storeCatalogService').invalidateCatalogCache();
  require('../server/core/firestorePagination').invalidateCreatedAtPageCache();
  catalog = await require('../server/core/storeCatalogService').getEffectiveCatalog({ fresh: true });
});

async function telegramOrder() {
  const product = catalog.products.find((row) => row.telegramEnabled);
  const plan = product.plans[0];
  return (await store.createOrder({
    uid: 'member', authUser: app.users.get('member'), paymentMethod: 'telegram',
    rawItems: [{ productId: product.id, planKey: plan.key, quantity: 1 }], idempotencyKey: crypto.randomUUID(),
  })).order;
}
const timeline = (orderId) => [...app.db.records].filter(([path, row]) => path.startsWith('storeOrderTimeline/') && row.orderId === orderId).map(([, row]) => row);

test('a customer cancels an unpaid Telegram order and the timeline records the cancellation', async () => {
  const created = await telegramOrder();
  const result = await store.cancelOrderByUser({ uid: 'member', orderId: created.id, reason: 'Vazgeçtim' });
  assert.equal(result.order.status, 'cancelled');
  const row = app.db.records.get('storeOrders/' + created.id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cancellationReason, 'Vazgeçtim');
  assert.deepEqual(row.cancelledBy, { uid: 'member', source: 'customer' });
  const cancelled = timeline(created.id).filter((entry) => entry.status === 'cancelled');
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].actor, 'member');
  assert.equal(cancelled[0].type, 'order');
  assert.equal(app.db.records.get('users/member').storeBalanceKurus, 50000);
});

test('a customer cancels a paid wallet order: balance refunded once and loyalty points reversed', async () => {
  // A paid wallet order (stock already reserved) whose balance was debited at checkout.
  const created = { id: 'wallet-paid-order' };
  const row = {
    uid: 'member', orderNumber: 'ZS-WALLET-1', paymentMethod: 'wallet', status: 'paid', paymentState: 'paid',
    totalKurus: 12500, walletPaidAt: Date.now() - 1000, walletDebitedKurus: 12500,
    items: [], createdAt: Date.now() - 1000, updatedAt: Date.now() - 1000,
  };
  app.db.records.set('storeOrders/' + created.id, row);
  const balanceAfterPurchase = app.db.records.get('users/member').storeBalanceKurus;
  app.db.records.set('storeLoyaltyOrderLedger/' + created.id, { uid: 'member', orderId: created.id, points: 12, originalPoints: 12, createdAt: 1, updatedAt: 1 });
  app.db.records.set('storeLoyaltyAccounts/member', { uid: 'member', balance: 40, earned: 40, spent: 0, updatedAt: 1 });
  const result = await store.cancelOrderByUser({ uid: 'member', orderId: created.id });
  assert.equal(result.order.status, 'cancelled');
  assert.equal(app.db.records.get('users/member').storeBalanceKurus, balanceAfterPurchase + row.totalKurus);
  const ledger = app.db.records.get('storeWalletLedger/refund_' + created.id);
  assert.equal(ledger.type, 'REFUND');
  assert.equal(ledger.amountKurus, row.totalKurus);
  assert.equal(app.db.records.get('storeLoyaltyOrderLedger/' + created.id).points, 0);
  assert.equal(app.db.records.get('storeLoyaltyAccounts/member').balance, 28);
  assert.equal(timeline(created.id).filter((entry) => entry.status === 'cancelled').length, 1);
  const again = await store.cancelOrderByUser({ uid: 'member', orderId: created.id });
  assert.equal(again.order.status, 'cancelled');
  assert.equal(app.db.records.get('users/member').storeBalanceKurus, balanceAfterPurchase + row.totalKurus);
});

test('another customer cannot cancel the order', async () => {
  const created = await telegramOrder();
  await assert.rejects(store.cancelOrderByUser({ uid: 'someoneelse', orderId: created.id }), { code: 'STORE_ORDER_ACCESS_DENIED' });
  assert.equal(app.db.records.get('storeOrders/' + created.id).status, 'awaiting_payment');
});

test('the HTTP route cancels a customer order', async () => {
  const created = await telegramOrder();
  const response = await app.request('/api/store/orders/' + encodeURIComponent(created.id) + '/cancel', {
    method: 'POST', uid: 'member', body: { reason: 'Test' },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(app.db.records.get('storeOrders/' + created.id).status, 'cancelled');
});
