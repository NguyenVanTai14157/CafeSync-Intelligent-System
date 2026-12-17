// Preview by default. Only connects to the isolated, loopback inventory-demo replica set.
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Category = require('../src/models/Category');
const Ingredient = require('../src/models/Ingredient');
const Product = require('../src/models/Product');
const Topping = require('../src/models/Topping');
const backupDocument = require('../src/services/backupDocument');
const menu = require('./menu-data');
const sample = require('./inventory-sample-data');

function uniqueNames(rows) {
  const byName = new Map();
  for (const row of rows) {
    const name = menu.normalize(row.name);
    assert.ok(!byName.has(name), `Tên bị trùng: ${row.name}`);
    byName.set(name, row);
  }
  return byName;
}

async function readMenu() {
  const [products, stock, toppings, categories] = await Promise.all([
    Product.find().lean(), Ingredient.find().lean(), Topping.find().lean(), Category.find().lean()
  ]);
  return [products, stock, toppings, categories].map(uniqueNames);
}

function verifyRecipes(products, stock) {
  const ingredientIds = new Set([...stock.values()].map(item => String(item._id)));
  for (const product of products) {
    const sizes = new Set(product.sizes?.length ? product.sizes : ['']);
    assert.ok(product.recipes?.every(recipe => sizes.delete(recipe.size) && recipe.ingredients.length
      && recipe.ingredients.every(row => ingredientIds.has(String(row.ingredient)) && row.amount > 0)),
    `Kiểm tra công thức của ${product.name}`);
    assert.equal(sizes.size, 0, `Thiếu công thức theo size: ${product.name}`);
  }
}

async function main() {
  const uri = process.env.CAFESYNC_INVENTORY_DEMO_URI;
  assert.match(uri || '', /^mongodb:\/\/127\.0\.0\.1:\d+\/CafeSyncDB\?replicaSet=inventory-demo$/);
  try {
    await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5000 });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    assert.equal(hello.setName, 'inventory-demo');
    assert.equal(mongoose.connection.name, 'CafeSyncDB');
    assert.ok(hello.hosts.length === 1 && hello.hosts[0].startsWith('127.0.0.1:'));

    const [products, stock, toppings, categories] = await readMenu();
    const names = uniqueNames(menu.products);
    const stockToCreate = sample.ingredients.filter(row => !stock.has(menu.normalize(row.name)));
    const toppingsToCreate = menu.toppings.filter(row => !toppings.has(menu.normalize(row.name)));
    const productsToCreate = menu.products.filter(row => !products.has(menu.normalize(row.name)));
    const productsToFill = [...products.values()].filter(row => !row.recipes?.length);
    assert.ok(productsToFill.every(row => names.has(menu.normalize(row.name))),
      'Có món chưa có định mức nằm ngoài thực đơn mẫu. Cần kiểm tra tên trước khi chạy.');
    verifyRecipes([...products.values()].filter(product => product.recipes?.length), stock);
    const stockPreview = [...stock.values(), ...stockToCreate.map(row => ({ ...row, _id: 'preview' }))];
    for (const product of menu.products) sample.recipesFor(product.name, stockPreview);
    for (const product of productsToCreate) {
      assert.ok(categories.has(menu.normalize(sample.categoryFor(product.name))),
        `Thiếu danh mục của ${product.name}`);
    }
    for (const definition of menu.toppings) {
      const current = toppings.get(menu.normalize(definition.name));
      assert.ok(!current || current.status === 'active', `Topping đang ngừng bán: ${definition.name}`);
    }
    const plan = {
      database: 'CafeSyncDB (inventory-demo)',
      createIngredients: stockToCreate.length,
      createToppings: toppingsToCreate.length,
      createProducts: productsToCreate.length,
      fillRecipes: productsToFill.map(item => item.name),
      keepProducts: products.size - productsToFill.length
    };
    console.log(JSON.stringify(plan, null, 2));
    if (!process.argv.includes('--apply')) return;

    for (const product of productsToFill) await backupDocument(Product, product, ['recipes']);
    await mongoose.connection.transaction(async session => {
      const newStock = await Ingredient.insertMany(stockToCreate, { session });
      const newToppings = await Topping.insertMany(toppingsToCreate, { session });
      const allStock = [...stock.values(), ...newStock];
      const allToppings = uniqueNames([...toppings.values(), ...newToppings]);
      for (const product of productsToFill) {
        const name = names.get(menu.normalize(product.name)).name;
        const recipes = sample.recipesFor(name, allStock, product.sizes);
        const result = await Product.updateOne({ _id: product._id, 'recipes.0': { $exists: false } },
          { $set: { recipes } }, { session });
        assert.equal(result.matchedCount, 1, `Công thức vừa thay đổi: ${name}`);
      }
      await Product.insertMany(productsToCreate.map(product => ({
        name: product.name,
        price: product.price,
        category: categories.get(menu.normalize(sample.categoryFor(product.name)))._id,
        toppings: product.toppings.map(name => allToppings.get(menu.normalize(name))._id),
        sizes: ['M', 'L'],
        sugarOptions: ['0%', '50%', '100%'],
        iceOptions: ['0%', '50%', '100%'],
        recipes: sample.recipesFor(product.name, allStock),
      })), { session });
    });
    const [updated, finalStock] = await readMenu();
    verifyRecipes(updated.values(), finalStock);
    console.log(`Đã đối chiếu ${updated.size} món và ${finalStock.size} nguyên liệu trong demo local.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
