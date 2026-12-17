import { App, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from "antd";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import axiosClient from "../services/axiosClient";

const validDecimal = value => Number.isFinite(value) && Number(value.toFixed(6)) === value;
const quantity = value => Number(value || 0).toLocaleString("vi-VN", { maximumFractionDigits: 6 });
// So khớp không phân biệt hoa thường và dấu tiếng Việt (vd: "ca phe" khớp "Cà phê").
const searchKey = text => String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().trim();
const receiptTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "Asia/Ho_Chi_Minh",
});
const receiptColumns = [
  { title: "Thời gian nhập", dataIndex: "receivedAt", render: value => receiptTime.format(new Date(value)) },
  { title: "Nguyên liệu", dataIndex: "ingredientName" },
  { title: "Đơn vị", dataIndex: "unit" },
  { title: "Số lượng nhập", dataIndex: "amount", render: quantity },
  { title: "Tồn sau khi nhập", dataIndex: "quantityAfter", render: quantity },
];

export default function IngredientPage() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [receiptPage, setReceiptPage] = useState(1);
  const [keyword, setKeyword] = useState("");
  const [tablePage, setTablePage] = useState(1);
  const { data: ingredients = [], refetch: reload, isFetching: loading, isError: error } = useQuery({
    queryKey: ["ingredients"],
    queryFn: async () => (await axiosClient.get("/ingredients")).data,
  });
  const receipts = useQuery({
    queryKey: ["ingredient-receipts", receiptPage],
    queryFn: async () => (await axiosClient.get("/ingredients/receipts", { params: { page: receiptPage } })).data,
    placeholderData: keepPreviousData,
  });
  const visibleIngredients = useMemo(() => {
    const key = searchKey(keyword);
    return key ? ingredients.filter(item => searchKey(item.name).includes(key)) : ingredients;
  }, [ingredients, keyword]);
  const [dialog, setDialog] = useState(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const receiving = dialog === "receive";

  async function save(values) {
    if (!dialog || saving) return;
    setSaving(true);
    try {
      if (receiving) {
        await axiosClient.post(`/ingredients/${values.ingredient}/receipts`, { amount: values.amount });
        setReceiptPage(1);
        await queryClient.invalidateQueries({ queryKey: ["ingredient-receipts"] });
      } else {
        await axiosClient.post("/ingredients", {
          ...values,
          name: values.name.trim(),
          unit: values.unit.trim(),
          quantity: values.quantity ?? 0,
          minStock: values.minStock ?? 0,
        });
      }
      await reload();
      setDialog(null);
      message.success(receiving ? "Đã nhập kho" : "Đã thêm nguyên liệu");
    } catch (err) {
      message.error(err.response?.data?.message || "Không lưu được nguyên liệu");
    } finally {
      setSaving(false);
    }
  }

  const columns = [
    { title: "Nguyên liệu", dataIndex: "name" },
    { title: "Đơn vị", dataIndex: "unit" },
    { title: "Tồn kho", dataIndex: "quantity", render: quantity },
    { title: "Đang giữ", dataIndex: "reserved", render: quantity },
    {
      title: "Khả dụng",
      render: (_, item) => {
        const available = Number(((item.quantity || 0) - (item.reserved || 0)).toFixed(6));
        const minStock = Number(item.minStock || 0);
        return (
          <Space size={6}>
            <span>{quantity(available)}</span>
            {available <= 0 && <Tag color="red">Hết hàng</Tag>}
            {available > 0 && minStock > 0 && available <= minStock && <Tag color="orange">Sắp hết</Tag>}
          </Space>
        );
      },
    },
    { title: "Ngưỡng tồn", dataIndex: "minStock", render: quantity },
    {
      title: "Thao tác",
      render: (_, item) => (
        <Popconfirm title={`Xóa ${item.name} khỏi danh sách kho?`} okText="Xóa" cancelText="Hủy"
          onConfirm={async () => {
            try {
              await axiosClient.delete(`/ingredients/${item._id}`);
              await reload();
              message.success("Đã xóa nguyên liệu");
            } catch (error) {
              message.error(error.response?.data?.message || "Không xóa được nguyên liệu.");
            }
          }}>
          <Button type="link" danger>Xóa</Button>
        </Popconfirm>
      ),
    },
  ];
  const required = [{ required: true, message: "Vui lòng nhập thông tin" }];
  const requiredText = [{ required: true, whitespace: true, message: "Vui lòng nhập thông tin" }];
  const positiveAmountRule = {
    validator: (_, value) => {
      if (value === undefined || value === null || value === "") return Promise.resolve();
      if (typeof value === "number" && validDecimal(value) && value >= 0.000001) return Promise.resolve();
      return Promise.reject(new Error("Lượng nhập phải lớn hơn 0 (tối đa 6 chữ số thập phân)."));
    },
  };
  const nonNegativeAmountRule = {
    validator: (_, value) => {
      if (value === undefined || value === null || value === "") return Promise.resolve();
      if (typeof value === "number" && validDecimal(value) && (value === 0 || value >= 0.000001)) return Promise.resolve();
      return Promise.reject(new Error("Số lượng không được âm (tối đa 6 chữ số thập phân)."));
    },
  };
  return (
    <section className="modern-card">
      <header style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        flexWrap: "wrap", gap: 12, marginBottom: 20,
      }}>
        <Typography.Title level={2} style={{ margin: 0 }}>Nguyên vật liệu</Typography.Title>
        <Space wrap style={{ marginLeft: "auto" }}>
          <Button type="primary" onClick={() => setDialog("create")}>Tạo nguyên liệu</Button>
          <Button disabled={!ingredients.length} onClick={() => setDialog("receive")}>Nhập kho</Button>
        </Space>
      </header>
      {error && (
        <Space wrap style={{ marginBottom: 12 }}>
          <Typography.Text type="danger">Không tải được kho nguyên liệu.</Typography.Text>
          <Button onClick={() => reload()} loading={loading}>Thử lại</Button>
        </Space>
      )}
      <Input.Search
        allowClear
        aria-label="Tìm nguyên liệu"
        placeholder="Tìm nguyên liệu theo tên..."
        value={keyword}
        onChange={event => { setKeyword(event.target.value); setTablePage(1); }}
        style={{ maxWidth: 360, marginBottom: 12 }}
      />
      <Table rowKey="_id" columns={columns} dataSource={visibleIngredients} loading={loading}
        locale={{ emptyText: error ? "Chưa tải được dữ liệu" : keyword.trim() ? "Không tìm thấy nguyên liệu phù hợp" : "Kho chưa có nguyên liệu" }}
        size="small" scroll={{ x: 640 }}
        pagination={{ pageSize: 6, current: tablePage, onChange: setTablePage, showSizeChanger: false }} />
      <section style={{ marginTop: 24 }}>
        <Typography.Title level={3}>Lịch sử nhập kho</Typography.Title>
        {receipts.isError && (
          <Space wrap style={{ marginBottom: 12 }}>
            <Typography.Text type="danger">Không tải được lịch sử nhập kho.</Typography.Text>
            <Button onClick={() => receipts.refetch()} loading={receipts.isFetching}>Thử lại</Button>
          </Space>
        )}
        <Table rowKey="_id" columns={receiptColumns} dataSource={receipts.data?.items ?? []}
          loading={receipts.isFetching} size="small" scroll={{ x: 640 }}
          locale={{ emptyText: receipts.isError ? "Chưa tải được dữ liệu" : "Chưa có lần nhập kho nào được ghi nhận" }}
          pagination={{
            current: receiptPage,
            pageSize: receipts.data?.pageSize ?? 10,
            total: receipts.data?.total ?? 0,
            onChange: setReceiptPage,
            showSizeChanger: false,
          }} />
      </section>
      <Modal
        open={dialog !== null}
        title={receiving ? "Nhập kho" : "Tạo nguyên liệu"}
        okText={receiving ? "Xác nhận nhập kho" : "Lưu nguyên liệu"}
        cancelText="Hủy"
        onOk={() => form.submit()}
        onCancel={() => { if (!saving) setDialog(null); }}
        cancelButtonProps={{ disabled: saving }}
        closable={!saving}
        confirmLoading={saving}
        destroyOnHidden
      >
        <Form form={form} disabled={saving} clearOnDestroy layout="vertical" onFinish={save}>
          {receiving ? (
            <>
              <Form.Item name="ingredient" label="Nguyên liệu" rules={required}>
                <Select showSearch optionFilterProp="label"
                  options={ingredients.map(item => ({ label: `${item.name} (${item.unit})`, value: item._id }))} />
              </Form.Item>
              <Form.Item name="amount" label="Số lượng nhập" rules={[...required, positiveAmountRule]}>
                <InputNumber style={{ width: "100%" }} />
              </Form.Item>
            </>
          ) : (
            <>
              <Form.Item name="name" label="Tên nguyên liệu" rules={requiredText}><Input /></Form.Item>
              <Form.Item name="unit" label="Đơn vị" rules={requiredText}><Input placeholder="g, ml, chai..." /></Form.Item>
              <Form.Item name="quantity" label="Tồn ban đầu" rules={[nonNegativeAmountRule]}><InputNumber style={{ width: "100%" }} /></Form.Item>
              <Form.Item name="minStock" label="Ngưỡng tồn thấp" rules={[nonNegativeAmountRule]}><InputNumber style={{ width: "100%" }} /></Form.Item>
            </>
          )}
        </Form>
      </Modal>
    </section>
  );
}
