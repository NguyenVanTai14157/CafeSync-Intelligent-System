const mongoose = require('mongoose');
const Setting = require('../models/Setting');
const TableLocationLog = require('../models/TableLocationLog');

const SETTING_KEY = 'tableLocation';
const MIN_RADIUS = 20;
const MAX_RADIUS = 2000;
const DEFAULT_RADIUS = 100;
// Sai số GPS tối đa còn tin được, và phần sai số được cộng thêm cho khách (GPS trong nhà hay lệch).
const MAX_ACCURACY = 300;
const ACCURACY_ALLOWANCE = 100;

const MESSAGES = {
  TABLE_LOCATION_REQUIRED: 'Vui lòng cho phép truy cập vị trí để đặt món tại bàn.',
  TABLE_LOCATION_INACCURATE: 'Chưa xác định được vị trí chính xác. Hãy bật định vị (GPS) rồi thử lại.',
  TABLE_LOCATION_DENIED: 'Bạn đang ở xa quán. Vui lòng đến quán và quét mã QR tại bàn để đặt món.'
};

const finite = value => typeof value === 'number' && Number.isFinite(value);
const validPoint = point => point && finite(point.lat) && finite(point.lng)
  && point.lat >= -90 && point.lat <= 90 && point.lng >= -180 && point.lng <= 180;

function distanceMeters(a, b) {
  const rad = degrees => degrees * Math.PI / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Trả về cấu hình hợp lệ hoặc null nếu dữ liệu sai.
function cleanConfig(value) {
  if (!value || !validPoint(value)) return null;
  const radius = value.radius === undefined ? DEFAULT_RADIUS : value.radius;
  if (!finite(radius) || radius < MIN_RADIUS || radius > MAX_RADIUS) return null;
  return { lat: value.lat, lng: value.lng, radius, enabled: value.enabled !== false };
}

// Cấu hình đã lưu (kể cả khi đang tắt) hoặc null nếu chưa có tọa độ.
async function getStored() {
  // Chưa kết nối database thì không đọc được cấu hình: coi như chưa bật giới hạn.
  if (mongoose.connection.readyState !== 1) return null;
  // Đọc trực tiếp từ database mỗi lần để đổi cấu hình là áp dụng ngay.
  const stored = await Setting.findOne({ key: SETTING_KEY }).lean();
  return cleanConfig(stored?.value);
}

// Cấu hình đang áp dụng: có tọa độ và đã bật.
async function getConfig() {
  const stored = await getStored();
  return stored?.enabled ? stored : null;
}

function resetCache() {}

// Ghi lịch sử không làm chậm hay làm hỏng việc quét: lỗi ghi bị bỏ qua.
function recordAttempt(req, action, config, result) {
  if (mongoose.connection.readyState !== 1) return;
  const table = Number(req.body?.tableNumber);
  TableLocationLog.create({
    tableNumber: Number.isFinite(table) ? table : null,
    action, allowed: result.ok, code: result.ok ? null : result.code,
    distance: result.distance ?? null, accuracy: result.accuracy ?? null, radius: config.radius
  }).catch(() => {});
}

// Chưa lưu vị trí quán nghĩa là chưa bật giới hạn: khách ở đâu cũng quét được như trước.
// action: 'scan' (quét QR) hoặc 'order' (đặt món) để phân biệt trong lịch sử.
async function checkTableLocation(req, action = 'scan') {
  const config = await getConfig();
  if (!config) return { ok: true, enabled: false };
  const geo = req.body?.geo;
  // Lần gửi đầu chưa kèm vị trí chỉ để báo cho khách biết cần cho phép vị trí, không ghi vào lịch sử.
  if (!validPoint(geo)) return { ok: false, code: 'TABLE_LOCATION_REQUIRED', message: MESSAGES.TABLE_LOCATION_REQUIRED };
  const accuracy = finite(geo.accuracy) && geo.accuracy >= 0 ? Math.round(geo.accuracy) : 0;
  const distance = Math.round(distanceMeters(config, geo));
  let result;
  if (accuracy > MAX_ACCURACY) {
    result = { ok: false, code: 'TABLE_LOCATION_INACCURATE', message: MESSAGES.TABLE_LOCATION_INACCURATE };
  } else if (distance - Math.min(accuracy, ACCURACY_ALLOWANCE) > config.radius) {
    result = { ok: false, code: 'TABLE_LOCATION_DENIED', message: MESSAGES.TABLE_LOCATION_DENIED };
  } else {
    result = { ok: true, enabled: true };
  }
  result = { ...result, distance, accuracy };
  recordAttempt(req, action, config, result);
  return result;
}

module.exports = {
  SETTING_KEY, DEFAULT_RADIUS, MIN_RADIUS, MAX_RADIUS, MAX_ACCURACY, validPoint, distanceMeters, cleanConfig,
  getStored, getConfig, resetCache, checkTableLocation
};
