const mongoose = require('mongoose');
const Ingredient = require('../models/Ingredient');
const Product = require('../models/Product');
const Order = require('../models/Order');

const defaultSize = '';
const decimals = 6;
const rounded = value => ({ $round: [value, decimals] });
const availableStock = rounded({ $subtract: ['$quantity', { $ifNull: ['$reserved', 0] }] });
const amountIsValid = amount => Number.isFinite(amount)
  && amount >= 10 ** -decimals && Math.abs(amount * 10 ** decimals) <= Number.MAX_SAFE_INTEGER
  && Number(amount.toFixed(decimals)) === amount;

function stockChange(field, amount) {
  return rounded({ $add: [{ $ifNull: [`$${field}`, 0] }, amount] });
}

function inventoryError(message) {
  return Object.assign(new Error(message), { status: 409 });
}

async function validateRecipes(recipes, sizes) {
  if (sizes === null || (sizes !== undefined && (!Array.isArray(sizes) || sizes.some(size => typeof size !== 'string' || !size.trim())))) {
    throw new Error('Danh sách size không hợp lệ.');
  }
  if (Array.isArray(sizes) && new Set(sizes).size !== sizes.length) {
    throw new Error('Danh sách size không được trùng lặp.');
  }
  const expected = new Set(sizes?.length ? sizes : [defaultSize]);
  const used = new Set();
  if (!Array.isArray(recipes) || recipes.length !== expected.size) {
    throw new Error('Cần khai báo công thức cho mỗi size của món.');
  }
  for (const recipe of recipes) {
    if (!expected.delete(recipe?.size) || !Array.isArray(recipe.ingredients) || !recipe.ingredients.length) {
      throw new Error('Mỗi size cần ít nhất một nguyên liệu.');
    }
    const ids = new Set();
    for (const row of recipe.ingredients) {
      const id = String(row?.ingredient).toLowerCase();
      if (!mongoose.isObjectIdOrHexString(row?.ingredient)
          || !amountIsValid(row.amount) || ids.has(id)) {
        throw new Error('Chọn nguyên liệu khác nhau và nhập lượng dùng lớn hơn 0.');
      }
      ids.add(id);
      used.add(id);
    }
  }
  if (await Ingredient.countDocuments({ _id: { $in: [...used] }, archivedAt: null }) !== used.size) {
    throw new Error('Nguyên liệu không tồn tại trong kho.');
  }
}

async function calculateRequirements(items) {
  const ids = (Array.isArray(items) ? items : []).map(item => item.id_product).filter(Boolean);
  if (!ids.length) return [];
  const products = await Product.find({ _id: { $in: ids }, 'recipes.0': { $exists: true } })
    .select('name recipes').lean();
  const byId = new Map(products.map(product => [String(product._id), product]));
  const totals = new Map();
  for (const item of items) {
    const product = byId.get(String(item.id_product).toLowerCase());
    if (!product) continue;
    const size = item.options?.size;
    const recipe = product.recipes.find(row => row.size === size || row.size === defaultSize)
      || (!size && product.recipes.length === 1 ? product.recipes[0] : null);
    const quantity = Number(item.quantity);
    if (!recipe || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw inventoryError(`Kiểm tra size và số lượng của món ${product.name}.`);
    }
    for (const row of recipe.ingredients) {
      const id = String(row.ingredient);
      const amount = Number(((totals.get(id) || 0) + row.amount * quantity).toFixed(decimals));
      if (!amountIsValid(amount)) throw inventoryError('Lượng nguyên liệu vượt giới hạn.');
      totals.set(id, amount);
    }
  }
  return [...totals.entries()].sort(([first], [second]) => first.localeCompare(second))
    .map(([ingredient, amount]) => ({ ingredient, amount }));
}

async function createOrderWithInventory(data, ingredients, expiresAt) {
  if (!ingredients.length) return Order.create(data);
  return mongoose.connection.transaction(async session => {
    for (const { ingredient, amount } of ingredients) {
      const updated = await Ingredient.updateOne({
        _id: ingredient,
        archivedAt: null,
        $expr: { $gte: [availableStock, amount] }
      }, [{ $set: { reserved: stockChange('reserved', amount) } }], { session, updatePipeline: true });
      if (!updated.matchedCount) {
        const stock = await Ingredient.findById(ingredient).session(session).lean();
        throw inventoryError(`Không đủ nguyên liệu: ${stock?.name || 'nguyên liệu không còn trong kho'}.`);
      }
    }
    const [order] = await Order.create([{
      ...data,
      inventory: { state: 'reserved', ingredients, expiresAt }
    }], { session });
    return order;
  });
}

async function settleReservation(order, filter, changes, state) {
  if (order.inventory?.state !== 'reserved') {
    return Order.findOneAndUpdate(filter, { $set: changes }, { returnDocument: 'after' });
  }
  return mongoose.connection.transaction(async session => {
    const updated = await Order.findOneAndUpdate(
      { ...filter, 'inventory.state': 'reserved' },
      { $set: { ...changes, 'inventory.state': state }, $unset: { 'inventory.expiresAt': '' } },
      { returnDocument: 'after', session }
    );
    if (!updated) return null;
    for (const { ingredient, amount } of order.inventory.ingredients) {
      const decrease = { reserved: stockChange('reserved', -amount) };
      if (state === 'consumed') decrease.quantity = stockChange('quantity', -amount);
      const result = await Ingredient.updateOne({ _id: ingredient, reserved: { $gte: amount } },
        [{ $set: decrease }], { session, updatePipeline: true });
      if (!result.matchedCount) throw inventoryError('Nguyên liệu của đơn không còn trong kho.');
    }
    return updated;
  });
}

module.exports = { amountIsValid, stockChange, validateRecipes, calculateRequirements, createOrderWithInventory, settleReservation };
