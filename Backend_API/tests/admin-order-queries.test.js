const { test } = require('node:test');
const assert = require('node:assert/strict');
const Order = require('../src/models/Order');
const Ingredient = require('../src/models/Ingredient');
const { getManagementOrders } = require('../src/controllers/orderController');
const { getPendingOrderCount, getDashboardStats } = require('../src/controllers/reportController');

function response() {
  return { code: 200, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
}

function mockOrderFind(t, items) {
  const query = {
    select: t.mock.fn(() => query), sort: t.mock.fn(() => query), lean: t.mock.fn(() => query),
    skip: t.mock.fn(() => query), limit: t.mock.fn(async () => items), then: resolve => resolve(items),
  };
  return { query, find: t.mock.method(Order, 'find', () => query) };
}

test('preparation loads only in-progress paid orders without fetching history or counting it', async t => {
  const { query, find } = mockOrderFind(t, [{ orderID: 'CFS1' }]);
  t.mock.method(Order, 'countDocuments', () => assert.fail('queue does not need a separate count'));
  const res = response();
  await getManagementOrders({ query: {} }, res);
  const [filter] = find.mock.calls[0].arguments;
  assert.deepEqual(filter.status.$in, ['Chờ pha chế', 'Đang pha chế']);
  assert.deepEqual(filter.$or[0], { paymentStatus: 'paid' });
  assert.equal(query.skip.mock.callCount(), 0);
  assert.deepEqual(res.data, { items: [{ orderID: 'CFS1', paymentStatus: 'paid' }], total: 1 });
});

test('history searches the whole matching set and returns one stable page, including legacy completed orders', async t => {
  const { query, find } = mockOrderFind(t, [{ orderID: 'CFS[12]' }]);
  const count = t.mock.method(Order, 'countDocuments', async () => 31);
  const res = response();
  await getManagementOrders({ query: { view: 'history', search: 'CFS[12]', page: '3' } }, res);
  const [filter] = find.mock.calls[0].arguments;
  assert.deepEqual(count.mock.calls[0].arguments, [filter]);
  assert.deepEqual(filter.status.$in, ['Hoàn thành', 'Đã xong']);
  assert.equal(filter.$or[1].paymentStatus.$exists, false);
  assert.equal(filter.orderID.$regex, 'CFS\\[12\\]');
  assert.deepEqual(query.sort.mock.calls[0].arguments, [{ createdAt: -1, _id: -1 }]);
  assert.deepEqual(query.skip.mock.calls[0].arguments, [20]);
  assert.deepEqual(query.limit.mock.calls[0].arguments, [10]);
  assert.equal(res.data.total, 31);
  assert.equal(res.data.items.length, 1);
});

test('rejects invalid pagination before querying orders', async t => {
  t.mock.method(Order, 'find', () => assert.fail('invalid pagination must not reach MongoDB'));
  for (const query of [{ page: '0' }, { pageSize: '51' }, { page: ['1', '2'] }, { view: 'other' }]) {
    const res = response();
    await getManagementOrders({ query }, res);
    assert.equal(res.code, 400);
  }
});

test('the notification endpoint only counts paid orders waiting for preparation', async t => {
  t.mock.method(Order, 'find', () => assert.fail('notification must not load order documents'));
  t.mock.method(Order, 'aggregate', () => assert.fail('notification must not calculate revenue'));
  const count = t.mock.method(Order, 'countDocuments', async () => 4);
  const res = response();
  await getPendingOrderCount({}, res);
  assert.deepEqual(count.mock.calls[0].arguments, [{ paymentStatus: 'paid', status: 'Chờ pha chế' }]);
  assert.deepEqual(res.data, { pendingOrdersCount: 4 });
});

test('dashboard statistics return empty totals without loading full documents', async t => {
  t.mock.method(Order, 'find', () => assert.fail('stats must aggregate orders inside MongoDB'));
  t.mock.method(Order, 'aggregate', async () => []);
  t.mock.method(Order, 'countDocuments', async () => 0);
  t.mock.method(Ingredient, 'countDocuments', async () => 0);
  const res = response();
  await getDashboardStats({}, res);
  assert.deepEqual(res.data, { totalRevenue: 0, todayRevenue: 0, todayOrdersCount: 0, pendingOrdersCount: 0, lowStockCount: 0 });
});
