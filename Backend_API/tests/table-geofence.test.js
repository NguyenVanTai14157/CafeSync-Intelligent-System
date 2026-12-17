const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
// Sao lưu thật cần MongoDB Atlas đã xác minh; bài test này chỉ kiểm tra logic vị trí.
const backupPath = require.resolve('../src/services/backupDocument');
require.cache[backupPath] = { id: backupPath, filename: backupPath, loaded: true, exports: async () => {} };
const Setting = require('../src/models/Setting');
const TableLocationLog = require('../src/models/TableLocationLog');
const geofence = require('../src/services/tableGeofence');

// Giả lập đã kết nối database để service đọc cấu hình (đã mock Setting).
function connected(t) {
  Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });
  t.after(() => { delete mongoose.connection.readyState; });
}

process.env.JWT_SECRET = 'table-geofence-test-only';
process.env.TABLE_QR_SECRET = 'table-geofence-qr-test-only';
const { createTableQrToken } = require('../src/utils/tableQr');
// Nạp trước mọi model/controller: biên dịch model khi đã giả lập kết nối sẽ lỗi.
require('../src/models/Table');
require('../src/models/Order');
const tableRoutes = require('../src/routes/tableRoutes');
const orderController = require('../src/controllers/orderController');

const cafe = { lat: 10.7769, lng: 106.7009 };
const at = (metersNorth, accuracy) => ({ lat: cafe.lat + metersNorth / 111320, lng: cafe.lng, ...(accuracy !== undefined && { accuracy }) });

test('distance and config validation', () => {
  assert.equal(Math.round(geofence.distanceMeters(cafe, at(0))), 0);
  assert.ok(Math.abs(geofence.distanceMeters(cafe, at(100)) - 100) < 1);
  assert.deepEqual(geofence.cleanConfig({ ...cafe }), { ...cafe, radius: 100, enabled: true });
  assert.equal(geofence.cleanConfig({ ...cafe, enabled: false }).enabled, false);
  assert.equal(geofence.cleanConfig({ ...cafe, radius: 5 }), null);
  assert.equal(geofence.cleanConfig({ lat: 99, lng: 0 }), null);
  assert.equal(geofence.cleanConfig({ lat: '10', lng: 106 }), null);
});

test('table QR access is limited to the café location once an admin saves it', async t => {
  connected(t);
  let stored = null;
  t.mock.method(Setting, 'findOne', () => {
    const result = Promise.resolve(stored);
    result.lean = () => Promise.resolve(stored);
    return result;
  });
  t.mock.method(Setting, 'updateOne', async (_filter, update) => { stored = { key: 'tableLocation', ...update.$set }; return {}; });
  const logs = [];
  t.mock.method(TableLocationLog, 'create', async doc => { logs.push({ _id: logs.length + 1, createdAt: new Date(), ...doc }); return doc; });
  t.mock.method(TableLocationLog, 'find', () => ({ sort: () => ({ limit: () => ({ lean: async () => [...logs].reverse() }) }) }));

  const app = express();
  app.use(express.json());
  app.use('/api/tables', tableRoutes);
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const admin = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET);
  const staff = jwt.sign({ role: 'staff' }, process.env.JWT_SECRET);
  const manager = jwt.sign({ role: 'manager' }, process.env.JWT_SECRET);
  const call = async (method, path, { token, body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/tables${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, json: await response.json() };
  };
  const scan = geo => call('POST', '/scan', { body: { tableNumber: 3, tableToken: 'not-a-token', ...(geo && { geo }) } });
  const reset = () => { stored = null; geofence.resetCache(); };

  await t.test('limit is off by default so existing behaviour is unchanged', async () => {
    reset();
    assert.equal((await scan()).status, 400); // passes the location check, then fails on the fake token
    assert.equal((await call('GET', '/location', { token: staff })).json.enabled, false);
  });

  await t.test('admins and managers save the location, staff only view and it is validated', async () => {
    reset();
    assert.equal((await call('GET', '/location')).status, 401);
    assert.equal((await call('PUT', '/location', { token: staff, body: cafe })).status, 403);
    assert.equal((await call('PUT', '/location', { token: manager, body: { ...cafe, radius: 150 } })).status, 200);
    reset();
    assert.equal((await call('PUT', '/location', { token: admin, body: { lat: 200, lng: 0 } })).status, 400);
    assert.equal((await call('PUT', '/location', { token: admin, body: { ...cafe, radius: 1 } })).status, 400);
    const saved = await call('PUT', '/location', { token: admin, body: { ...cafe, radius: 150 } });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.json.enabled, saved.json.lat, saved.json.radius], [true, cafe.lat, 150]);
    assert.equal((await call('GET', '/location', { token: staff })).json.enabled, true);
  });

  await t.test('a missing, far, or inaccurate position is refused with a specific code', async () => {
    const missing = await scan();
    assert.equal(missing.status, 403);
    assert.equal(missing.json.code, 'TABLE_LOCATION_REQUIRED');
    const far = await scan(at(5000, 10));
    assert.equal(far.status, 403);
    assert.equal(far.json.code, 'TABLE_LOCATION_DENIED');
    const inaccurate = await scan(at(10, 2000));
    assert.equal(inaccurate.json.code, 'TABLE_LOCATION_INACCURATE');
    assert.equal((await scan({ lat: 'x', lng: 1 })).json.code, 'TABLE_LOCATION_REQUIRED');
  });

  await t.test('a customer inside the radius passes, including GPS error allowance', async () => {
    assert.equal((await scan(at(20, 10))).status, 400);
    assert.equal((await scan(at(200, 80))).status, 400); // 200 - 80 <= 150
    assert.equal((await scan(at(400, 80))).status, 403); // 400 - 80 > 150
    assert.equal((await scan(at(400, 250))).status, 403); // allowance is capped at 100 m
  });

  await t.test('every position check is logged with distance and result, never the coordinates', async () => {
    reset();
    await call('PUT', '/location', { token: admin, body: { ...cafe, radius: 100, enabled: true } });
    logs.length = 0;
    await scan(); // chưa kèm vị trí: không ghi
    await scan(at(30, 10)); // đạt
    await scan(at(5000, 10)); // bị chặn: xa quán
    await scan(at(10, 2000)); // sai số quá lớn
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(logs.length, 3);
    assert.deepEqual(logs.map(l => [l.allowed, l.code]), [[true, null], [false, 'TABLE_LOCATION_DENIED'], [false, 'TABLE_LOCATION_INACCURATE']]);
    assert.ok(Math.abs(logs[0].distance - 30) <= 1 && logs[0].action === 'scan' && logs[0].tableNumber === 3 && logs[0].radius === 100);
    assert.ok(Math.abs(logs[1].distance - 5000) <= 10);
    for (const entry of logs) assert.ok(!('lat' in entry) && !('lng' in entry) && !('geo' in entry), 'không được lưu tọa độ khách');
    assert.equal((await call('GET', '/location/logs')).status, 401);
    const shown = await call('GET', '/location/logs', { token: staff });
    assert.equal(shown.status, 200);
    assert.equal(shown.json.length, 3);
    assert.deepEqual(shown.json[0].code, 'TABLE_LOCATION_INACCURATE');
    assert.ok(!('lat' in shown.json[0]) && 'distance' in shown.json[0]);
    await call('PUT', '/location', { token: admin, body: { radius: 150 } }); // trả về cấu hình như các ca sau mong đợi
  });

  await t.test('turning off keeps the saved coordinates, and turning on reuses them', async () => {
    const off = await call('PUT', '/location', { token: admin, body: { enabled: false } });
    assert.deepEqual([off.json.enabled, off.json.lat, off.json.lng, off.json.radius], [false, cafe.lat, cafe.lng, 150]);
    assert.equal((await scan()).status, 400); // limit off: no position needed
    const on = await call('PUT', '/location', { token: admin, body: { enabled: true } });
    assert.deepEqual([on.json.enabled, on.json.lat], [true, cafe.lat]);
    assert.equal((await scan()).status, 403);
  });

  await t.test('coordinates can be moved without touching the on/off state', async () => {
    const moved = await call('PUT', '/location', { token: admin, body: { lat: 21.0285, lng: 105.8542 } });
    assert.deepEqual([moved.json.enabled, moved.json.lat, moved.json.lng, moved.json.radius], [true, 21.0285, 105.8542, 150]);
    assert.equal((await scan({ lat: 21.0285, lng: 105.8542, accuracy: 10 })).status, 400);
    assert.equal((await scan(at(0, 10))).status, 403);
  });

  await t.test('cannot turn on before any coordinates are saved', async () => {
    reset();
    assert.equal((await call('PUT', '/location', { token: admin, body: { enabled: true } })).status, 400);
    const prepared = await call('PUT', '/location', { token: admin, body: { ...cafe, enabled: false } });
    assert.deepEqual([prepared.json.enabled, prepared.json.lat], [false, cafe.lat]);
  });
});

test('table orders need a nearby position once the café location is saved', async t => {
  connected(t);
  const Order = require('../src/models/Order');
  t.mock.method(Setting, 'findOne', () => {
    const result = Promise.resolve({ key: 'tableLocation', value: { ...cafe, radius: 100 } });
    result.lean = () => result;
    return result;
  });
  const orderLogs = [];
  t.mock.method(TableLocationLog, 'create', async doc => { orderLogs.push(doc); return doc; });
  geofence.resetCache();
  const token = createTableQrToken(5);
  const call = geo => new Promise(resolve => {
    const req = {
      body: { items: [], totalPrice: 0, tableNumber: 5, tableToken: token, paymentMethod: 'Tiền mặt', location: 'Bàn 5', ...(geo && { geo }) },
      headers: {}, socket: {}, app: { get: () => null }, get: () => 'localhost', protocol: 'http'
    };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { resolve({ status: this.statusCode, data }); }, redirect() {} };
    orderController.createOrder(req, res);
  });
  t.mock.method(Order, 'create', async () => { throw new Error('should not create'); });
  const missing = await call();
  assert.equal(missing.status, 403);
  assert.equal(missing.data.code, 'TABLE_LOCATION_REQUIRED');
  assert.equal((await call(at(5000, 10))).data.code, 'TABLE_LOCATION_DENIED');
  assert.notEqual((await call(at(30, 10))).status, 403);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(orderLogs.map(l => [l.action, l.allowed, l.tableNumber]), [['order', false, 5], ['order', true, 5]]);
});
