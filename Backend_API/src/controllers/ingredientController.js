const mongoose = require('mongoose');
const Ingredient = require('../models/Ingredient');
const IngredientReceipt = require('../models/IngredientReceipt');
const Product = require('../models/Product');
const backupDocument = require('../services/backupDocument');
const { amountIsValid, stockChange } = require('../services/inventory');

const getIngredients = async (_req, res) => {
  try {
    return res.json(await Ingredient.find({ archivedAt: null }).sort('name').lean());
  } catch {
    return res.status(500).json({ message: 'Không tải được kho nguyên liệu.' });
  }
};

const createIngredient = async (req, res) => {
  const { name, unit, quantity = 0, minStock = 0 } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || typeof unit !== 'string' || !unit.trim()
    || (quantity !== 0 && !amountIsValid(quantity)) || (minStock !== 0 && !amountIsValid(minStock))) {
    return res.status(400).json({ message: 'Kiểm tra tên, đơn vị và số lượng nguyên liệu.' });
  }
  const normalizedName = name.normalize('NFC').trim().replace(/\s+/g, ' ');
  try {
    const existing = await Ingredient.findOne({ name: normalizedName })
      .collation({ locale: 'vi', strength: 2 }).select('_id').lean();
    if (existing) return res.status(409).json({ message: 'Tên nguyên liệu đã tồn tại.' });
    return res.status(201).json(await Ingredient.create({
      name: normalizedName, unit: unit.trim(), quantity, minStock
    }));
  } catch (error) {
    const duplicate = error.code === 11000;
    return res.status(duplicate ? 409 : 500).json({
      message: duplicate ? 'Tên nguyên liệu đã tồn tại.' : 'Không tạo được nguyên liệu.'
    });
  }
};

const receiveStock = async (req, res) => {
  const { amount } = req.body || {};
  if (!mongoose.isObjectIdOrHexString(req.params.id) || !amountIsValid(amount)) {
    return res.status(400).json({ message: 'Lượng nhập phải lớn hơn 0.' });
  }
  try {
    const ingredient = await mongoose.connection.transaction(async session => {
      const updated = await Ingredient.findOneAndUpdate({ _id: req.params.id, archivedAt: null },
        [{ $set: { quantity: stockChange('quantity', amount) } }],
        { returnDocument: 'after', updatePipeline: true, session });
      if (!updated) return null;
      await IngredientReceipt.create([{
        ingredient: updated._id,
        ingredientName: updated.name,
        unit: updated.unit,
        amount,
        quantityAfter: updated.quantity,
      }], { session });
      return updated;
    });
    if (!ingredient) return res.status(404).json({ message: 'Không tìm thấy nguyên liệu.' });
    return res.json(ingredient);
  } catch {
    return res.status(500).json({ message: 'Không nhập được nguyên liệu.' });
  }
};

const getReceipts = async (req, res) => {
  const page = Number(req.query.page ?? 1);
  const pageSize = 10;
  if (!Number.isSafeInteger(page) || page < 1 || page > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) {
    return res.status(400).json({ message: 'Trang lịch sử nhập kho không hợp lệ.' });
  }
  try {
    const [items, total] = await Promise.all([
      IngredientReceipt.find().select('ingredientName unit amount quantityAfter receivedAt')
        .sort({ receivedAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
      IngredientReceipt.countDocuments(),
    ]);
    return res.json({ items, total, pageSize });
  } catch {
    return res.status(500).json({ message: 'Không tải được lịch sử nhập kho.' });
  }
};

const removeIngredient = async (req, res) => {
  const id = req.params.id;
  if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ message: 'Nguyên liệu không hợp lệ.' });
  try {
    if (await Product.exists({ 'recipes.ingredients.ingredient': id })) {
      return res.status(409).json({ message: 'Nguyên liệu đang được dùng trong công thức món.' });
    }
    const ingredient = await Ingredient.findOne({ _id: id, archivedAt: null, reserved: { $in: [0, null] } }).lean();
    if (!ingredient) return res.status(409).json({ message: 'Nguyên liệu đã xóa hoặc đang được giữ cho đơn hàng.' });
    await backupDocument(Ingredient, ingredient, ['archivedAt']);
    const updated = await Ingredient.updateOne(
      { _id: id, archivedAt: null, reserved: { $in: [0, null] } },
      { $set: { archivedAt: new Date() } }
    );
    if (!updated.modifiedCount) return res.status(409).json({ message: 'Nguyên liệu đã xóa hoặc đang được giữ cho đơn hàng.' });
    return res.sendStatus(204);
  } catch {
    return res.status(500).json({ message: 'Không xóa được nguyên liệu.' });
  }
};

module.exports = { getIngredients, createIngredient, receiveStock, getReceipts, removeIngredient };
