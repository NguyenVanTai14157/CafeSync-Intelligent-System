const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const mongoose = require('mongoose');
const { EJSON } = mongoose.mongo.BSON;
const Table = require('../src/models/Table');
const { changeTable, expireTables } = require('../src/services/tableOccupancy');

const originals = { mkdir: fs.mkdir, writeFile: fs.writeFile, readFile: fs.readFile, update: Table.findOneAndUpdate, find: Table.find, findOne: Table.findOne, transaction: Table.db.transaction, name: Table.db.name, host: Table.db.host };
afterEach(() => {
  fs.mkdir = originals.mkdir; fs.writeFile = originals.writeFile; fs.readFile = originals.readFile;
  Table.findOneAndUpdate = originals.update; Table.find = originals.find;
  Table.findOne = originals.findOne;
  Table.db.transaction = originals.transaction;
  Table.db.name = originals.name; Table.db.host = originals.host;
});

function setup() {
  const table = { _id: new mongoose.Types.ObjectId(), tableNumber: 20, status: 'Đang phục vụ', occupiedUntil: new Date(0) };
  Table.db.name = 'CafeSyncDB'; Table.db.host = 'mock-cluster';
  let backup;
  fs.mkdir = async () => {};
  fs.writeFile = async (file, contents) => { backup = contents; };
  fs.readFile = async () => backup;
  return { table, backup: () => EJSON.parse(backup) };
}

test('a verified BSON backup is saved before a conditional table update and realtime event', async () => {
  const { table, backup } = setup();
  const events = [];
  Table.findOneAndUpdate = async (filter, update) => {
    assert.equal(String(backup().document._id), String(table._id));
    assert.equal(filter.occupiedUntil.getTime(), 0);
    assert.equal(update.$set.status, 'Trống');
    return { ...table, ...update.$set };
  };
  await changeTable({ emit: (...args) => events.push(args) }, table, { status: 'Trống', occupiedUntil: null });
  assert.equal(events[0][0], 'table_updated');
});

test('backup failure prevents the database update', async () => {
  const { table } = setup();
  fs.writeFile = async () => { throw new Error('disk full'); };
  Table.findOneAndUpdate = async () => assert.fail('must not write');
  await assert.rejects(changeTable(null, table, { status: 'Trống' }), /disk full/);
});

test('expiry only targets occupied tables with an elapsed deadline', async () => {
  setup();
  Table.find = filter => {
    assert.equal(filter.status, 'Đang phục vụ');
    assert.ok(filter.occupiedUntil.$lte instanceof Date);
    return { lean: async () => [] };
  };
  assert.equal(await expireTables(null), 0);
});

test('scanning a signed QR sets a 24-hour deadline and rejects a mismatched table', async () => {
  const { table } = setup();
  const { createTableQrToken } = require('../src/utils/tableQr');
  const controller = require('../src/controllers/tableController');
  process.env.TABLE_QR_SECRET = 'table-scan-test-secret';
  const token = createTableQrToken(20);
  Table.findOne = () => ({ session() { return this; }, lean: async () => table });
  Table.db.transaction = async callback => callback({});
  let writes = 0;
  Table.findOneAndUpdate = async (filter, update) => {
    writes++;
    assert.ok(Math.abs(update.$set.occupiedUntil.getTime() - Date.now() - 86400000) < 1000);
    return { ...table, ...update.$set };
  };
  const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
  const req = { body: { tableNumber: 20, tableToken: token }, app: { get: () => ({ emit() {} }) } };
  const res = response();
  await controller.scanTable(req, res);
  assert.equal(res.body.tableNumber, 20);
  req.body.tableNumber = 21;
  const rejected = response();
  await controller.scanTable(req, rejected);
  assert.equal(rejected.code, 400);
  assert.equal(writes, 1);
});
