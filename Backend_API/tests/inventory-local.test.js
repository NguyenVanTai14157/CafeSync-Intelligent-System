const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const PayOS = require('@payos/node');
const Product = require('../src/models/Product');
const Ingredient = require('../src/models/Ingredient');
const IngredientReceipt = require('../src/models/IngredientReceipt');
const Order = require('../src/models/Order');
const menu = require('../scripts/menu-data');
const fixture = require('../scripts/inventory-sample-data');
const { reconcileExpiredReservations } = require('../src/controllers/orderController');

const uri = process.env.CAFESYNC_INVENTORY_TEST_URI;
test('inventory through local HTTP APIs and real MongoDB transactions', { skip: !uri }, async t => {
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/CafeSyncDB\?replicaSet=inventory-test$/);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  t.after(() => mongoose.disconnect());
  assert.equal(await Product.countDocuments(), 0, 'Use a new local test database');
  assert.equal(await Order.countDocuments(), 0, 'Use a new local test database');
  assert.equal(await Ingredient.countDocuments(), 0, 'Use a new local test database');
  await Promise.all([Product.init(), Ingredient.init(), Order.init()]);

  Object.assign(process.env, {
    JWT_SECRET: 'inventory-test-only',
    PAYOS_CLIENT_ID: 'mock-client',
    PAYOS_API_KEY: 'mock-key',
    PAYOS_CHECKSUM_KEY: 'mock-checksum'
  });
  const links = new Map();
  const cancelUrls = new Map();
  let simulatedFailure = false;
  t.mock.method(PayOS.prototype, 'createPaymentLink', async data => {
    if (simulatedFailure) throw new Error('Simulated payment gateway failure');
    cancelUrls.set(data.orderCode, new URL(data.cancelUrl).pathname);
    assert.ok(data.expiredAt > Date.now() / 1000);
    assert.ok(await Order.exists({ payosOrderCode: data.orderCode, 'inventory.state': 'reserved' }));
    links.set(data.orderCode, { status: 'PENDING', amount: data.amount });
    return { checkoutUrl: 'https://payments.example.test/checkout', qrCode: 'MOCK' };
  });
  t.mock.method(PayOS.prototype, 'getPaymentLinkInformation', async code => {
    assert.ok(links.has(code), 'Unknown mock link');
    return links.get(code);
  });
  t.mock.method(PayOS.prototype, 'cancelPaymentLink', async code => {
    links.get(code).status = 'CANCELLED';
    return links.get(code);
  });
  t.mock.method(PayOS.prototype, 'verifyPaymentWebhookData', payload => payload);

  const app = express();
  app.use(express.json());
  app.use('/api/ingredients', require('../src/routes/ingredientRoutes'));
  app.use('/api/products', require('../src/routes/productRoutes'));
  app.use('/api/orders', require('../src/routes/orderRoutes'));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const token = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET);

  async function api(method, path, body, status, staff = true) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(staff && { Authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.status === 302 && status === 302) return response.headers.get('location');
    if (status === 204) return assert.equal(response.status, 204);
    const json = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(json)}`);
    return json;
  }

  await api('GET', '/api/ingredients', undefined, 401, false);
  await api('GET', '/api/ingredients/receipts', undefined, 401, false);
  await api('GET', '/api/ingredients/receipts?page=0', undefined, 400);
  await api('POST', '/api/products', { name: 'Món thiếu định mức', sizes: ['M'] }, 400);

  const ingredients = [];
  for (const row of fixture.ingredients) ingredients.push(await api('POST', '/api/ingredients', row, 201));
  const products = [];
  for (const product of menu.products) {
    products.push(await api('POST', '/api/products', {
      name: product.name, price: product.price, sizes: ['M', 'L'], recipes: fixture.recipesFor(product.name, ingredients)
    }, 201));
  }
  assert.equal(products.length, 31);
  const initialReceipts = await api('GET', '/api/ingredients/receipts', undefined, 200);
  assert.equal(initialReceipts.total, 0);
  const coffee = products.find(item => item.name === 'Cà phê sữa');
  const beans = ingredients[0];
  const milk = ingredients[1];
  async function stock(ingredient, quantity, reserved) {
    const stored = await Ingredient.findById(ingredient._id);
    assert.equal(stored.quantity, quantity, ingredient.name);
    assert.equal(stored.reserved, reserved, ingredient.name);
  }
  function checkout({ method = 'Tiền mặt', size = 'M', quantity = 2, pos = true } = {}) {
    return {
      source: pos ? 'pos' : 'customer', paymentConfirmed: pos,
      paymentMethod: method, totalPrice: coffee.price * quantity,
      items: [{ id_product: coffee._id, name: coffee.name, price: coffee.price, quantity, options: { size } }]
    };
  }
  const online = (options = {}) => checkout({ ...options, method: 'PayOS' });

  await t.test('cash POS reserves on sale, consumes once when preparation starts', async () => {
    await api('POST', `/api/ingredients/${beans._id}/receipts`, undefined, 400);
    await api('POST', `/api/ingredients/${beans._id}/receipts`, { amount: 200 }, 200);
    const data = checkout();
    data.items[0].id_product = data.items[0].id_product.toUpperCase();
    const order = await api('POST', '/api/orders', data, 201);
    await stock(beans, 1200, 36);
    await stock(milk, 1000, 60);
    const prep = await Promise.allSettled([1, 2].map(() => api(
      'PUT', `/api/orders/${order._id}/status`, { status: 'Đang pha chế' }, 200
    )));
    assert.equal(prep.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(prep.find(result => result.status === 'rejected').reason.message, /409 !== 200/);
    await api('PUT', `/api/orders/${order._id}/status`, { status: 'Hoàn thành' }, 200);
    await stock(beans, 1164, 0);
    await stock(milk, 940, 0);
  });

  await t.test('a successful receipt records its timestamp and stock after the import', async () => {
    const history = await api('GET', '/api/ingredients/receipts', undefined, 200);
    assert.equal(history.total, 1);
    const [receipt] = history.items;
    assert.equal(receipt.ingredientName, beans.name);
    assert.equal(receipt.unit, 'g');
    assert.equal(receipt.amount, 200);
    assert.equal(receipt.quantityAfter, 1200);
    assert.ok(Number.isFinite(Date.parse(receipt.receivedAt)));
  });


  await t.test('a history write failure rolls back the stock increment', async t => {
    t.mock.method(IngredientReceipt, 'create', async () => { throw new Error('Simulated history write failure'); });
    await api('POST', `/api/ingredients/${beans._id}/receipts`, { amount: 100 }, 500);
    await stock(beans, 1164, 0);
    const history = await api('GET', '/api/ingredients/receipts', undefined, 200);
    assert.equal(history.total, 1);
  });

  await t.test('receipt history pages return newest records first', async () => {
    const oranges = ingredients.find(item => item.name === 'Cam');
    for (let index = 0; index < 10; index++) {
      await api('POST', `/api/ingredients/${oranges._id}/receipts`, { amount: 1 }, 200);
    }
    const newest = await api('GET', '/api/ingredients/receipts?page=1', undefined, 200);
    assert.equal(newest.total, 11);
    assert.equal(newest.items.length, 10);
    assert.equal(newest.items[0].quantityAfter, oranges.quantity + 10);
    const oldest = await api('GET', '/api/ingredients/receipts?page=2', undefined, 200);
    assert.equal(oldest.items.length, 1);
    assert.equal(oldest.items[0].ingredientName, beans.name);
  });

  await t.test('stored holds keep the original recipe, and new sales consume the edited recipe', async () => {
    const order = await api('POST', '/api/orders', online({ size: 'L', pos: false }), 200, false);
    await stock(beans, 1164, 48);
    const updatedRecipes = fixture.recipesFor(coffee.name, ingredients);
    updatedRecipes[1].ingredients[0].amount = 25;
    await api('PUT', `/api/products/${coffee._id}`, { recipes: updatedRecipes }, 200);
    const newOrder = await api('POST', '/api/orders', checkout({ size: 'L', quantity: 1 }), 201);
    await stock(beans, 1164, 73);
    const event = { orderCode: order.orderCode, code: '00', amount: coffee.price * 2 };
    await Promise.all([1, 2].map(() => api('POST', '/api/orders/webhook', event, 200, false)));
    await stock(beans, 1164, 73);
    await api('PUT', `/api/orders/${order._id}/status`, { status: 'Đang pha chế' }, 200);
    await stock(beans, 1116, 25);
    await stock(milk, 860, 40);
    await api('PUT', `/api/orders/${newOrder._id}/status`, { status: 'Đang pha chế' }, 200);
    await stock(beans, 1091, 0);
    await stock(milk, 820, 0);
  });

  await t.test('cancellation at POS and hosted PayOS return the hold', async () => {
    const pos = await api('POST', '/api/orders', online(), 200);
    await stock(beans, 1091, 36);
    await api('POST', `/api/orders/${pos._id}/cancel-pos-payment`, {}, 200);
    await api('POST', `/api/orders/${pos._id}/cancel-pos-payment`, {}, 200);
    await stock(beans, 1091, 0);
    const guest = await api('POST', '/api/orders', online({ pos: false }), 200, false);
    links.get(guest.orderCode).status = 'CANCELLED';
    await api('GET', cancelUrls.get(guest.orderCode), undefined, 302, false);
    await stock(beans, 1091, 0);
    await stock(milk, 820, 0);
  });

  await t.test('confirmed expiry and failed link creation release reservations', async () => {
    const order = await api('POST', '/api/orders', online(), 200);
    await Order.updateOne({ _id: order._id }, { $set: { 'inventory.expiresAt': new Date(0) } });
    links.get(order.orderCode).status = 'EXPIRED';
    await reconcileExpiredReservations(app);
    await stock(beans, 1091, 0);
    simulatedFailure = true;
    await api('POST', '/api/orders', online(), 500);
    simulatedFailure = false;
    await stock(beans, 1091, 0);
  });

  await t.test('competing orders cannot oversell or leave partial reservations', async () => {
    const attempts = await Promise.allSettled([1, 2].map(() => api(
      'POST', '/api/orders', checkout({ quantity: 20 }), 201
    )));
    assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1);
    assert.match(attempts.find(attempt => attempt.status === 'rejected').reason.message, /409 !== 201/);
    await stock(beans, 1091, 360);
    await stock(milk, 820, 600);
  });

  await t.test('legacy products keep their order behavior until a recipe is saved', async () => {
    const legacy = await Product.create({ name: 'Món có sẵn', price: 15000, sizes: ['M'] });
    await api('PUT', `/api/products/${legacy._id}`, { price: 16000, sizes: ['M'] }, 200);
    const order = await api('POST', '/api/orders', {
      ...checkout(), totalPrice: 16000,
      items: [{ id_product: legacy._id, name: legacy.name, quantity: 1, price: 16000, options: { size: 'M' } }]
    }, 201);
    await api('PUT', `/api/orders/${order._id}/status`, { status: 'Đang pha chế' }, 200);
    await stock(beans, 1091, 360);
    await stock(milk, 820, 600);
  });
  await t.test('removing unused ingredients keeps history and rejects linked ingredients', async () => {
    await api('DELETE', `/api/ingredients/${beans._id}`, undefined, 409);
    const spare = await api('POST', '/api/ingredients', { name: 'Nguyên liệu kiểm thử xóa', unit: 'g' }, 201);
    const url = `/api/ingredients/${spare._id}`;
    await api('POST', url + '/receipts', { amount: 1 }, 200);
    await api('DELETE', url, undefined, 204);
    const stockList = await api('GET', '/api/ingredients', undefined, 200);
    assert.ok(!stockList.some(item => item._id === spare._id));
    assert.ok(await IngredientReceipt.exists({ ingredient: spare._id }));
  });
});
