const Table = require('../models/Table');
const backupDocument = require('./backupDocument');

function publicTable(table) {
  const data = table.toObject ? table.toObject() : { ...table };
  delete data.customerSessions;
  delete data.legacyOccupiedUntil;
  return data;
}

async function changeTable(io, table, fields, session) {
  if (!table) return null;
  // A transaction caller backs up all participating tables before its first write.
  if (!session) await backupDocument(Table, table, Object.keys(fields));
  const filter = {
    _id: table._id, status: table.status, occupiedUntil: table.occupiedUntil ?? null,
    __v: table.__v ?? { $exists: false }
  };
  const updated = await Table.findOneAndUpdate(filter, { $set: fields, $inc: { __v: 1 } }, { new: true, session });
  if (!updated) throw new Error('Bàn vừa được cập nhật. Vui lòng thử lại.');
  io?.emit('table_updated', publicTable(updated));
  return updated;
}

async function expireTables(io) {
  const expired = await Table.find({ status: 'Đang phục vụ', occupiedUntil: { $lte: new Date() } }).lean();
  for (const table of expired) {
    await changeTable(io, table, { status: 'Trống', occupiedUntil: null, customerSessions: [], legacyOccupiedUntil: null });
  }
  return expired.length;
}

module.exports = { changeTable, expireTables, publicTable };
