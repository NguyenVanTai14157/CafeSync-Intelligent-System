// Estimated portions for the local demo, measured in the same units as the stock records.
const ingredients = [
  ['Cà phê bột', 'g', 1000], ['Sữa đặc', 'ml', 1000],
  ['Trà đen', 'g', 500], ['Siro đào', 'ml', 500], ['Bơ', 'g', 1000], ['Cam', 'g', 1000],
  ['Sữa tươi', 'ml', 3000], ['Đường nước', 'ml', 1000], ['Lòng đỏ trứng', 'g', 500],
  ['Nước cốt dừa', 'ml', 1500], ['Kem béo', 'ml', 1000], ['Muối', 'g', 300], ['Bột ca cao', 'g', 600],
  ['Chanh', 'g', 1000], ['Vải', 'g', 1500], ['Dâu', 'g', 2000], ['Thơm', 'g', 1800],
  ['Chuối', 'g', 1600], ['Dưa hấu', 'g', 1800], ['Mít', 'g', 1500], ['Xoài', 'g', 1600],
  ['Kiwi', 'g', 1500], ['Mãng cầu', 'g', 1500], ['Việt quất', 'g', 1200],
  ['Chanh dây', 'g', 1500], ['Đào', 'g', 1600], ['Táo', 'g', 1800],
].map(([name, unit, quantity]) => ({ name, unit, quantity, minStock: quantity / 10 }));

const coffee = 'Cà phê bột';
const condensed = 'Sữa đặc';
const milk = 'Sữa tươi';
const syrup = 'Đường nước';
const tea = 'Trà đen';
const portions = {
  'Cà phê đặc biệt': { [coffee]: 22, [condensed]: 25 },
  'Cà phê đen': { [coffee]: 18 },
  'Cà phê sữa': { [coffee]: 18, [condensed]: 30 },
  'Cà phê Espresso': { [coffee]: 18 },
  'Cà phê Cappuccino': { [coffee]: 18, [milk]: 120 },
  'Cà phê Latte': { [coffee]: 18, [milk]: 160 },
  'Cà phê trứng': { [coffee]: 18, [condensed]: 20, 'Lòng đỏ trứng': 18 },
  'Cà phê dừa': { [coffee]: 18, [condensed]: 20, 'Nước cốt dừa': 60 },
  'Bạc xỉu': { [coffee]: 10, [condensed]: 30, [milk]: 100 },
  'Cà phê muối': { [coffee]: 18, [condensed]: 25, 'Kem béo': 35, 'Muối': 0.5 },
  'Cà phê đá xay': { [coffee]: 18, [condensed]: 30, [milk]: 80 },
  'Cà phê Mocha': { [coffee]: 18, [milk]: 120, 'Bột ca cao': 12 },
  'Trà đào': { [tea]: 8, 'Siro đào': 25 },
  'Trà chanh': { [tea]: 7, 'Chanh': 35, [syrup]: 20 },
  'Trà vải': { [tea]: 7, 'Vải': 65, [syrup]: 15 },
  'Trà dâu': { [tea]: 7, 'Dâu': 60, [syrup]: 20 },
  'Trà trái cây nhiệt đới': { [tea]: 7, 'Thơm': 50, 'Xoài': 40, 'Chanh dây': 20, [syrup]: 15 },
  'Trà sữa socola': { [tea]: 8, [milk]: 100, [condensed]: 25, 'Bột ca cao': 12 },
  'Sinh tố chuối': { 'Chuối': 120, [milk]: 60, [condensed]: 20 },
  'Sinh tố dưa hấu': { 'Dưa hấu': 180, [syrup]: 15 },
  'Sinh tố mít': { 'Mít': 120, [milk]: 60, [condensed]: 20 },
  'Sinh tố xoài': { 'Xoài': 130, [milk]: 60, [condensed]: 20 },
  'Sinh tố kiwi': { 'Kiwi': 120, [milk]: 60, [condensed]: 20 },
  'Sinh tố mãng cầu': { 'Mãng cầu': 130, [milk]: 60, [condensed]: 25 },
  'Sinh tố việt quất': { 'Việt quất': 110, [milk]: 70, [condensed]: 20 },
  'Sinh tố dâu': { 'Dâu': 130, [milk]: 60, [condensed]: 20 },
  'Sinh tố bơ': { 'Bơ': 100, [condensed]: 25 },
  'Nước ép chanh dây': { 'Chanh dây': 100, [syrup]: 20 },
  'Nước ép đào': { 'Đào': 200 },
  'Nước ép táo': { 'Táo': 210 },
  'Nước ép cam': { 'Cam': 200 },
};

const largePortions = {
  'Cà phê sữa': { [coffee]: 24, [condensed]: 40 },
  'Cà phê đen': { [coffee]: 24 },
  'Trà đào': { [tea]: 10, 'Siro đào': 35 },
  'Sinh tố bơ': { 'Bơ': 140, [condensed]: 35 },
  'Nước ép cam': { 'Cam': 250 },
};

function recipesFor(name, stock, sizes = ['M', 'L']) {
  const base = portions[name];
  if (!base) throw new Error(`Chưa có công thức mẫu cho ${name}`);
  const byName = new Map(stock.map(item => [item.name, item]));
  return [...new Set(sizes.length ? sizes : [''])].map(size => {
    const overrides = size === 'L' ? largePortions[name] : undefined;
    const scale = size === 'S' ? 0.8 : size === 'L' ? 1.25 : 1;
    return {
      size,
      ingredients: Object.entries(base).map(([ingredient, amount]) => {
        const record = byName.get(ingredient);
        const sample = ingredients.find(item => item.name === ingredient);
        if (!record || record.unit !== sample.unit) throw new Error(`Kiểm tra đơn vị và tồn kho của ${ingredient}`);
        return {
          ingredient: String(record._id),
          amount: overrides?.[ingredient] ?? Number((amount * scale).toFixed(2)),
        };
      }),
    };
  });
}

function categoryFor(name) {
  if (name === 'Bạc xỉu') return 'Cà phê';
  return ['Cà phê', 'Trà', 'Sinh tố', 'Nước ép'].find(category => name.startsWith(category));
}

module.exports = { ingredients, recipesFor, categoryFor };
