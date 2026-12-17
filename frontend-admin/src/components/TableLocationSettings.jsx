import { App, Button, InputNumber, Popconfirm, Space, Table, Tag, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import axiosClient from "../services/axiosClient";

const queryKey = ["table-location"];
const logsKey = ["table-location-logs"];

const ACTION_LABEL = { scan: "Quét QR", order: "Đặt món" };
const REASON_LABEL = {
  TABLE_LOCATION_DENIED: "Ở xa quán",
  TABLE_LOCATION_INACCURATE: "Sai số GPS quá lớn",
};

const logColumns = [
  { title: "Thời gian", dataIndex: "createdAt", width: 170, render: value => new Date(value).toLocaleString("vi-VN") },
  { title: "Bàn", dataIndex: "tableNumber", width: 70, render: value => value ?? "-" },
  { title: "Hành động", dataIndex: "action", width: 110, render: value => ACTION_LABEL[value] || value },
  { title: "Khoảng cách tới quán", dataIndex: "distance", width: 170, render: value => (value == null ? "-" : `${value} m`) },
  { title: "Sai số GPS", dataIndex: "accuracy", width: 110, render: value => (value == null ? "-" : `${value} m`) },
  {
    title: "Kết quả", dataIndex: "allowed",
    render: (allowed, row) => (allowed ? <Tag color="green">Cho vào</Tag> : <Tag color="red">Bị chặn: {REASON_LABEL[row.code] || "không hợp lệ"}</Tag>),
  },
];

function canEdit() {
  try {
    const role = JSON.parse(localStorage.getItem("user") || "{}").role;
    return role !== "nhanvien" && role !== "staff";
  } catch {
    return false;
  }
}

// Giới hạn quét QR và đặt món tại bàn theo khoảng cách tới tọa độ quán do quản trị viên nhập sẵn.
export default function TableLocationSettings() {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({});
  const editable = canEdit();
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey,
    queryFn: async () => (await axiosClient.get("/tables/location")).data,
  });

  const logsQuery = useQuery({
    queryKey: logsKey,
    queryFn: async () => (await axiosClient.get("/tables/location/logs?limit=50")).data,
    refetchInterval: 30000,
  });

  const value = key => draft[key] ?? data?.[key] ?? null;
  const lat = value("lat");
  const lng = value("lng");
  const radius = value("radius") ?? 100;
  const dirty = Boolean(data) && (
    (draft.lat !== undefined && draft.lat !== data.lat)
    || (draft.lng !== undefined && draft.lng !== data.lng)
    || (draft.radius !== undefined && draft.radius !== data.radius)
  );

  async function save(body, success) {
    if (saving) return;
    setSaving(true);
    try {
      const { data: next } = await axiosClient.put("/tables/location", body);
      queryClient.setQueryData(queryKey, next);
      setDraft({});
      message.success(success);
    } catch (error) {
      message.error(error.response?.data?.message || "Không lưu được vị trí của quán.");
    } finally {
      setSaving(false);
    }
  }

  // Lưu tọa độ cũng là bật giới hạn.
  // Tắt giới hạn nhưng vẫn giữ tọa độ đã lưu; bấm Lưu để bật lại.
  const turnOff = () => save({ enabled: false }, "Đã tắt giới hạn vị trí");

  // Không dùng min/max của ô nhập vì antd sẽ âm thầm sửa số sai thành số hợp lệ rồi cho lưu; kiểm tra rõ ràng ở đây.
  function saveValues() {
    if (!(lat >= -90 && lat <= 90)) return message.error("Vĩ độ phải nằm trong khoảng từ -90 đến 90.");
    if (!(lng >= -180 && lng <= 180)) return message.error("Kinh độ phải nằm trong khoảng từ -180 đến 180.");
    if (!(radius >= data.minRadius && radius <= data.maxRadius)) {
      return message.error(`Bán kính phải nằm trong khoảng từ ${data.minRadius} đến ${data.maxRadius} m.`);
    }
    return save({ lat, lng, radius, enabled: true }, "Đã lưu vị trí quán");
  }

  return (
    <section className="no-print" style={{
      background: "#fff", borderRadius: 16, border: "1px solid #e2e8f0",
      padding: 20, marginBottom: 32,
    }}>
      <Space wrap style={{ width: "100%", justifyContent: "space-between", marginBottom: 8 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>Giới hạn theo vị trí quán</Typography.Title>
        {data && (data.enabled ? <Tag color="green">Đang bật</Tag> : <Tag>Đang tắt</Tag>)}
      </Space>

      {isError && (
        <Space wrap>
          <Typography.Text type="danger">Không tải được cấu hình vị trí.</Typography.Text>
          <Button onClick={() => refetch()} loading={isFetching}>Thử lại</Button>
        </Space>
      )}

      {data && (
        <>
          

          {editable ? (
            <Space wrap>
              <span>Vĩ độ:</span>
              <InputNumber style={{ width: 150 }} controls={false} step={0.0001} precision={6} stringMode={false}
                value={lat} onChange={v => setDraft(c => ({ ...c, lat: v }))} aria-label="Vĩ độ" placeholder="10.776889" />
              <span>Kinh độ:</span>
              <InputNumber style={{ width: 150 }} controls={false} step={0.0001} precision={6} stringMode={false}
                value={lng} onChange={v => setDraft(c => ({ ...c, lng: v }))} aria-label="Kinh độ" placeholder="106.700806" />
              <span>Bán kính (m):</span>
              <InputNumber style={{ width: 110 }} controls={false} precision={0}
                value={radius} onChange={v => setDraft(c => ({ ...c, radius: v }))} aria-label="Bán kính cho phép" />
              <Button type="primary" loading={saving} disabled={(data.enabled && !dirty) || lat === null || lng === null || !radius} onClick={saveValues}>
                Lưu
              </Button>
              {data.enabled && (
                <Popconfirm title="Tắt giới hạn? Khách ở bất kỳ đâu cũng quét được mã QR bàn." okText="Tắt" cancelText="Hủy" onConfirm={turnOff}>
                  <Button disabled={saving}>Tắt giới hạn</Button>
                </Popconfirm>
              )}
              {dirty && <Typography.Text type="secondary">Có thay đổi chưa lưu.</Typography.Text>}
            </Space>
          ) : (
            <Space orientation="vertical" size={4}>
              {data.lat !== null && <span>Tọa độ quán: <code>{data.lat.toFixed(6)}, {data.lng.toFixed(6)}</code>, bán kính {data.radius} m</span>}
              <Typography.Text type="secondary">Chỉ quản trị viên hoặc quản lý được thay đổi cấu hình này.</Typography.Text>
            </Space>
          )}

          <Space style={{ width: "100%", justifyContent: "space-between", margin: "20px 0 8px" }}>
            <Typography.Title level={5} style={{ margin: 0 }}>Lịch sử quét gần đây</Typography.Title>
            <Button size="small" loading={logsQuery.isFetching} onClick={() => logsQuery.refetch()}>Làm mới</Button>
          </Space>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
            Chỉ ghi khi giới hạn đang bật. Hệ thống lưu khoảng cách và kết quả, không lưu tọa độ của khách; tự xóa sau 30 ngày.
          </Typography.Paragraph>
          <Table
            size="small" rowKey="id" columns={logColumns} dataSource={logsQuery.data || []}
            loading={logsQuery.isLoading} pagination={{ pageSize: 8, hideOnSinglePage: true }} scroll={{ x: 640 }}
            locale={{ emptyText: logsQuery.isError ? "Không tải được lịch sử quét." : "Chưa có lượt quét nào." }}
          />
        </>
      )}
    </section>
  );
}
