const Order = require("../models/Order");
const { isStaff, staffAuthError, nextStatus } = require('../utils/orderWorkflow');
const { isValidTableNumber, verifyTableQrToken } = require('../utils/tableQr');
const backupDocument = require('../services/backupDocument');
const { performance } = require('node:perf_hooks');
const { randomInt } = require('node:crypto');
const { calculateRequirements, createOrderWithInventory, settleReservation } = require('../services/inventory');
const tableGeofence = require('../services/tableGeofence');
const closedPaymentStatuses = ['CANCELLED', 'EXPIRED'];
const getPayOS = () => {
  const PayOS = require('@payos/node');
  return new PayOS(process.env.PAYOS_CLIENT_ID, process.env.PAYOS_API_KEY, process.env.PAYOS_CHECKSUM_KEY);
};

async function measurePaymentStep(step, source, operation) {
  const start = performance.now();
  let ok = false;
  try {
    const result = await operation();
    ok = true;
    return result;
  } finally {
    console.info('[PayOS timing]', { step, source, ok, durationMs: Math.round(performance.now() - start) });
  }
}

// 📌 1. Xử lý đặt hàng
const createOrder = async (req, res) => {
  try {
    const { items, totalPrice, location, tableNumber, paymentMethod, orderID, customerEmail } = req.body;

    const finalOrderID = orderID || `CFS${Math.floor(Math.random() * 900000 + 100000)}`;
    const Table = require('../models/Table');

    const isPOSOrder = req.body.source === 'pos' && isStaff(req);
    if (req.body.source === 'pos' && !isStaff(req)) {
      return res.status(403).json({ message: 'Chỉ nhân viên mới được tạo đơn từ hệ thống POS.' });
    }

    let validatedTableNumber = null;
    let finalLocation = "Mang đi";

    if (isPOSOrder) {
      if (tableNumber !== null && tableNumber !== undefined && tableNumber !== '') {
        if (isValidTableNumber(tableNumber)) {
          validatedTableNumber = Number(tableNumber);
          finalLocation = `Bàn ${validatedTableNumber}`;
        } else {
          validatedTableNumber = null;
          finalLocation = location || "Tại quầy";
        }
      } else {
        validatedTableNumber = null;
        finalLocation = location || "Tại quầy";
      }
    } else {
      const rawTable = tableNumber;
      if (rawTable !== null && rawTable !== undefined && rawTable !== '') {
        if (!isValidTableNumber(rawTable)) {
          return res.status(400).json({
            message: `Số bàn không hợp lệ (${rawTable}). Bàn hợp lệ phải từ 1 đến 51.`
          });
        }

        const normalizedTable = Number(rawTable);
        const token = req.body.tableToken || req.headers['x-table-token'];

        if (!token) {
          return res.status(400).json({
            message: 'Mã QR bàn bị thiếu hoặc không hợp lệ. Vui lòng quét lại mã QR tại bàn.'
          });
        }

        const qrResult = verifyTableQrToken(token);
        if (!qrResult.valid) {
          const statusCode = qrResult.reason === 'CONFIG_ERROR' ? 500 : 400;
          return res.status(statusCode).json({ message: qrResult.message });
        }

        if (qrResult.tableNumber !== normalizedTable) {
          return res.status(400).json({
            message: `Số bàn trong yêu cầu (${normalizedTable}) không khớp với mã QR bàn (${qrResult.tableNumber}). Vui lòng quét lại mã QR tại bàn.`
          });
        }

        // Đơn tại bàn chỉ nhận khi khách đang ở gần quán (khi quản trị viên đã lưu vị trí quán).
        const location = await tableGeofence.checkTableLocation(req, 'order');
        if (!location.ok) return res.status(403).json({ message: location.message, code: location.code });

        validatedTableNumber = normalizedTable;
        finalLocation = `Bàn ${validatedTableNumber}`;
      } else {
        validatedTableNumber = null;
        finalLocation = (location && !/bàn\s*\d+/i.test(location)) ? location : "Mang đi";
      }
    }

    const paidPOS = paymentMethod === 'Tiền mặt' && isPOSOrder && req.body.paymentConfirmed === true;
    if (paidPOS && !isStaff(req)) return res.status(403).json({ message: 'Chỉ nhân viên được xác nhận thu tiền tại quầy' });

    const mongoose = require('mongoose');
    const sanitizedItems = Array.isArray(items) ? items.map(item => {
      const itemObj = { ...item };
      if (itemObj.id_product !== undefined && itemObj.id_product !== null) {
        if (typeof itemObj.id_product === 'string') {
          const trimmed = itemObj.id_product.trim();
          if (trimmed && mongoose.Types.ObjectId.isValid(trimmed)) {
            itemObj.id_product = trimmed;
          } else {
            delete itemObj.id_product;
          }
        } else if (!mongoose.Types.ObjectId.isValid(itemObj.id_product)) {
          delete itemObj.id_product;
        }
      }
      return itemObj;
    }) : items;
    const ingredients = await calculateRequirements(sanitizedItems);

    // --- TRƯỜNG HỢP 1: THANH TOÁN TIỀN MẶT ---
    if (paymentMethod === "Tiền mặt") {
      const expiresAt = !paidPOS && ingredients.length ? new Date(Date.now() + 15 * 60 * 1000) : undefined;
      const newOrder = await createOrderWithInventory({
        orderID: finalOrderID,
        items: sanitizedItems,
        totalPrice,
        location: finalLocation,
        tableNumber: validatedTableNumber,
        paymentMethod: "Tiền mặt",
        customerEmail: customerEmail || "Guest",
        source: isPOSOrder ? 'pos' : 'customer',
        status: paidPOS ? 'Chờ pha chế' : 'Chờ thanh toán',
        paymentStatus: paidPOS ? 'paid' : 'pending',
        paidAt: paidPOS ? new Date() : undefined,
        createdAt: Date.now(),
      }, ingredients, expiresAt);

      // Bắn tín hiệu socket.io cho Admin
      const io = req.app.get('io');
      if (validatedTableNumber && paidPOS) {
        const updatedTable = await Table.findOneAndUpdate({ tableNumber: validatedTableNumber }, { status: 'Đang phục vụ' }, { new: true });
        if (io && updatedTable) io.emit('table_updated', updatedTable.toObject());
      }
      if (io && paidPOS) io.emit('new_order', newOrder);

      return res.status(201).json(newOrder);
    }

    // --- TRƯỜNG HỢP 2: THANH TOÁN ONLINE (PAYOS) ---
    let pendingOrder;
    try {
      const PayOS = require("@payos/node");

      const payosInstance = new PayOS(
        process.env.PAYOS_CLIENT_ID,
        process.env.PAYOS_API_KEY,
        process.env.PAYOS_CHECKSUM_KEY
      );

      const orderCode = ingredients.length
        ? 100_000_000_000_000 + randomInt(250_000_000_000_000)
        : Number(finalOrderID.replace(/[^0-9]/g, ""));

      const requestHost = req.get('host') || '';
      const isLocalhost = requestHost.includes('localhost') || requestHost.includes('127.0.0.1');

      const FRONTEND_URL = isLocalhost 
        ? (req.get('origin') || "http://localhost:4001")
        : (process.env.FRONTEND_URL || "https://cafe-sync-intelligent-system.vercel.app");

      const BACKEND_URL = isLocalhost
        ? `${req.protocol}://${requestHost}`
        : (process.env.BACKEND_URL || "https://cafesync-intelligent-system-sntf.onrender.com");

      const paymentData = {
        orderCode: orderCode,
        amount: totalPrice,
        description: `TT don ${finalOrderID.slice(-8)}`, // Viết tắt và chỉ lấy 8 số cuối của ID cho ngắn
        returnUrl: isPOSOrder
          ? `${isLocalhost ? 'http://localhost:4100' : (process.env.ADMIN_FRONTEND_URL || 'https://cafe-sync-admin.vercel.app')}/pos`
          : `${FRONTEND_URL}/track-order`,
        cancelUrl: `${BACKEND_URL}/api/orders/cancel/${finalOrderID}`,
      };

      const source = isPOSOrder ? 'pos' : 'customer';
      const orderData = {
        orderID: finalOrderID,
        items: sanitizedItems,
        totalPrice,
        location: finalLocation,
        tableNumber: validatedTableNumber,
        paymentMethod: "Chuyển khoản/Ví điện tử",
        customerEmail: customerEmail || "Guest",
        status: "Chờ thanh toán",
        paymentStatus: 'pending',
        payosOrderCode: orderCode,
        source,
        createdAt: Date.now(),
      };
      const savePendingOrder = () => measurePaymentStep('save_pending_order', source,
        () => createOrderWithInventory(orderData, ingredients, expiresAt));
      const expiresAt = ingredients.length ? new Date(Date.now() + 15 * 60 * 1000) : undefined;
      if (expiresAt) {
        paymentData.expiredAt = Math.floor(expiresAt.getTime() / 1000);
        pendingOrder = await savePendingOrder();
      }
      if (pendingOrder) paymentData.cancelUrl = `${BACKEND_URL}/api/orders/cancel/${pendingOrder._id}`;
      let paymentLinkRes;
      try {
        paymentLinkRes = await measurePaymentStep('create_payment_link', source,
          () => payosInstance.createPaymentLink(paymentData));
      } catch (error) {
        // The link has not been delivered to a buyer. Preserve any payment already recorded.
        if (pendingOrder) await cancelPendingPayment(pendingOrder);
        throw error;
      }
      if (!pendingOrder) pendingOrder = await savePendingOrder();

      // Pending payments do not enter the preparation queue.

      return res.status(200).json({
        _id: pendingOrder._id,
        checkoutUrl: paymentLinkRes.checkoutUrl,
        qrCode: paymentLinkRes.qrCode,
        orderCode,
        message: "Vui lòng quét mã QR để hoàn tất."
      });

    } catch (payError) {
      if (payError.status === 409) return res.status(409).json({ message: payError.message });
      console.error('Lỗi tạo đơn PayOS:', payError?.name, payError?.response?.status);
      return res.status(500).json({ message: "Lỗi kết nối cổng thanh toán!" });
    }

  } catch (err) {
    if (err.status === 409) return res.status(409).json({ message: err.message });
    console.error("Lỗi tổng quát:", err);
    res.status(500).json({ message: err.message });
  }
};

// 📌 2. Lấy tất cả đơn hàng
const paidOrdersFilter = {
  $or: [
    { paymentStatus: 'paid' },
    { paymentStatus: { $exists: false }, status: { $in: ['Hoàn thành', 'Đã thanh toán', 'Đã xong'] } }
  ]
};

const getOrders = async (req, res) => {
  try {
    const orders = await Order.find(paidOrdersFilter).sort({ createdAt: -1 });
    res.json(orders.map(order => {
      const raw = order.toJSON ? order.toJSON() : (order.toObject ? order.toObject() : order);
      const { inventory: _inventory, ...data } = raw;
      return { ...data, paymentStatus: 'paid' };
    }));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const getManagementOrders = async (req, res) => {
  const { view = 'active', page = '1', pageSize = '10', search = '', fields } = req.query;
  const pageNumber = Number(page);
  const limit = Number(pageSize);
  if (!['active', 'history', 'all', 'today', 'waiting'].includes(view) ||
      typeof page !== 'string' || !Number.isSafeInteger(pageNumber) || pageNumber < 1 ||
      typeof pageSize !== 'string' || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isSafeInteger((pageNumber - 1) * limit) || typeof search !== 'string' || search.length > 64 ||
      (fields !== undefined && fields !== 'summary')) {
    return res.status(400).json({ message: 'Bộ lọc hoặc phân trang đơn hàng không hợp lệ.' });
  }

  const filter = { ...paidOrdersFilter };
  if (view === 'active') filter.status = { $in: ['Chờ pha chế', 'Đang pha chế'] };
  if (view === 'waiting') filter.status = 'Chờ pha chế';
  if (view === 'history') filter.status = { $in: ['Hoàn thành', 'Đã xong'] };
  if (view === 'today') {
    const offset = 7 * 60 * 60 * 1000;
    const start = new Date(Date.now() + offset);
    start.setUTCHours(0, 0, 0, 0);
    filter.createdAt = { $gte: new Date(start.getTime() - offset), $lt: new Date(start.getTime() - offset + 86400000) };
  }
  const term = search.trim();
  if (term) filter.orderID = { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };

  try {
    const projection = fields === 'summary' ? 'orderID location totalPrice status' :
      'orderID items totalPrice location tableNumber customerName paymentMethod status createdAt';
    const orders = Order.find(filter).select(projection).sort({ createdAt: -1, _id: -1 }).lean();
    // The active queue is small and its tabs share one snapshot. History is always paginated.
    const [items, total] = view === 'active'
      ? [await orders, null]
      : await Promise.all([orders.skip((pageNumber - 1) * limit).limit(limit), Order.countDocuments(filter)]);
    res.json({ items: items.map(order => ({ ...order, paymentStatus: 'paid' })), total: total ?? items.length });
  } catch (err) {
    res.status(500).json({ message: 'Không thể tải danh sách đơn hàng.' });
  }
};

// 📌 3. Lấy lịch sử theo Email (Dành cho Customer Web)
const getOrdersByEmail = async (req, res) => {
  try {
    const rawEmail = req.params.email;
    if (!rawEmail || typeof rawEmail !== 'string' || rawEmail.trim() === '') {
      return res.status(400).json({ message: "Thiếu thông tin email!" });
    }
    const targetEmail = rawEmail.trim().toLowerCase();

    // 1. Kiểm tra JWT: Không có Authorization header -> HTTP 401
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: "Vui lòng đăng nhập để xem lịch sử đơn hàng." });
    }

    const token = authHeader.split(' ')[1];
    let decoded;
    const jwt = require('jsonwebtoken');
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET || 'CAFE_SYNC_SECRET_KEY');
    } catch (tokenErr) {
      return res.status(401).json({ message: "Token xác thực không hợp lệ." });
    }

    // 2. Kiểm tra role trong token: Staff/admin không được sử dụng endpoint lịch sử Customer Web
    const { isStaffRole } = require('../utils/orderWorkflow');
    if (!decoded.role || decoded.role !== 'customer' || isStaffRole(decoded.role)) {
      return res.status(403).json({ message: "Tài khoản nhân viên không sử dụng chức năng lịch sử trên Customer Web." });
    }

    // 3. Customer chỉ được xem lịch sử của chính email trong token (so sánh case-insensitive, trimmed)
    const tokenEmail = (decoded.email || '').trim().toLowerCase();
    if (!tokenEmail || tokenEmail !== targetEmail) {
      return res.status(403).json({ message: "Bạn chỉ có thể xem lịch sử đơn hàng của chính mình." });
    }

    // 4. Kiểm tra tài khoản đích trong DB: không phục vụ nếu email thuộc tài khoản staff/admin
    const User = require('../models/User');
    const targetUser = await User.findOne({ email: targetEmail }).select('role').lean();
    if (targetUser && (targetUser.role !== 'customer' || isStaffRole(targetUser.role))) {
      return res.status(403).json({ message: "Không thể xem lịch sử của tài khoản nhân viên trên Customer Web." });
    }

    // 5. Sau khi qua toàn bộ bước xác thực quyền hạn, mới truy vấn Order
    const orders = await Order.find({
      $or: [
        { customerEmail: targetEmail },
        { customerEmail: rawEmail.trim() }
      ]
    }).sort({ createdAt: -1 });

    return res.status(200).json(orders);
  } catch (err) {
    return res.status(500).json({ message: "Lỗi lấy lịch sử!", error: err.message });
  }
};

/**
 * DTO an toàn cho Guest / Customer tracking:
 * Chỉ trả các trường cần thiết để hiển thị tiến độ và tóm tắt món.
 * Tuyệt đối không trả: customerEmail, customerName, payosOrderCode,
 * payment gateway metadata, staff metadata, internal audit/DB fields.
 */
function formatGuestOrderTrackingDto(order) {
  if (!order) return null;
  const doc = order.toObject ? order.toObject() : order;
  return {
    _id: doc._id,
    orderID: doc.orderID,
    status: doc.status,
    paymentStatus: doc.paymentStatus,
    paymentMethod: doc.paymentMethod,
    items: (doc.items || []).map(item => ({
      name: item.name,
      quantity: item.quantity,
      price: item.price,
      options: {
        size: item.options?.size,
        sugar: item.options?.sugar,
        ice: item.options?.ice,
        toppings: item.options?.toppings || []
      },
      note: item.note || ""
    })),
    totalPrice: doc.totalPrice,
    location: doc.location,
    tableNumber: doc.tableNumber,
    createdAt: doc.createdAt
  };
}

// 📌 4. Lấy chi tiết đơn theo ID (Staff nhận toàn bộ document; Guest/Customer nhận projection an toàn)
const getOrderById = async (req, res) => {
  try {
    const { id } = req.params;
    let order = null;
    if (id && id.match(/^[0-9a-fA-F]{24}$/)) {
      order = await Order.findById(id);
    } else if (id) {
      order = await Order.findOne({ orderID: id });
    }

    if (!order) return res.status(404).json({ message: "Không tìm thấy đơn hàng" });

    // Nếu là nhân viên hợp lệ (Admin/POS/KDS), trả về toàn bộ dữ liệu nội bộ
    if (isStaff(req)) {
      return res.json(order);
    }

    // Nếu là khách / guest tracking, trả projection DTO an toàn
    return res.json(formatGuestOrderTrackingDto(order));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// 📌 4.1. Endpoint chuyên biệt cho Guest / Customer tracking: GET /api/orders/track/:id
const trackOrderById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ message: "Mã đơn hàng không hợp lệ" });
    }

    let order = null;
    if (id.match(/^[0-9a-fA-F]{24}$/)) {
      order = await Order.findById(id);
    } else {
      order = await Order.findOne({ orderID: id });
    }

    if (!order) return res.status(404).json({ message: "Không tìm thấy đơn hàng" });

    return res.status(200).json(formatGuestOrderTrackingDto(order));
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
};

// 📌 5. Cập nhật trạng thái (Tiếp nhận/Hoàn thành)
const updateOrderStatus = async (req, res) => {
  try {
    const authError = staffAuthError(req);
    if (authError) return res.status(authError.status).json({ message: authError.message });
    const { status } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    if (!status || nextStatus(order) !== status) return res.status(409).json({ message: 'Đơn chưa thanh toán hoặc chuyển trạng thái không hợp lệ' });
    const filter = { _id: order._id, status: order.status, paymentStatus: 'paid' };
    const updated = status === 'Đang pha chế'
      ? await settleReservation(order, filter, { status }, 'consumed')
      : await Order.findOneAndUpdate(filter, { $set: { status } }, { new: true });
    if (!updated) return res.status(409).json({ message: 'Đơn đã được nhân viên khác cập nhật' });
    const io = req.app.get('io');
    if (io) io.emit('order_updated', updated);
    res.json(updated);
  } catch (err) {
    if (err.status === 409) return res.status(409).json({ message: err.message });
    res.status(500).json({ message: err.message });
  }
};

// 📌 6. Xóa đơn hàng
const deleteOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (order?.inventory?.state === 'reserved') {
      const authError = staffAuthError(req);
      if (authError) return res.status(authError.status).json({ message: authError.message });
      if (order.paymentStatus === 'paid' || order.payosOrderCode) {
        return res.status(409).json({ message: 'Đơn đang giữ nguyên liệu. Hãy xác nhận pha chế hoặc hủy thanh toán trước.' });
      }
      const cancelled = await cancelPendingPayment(order);
      if (!cancelled) return res.status(409).json({ message: 'Đơn vừa được cập nhật.' });
    }
    await Order.findByIdAndDelete(req.params.id);
    res.json({ message: "Đã xóa đơn hàng thành công" });
  } catch (err) {
    if (err.status === 409) return res.status(409).json({ message: err.message });
    res.status(500).json({ message: err.message });
  }
};

function cancelPendingPayment(order) {
  return settleReservation(order,
    { _id: order._id, status: 'Chờ thanh toán', paymentStatus: { $ne: 'paid' } },
    { status: 'Đã hủy' }, 'released');
}

// 📌 7. Hủy đơn khi khách nhấn Hủy trên PayOS
const cancelOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const requestHost = req.get('host') || '';
    const isLocalhost = requestHost.includes('localhost') || requestHost.includes('127.0.0.1');
    const FRONTEND_URL = isLocalhost 
      ? "http://localhost:4001" 
      : (process.env.FRONTEND_URL || "https://cafe-sync-intelligent-system.vercel.app");

    const byId = /^[a-f\d]{24}$/i.test(orderId);
    const filter = {
      [byId ? '_id' : 'orderID']: orderId,
      status: 'Chờ thanh toán', paymentStatus: { $ne: 'paid' }
    };
    const order = await Order.findOne(filter);
    let cancelled;
    if (order?.inventory?.state === 'reserved') {
      if (order.payosOrderCode) {
        const payment = await getPayOS().getPaymentLinkInformation(order.payosOrderCode);
        if (payment.status === 'PAID') await releasePaidOrder(req, order.payosOrderCode, payment.amountPaid);
        if (closedPaymentStatuses.includes(payment.status)) cancelled = await cancelPendingPayment(order);
      } else {
        cancelled = await cancelPendingPayment(order);
      }
    } else {
      cancelled = await Order.findOneAndUpdate(filter, { $set: { status: 'Đã hủy' } }, { new: true });
    }
    if (cancelled) req.app.get('io')?.emit('order_updated', cancelled);
    const destination = (cancelled || order)?.source === 'pos'
      ? `${isLocalhost ? 'http://localhost:4100' : (process.env.ADMIN_FRONTEND_URL || 'https://cafe-sync-admin.vercel.app')}/pos`
      : `${FRONTEND_URL}/cart?status=cancelled`;
    res.redirect(destination);
  } catch (error) {
    console.error("Lỗi khi hủy đơn hàng:", error);
    res.status(500).json({ message: "Không thể xử lý yêu cầu xóa đơn." });
  }
};
// 📌 8. Nhận Webhook từ PayOS để tự động cập nhật trạng thái
async function releasePaidOrder(req, orderCode, amount) {
  const code = Number(orderCode);
  if (!Number.isSafeInteger(code) || code <= 0) throw new Error('Invalid code');
  const order = await Order.findOne({ $or: [{ payosOrderCode: code }, { orderID: String(code) }, { orderID: 'CFS' + code }] });
  if (!order) return null;
  if (Number(amount) !== order.totalPrice) throw new Error('Amount mismatch');
  if (order.paymentStatus === 'paid') return order;
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: 'Chờ thanh toán', paymentStatus: { $ne: 'paid' } },
    { $set: { paymentStatus: 'paid', paidAt: new Date(), status: 'Chờ pha chế' } }, { new: true }
  );
  if (!updated) {
    // Một request khác (webhook/return URL) có thể vừa xác nhận đơn này: coi như đã thanh toán.
    const current = await Order.findById(order._id);
    return current?.paymentStatus === 'paid' ? current : null;
  }
  req.paymentReleased = true;
  const io = req.app.get('io');
  if (updated.tableNumber) {
    const Table = require('../models/Table');
    const table = await Table.findOneAndUpdate({
      tableNumber: updated.tableNumber,
      $or: [
        { customerSessions: { $exists: false } },
        { customerSessions: { $elemMatch: { expiresAt: { $gt: new Date() } } } }
      ]
    }, { $set: { status: 'Đang phục vụ' } }, { new: true });
    if (table) io?.emit('table_updated', table);
  }
  io?.emit('new_order', updated);
  io?.emit('order_updated', updated);
  return updated;
}
const receiveWebhook = async (req, res) => {
  let data;
  try { data = getPayOS().verifyPaymentWebhookData(req.body); }
  catch { return res.status(400).json({ message: 'Chữ ký webhook không hợp lệ' }); }
  if (data.code !== '00') return res.json({ message: 'Ignored unsuccessful payment' });
  try {
    await releasePaidOrder(req, data.orderCode, data.amount);
    return res.json({ message: 'Webhook received' });
  } catch { return res.status(500).json({ message: 'Không xác nhận được thanh toán' }); }
};
const paymentSuccess = async (req, res) => {
  const code = Number(req.body.orderCode);
  if (!Number.isSafeInteger(code) || code <= 0) return res.status(400).json({ message: 'Mã thanh toán không hợp lệ' });
  try {
    const payment = await getPayOS().getPaymentLinkInformation(code);
    if (payment.status !== 'PAID') return res.status(409).json({ message: 'PayOS chưa xác nhận đã thanh toán' });
    const order = await releasePaidOrder(req, code, payment.amountPaid);
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn chờ thanh toán' });
    return res.json({ message: 'Thành công', order });
  } catch { return res.status(502).json({ message: 'Không xác minh được thanh toán với PayOS' }); }
};

const posPaymentStatus = async (req, res) => {
  const authError = staffAuthError(req);
  if (authError) return res.status(authError.status).json({ message: authError.message });
  try {
    const order = await Order.findById(req.params.id);
    if (!order || !order.payosOrderCode) return res.status(404).json({ message: 'Không tìm thấy thanh toán QR.' });
    if (order.paymentStatus === 'paid') return res.json({ status: 'PAID' });
    if (order.status === 'Đã hủy') return res.json({ status: 'CANCELLED' });
    if (req.body?.localOnly === true) return res.json({ status: 'PENDING' });
    const payment = await getPayOS().getPaymentLinkInformation(order.payosOrderCode);
    if (payment.status === 'PAID') {
      const paid = await releasePaidOrder(req, order.payosOrderCode, payment.amountPaid);
      if (!paid) return res.status(409).json({ message: 'Không thể xác nhận đơn.' });
    }
    if (closedPaymentStatuses.includes(payment.status) && order.inventory?.state === 'reserved') {
      const cancelled = await cancelPendingPayment(order);
      if (cancelled) req.app.get('io')?.emit('order_updated', cancelled);
    }
    return res.json({ status: payment.status });
  } catch (err) {
    if (err?.name === 'CastError') return res.status(404).json({ message: 'Không tìm thấy thanh toán QR.' });
    return res.status(502).json({ message: 'Không kiểm tra được PayOS. Vui lòng thử lại.' });
  }
};

const cancelPosPayment = async (req, res) => {
  const authError = staffAuthError(req);
  if (authError) return res.status(authError.status).json({ message: authError.message });
  try {
    const order = await Order.findById(req.params.id);
    if (!order || order.source !== 'pos' || !order.payosOrderCode) {
      return res.status(404).json({ message: 'Không tìm thấy thanh toán QR tại quầy.' });
    }
    if (order.paymentStatus === 'paid') return res.json({ status: 'PAID' });
    await backupDocument(Order, order, ['status', 'paymentStatus', 'paidAt', 'inventory']);
    const payos = getPayOS();
    let payment = await payos.getPaymentLinkInformation(order.payosOrderCode);
    if (payment.status !== 'PAID') {
      if (!['CANCELLED', 'EXPIRED'].includes(payment.status)) {
        try {
          payment = await payos.cancelPaymentLink(order.payosOrderCode, 'Nhân viên hủy thanh toán tại quầy');
        } catch {
          // A payment can settle while the cancellation request is in flight.
          payment = await payos.getPaymentLinkInformation(order.payosOrderCode);
        }
      }
    }
    if (payment.status === 'PAID') {
      const paid = await releasePaidOrder(req, order.payosOrderCode, payment.amountPaid);
      if (!paid) return res.status(409).json({ message: 'Cần kiểm tra lại trạng thái đơn đã thanh toán.' });
      return res.json({ status: 'PAID' });
    }
    if (!['CANCELLED', 'EXPIRED'].includes(payment.status)) {
      return res.status(409).json({ message: 'PayOS chưa xác nhận hủy. Vui lòng thử lại.' });
    }
    if (order.status !== 'Đã hủy') {
      const cancelled = await cancelPendingPayment(order);
      if (!cancelled) {
        const current = await Order.findById(order._id);
        if (current?.paymentStatus === 'paid') return res.json({ status: 'PAID' });
        if (current?.status !== 'Đã hủy') return res.status(409).json({ message: 'Đơn vừa thay đổi. Vui lòng kiểm tra lại.' });
      }
    }
    return res.json({ status: payment.status });
  } catch (err) {
    if (err?.name === 'CastError') return res.status(404).json({ message: 'Không tìm thấy thanh toán QR tại quầy.' });
    return res.status(502).json({ message: 'Chưa xác nhận được việc hủy thanh toán. Vui lòng thử lại.' });
  }
};

async function reconcileExpiredReservations(app) {
  const orders = await Order.find({
    'inventory.state': 'reserved',
    'inventory.expiresAt': { $lte: new Date() },
    status: 'Chờ thanh toán'
  }).sort('inventory.expiresAt').limit(10);
  let changed = false;
  for (const order of orders) {
    try {
      if (!order.payosOrderCode) {
        const cancelled = await cancelPendingPayment(order);
        if (cancelled) {
          changed = true;
          app.get('io')?.emit('order_updated', cancelled);
        }
        continue;
      }
      const payment = await getPayOS().getPaymentLinkInformation(order.payosOrderCode);
      if (payment.status === 'PAID') {
        const paid = await releasePaidOrder({ app }, order.payosOrderCode, payment.amountPaid);
        if (paid) changed = true;
      } else if (closedPaymentStatuses.includes(payment.status)) {
        const cancelled = await cancelPendingPayment(order);
        if (cancelled) {
          changed = true;
          app.get('io')?.emit('order_updated', cancelled);
        }
      }
    } catch (error) {
      console.warn('Không đối soát được giữ kho PayOS, sẽ thử lại.', error?.code);
    }
  }
  return changed;
}

// Cash orders created on the customer website can be released after staff collect money.
const confirmCashPayment = async (req, res) => {
  const authError = staffAuthError(req);
  if (authError) return res.status(authError.status).json({ message: authError.message });
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn' });
    if (order.paymentMethod !== 'Tiền mặt' || order.paymentStatus === 'paid' || order.status === 'Đã hủy') {
      return res.status(409).json({ message: 'Đơn không thể xác nhận thu tiền mặt' });
    }
    // Explicit staff confirmation also handles legacy cash orders without migrating history.
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, status: order.status, paymentStatus: { $ne: 'paid' } },
      { $set: { paymentStatus: 'paid', paidAt: new Date(), status: 'Chờ pha chế' } }, { new: true }
    );
    if (!updated) return res.status(409).json({ message: 'Đơn đã được cập nhật' });
    req.app.get('io')?.emit('new_order', updated);
    req.app.get('io')?.emit('order_updated', updated);
    return res.json(updated);
  } catch { return res.status(500).json({ message: 'Không xác nhận được thu tiền' }); }
};

module.exports = {
  createOrder,
  getOrders,
  getManagementOrders,
  getOrdersByEmail,
  getOrderById,
  trackOrderById,
  formatGuestOrderTrackingDto,
  updateOrderStatus,
  deleteOrder,
  cancelOrder,
  receiveWebhook,
  paymentSuccess,
  posPaymentStatus,
  cancelPosPayment,
  confirmCashPayment,
  reconcileExpiredReservations,
};
