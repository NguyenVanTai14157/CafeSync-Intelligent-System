const mongoose = require('mongoose');

// Lịch sử kiểm tra vị trí khi khách quét QR hoặc đặt món tại bàn.
// Chỉ lưu khoảng cách, sai số và kết quả, KHÔNG lưu tọa độ của khách. Tự xóa sau 30 ngày.
const tableLocationLogSchema = new mongoose.Schema({
  tableNumber: { type: Number, default: null },
  action: { type: String, enum: ['scan', 'order'], required: true },
  allowed: { type: Boolean, required: true },
  code: { type: String, default: null },
  distance: { type: Number, default: null },
  accuracy: { type: Number, default: null },
  radius: { type: Number, default: null },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 }
});

module.exports = mongoose.model('TableLocationLog', tableLocationLogSchema);
