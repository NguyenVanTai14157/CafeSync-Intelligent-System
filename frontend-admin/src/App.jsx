import { App as AntdApp, ConfigProvider, theme } from "antd";
import LoginPage from "./pages/LoginPage";
import RequireAuth from "./components/RequireAuth";
import RequireAdmin from "./components/RequireAdmin";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import WelcomePage from "./pages/WelcomePage";
import AdminLayout from "./layouts/AdminLayout";
import CategoryPage from "./pages/CategoryPage";
import ProductPage from "./pages/ProductPage";
import IngredientPage from "./pages/IngredientPage";
import UserManagementPage from "./pages/User";
import OrderManagementPage from "./pages/OrderManagementPage";
import RevenueReportPage from "./pages/RevenueReportPage";
import POSPage from "./pages/POSPage";
import ProfilePage from "./pages/ProfilePage";
import TableManagementPage from "./pages/TableManagementPage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// ⚡ Cấu hình React Query - Cache 60s, giữ data 5 phút
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,        // Data "tươi" trong 60s, không gọi API lại
      gcTime: 5 * 60 * 1000,       // Giữ cache 5 phút kể cả khi rời trang
      refetchOnWindowFocus: true,   // Tự cập nhật khi quay lại tab
      retry: 1,                     // Thử lại 1 lần nếu lỗi
    },
  },
});

const affectedQueries = {
  orders: [['orders'], ['dashboard-orders'], ['pending-orders'], ['dashboard', 'operations'], ['operations'], ['ingredients']],
  users: [['dashboard', 'admin']],
  products: [['products'], ['operations']],
  ingredients: [['ingredients'], ['ingredient-receipts']],
  categories: [['products'], ['operations']],
  toppings: [['products']],
  tables: [['tables'], ['operations']],
  'table-status': [['operations']],
  reports: [['dashboard', 'operations'], ['operations']],
};
const changedResources = new Set();
let refreshTimer;
const refreshQueries = event => {
  const resource = event.detail?.resource || 'all';
  if (resource === 'table-status') {
    // The socket updates the open table card. A later mount can reconcile any missed event.
    void queryClient.invalidateQueries({ queryKey: ['tables'], refetchType: 'none' });
  }
  changedResources.add(resource);
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    const refreshAll = changedResources.has('all') || changedResources.has('reconnect');
    const keys = [...changedResources].flatMap(resource => affectedQueries[resource] || []);
    changedResources.clear();
    refreshTimer = undefined;
    queryClient.invalidateQueries({ predicate: ({ queryKey }) => refreshAll ||
      keys.some(key => key.every((part, index) => queryKey[index] === part)) });
  }, 250);
};
window.addEventListener('serverDataChanged', refreshQueries);
if (import.meta.hot) import.meta.hot.dispose(() => {
  clearTimeout(refreshTimer);
  window.removeEventListener('serverDataChanged', refreshQueries);
});

function App() {
  return (
    <QueryClientProvider client={queryClient}>
    <ConfigProvider
      theme={{
        token: {
          colorPrimary: "#1677ff",
          borderRadius: 12,
          fontFamily: "'Inter', sans-serif",
          colorBgContainer: "#ffffff",
          colorBgLayout: "#f1f5f9",
          boxShadow: "0 8px 32px 0 rgba(31, 38, 135, 0.07)",
        },
        components: {
          Button: {
            borderRadius: 8,
            controlHeight: 40,
            fontWeight: 500,
          },
          Table: {
            borderRadius: 12,
            headerBg: "rgba(250, 250, 250, 0.5)",
            headerColor: "#475569",
          },
          Card: {
            borderRadiusLG: 16,
          },
          Menu: {
            itemBg: "transparent",
            itemSelectedBg: "rgba(22, 119, 255, 0.1)",
            itemActiveBg: "rgba(22, 119, 255, 0.05)",
          }
        }
      }}
    >
      <AntdApp>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />

          <Route
            path="/*"
            element={
              <RequireAuth>
                <AdminLayout>
                  <Routes>
                    {/* --- CHỨC NĂNG DÙNG CHUNG --- */}
                    <Route path="/" element={<WelcomePage />} />
                    <Route path="/orders" element={<OrderManagementPage />} />
                    <Route path="/tables" element={<TableManagementPage />} />
                    <Route path="/pos" element={<POSPage />} /> {/* 👈 Route cho Nhân viên/POS */}
                    <Route path="/profile" element={<ProfilePage />} />

                    {/* --- CHỨC NĂNG CHỈ ADMIN --- */}
                    <Route path="/CategoryPage" element={<RequireAdmin><CategoryPage /></RequireAdmin>} />
                    <Route path="/users" element={<RequireAdmin><UserManagementPage /></RequireAdmin>} />
                    <Route path="/products" element={<RequireAdmin><ProductPage /></RequireAdmin>} />
                    <Route path="/ingredients" element={<RequireAdmin><IngredientPage /></RequireAdmin>} />
                    <Route path="/reports" element={<RequireAdmin><RevenueReportPage /></RequireAdmin>} />
                  </Routes>
                </AdminLayout>
              </RequireAuth>
            }
          />
        </Routes>
      </BrowserRouter>
      </AntdApp>
    </ConfigProvider>
    </QueryClientProvider>
  );
}


export default App;
