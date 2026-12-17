import { useDataRevision } from '../utils/liveData';
import { useEffect, useState } from "react";
import {
  App,
  Table,
  Button,
  Modal,
  Form,
  Input,
  InputNumber,
  Upload,
  Typography,
  Tag,
  Select
} from "antd";
import { PlusOutlined, EditOutlined, DeleteOutlined, ShopOutlined } from "@ant-design/icons";
import { getCategories } from "../api/categoryApi";
import {
  getProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  uploadImages,
} from "../api/productApi";
import API_URL from "../config";
import axiosClient from '../services/axiosClient';
import { useQuery, useQueryClient } from "@tanstack/react-query";
import ProductRecipeFields, { recipeSizes } from "../components/ProductRecipeFields";

const { Title, Text } = Typography;

const removeAccents = (str) => {
  if (!str) return "";
  str = str.toLowerCase();
  str = str.replace(/à|á|ạ|ả|ã|â|ầ|ấ|ậ|ẩ|ẫ|ă|ằ|ắ|ặ|ẳ|ẵ/g, "a");
  str = str.replace(/è|é|ẹ|ẻ|ẽ|ê|ề|ế|ệ|ể|ễ/g, "e");
  str = str.replace(/ì|í|ị|ỉ|ĩ/g, "i");
  str = str.replace(/ò|ó|ọ|ỏ|õ|ô|ồ|ố|ộ|ổ|ỗ|ơ|ờ|ớ|ợ|ở|ỡ/g, "o");
  str = str.replace(/ù|ú|ụ|ủ|ũ|ư|ừ|ứ|ự|ử|ữ/g, "u");
  str = str.replace(/ỳ|ý|ỵ|ỷ|ỹ/g, "y");
  str = str.replace(/đ/g, "d");
  return str;
};

const ProductPage = () => {
  const revision = useDataRevision('catalog');
  const { message, modal } = App.useApp();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form] = Form.useForm();
  const selectedSizes = Form.useWatch("sizes", form);
  const [fileList, setFileList] = useState([]);
  const [categories, setCategories] = useState([]);
  const [toppings, setToppings] = useState([]);
  const [searchText, setSearchText] = useState("");
  const rqClient = useQueryClient();

  // ⚡ React Query: Cache danh sách sản phẩm
  const { data: productsRes } = useQuery({
    queryKey: ["products"],
    queryFn: () => getProducts(),
  });
  const products = productsRes?.data || [];
  const { data: ingredients = [], isFetching: loadingStock, isError: stockError } = useQuery({
    queryKey: ["ingredients"],
    queryFn: async () => (await axiosClient.get("/ingredients")).data,
    enabled: open,
  });

  useEffect(() => {
    getCategories().then(res => setCategories(Array.isArray(res) ? res : []));
    axiosClient.get('/toppings').then(res => setToppings(res.data))
      .catch(() => message.error('Không lấy được danh sách topping'));
  }, [revision, message]);

  // OPEN MODAL
  const openModal = (item = null) => {
    setEditing(item);
    setOpen(true);
    form.resetFields();
    setFileList([]);

    if (item) {
      form.setFieldsValue({
        ...item,
        category: item.category?._id || item.category,
        toppings: (item.toppings || []).map(t => t._id)
      });
    }
  };

  // UPLOAD IMAGE
  const handleUpload = async () => {
    const formData = new FormData();

    fileList.forEach((file) => {
      formData.append("images", file.originFileObj);
    });

    const res = await uploadImages(formData);
    return res.data.imageUrls;
  };

  // SUBMIT
  const handleOk = async () => {
    if (saving) return;
    const values = await form.validateFields();
    if (values.sizes?.length) {
      const cleanedSizes = values.sizes.map(s => (typeof s === "string" ? s.trim() : ""));
      if (cleanedSizes.some(s => !s) || new Set(cleanedSizes).size !== cleanedSizes.length) {
        form.setFields([{ name: "sizes", errors: ["Danh sách size không hợp lệ hoặc bị trùng."] }]);
        return;
      }
      values.sizes = cleanedSizes;
    }
    const sizes = recipeSizes(values.sizes);
    const recipes = (values.recipes || []).filter(recipe => sizes.includes(recipe.size));
    if (!editing || editing.recipes?.length || recipes.some(recipe => recipe.ingredients.length)) {
      const valid = sizes.every(size => {
        const rows = recipes.find(recipe => recipe.size === size)?.ingredients;
        if (!rows?.length) return false;
        const ids = new Set();
        return rows.every(row => {
          if (!row.ingredient || ids.has(row.ingredient)) return false;
          ids.add(row.ingredient);
          return Number.isFinite(row.amount) && row.amount >= 0.000001 && Number(row.amount.toFixed(6)) === row.amount;
        });
      });
      if (!valid) {
        form.setFields([{ name: "recipes", errors: ["Mỗi size cần ít nhất một nguyên liệu và lượng dùng lớn hơn 0."] }]);
        return;
      }
      values.recipes = recipes;
    } else {
      delete values.recipes;
    }

    setSaving(true);
    try {
      let imageUrls = [];

      if (fileList.length > 0) {
        imageUrls = await handleUpload();
      }

      const payload = {
        ...values,
        image: imageUrls[0] || editing?.image,
      };

      if (editing) {
        await updateProduct(editing._id, payload);
        message.success("Cập nhật món thành công");
      } else {
        await createProduct(payload);
        message.success("Thêm món thành công");
      }

      setOpen(false);
      rqClient.invalidateQueries({ queryKey: ["products"] });
      rqClient.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (error) {
      message.error(error.response?.data?.message || "Không lưu được món.");
    } finally {
      setSaving(false);
    }
  };

  // DELETE
  const handleDelete = async (id) => {
    modal.confirm({
      title: "Bạn có chắc muốn xóa món này?",
      okText: "Xóa",
      okType: "danger",
      cancelText: "Hủy",
      onOk: async () => {
        await deleteProduct(id);
        message.success("Xóa thành công");
        rqClient.invalidateQueries({ queryKey: ["products"] });
        rqClient.invalidateQueries({ queryKey: ["dashboard"] });
      },
    });
  };

  const columns = [
    {
      title: "Hình ảnh",
      dataIndex: "image",
      width: 100,
      render: (img) => (
        <div style={{ 
          width: 60, 
          height: 60, 
          borderRadius: 12, 
          overflow: 'hidden',
          boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
          border: '2px solid #fff',
          background: '#f8fafc',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 10,
          color: '#94a3b8',
          textAlign: 'center'
        }}>
          {img ? (
            <img
              src={`${API_URL}/images/${img}`}
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
            />
          ) : "Chưa có ảnh"}
        </div>
      ),
    },
    { 
      title: "Tên món", 
      dataIndex: "name",
      render: (text, product) => (
        <div>
          <Text strong style={{ fontSize: 15 }}>{text}</Text>
          {!product.recipes?.length && (
            <Text type="warning" style={{ display: "block" }}>Chưa có công thức</Text>
          )}
        </div>
      )
    },
    { 
      title: "Giá bán", 
      dataIndex: "price",
      render: (v) => <Text style={{ color: "#059669", fontWeight: 600 }}>{v?.toLocaleString("vi-VN")} ₫</Text>
    },
    {
      title: "Danh mục",
      dataIndex: "category",
      render: (cat) => <Tag color="blue" style={{ borderRadius: 6 }}>{cat?.name || "Chưa phân loại"}</Tag>
    },
    {
      title: "Thao tác",
      key: "actions",
      width: 150,
      render: (_, record) => (
        <div style={{ display: "flex", gap: 12 }}>
          <Button 
            type="text"
            icon={<EditOutlined style={{ color: "#1677ff" }} />} 
            onClick={() => openModal(record)}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(22, 119, 255, 0.05)' }}
          />
          <Button 
            type="text" 
            danger 
            icon={<DeleteOutlined />}
            onClick={() => handleDelete(record._id)}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255, 77, 79, 0.05)' }}
          />
        </div>
      ),
    },
  ];

  const filteredProducts = products.filter((product) => {
    const productName = removeAccents(product.name);
    const searchKeyword = removeAccents(searchText).trim();
    return productName.includes(searchKeyword);
  });

  return (
    <div className="modern-card animated-fade-in">
      <div style={{ marginBottom: 24, display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{ 
          width: 48, 
          height: 48, 
          borderRadius: 12, 
          background: "linear-gradient(135deg, #722ed1 0%, #391085 100%)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 24,
          boxShadow: "0 4px 12px rgba(114, 46, 209, 0.2)"
        }}>☕</div>
        <div>
          <Title level={2} style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>Quản lý món uống</Title>
          <Text type="secondary">Quản lý thực đơn, giá cả và các tùy chọn món ăn</Text>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 24, gap: 16 }}>
        <Button
          type="primary"
          size="large"
          icon={<PlusOutlined />}
          onClick={() => openModal()}
          style={{ height: 48, padding: "0 24px", borderRadius: 10, background: "#722ed1" }}
        >
          Thêm món mới
        </Button>
        <Input.Search
          placeholder="Tìm kiếm món theo tên..."
          allowClear
          size="large"
          onChange={(e) => setSearchText(e.target.value)}
          style={{ width: 350 }}
          className="search-input-modern"
        />
      </div>
      
      <Table 
        rowKey="_id" 
        dataSource={filteredProducts} 
        columns={columns}
        pagination={{ 
          pageSize: 6,
          showTotal: (total) => `Tổng cộng ${total} món`,
          placement: ["bottomRight"]
        }}
      />
      
      <style>{`
        .animated-fade-in {
          animation: fadeIn 0.5s ease-out;
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .search-input-modern .ant-input-affix-wrapper {
          border-radius: 10px !important;
          background: #f8fafc !important;
          border: 1px solid #e2e8f0 !important;
        }
        .search-input-modern .ant-input-affix-wrapper-focused {
          background: #fff !important;
          box-shadow: 0 0 0 2px rgba(114, 46, 209, 0.1) !important;
        }
      `}</style>

      {/* MODAL */}
      <Modal
        open={open}
        onCancel={() => setOpen(false)}
        onOk={handleOk}
        confirmLoading={saving}
        centered
        styles={{ body: { maxHeight: "75vh", overflowY: "auto" } }}
        title={editing ? "Sửa món" : "Thêm món"}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label="Tên món"
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>

          <Form.Item
            name="price"
            label="Giá"
            rules={[{ required: true }]}
          >
            <InputNumber style={{ width: "100%" }} />
          </Form.Item>

          <Form.Item
            name="category"
            label="Danh mục"
            rules={[{ required: true, message: "Vui lòng chọn danh mục" }]}
          >
            <Select
              placeholder="Chọn danh mục"
              options={categories.map(cat => ({
                label: cat.name,
                value: cat._id
              }))}
            />
          </Form.Item>

          <Form.Item name="sizes" label="Size">
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="Nhập hoặc chọn size, ví dụ: S, M, L"
              options={[
                { label: "S", value: "S" },
                { label: "M", value: "M" },
                { label: "L", value: "L" }
              ]}
            />
          </Form.Item>

          <Form.Item name="recipes" label="Công thức nguyên liệu mỗi ly" required={!editing || Boolean(editing.recipes?.length)}>
            <ProductRecipeFields sizes={selectedSizes} ingredients={ingredients} />
          </Form.Item>
          {stockError && <Text type="danger">Không tải được kho nguyên liệu.</Text>}
          {!loadingStock && !stockError && !ingredients.length && (
            <Text type="secondary">Thêm nguyên liệu ở mục Nguyên vật liệu trong menu để lập công thức.</Text>
          )}

          <Form.Item name="toppings" label="Topping">
            <Select
              mode="multiple"
              style={{ width: '100%' }}
              placeholder="Chọn topping cho món"
              options={toppings.map(t => ({ label: `${t.name} (+${t.price.toLocaleString()}đ)`, value: t._id }))}
            />
          </Form.Item>

          <Form.Item name="sugarOptions" label="Mức đường">
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="Nhập hoặc chọn mức đường"
              options={[
                { label: "0%", value: "0%" },
                { label: "30%", value: "30%" },
                { label: "50%", value: "50%" },
                { label: "70%", value: "70%" },
                { label: "100%", value: "100%" }
              ]}
            />
          </Form.Item>

          <Form.Item name="iceOptions" label="Mức đá">
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="Nhập hoặc chọn mức đá"
              options={[
                { label: "0%", value: "0%" },
                { label: "30%", value: "30%" },
                { label: "50%", value: "50%" },
                { label: "70%", value: "70%" },
                { label: "100%", value: "100%" }
              ]}
            />
          </Form.Item>

          {/* UPLOAD */}
          <Upload
            listType="picture-card"
            fileList={fileList}
            beforeUpload={() => false}
            onChange={({ fileList }) => setFileList(fileList)}
          >
            + Upload
          </Upload>
        </Form>
      </Modal>
    </div>
  );
};

export default ProductPage;
