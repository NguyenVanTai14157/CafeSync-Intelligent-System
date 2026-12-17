const mongoose = require('mongoose');

// Cấu hình hệ thống dạng khóa - giá trị (ví dụ: vị trí và bán kính của quán).
const settingSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, trim: true },
  value: { type: mongoose.Schema.Types.Mixed, default: null }
}, { timestamps: true });

module.exports = mongoose.model('Setting', settingSchema);
