const Table = require('../models/Table');
const { createTableQrToken, isValidTableNumber } = require('../utils/tableQr');
const { verifyTableQrToken } = require('../utils/tableQr');
const { changeTable, publicTable } = require('../services/tableOccupancy');
const { scanWithSession, createSessionToken } = require('../services/tableSession');
const Setting = require('../models/Setting');
const backupDocument = require('../services/backupDocument');
const tableGeofence = require('../services/tableGeofence');
const TableLocationLog = require('../models/TableLocationLog');

exports.createCustomerSession = (req, res) => {
  try { res.json({ sessionToken: createSessionToken() }); }
  catch { res.status(500).json({ message: 'Chưa tạo được phiên bàn. Vui lòng thử lại.' }); }
};

exports.scanTable = async (req, res) => {
  try {
    const location = await tableGeofence.checkTableLocation(req);
    if (!location.ok) return res.status(403).json({ message: location.message, code: location.code });
    const verified = verifyTableQrToken(req.body.tableToken);
    if (!verified.valid || verified.tableNumber !== Number(req.body.tableNumber)) {
      return res.status(400).json({ message: 'Mã QR bàn không hợp lệ.' });
    }
    res.json(await scanWithSession(req.app.get('io'), verified.tableNumber, req.body.sessionToken));
  } catch (error) {
    res.status(error.code === 'TABLE_SESSION_EXPIRED' ? 410 : 409).json({ message: error.message, code: error.code });
  }
};

// Lấy danh sách tất cả các bàn
exports.getAllTables = async (req, res) => {
  try {
    const tables = await Table.find().sort({ tableNumber: 1 }).lean();
    const tablesWithToken = tables.map(t => {
      let tableToken = null;
      try {
        if (isValidTableNumber(t.tableNumber)) {
          tableToken = createTableQrToken(t.tableNumber);
        }
      } catch (tokenErr) {
        // Không ngắt getAllTables nếu cấu hình token thiếu
      }
      return {
        ...publicTable(t),
        tableToken
      };
    });
    res.status(200).json(tablesWithToken);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Tạo bàn mới
exports.createTable = async (req, res) => {
  try {
    const { tableNumber } = req.body;
    
    // Kiểm tra xem số bàn đã tồn tại chưa
    const exists = await Table.findOne({ tableNumber });
    if (exists) {
      return res.status(400).json({ message: 'Số bàn này đã tồn tại.' });
    }
    
    const newTable = new Table({ tableNumber, status: 'Trống' });
    await newTable.save();
    const result = newTable.toObject();
    try {
      if (isValidTableNumber(result.tableNumber)) {
        result.tableToken = createTableQrToken(result.tableNumber);
      }
    } catch (e) {}
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// Khởi tạo 50 bàn nếu chưa có
exports.initializeTables = async (req, res) => {
  try {
    const count = await Table.countDocuments();
    if (count < 50) {
      const tablesToCreate = [];
      for (let i = 1; i <= 50; i++) {
        // Only created if not exists
        const exists = await Table.findOne({ tableNumber: i });
        if (!exists) {
          tablesToCreate.push({ tableNumber: i, status: 'Trống' });
        }
      }
      if (tablesToCreate.length > 0) {
        await Table.insertMany(tablesToCreate);
      }
      return res.status(201).json({ message: 'Khởi tạo 50 bàn thành công.' });
    }
    res.status(200).json({ message: 'Danh sách bàn đã được khởi tạo trước đó.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Cập nhật trạng thái bàn
exports.updateTableStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    
    // Check if id is a valid ObjectId, otherwise treat it as tableNumber
    let query = {};
    if (id.match(/^[0-9a-fA-F]{24}$/)) {
      query._id = id;
    } else {
      query.tableNumber = parseInt(id, 10);
    }
    
    if (!['Trống', 'Đang phục vụ', 'Đã đặt trước'].includes(status)) {
      return res.status(400).json({ message: 'Trạng thái bàn không hợp lệ.' });
    }
    const table = await Table.findOne(query).lean();
    if (!table) {
      return res.status(404).json({ message: 'Không tìm thấy bàn' });
    }
    const updatedTable = await changeTable(req.app.get('io'), table, {
      status, occupiedUntil: null, customerSessions: [], legacyOccupiedUntil: null
    });
    res.status(200).json(updatedTable);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// Xoá tất cả bàn (Dùng cho Admin nếu cần reset)
exports.deleteAllTables = async (req, res) => {
    try {
        await Table.deleteMany({});
        res.status(200).json({ message: 'Đã xóa tất cả bàn.' });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
}

// Vị trí quán: quản trị viên nhập sẵn kinh độ, vĩ độ và bán kính; khi bật, chỉ khách đang ở trong bán kính mới quét và đặt món tại bàn được.
async function locationState() {
  const stored = await tableGeofence.getStored();
  return {
    enabled: Boolean(stored?.enabled), lat: stored?.lat ?? null, lng: stored?.lng ?? null,
    radius: stored?.radius ?? tableGeofence.DEFAULT_RADIUS,
    minRadius: tableGeofence.MIN_RADIUS, maxRadius: tableGeofence.MAX_RADIUS
  };
}

exports.getTableLocation = async (_req, res) => {
  try { res.json(await locationState()); }
  catch { res.status(500).json({ message: 'Không tải được vị trí của quán.' }); }
};

exports.getTableLocationLogs = async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  try {
    const logs = await TableLocationLog.find({}).sort({ createdAt: -1 }).limit(limit).lean();
    res.json(logs.map(({ _id, tableNumber, action, allowed, code, distance, accuracy, radius, createdAt }) => (
      { id: String(_id), tableNumber, action, allowed, code, distance, accuracy, radius, createdAt }
    )));
  } catch { res.status(500).json({ message: 'Không tải được lịch sử quét.' }); }
};

// Trường nào không gửi lên thì giữ giá trị đã lưu, nên có thể chỉ bật/tắt hoặc chỉ đổi tọa độ.
exports.updateTableLocation = async (req, res) => {
  try {
    const stored = await tableGeofence.getStored();
    const body = req.body || {};
    const config = tableGeofence.cleanConfig({
      lat: body.lat ?? stored?.lat,
      lng: body.lng ?? stored?.lng,
      radius: body.radius ?? stored?.radius,
      enabled: body.enabled ?? stored?.enabled ?? true
    });
    if (!config) {
      return res.status(400).json({ message: `Vĩ độ (-90 đến 90), kinh độ (-180 đến 180) hoặc bán kính (${tableGeofence.MIN_RADIUS} đến ${tableGeofence.MAX_RADIUS} m) không hợp lệ.` });
    }
    const existing = await Setting.findOne({ key: tableGeofence.SETTING_KEY });
    if (existing) await backupDocument(Setting, existing, ['value']);
    await Setting.updateOne({ key: tableGeofence.SETTING_KEY }, { $set: { value: config } }, { upsert: true });
    tableGeofence.resetCache();
    res.json(await locationState());
  } catch { res.status(500).json({ message: 'Không lưu được vị trí của quán.' }); }
};
