import { useState, useEffect, useRef } from "react";
import { App, Layout, ConfigProvider } from "antd";
import '../cafe-theme.css';
import Sidebar from "../components/Sidebar";
import Header from "../components/Header";
import { useQuery } from '@tanstack/react-query';
import axiosClient from '../services/axiosClient';

const { Content } = Layout;

const AdminLayout = ({ children }) => {
  const { notification } = App.useApp();
  const [collapsed, setCollapsed] = useState(false);
  const previousCount = useRef(null);
  const { data: pendingCount } = useQuery({
    queryKey: ['pending-orders'],
    queryFn: async ({ signal }) => (await axiosClient.get('/reports/pending-orders', { signal })).data.pendingOrdersCount,
    refetchInterval: 60000,
  });

  useEffect(() => {
    if (typeof pendingCount !== 'number') return;
    if (previousCount.current !== null && pendingCount > previousCount.current) {
      notification.info({
        title: 'Có đơn hàng mới!',
        description: `Bạn có ${pendingCount} đơn hàng đang chờ pha chế.`,
        placement: 'topRight',
        duration: 5,
      });
    }
    previousCount.current = pendingCount;
  }, [pendingCount, notification]);

  return (
    <ConfigProvider theme={{ token: { colorPrimary: '#795c43', colorInfo: '#795c43', colorSuccess: '#587b68', colorText: '#302e2a', colorTextSecondary: '#827d73', colorBgLayout: '#f5f3ee', colorBorder: '#e5e0d7', borderRadius: 10, fontFamily: 'Inter, Segoe UI, system-ui, sans-serif' } }}>
    <Layout className="cafe-admin" style={{ minHeight: "100vh" }}>
      <Sidebar collapsed={collapsed} />
      <Layout>
        <Header collapsed={collapsed} setCollapsed={setCollapsed} />
        <Content
          style={{
            margin: "88px 24px 24px",
            padding: 0,
            minHeight: "calc(100vh - 120px)",
            background: "transparent",
            borderRadius: 16,
            marginLeft: collapsed ? 104 : 244,
            transition: "all 0.2s",
            boxShadow: "none",
            border: "none"
          }}
        >
          {children}
        </Content>
      </Layout>
    </Layout>
    </ConfigProvider>
  );
};

export default AdminLayout;
