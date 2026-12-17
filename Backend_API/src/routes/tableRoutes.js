const express = require('express');
const router = express.Router();
const tableController = require('../controllers/tableController');
const { requireStaff } = require('../middleware/auth.middleware');

// Quản trị viên và quản lý được đổi cấu hình; nhân viên chỉ xem.
const canConfigure = (req, res, next) => (
  ['admin', 'manager', 'quanly'].includes(req.user?.role)
    ? next()
    : res.status(403).json({ message: 'Chỉ quản trị viên hoặc quản lý được thay đổi cấu hình này.' })
);
router.post('/scan', tableController.scanTable);
router.post('/session', tableController.createCustomerSession);

// Toàn bộ API quản lý bàn chỉ dành cho tài khoản nhân viên / quản trị (Staff / Admin)
router.use(requireStaff);

// Vị trí quán (xem: nhân viên; thay đổi: quản trị viên và quản lý)
router.get('/location', tableController.getTableLocation);
router.get('/location/logs', tableController.getTableLocationLogs);
router.put('/location', canConfigure, tableController.updateTableLocation);

// Lấy danh sách tất cả bàn
router.get('/', tableController.getAllTables);

// Tạo bàn mới
router.post('/', tableController.createTable);

// Cập nhật trạng thái bàn (có thể bằng ObjectId hoặc tableNumber)
router.put('/:id/status', tableController.updateTableStatus);

// Khởi tạo 50 bàn (chỉ tạo nếu thiếu)
router.post('/initialize', tableController.initializeTables);

// (Dành cho Admin) Xoá tất cả bàn 
router.delete('/delete-all', tableController.deleteAllTables);

module.exports = router;
