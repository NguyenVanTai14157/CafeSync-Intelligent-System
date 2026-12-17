import { Button, InputNumber, Select, Space, Typography } from "antd";

export function recipeSizes(sizes) {
  return sizes?.length ? [...new Set(sizes)] : [""];
}

export default function ProductRecipeFields({ value = [], onChange, sizes, ingredients }) {
  const options = ingredients.map(item => ({ label: item.name, value: item._id }));
  const units = new Map(ingredients.map(item => [item._id, item.unit]));

  function changeRows(size, ingredients) {
    onChange([...value.filter(recipe => recipe.size !== size), { size, ingredients }]);
  }

  return (
    <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
      {recipeSizes(sizes).map(size => {
        const rows = value.find(recipe => recipe.size === size)?.ingredients || [];
        return (
          <Space key={size} direction="vertical" style={{ width: "100%" }}>
            <Typography.Text strong>{size ? `Size ${size}` : "Mặc định"}</Typography.Text>
            {rows.map((row, index) => (
              <div key={index} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 125px auto", gap: 8 }}>
                <Select
                  aria-label="Nguyên liệu"
                  placeholder="Chọn nguyên liệu"
                  value={row.ingredient}
                  options={options.filter(option => option.value === row.ingredient
                    || !rows.some(other => other.ingredient === option.value))}
                  onChange={ingredient => changeRows(size, rows.map((item, i) => i === index ? { ...item, ingredient } : item))}
                  showSearch
                  optionFilterProp="label"
                />
                <InputNumber
                  aria-label="Lượng nguyên liệu mỗi ly"
                  placeholder="Lượng dùng"
                  value={row.amount}
                  suffix={units.get(row.ingredient)}
                  onChange={amount => changeRows(size, rows.map((item, i) => i === index ? { ...item, amount } : item))}
                  style={{ width: "100%" }}
                />
                <Button onClick={() => changeRows(size, rows.filter((_, i) => i !== index))}>Bỏ</Button>
              </div>
            ))}
            <Button disabled={rows.length >= ingredients.length}
              onClick={() => changeRows(size, [...rows, {}])}>Thêm nguyên liệu</Button>
          </Space>
        );
      })}
    </Space>
  );
}
