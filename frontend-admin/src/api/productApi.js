import axiosClient from "../services/axiosClient";

// lấy sản phẩm theo category
export const getProductsByCategory = async (categoryId) => {
  const res = await axiosClient.get(`/products?category=${categoryId}`);
  return res.data;
};

// lấy danh sách món
export const getProducts = () => axiosClient.get("/products");

// thêm món
export const createProduct = (data) => axiosClient.post("/products", data);

// update món
export const updateProduct = (id, data) =>
  axiosClient.put(`/products/${id}`, data);

// xóa món
export const deleteProduct = (id) =>
  axiosClient.delete(`/products/${id}`);

// upload ảnh
export const uploadImages = (formData) =>
  axiosClient.post("/products/upload", formData, {
    headers: { "Content-Type": undefined },
  });