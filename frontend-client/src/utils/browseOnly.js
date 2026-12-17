import { useEffect, useState } from 'react';
import Swal from 'sweetalert2';

// Khách quét QR nhưng đang ở xa quán chỉ được xem thực đơn và tìm món, không đặt món. Muốn đặt thì đến quầy,
// hoặc đến quán và quét lại mã QR tại bàn (quét thành công sẽ tự xóa trạng thái này).
const KEY = 'browseOnlyUntil';
const DURATION_MS = 6 * 60 * 60 * 1000;
export const BROWSE_ONLY_MESSAGE = 'Bạn đang ở xa quán. Vui lòng đặt món tại quầy.';

export function isBrowseOnly() {
  const until = Number(localStorage.getItem(KEY));
  return Number.isFinite(until) && until > Date.now();
}

function announce() {
  window.dispatchEvent(new Event('browseOnlyChanged'));
}

export function setBrowseOnly() {
  localStorage.setItem(KEY, String(Date.now() + DURATION_MS));
  announce();
}

export function clearBrowseOnly() {
  if (localStorage.getItem(KEY) === null) return;
  localStorage.removeItem(KEY);
  announce();
}

// Trả về true (và báo cho khách) nếu đang ở chế độ chỉ xem, để chỗ gọi dừng việc thêm vào giỏ hoặc đặt món.
export function blockIfBrowseOnly() {
  if (!isBrowseOnly()) return false;
  Swal.fire({
    icon: 'info', title: 'Chỉ xem thực đơn', text: BROWSE_ONLY_MESSAGE,
    confirmButtonText: 'Đã hiểu', confirmButtonColor: '#6F5035',
  });
  return true;
}

export function useBrowseOnly() {
  const [value, setValue] = useState(isBrowseOnly);
  useEffect(() => {
    const update = () => setValue(isBrowseOnly());
    window.addEventListener('browseOnlyChanged', update);
    return () => window.removeEventListener('browseOnlyChanged', update);
  }, []);
  return value;
}
