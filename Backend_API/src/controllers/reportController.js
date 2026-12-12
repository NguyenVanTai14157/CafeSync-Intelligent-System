const Order = require("../models/Order");
const Ingredient = require("../models/Ingredient");
const revenueFilter = { $or: [{ paymentStatus: 'paid' }, { status: { $in: ['Hoàn thành', 'Đã thanh toán'] } }] };
const pendingOrdersFilter = { paymentStatus: 'paid', status: 'Chờ pha chế' };

function formatVNDate(date) {
  const vn = new Date(date.getTime() + 7 * 60 * 60 * 1000); // +7h
  return vn.toISOString().split("T")[0];
}

// 💰 1. Tổng doanh thu
const getTotalRevenue = async (req, res) => {
  try {
    const orders = await Order.find({ ...revenueFilter });

    const totalRevenue = orders.reduce((sum, order) => {
      return sum + order.totalPrice;
    }, 0);

    res.json({ totalRevenue });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};


// 📅 2. Doanh thu hôm nay
const getTodayRevenue = async (req, res) => {
  try {
    // Tính toán đầu ngày hôm nay theo múi giờ VN (GMT+7) một cách chuẩn xác
    const now = new Date();
    const start = new Date(now);
    start.setUTCHours(start.getUTCHours() + 7); // Phóng tới giờ VN
    start.setUTCHours(0, 0, 0, 0); // Đưa về 00:00 của ngày VN đó
    start.setUTCHours(start.getUTCHours() - 7); // Trả về UTC để query Mongo

    const end = new Date(start);
    end.setUTCHours(end.getUTCHours() + 23, 59, 59, 999);

    const orders = await Order.find({
      ...revenueFilter,
      createdAt: { $gte: start, $lte: end },
    });

    const totalRevenue = orders.reduce((sum, o) => sum + o.totalPrice, 0);

    res.json({ todayRevenue: totalRevenue });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};


// 📆 3. Doanh thu theo tháng
const getMonthRevenue = async (req, res) => {
  try {
    const now = new Date();
    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);

    const orders = await Order.find({
      ...revenueFilter,
      createdAt: { $gte: startMonth, $lte: endMonth },
    });

    const totalRevenue = orders.reduce((sum, o) => sum + o.totalPrice, 0);

    res.json({ monthRevenue: totalRevenue });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};


// 📊 4. Doanh thu theo ngày (chart data)
const getRevenueByDay = async (req, res) => {
  try {
    const days = 7;
    const result = [];

    for (let i = days - 1; i >= 0; i--) {
      const start = new Date();
      start.setUTCHours(start.getUTCHours() + 7);
      start.setUTCDate(start.getUTCDate() - i);
      start.setUTCHours(0, 0, 0, 0);
      start.setUTCHours(start.getUTCHours() - 7);

      const end = new Date(start);
      end.setUTCHours(end.getUTCHours() + 23, 59, 59, 999);

      const orders = await Order.find({
        ...revenueFilter,
        createdAt: { $gte: start, $lte: end },
      });

      const total = orders.reduce((sum, o) => sum + o.totalPrice, 0);

      result.push({
        date: formatVNDate(start),
        revenue: total,
      });
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// 📈 5. Thống kê tổng hợp cho Dashboard
const getDashboardStats = async (req, res) => {
  try {
    const now = new Date();
    const startToday = new Date(now);
    startToday.setUTCHours(startToday.getUTCHours() + 7);
    startToday.setUTCHours(0, 0, 0, 0);
    startToday.setUTCHours(startToday.getUTCHours() - 7);

    const [total, today, pendingOrdersCount, lowStockCount] = await Promise.all([
      Order.aggregate([
        { $match: revenueFilter },
        { $group: { _id: null, revenue: { $sum: '$totalPrice' } } }
      ]),
      Order.aggregate([
        { $match: { createdAt: { $gte: startToday } } },
        { $group: {
          _id: null,
          count: { $sum: 1 },
          revenue: { $sum: { $cond: [{ $or: [
            { $eq: ['$paymentStatus', 'paid'] },
            { $in: ['$status', ['Hoàn thành', 'Đã thanh toán']] }
          ] }, '$totalPrice', 0] } }
        } }
      ]),
      Order.countDocuments(pendingOrdersFilter),
      Ingredient.countDocuments({ $expr: { $lte: ['$quantity', '$minStock'] } })
    ]);

    res.json({
      totalRevenue: total[0]?.revenue ?? 0,
      todayRevenue: today[0]?.revenue ?? 0,
      todayOrdersCount: today[0]?.count ?? 0,
      pendingOrdersCount,
      lowStockCount
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const getPendingOrderCount = async (req, res) => {
  try {
    res.json({ pendingOrdersCount: await Order.countDocuments(pendingOrdersFilter) });
  } catch {
    res.status(500).json({ message: 'Không thể đếm đơn chờ pha chế.' });
  }
};

module.exports = {
  getTotalRevenue,
  getTodayRevenue,
  getMonthRevenue,
  getRevenueByDay,
  getDashboardStats,
  getPendingOrderCount,
};
