const jwt = require('jsonwebtoken');
const { randomUUID, createHmac } = require('node:crypto');
const Table = require('../models/Table');
const { getTableQrSecret } = require('../utils/tableQr');
const { changeTable, publicTable } = require('./tableOccupancy');
const backup = require('./backupDocument');

const sessionSecret = () => createHmac('sha256', getTableQrSecret()).update('cafesync-table-session').digest('hex');

function createSessionToken(sessionId = randomUUID(), tableNumber = null) {
  return jwt.sign({ purpose: 'table-session', sessionId, tableNumber }, sessionSecret(),
    { algorithm: 'HS256', expiresIn: '24h' });
}

function readSession(token) {
  if (!token) return null;
  try {
    const data = jwt.verify(token, sessionSecret(), { algorithms: ['HS256'] });
    if (data.purpose !== 'table-session' || typeof data.sessionId !== 'string') {
      throw new Error('Phiên sử dụng bàn không hợp lệ.');
    }
    return data;
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      const expired = new Error('Phiên bàn đã hết hạn.');
      expired.code = 'TABLE_SESSION_EXPIRED';
      throw expired;
    }
    throw new Error('Phiên sử dụng bàn không hợp lệ. Vui lòng tải lại trang.');
  }
}

function occupancy(table, sessions, now) {
  // Preserve occupancy created before per-customer sessions were introduced.
  let legacy = table.legacyOccupiedUntil ? new Date(table.legacyOccupiedUntil) : null;
  if (!Array.isArray(table.customerSessions) && table.status === 'Đang phục vụ') {
    legacy = table.occupiedUntil ? new Date(table.occupiedUntil) : new Date(now + 86400000);
  }
  const deadlines = sessions.map(item => new Date(item.expiresAt).getTime());
  if (legacy && legacy.getTime() > now) deadlines.push(legacy.getTime());
  const occupiedUntil = deadlines.length ? new Date(Math.max(...deadlines)) : null;
  return {
    customerSessions: sessions,
    legacyOccupiedUntil: legacy && legacy.getTime() > now ? legacy : null,
    occupiedUntil, status: occupiedUntil ? 'Đang phục vụ' : 'Trống'
  };
}

async function scanWithSession(io, tableNumber, token) {
  const previous = readSession(token);
  const sessionId = previous?.sessionId || randomUUID();
  let result;
  let changed;
  await Table.db.transaction(async transaction => {
    changed = [];
    const now = Date.now();
    const target = await Table.findOne({ tableNumber }).session(transaction).lean();
    if (!target) throw new Error('Không tìm thấy bàn.');
    const source = previous
      ? await Table.findOne({ 'customerSessions.sessionId': sessionId }).session(transaction).lean()
      : null;
    if (source && source.tableNumber !== previous.tableNumber && source.tableNumber !== tableNumber) {
      throw new Error('Phiên đã chuyển sang bàn khác. Vui lòng quét lại mã QR.');
    }
    const expiresAt = new Date(now + 86400000);
    const active = table => (table.customerSessions || []).filter(item =>
      item.sessionId !== sessionId && new Date(item.expiresAt).getTime() > now);
    // Back up every affected document before either table is changed.
    const fields = ['status', 'occupiedUntil', 'customerSessions', 'legacyOccupiedUntil'];
    await backup(Table, target, fields);
    if (source && source.tableNumber !== tableNumber) await backup(Table, source, fields);
    const updatedTarget = await changeTable(null, target,
      occupancy(target, [...active(target), { sessionId, expiresAt }], now), transaction);
    changed.push(publicTable(updatedTarget));
    if (source && source.tableNumber !== tableNumber) {
      const updatedSource = await changeTable(null, source, occupancy(source, active(source), now), transaction);
      changed.push(publicTable(updatedSource));
    }
    const sessionToken = createSessionToken(sessionId, tableNumber);
    result = { tableNumber, occupiedUntil: expiresAt, sessionToken };
  });
  for (const table of changed) io?.emit('table_updated', table);
  return result;
}

module.exports = { scanWithSession, createSessionToken };
