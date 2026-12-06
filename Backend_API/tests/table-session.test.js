const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const mongoose = require('mongoose');
const Table = require('../src/models/Table');
const { scanWithSession, createSessionToken } = require('../src/services/tableSession');
const { EJSON } = mongoose.mongo.BSON;
process.env.TABLE_QR_SECRET = 'table-session-test-only';

const original = {
  find: Table.findOne, update: Table.findOneAndUpdate, transaction: Table.db.transaction,
  name: Table.db.name, host: Table.db.host, mkdir: fs.mkdir, read: fs.readFile, write: fs.writeFile
};
afterEach(() => {
  Table.findOne = original.find; Table.findOneAndUpdate = original.update;
  Table.db.transaction = original.transaction; Table.db.name = original.name; Table.db.host = original.host;
  fs.mkdir = original.mkdir; fs.readFile = original.read; fs.writeFile = original.write;
});

function setup() {
  const clone = data => EJSON.parse(EJSON.stringify(data));
  const tables = new Map([20, 21, 22].map(tableNumber => [tableNumber, {
    _id: new mongoose.Types.ObjectId(), tableNumber, status: 'Trống', occupiedUntil: null, __v: 0
  }]));
  const files = new Map();
  const events = [];
  Table.db.name = 'CafeSyncDB'; Table.db.host = 'mock-cluster';
  fs.mkdir = async () => {};
  fs.writeFile = async (file, text) => files.set(file, text);
  fs.readFile = async file => files.get(file);
  Table.findOne = query => ({
    session() { return this; },
    lean: async () => clone([...tables.values()].find(table =>
      query.tableNumber !== undefined ? table.tableNumber === query.tableNumber
        : table.customerSessions?.some(item => item.sessionId === query['customerSessions.sessionId'])) || null)
  });
  Table.findOneAndUpdate = async (filter, update, options) => {
    assert.ok(options.session);
    const table = [...tables.values()].find(item => String(item._id) === String(filter._id));
    if (!table || table.__v !== filter.__v) return null;
    Object.assign(table, clone(update.$set));
    table.__v++;
    return clone(table);
  };
  Table.db.transaction = async callback => {
    const snapshot = clone([...tables]);
    try { return await callback({ mockTransaction: true }); }
    catch (error) {
      tables.clear();
      for (const [key, table] of snapshot) tables.set(key, table);
      throw error;
    }
  };
  return { tables, files, events, io: { emit: (...args) => events.push(args) } };
}

test('moving the last customer from table 21 to 20 releases table 21 atomically', async () => {
  const { tables, files, events, io } = setup();
  const first = await scanWithSession(io, 21, createSessionToken());
  await scanWithSession(io, 20, first.sessionToken);
  assert.equal(tables.get(21).status, 'Trống');
  assert.equal(tables.get(21).customerSessions.length, 0);
  assert.equal(tables.get(20).status, 'Đang phục vụ');
  assert.equal(tables.get(20).customerSessions.length, 1);
  assert.equal(files.size, 3);
  assert.equal(events.at(-1)[1].customerSessions, undefined);
});

test('a second customer keeps the old table occupied until their own move', async () => {
  const { tables, io } = setup();
  const first = await scanWithSession(io, 21, createSessionToken());
  const second = await scanWithSession(io, 21, createSessionToken());
  await scanWithSession(io, 20, first.sessionToken);
  assert.equal(tables.get(21).status, 'Đang phục vụ');
  assert.equal(tables.get(21).customerSessions.length, 1);
  await scanWithSession(io, 20, second.sessionToken);
  assert.equal(tables.get(21).status, 'Trống');
  assert.equal(tables.get(20).customerSessions.length, 2);
});

test('re-scanning and retrying with the prior proof do not duplicate a session', async () => {
  const { tables, io } = setup();
  const initialProof = createSessionToken();
  const first = await scanWithSession(io, 21, initialProof);
  await scanWithSession(io, 21, initialProof);
  await scanWithSession(io, 20, first.sessionToken);
  await scanWithSession(io, 20, first.sessionToken);
  assert.equal(tables.get(20).customerSessions.length, 1);
  assert.equal(tables.get(21).customerSessions.length, 0);
});

test('a concurrent change rolls back both tables and publishes no partial events', async () => {
  const { tables, io, events } = setup();
  const first = await scanWithSession(io, 21, createSessionToken());
  const update = Table.findOneAndUpdate;
  Table.findOneAndUpdate = async (filter, ...rest) =>
    String(filter._id) === String(tables.get(21)._id) ? null : update(filter, ...rest);
  const previousEvents = events.length;
  await assert.rejects(scanWithSession(io, 20, first.sessionToken), /vừa được cập nhật/);
  assert.equal(tables.get(21).status, 'Đang phục vụ');
  assert.equal(tables.get(20).status, 'Trống');
  assert.equal(events.length, previousEvents);
});

test('backup failure or forged session proof cannot modify either table', async () => {
  const { tables, io } = setup();
  const first = await scanWithSession(io, 21, createSessionToken());
  fs.writeFile = async () => { throw new Error('disk full'); };
  await assert.rejects(scanWithSession(io, 20, first.sessionToken), /disk full/);
  await assert.rejects(scanWithSession(io, 20, 'forged'), /không hợp lệ/);
  assert.equal(tables.get(21).status, 'Đang phục vụ');
  assert.equal(tables.get(20).status, 'Trống');
});

test('legacy occupancy is preserved until its recorded deadline', async () => {
  const { tables, io } = setup();
  tables.get(21).status = 'Đang phục vụ';
  tables.get(21).occupiedUntil = new Date(Date.now() + 60000);
  const first = await scanWithSession(io, 21, createSessionToken());
  await scanWithSession(io, 20, first.sessionToken);
  assert.equal(tables.get(21).status, 'Đang phục vụ');
  assert.equal(tables.get(21).customerSessions.length, 0);
});

test('a session proof cannot be used as a table QR token', () => {
  const { verifyTableQrToken } = require('../src/utils/tableQr');
  assert.equal(verifyTableQrToken(createSessionToken(undefined, 20)).valid, false);
});
