const mongoose = require('mongoose');

const receiptSchema = new mongoose.Schema({
  ingredient: { type: mongoose.Schema.Types.ObjectId, ref: 'Ingredient', required: true },
  ingredientName: { type: String, required: true },
  unit: { type: String, required: true },
  amount: { type: Number, required: true },
  quantityAfter: { type: Number, required: true },
  receivedAt: { type: Date, default: Date.now, required: true },
});

receiptSchema.index({ receivedAt: -1, _id: -1 });

module.exports = mongoose.model('IngredientReceipt', receiptSchema);
