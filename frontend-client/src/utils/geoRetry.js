import Swal from 'sweetalert2';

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

const REASON = 'Quán cần biết bạn đang ở quán để nhận đơn tại bàn. Vị trí chỉ dùng để kiểm tra khoảng cách, không được lưu lại.';

// Lấy vị trí của khách: tự hiện hộp xin quyền của trình duyệt, nếu bị chặn thì hướng dẫn cách bật và cho thử lại ngay.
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
      const ok = await askDialog('Vị trí đang bị chặn', `${REASON}<br><br>${deniedSteps()}<br><br>Sau khi bật, bấm Thử lại.`, 'Thử lại');
      if (!ok) throw stop;
    }
    try {
      return await getBrowserPosition();
    } catch (error) {
      let title; let text; let button = 'Thử lại';
      if (error.code === 0) {
        throw locationError('Trình duyệt này không hỗ trợ định vị. Vui lòng dùng Chrome hoặc Safari để đặt món tại bàn.');
      } else if (error.code === 1) {
        title = 'Chưa có quyền vị trí';
        text = `${deniedSteps()}<br><br>Sau khi bật, bấm Thử lại.`;
      } else if (error.code === 3) {
        title = 'Chưa xác định được vị trí';
        text = 'Hãy bật Vị trí (GPS) trên điện thoại, đứng gần cửa sổ hoặc ra chỗ thoáng rồi bấm Thử lại.';
      } else {
        title = 'Điện thoại chưa bật định vị';
        text = 'Hãy bật Vị trí (GPS) trong cài đặt nhanh của điện thoại rồi bấm Thử lại.';
      }
      if (!await askDialog(title, text, button)) throw stop;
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
      } else if (code === LOCATION_REQUIRED && !geo) {
        geo = await requestPosition();
      } else {
        throw error;
      }
    }
  }
}
