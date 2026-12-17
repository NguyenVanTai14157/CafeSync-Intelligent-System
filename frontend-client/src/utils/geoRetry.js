import Swal from 'sweetalert2';
import { setBrowseOnly } from './browseOnly';

// Xin vị trí của khách chỉ khi server yêu cầu (quán đã bật giới hạn theo vị trí), rồi gửi lại yêu cầu.
const LOCATION_REQUIRED = 'TABLE_LOCATION_REQUIRED';
const BROWN = '#6F5035';

function locationError(message, code = LOCATION_REQUIRED) {
  return Object.assign(new Error(message), { response: { data: { message, code } } });
}

function readPosition(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      position => resolve({
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      }),
      reject,
      options,
    );
  });
}

// Thử GPS chính xác trước; trong nhà hay không bắt được GPS thì dùng vị trí theo Wi-Fi/mạng di động.
export async function getBrowserPosition() {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw Object.assign(new Error('unsupported'), { code: 0 });
  }
  try {
    return await readPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
  } catch (error) {
    if (error.code === 1) throw error;
    return readPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
  }
}

async function permissionState() {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch {
    return 'unknown';
  }
}

function deniedSteps() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return 'Mở Cài đặt của điện thoại, vào Quyền riêng tư và bảo mật, chọn Dịch vụ định vị, bật lên, rồi chọn Safari (hoặc trình duyệt bạn đang dùng) và chọn "Khi dùng ứng dụng".';
  }
  if (/Android/i.test(ua)) {
    return 'Bấm vào biểu tượng ổ khóa ở thanh địa chỉ, chọn Quyền, chọn Vị trí rồi chọn Cho phép. Nếu vẫn không được, hãy bật Vị trí trong thanh cài đặt nhanh của điện thoại.';
  }
  return 'Bấm vào biểu tượng ổ khóa ở thanh địa chỉ, chọn Vị trí rồi chọn Cho phép.';
}

async function askDialog(title, html, confirmButtonText) {
  const result = await Swal.fire({
    icon: 'info', title, html, confirmButtonText, confirmButtonColor: BROWN,
    showCancelButton: true, cancelButtonText: 'Để sau', allowOutsideClick: false,
  });
  return result.isConfirmed;
}

// Web không tự bật được công tắc Vị trí của điện thoại. Hộp hướng dẫn này tự dò vị trí mỗi 2 giây và ngay khi khách
// quay lại từ cài đặt; bật xong là hộp tự đóng và đặt bàn tiếp, khách không cần bấm Thử lại.
// Trả về { position } khi đã lấy được vị trí, hoặc { retry } khi khách bấm nút / bấm Để sau.
async function waitForPosition(title, html, confirmButtonText) {
  let found = null;
  let busy = false;
  let timer = null;
  const attempt = async () => {
    if (busy || found) return;
    busy = true;
    try {
      found = await readPosition({ enableHighAccuracy: false, timeout: 4000, maximumAge: 0 });
      Swal.close();
    } catch {
      // Chưa bật xong: dò lại ở lần sau.
    } finally {
      busy = false;
    }
  };
  const onVisible = () => { if (!document.hidden) attempt(); };
  const result = await Swal.fire({
    icon: 'info', title, html, confirmButtonText, confirmButtonColor: BROWN,
    showCancelButton: true, cancelButtonText: 'Để sau', allowOutsideClick: false,
    didOpen: () => {
      timer = setInterval(attempt, 2000);
      document.addEventListener('visibilitychange', onVisible);
    },
    willClose: () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    },
  });
  return found ? { position: found } : { retry: result.isConfirmed };
}

function deviceLocationSteps() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return 'Mở Cài đặt, chọn Quyền riêng tư và bảo mật, chọn Dịch vụ định vị và bật lên.';
  }
  if (/Android/i.test(ua)) {
    return 'Vuốt từ trên màn hình xuống và bấm biểu tượng Vị trí để bật (Samsung: biểu tượng Vị trí trong bảng cài đặt nhanh).';
  }
  return 'Hãy bật dịch vụ định vị của thiết bị.';
}

const AUTO_NOTE = 'Bật xong, trang sẽ tự tiếp tục, bạn không cần bấm gì thêm.';
const REASON = 'Quán cần biết bạn đang ở quán để nhận đơn tại bàn. Quán chỉ ghi lại khoảng cách từ bạn đến quán, không lưu tọa độ của bạn.';

// Lấy vị trí của khách: tự hiện hộp xin quyền của trình duyệt, nếu bị chặn hoặc điện thoại chưa bật định vị thì
// hướng dẫn cách bật và tự tiếp tục ngay khi khách bật xong.
export async function requestPosition() {
  const stop = locationError('Cần cho phép vị trí để đặt món tại bàn. Bạn hãy quét lại mã QR và chọn Cho phép.');
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const state = await permissionState();
    // Chưa từng được hỏi: giải thích lý do trước khi trình duyệt hiện hộp xin quyền để khách không bấm từ chối nhầm.
    if (state === 'prompt' && attempts === 1) {
      if (!await askDialog('Cho phép truy cập vị trí', REASON + ' Hãy chọn Cho phép ở hộp thoại tiếp theo.', 'Tiếp tục')) throw stop;
    } else if (state === 'denied') {
      const outcome = await waitForPosition('Vị trí đang bị chặn', `${REASON}<br><br>${deniedSteps()}<br><br>${AUTO_NOTE}`, 'Thử lại');
      if (outcome.position) return outcome.position;
      if (!outcome.retry) throw stop;
    }
    try {
      return await getBrowserPosition();
    } catch (error) {
      let title; let text;
      if (error.code === 0) {
        throw locationError('Trình duyệt này không hỗ trợ định vị. Vui lòng dùng Chrome hoặc Safari để đặt món tại bàn.');
      } else if (error.code === 1) {
        title = 'Chưa có quyền vị trí';
        text = `${deniedSteps()}<br><br>${AUTO_NOTE}`;
      } else if (error.code === 3) {
        title = 'Chưa xác định được vị trí';
        text = `Hãy bật Vị trí (GPS), đứng gần cửa sổ hoặc ra chỗ thoáng.<br><br>${AUTO_NOTE}`;
      } else {
        title = 'Điện thoại chưa bật định vị';
        text = `${deviceLocationSteps()}<br><br>${AUTO_NOTE}`;
      }
      const outcome = await waitForPosition(title, text, 'Thử lại');
      if (outcome.position) return outcome.position;
      if (!outcome.retry) throw stop;
    }
  }
}

const MAX_INACCURATE_RETRIES = 3;

// send(geo) gửi yêu cầu; lần đầu geo = null. Nếu server đòi vị trí thì xin vị trí và gửi lại.
// Nếu server báo chưa chính xác (sai số GPS lớn) thì cho khách thử lấy lại vị trí tối đa 3 lần;
// lần gửi đầu chưa có vị trí không tính vào 3 lần này.
export async function withLocation(send) {
  let geo = null;
  let inaccurateRetries = 0;
  for (;;) {
    try {
      return await send(geo);
    } catch (error) {
      const code = error.response?.data?.code;
      if (code === 'TABLE_LOCATION_INACCURATE' && inaccurateRetries < MAX_INACCURATE_RETRIES) {
        inaccurateRetries += 1;
        await Swal.fire({
          icon: 'info', title: 'Vị trí chưa chính xác',
          text: 'Hãy bật Vị trí (GPS), đứng gần cửa sổ hoặc ra chỗ thoáng rồi bấm Thử lại.',
          confirmButtonText: 'Thử lại', confirmButtonColor: BROWN, allowOutsideClick: false,
        });
        geo = await requestPosition();
      } else if (code === 'TABLE_LOCATION_DENIED') {
        // Ở xa quán: chuyển sang chế độ chỉ xem thực đơn.
        setBrowseOnly();
        throw error;
      } else if (code === LOCATION_REQUIRED && !geo) {
        geo = await requestPosition();
      } else {
        throw error;
      }
    }
  }
}
