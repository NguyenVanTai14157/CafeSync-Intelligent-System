const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Order = require('../src/models/Order');
const PayOS = require('@payos/node');
const controller = require('../src/controllers/orderController');

process.env.JWT_SECRET = 'pos-cancel-test-secret';
process.env.PAYOS_CLIENT_ID = 'test';
process.env.PAYOS_API_KEY = 'test';
process.env.PAYOS_CHECKSUM_KEY = 'test';
const originals = {
  id: Order.findById, find: Order.findOne, update: Order.findOneAndUpdate,
  info: PayOS.prototype.getPaymentLinkInformation, cancel: PayOS.prototype.cancelPaymentLink,
  mkdir: fs.mkdir, write: fs.writeFile, read: fs.readFile, name: Order.db.name, host: Order.db.host
};
afterEach(() => {
  Order.findById = originals.id; Order.findOne = originals.find; Order.findOneAndUpdate = originals.update;
  PayOS.prototype.getPaymentLinkInformation = originals.info; PayOS.prototype.cancelPaymentLink = originals.cancel;
  fs.mkdir = originals.mkdir; fs.writeFile = originals.write; fs.readFile = originals.read;
  Order.db.name = originals.name; Order.db.host = originals.host;
});

function setup() {
  const order = { _id: new mongoose.Types.ObjectId(), source: 'pos', payosOrderCode: 12345, status: 'Chờ thanh toán', paymentStatus: 'pending', totalPrice: 50000 };
  const events = [];
  let snapshot;
  Order.db.name = 'CafeSyncDB'; Order.db.host = 'mock-cluster';
  Order.findById = async () => order;
  Order.findOne = async () => order;
  fs.mkdir = async () => {};
  fs.writeFile = async (file, contents) => { snapshot = contents; };
  fs.readFile = async () => snapshot;
  const req = {
    params: { id: String(order._id) },
    headers: { authorization: 'Bearer ' + jwt.sign({ role: 'nhanvien' }, process.env.JWT_SECRET) },
    app: { get: () => ({ emit: (...args) => events.push(args) }) }
  };
  const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  return { req, res, order, events, backedUp: () => Boolean(snapshot) };
}

test('staff can cancel a POS link directly after a readable backup', async () => {
  const { req, res, backedUp, events } = setup();
  PayOS.prototype.getPaymentLinkInformation = async () => ({ status: 'PENDING' });
  PayOS.prototype.cancelPaymentLink = async code => {
    assert.equal(code, 12345);
    assert.ok(backedUp());
    return { status: 'CANCELLED' };
  };
  Order.findOneAndUpdate = async (filter, update) => {
    assert.equal(filter.paymentStatus.$ne, 'paid');
    assert.equal(filter.status, 'Chờ thanh toán');
    assert.deepEqual(update, { $set: { status: 'Đã hủy' } });
    return update.$set;
  };
  await controller.cancelPosPayment(req, res);
  assert.equal(res.body.status, 'CANCELLED');
  assert.equal(events.length, 0);
});

test('anonymous callers and non-POS orders cannot cancel a link', async () => {
  const { req, res, order } = setup();
  PayOS.prototype.getPaymentLinkInformation = async () => assert.fail('must not call PayOS');
  const headers = req.headers;
  req.headers = {};
  await controller.cancelPosPayment(req, res);
  assert.equal(res.code, 401);
  req.headers = headers;
  order.source = 'customer';
  await controller.cancelPosPayment(req, res);
  assert.equal(res.code, 404);
});

test('already paid orders are preserved without contacting the cancellation API', async () => {
  const { req, res, order } = setup();
  order.paymentStatus = 'paid';
  PayOS.prototype.cancelPaymentLink = async () => assert.fail('must not cancel');
  await controller.cancelPosPayment(req, res);
  assert.equal(res.body.status, 'PAID');
});

test('if payment wins the cancellation race, release the paid order once', async () => {
  const { req, res, order, events } = setup();
  let reads = 0;
  PayOS.prototype.getPaymentLinkInformation = async () => ++reads === 1
    ? { status: 'PENDING' } : { status: 'PAID', amountPaid: 50000 };
  PayOS.prototype.cancelPaymentLink = async () => { throw new Error('Already paid'); };
  Order.findOneAndUpdate = async (filter, update) => {
    assert.equal(update.$set.paymentStatus, 'paid');
    return { ...order, ...update.$set };
  };
  await controller.cancelPosPayment(req, res);
  assert.equal(res.body.status, 'PAID');
  assert.equal(events.filter(([name]) => name === 'new_order').length, 1);
});

test('unconfirmed provider cancellation keeps the order pending', async () => {
  const { req, res } = setup();
  PayOS.prototype.getPaymentLinkInformation = async () => ({ status: 'PENDING' });
  PayOS.prototype.cancelPaymentLink = async () => { throw new Error('Timeout'); };
  Order.findOneAndUpdate = async () => assert.fail('must not write');
  await controller.cancelPosPayment(req, res);
  assert.equal(res.code, 409);
});

test('backup failure prevents calling the cancellation API and changing the order', async () => {
  const { req, res } = setup();
  fs.writeFile = async () => { throw new Error('disk full'); };
  PayOS.prototype.cancelPaymentLink = async () => assert.fail('must not cancel');
  Order.findOneAndUpdate = async () => assert.fail('must not write');
  await controller.cancelPosPayment(req, res);
  assert.equal(res.code, 502);
});
