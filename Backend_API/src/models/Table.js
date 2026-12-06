const mongoose = require('mongoose');

const tableSchema = mongoose.Schema({
  tableNumber: { type: Number, required: true, unique: true },
  token: { type: String, unique: true, sparse: true }, 
  status: { type: String, enum: ['Trống', 'Đang phục vụ', 'Đã đặt trước'], default: 'Trống' },
  createdAt: { type: Date, default: Date.now },
  occupiedUntil: { type: Date, default: null },
  customerSessions: { type: [{ _id: false, sessionId: String, expiresAt: Date }], default: undefined },
  legacyOccupiedUntil: { type: Date, default: null }
});

module.exports = mongoose.model('Table', tableSchema);
