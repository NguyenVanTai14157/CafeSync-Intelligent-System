import { useEffect, useState } from "react";
import { Alert, App, Table, Typography, Tag, Button, Input, Tabs, Badge } from "antd";
import axiosClient from '../services/axiosClient';
import { useQuery, useQueryClient } from "@tanstack/react-query";

const { Title, Text } = Typography;

const OrderManagementPage = () => {
  const { message } = App.useApp();
  const [activeTab, setActiveTab] = useState("active");
  const [busy, setBusy] = useState({});
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const rqClient = useQueryClient();
  const pageSize = 10;
  const paged = activeTab === 'history' || activeTab === 'all';

  const activeOrders = useQuery({
    queryKey: ['orders', 'active'],
    queryFn: async ({ signal }) => (await axiosClient.get('/orders/management', { signal })).data,
    enabled: !paged,
    refetchInterval: 30000,
  });
  const pagedOrders = useQuery({
    queryKey: ['orders', activeTab, page, search],
    queryFn: async ({ signal }) => (await axiosClient.get('/orders/management', {
      params: { view: activeTab, page, pageSize, search }, signal,
    })).data,
    enabled: paged,
  });

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(searchText.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [searchText]);

  const query = paged ? pagedOrders : activeOrders;
  const total = pagedOrders.data?.total;
  const lastPage = total === undefined ? page : Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (paged && page > lastPage) setPage(lastPage);
  }, [paged, page, lastPage]);

  const matchesTab = (order, tab) => {
    if (tab === 'waiting') return order.status === 'Chờ pha chế';
    if (tab === 'making') return order.status === 'Đang pha chế';
    return ['Chờ pha chế', 'Đang pha chế'].includes(order.status);
  };
  const tabs = [['active','Đang phục vụ'],['waiting','Chờ pha chế'],['making','Đang làm'],['history','Lịch sử hoàn thành'],['all','Tất cả']];
  const queue = activeOrders.data?.items || [];
  const filteredOrders = paged ? (pagedOrders.data?.items || []) : queue.filter(o =>
    matchesTab(o, activeTab) && o.orderID?.toLowerCase().includes(searchText.trim().toLowerCase()));
  const advance = async (order) => {
    if (busy[order._id]) return;
    setBusy(old => ({ ...old, [order._id]: true }));
    try {
      const status = order.status === 'Chờ pha chế' ? 'Đang pha chế' : 'Hoàn thành';
      const { data } = await axiosClient.put('/orders/' + order._id + '/status', { status });
      rqClient.setQueryData(['orders', 'active'], current => {
        if (!current) return current;
        const items = current.items.map(o => o._id === data._id ? data : o).filter(o => matchesTab(o, 'active'));
        return { items, total: items.length };
      });
      message.success('Đã cập nhật trạng thái');
    } catch (error) {
      message.error(error.response?.data?.message || 'Cập nhật thất bại');
      rqClient.invalidateQueries({ queryKey: ['orders'] });
    } finally { setBusy(old => ({ ...old, [order._id]: false })); }
  };


  const columns = [
    { 
      title: "Thông tin Đơn hàng", 
      key: "orderInfo",
      width: 250,
      render: (_, record) => (
        <div>
          <div style={{ fontWeight: 700, fontSize: 15, color: "#1e293b", display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ color: '#1677ff' }}>#</span>{record.orderID}
          </div>
          <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
            {new Date(record.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })} • {new Date(record.createdAt).toLocaleDateString("vi-VN")}
          </div>
          <div style={{ marginTop: 8 }}>
            {record.tableNumber ? (
              <Tag color="gold" style={{ borderRadius: 6, fontWeight: 600 }}>Bàn {record.tableNumber}</Tag>
            ) : (
              <Tag style={{ borderRadius: 6 }}>{record.location || "Mang về"}</Tag>
            )}
          </div>
        </div>
      )
    },
    {
      title: "Khách hàng",
      dataIndex: "customerName",
      key: "customerName",
      render: (text) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Text strong>{text || "Khách vãn lai"}</Text>
        </div>
      )
    },
    {
      title: "Chi tiết Sản phẩm",
      dataIndex: "items",
      key: "items",
      render: (items) => (
        <div style={{ maxWidth: 400 }}>
          {items.map((item, idx) => (
            <div key={idx} style={{ 
              padding: '8px 12px', 
              background: '#f8fafc', 
              borderRadius: 8, 
              marginBottom: idx === items.length - 1 ? 0 : 8,
              border: '1px solid #f1f5f9'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>{item.name} <span style={{ color: '#64748b', fontWeight: 400 }}>x{item.quantity}</span></span>
                <span style={{ color: "#059669", fontWeight: 700, fontSize: 13 }}>{item.price.toLocaleString("vi-VN")}₫</span>
              </div>
              <div style={{ color: "#64748b", fontSize: 12, marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
                {item.options?.size && <span><b>Size:</b> {item.options.size}</span>}
                {item.options?.sugar && <span><b>Đường:</b> {item.options.sugar}</span>}
                {item.options?.ice && <span><b>Đá:</b> {item.options.ice}</span>}
                {item.options?.toppings?.length > 0 && <span><b>Topping:</b> {item.options.toppings.join(", ")}</span>}
                {item.note && <span style={{ color: '#dc2626' }}><b>Ghi chú:</b> {item.note}</span>}
              </div>
            </div>
          ))}
        </div>
      )
    },
    {
      title: "Thanh toán",
      key: "payment",
      render: (_, record) => (
        <div>
          <div style={{ fontSize: 16, fontWeight: 800, color: "#059669" }}>{record.totalPrice.toLocaleString("vi-VN")} ₫</div>
          <div style={{ fontSize: 11, color: '#64748b', marginTop: 4, textTransform: 'uppercase', fontWeight: 600 }}>{record.paymentMethod || "Tiền mặt"}</div>
        </div>
      ),
    },
    {
      title: "Trạng thái",
      dataIndex: "status",
      key: "status",
      render: (status) => {
        const config = {
          "Chờ pha chế": { color: "orange", label: "Chờ pha chế" },
          "Đang pha chế": { color: "blue", label: "Đang pha chế" },
          "Hoàn thành": { color: "cyan", label: "Hoàn thành" },
          "Đã thanh toán": { color: "green", label: "Đã thanh toán" },
        };
        const c = config[status] || { color: "default", label: status };
        return <Tag color={c.color} style={{ borderRadius: 6, padding: '2px 12px', fontWeight: 600 }}>{c.label.toUpperCase()}</Tag>
      },
    },
    {
      title: "Thao tác",
      key: "actions",
      width: 180,
      render: (_, order) => order.paymentStatus === 'paid' && ['Chờ pha chế','Đang pha chế'].includes(order.status)
        ? <Button type="primary" loading={busy[order._id]} onClick={() => advance(order)}>{order.status === 'Chờ pha chế' ? 'Bắt đầu làm' : 'Hoàn thành'}</Button>
        : <Text type="secondary">{order.status === 'Hoàn thành' ? 'Đã hoàn thành' : 'Không có thao tác'}</Text>,
    },
  ];

  return (
    <div className="modern-card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 32, flexWrap: 'wrap', gap: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div>
            <Title level={2} style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>Điều phối pha chế</Title>
            <Text type="secondary">Chỉ đơn đã thanh toán được đưa vào hàng đợi pha chế</Text>
          </div>
        </div>
        
        <Input
          placeholder="Tìm theo mã đơn (vd: CS123)..."
          size="large"
          maxLength={64}
          onChange={(e) => setSearchText(e.target.value)}
          style={{ width: 350 }}
          className="search-input-modern"
        />
      </div>

      <Tabs activeKey={activeTab} onChange={key => { setActiveTab(key); setPage(1); }} items={tabs.map(([key,label]) => ({
        key,
        label: <span>{label} {['history', 'all'].includes(key) ? (key === activeTab && total !== undefined && <Badge count={total} showZero overflowCount={99999} />) :
          (activeOrders.data && <Badge count={queue.filter(o => matchesTab(o, key)).length} showZero />)}</span>,
      }))} />
      {query.isError && <Alert type="error" message="Không tải được danh sách đơn hàng." action={<Button onClick={() => query.refetch()}>Thử lại</Button>} />}
      <Table
        dataSource={filteredOrders}
        columns={columns}
        rowKey="_id"
        loading={query.isLoading}
        locale={{ emptyText: 'Không có đơn hàng' }}
        pagination={{ 
          pageSize,
          showSizeChanger: false,
          ...(paged ? { current: page, total: total ?? 0, onChange: setPage } : {}),
          showTotal: (total) => `Tổng cộng ${total} đơn hàng`,
          placement: ["bottomRight"]
        }}
        className="modern-table"
      />
      <style>{`
        .search-input-modern .ant-input-affix-wrapper {
          border-radius: 10px !important;
          background: #f8fafc !important;
          border: 1px solid #e2e8f0 !important;
        }
        .search-input-modern .ant-input-affix-wrapper-focused {
          background: #fff !important;
          box-shadow: 0 0 0 2px rgba(114, 46, 209, 0.1) !important;
        }
        .modern-table .ant-table-thead > tr > th {
          background: #f8fafc !important;
          font-weight: 700 !important;
          color: #64748b !important;
          text-transform: uppercase !important;
          font-size: 11px !important;
          letter-spacing: 0.05em !important;
        }
      `}</style>


    </div>
  );
};

export default OrderManagementPage;
