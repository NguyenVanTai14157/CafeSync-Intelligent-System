const mongoose = require('mongoose');

const orderSchema = mongoose.Schema({
  orderID: { type: String, required: true },
  items: [
    {
      id_product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
      name: { type: String, required: true },
      quantity: { type: Number, required: true },
      price: { type: Number, required: true },
      options: {
        size: String,
        sugar: String,
        ice: String,
        toppings: [String]
      },
      note: String
    }
  ],
  totalPrice: { type: Number, required: true },
  location: { type: String, required: true },
  tableNumber: { type: Number, default: null }, // Mới thêm: theo dõi theo bàn
  customerEmail: { type: String, default: 'Guest' }, // Trường để lọc lịch sử
  paymentMethod: { type: String, default: 'Tiền mặt' },
  paymentStatus: { type: String, enum: ['pending', 'paid'], default: 'pending' },
  paidAt: Date,
  payosOrderCode: Number,
  inventory: {
    type: new mongoose.Schema({
      state: { type: String, enum: ['reserved', 'consumed', 'released'] },
      expiresAt: Date,
      ingredients: [{
        _id: false,
        ingredient: { type: mongoose.Schema.Types.ObjectId, ref: 'Ingredient' },
        amount: Number
      }]
    }, { _id: false }),
    default: undefined
  },
  source: { type: String, enum: ['pos', 'customer'], default: 'customer' },
  status: { type: String, default: 'Chờ xác nhận' },
  createdAt: { type: Date, default: Date.now }
});

orderSchema.set('toJSON', { transform: (_document, json) => {
  delete json.inventory;
  return json;
} });

orderSchema.index({ 'inventory.expiresAt': 1 }, {
  partialFilterExpression: { 'inventory.state': 'reserved', status: 'Chờ thanh toán' }
});
orderSchema.index({ payosOrderCode: 1 }, {
  unique: true,
  partialFilterExpression: { 'inventory.state': { $exists: true }, payosOrderCode: { $exists: true } }
});

module.exports = mongoose.model('Order', orderSchema);
