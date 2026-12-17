import axios from 'axios';
import API_URL from '../config';
import { withLocation } from './geoRetry';
import { clearBrowseOnly } from './browseOnly';
import { showConfirm } from './toast';

export const MIN_TABLE = 1;
export const MAX_TABLE = 51;

/**
 * Kiểm tra xem tableNumber có phải là số nguyên hợp lệ từ 1 đến 51 không.
 * @param {any} tableNumber
 * @returns {boolean}
 */
export function isValidTableNumber(tableNumber) {
  if (tableNumber === null || tableNumber === undefined || tableNumber === '') {
    return false;
  }
  const num = Number(tableNumber);
  return Number.isInteger(num) && num >= MIN_TABLE && num <= MAX_TABLE;
}

/**
 * Lấy ngữ cảnh bàn hiện tại từ localStorage.
 * @returns {{ tableNumber: number|null, tableToken: string|null, isTableOrder: boolean, hasValidContext: boolean }}
 */
export function getTableContext() {
  const rawTable = localStorage.getItem('tableNumber');
  const rawToken = localStorage.getItem('tableToken');

  const validTable = isValidTableNumber(rawTable) ? Number(rawTable) : null;
  const validToken = (typeof rawToken === 'string' && rawToken.trim().length > 0) ? rawToken.trim() : null;

  return {
    tableNumber: validTable,
    tableToken: validToken,
    isTableOrder: validTable !== null,
    hasValidContext: validTable !== null && validToken !== null
  };
}

/**
 * Lưu ngữ cảnh bàn vào localStorage sau khi xác thực hợp lệ.
 * @param {number|string} tableNumber
 * @param {string} tableToken
 */
export function setTableContext(tableNumber, tableToken) {
  if (!isValidTableNumber(tableNumber)) {
    throw new Error(`Số bàn không hợp lệ: ${tableNumber}. Bàn phải từ ${MIN_TABLE} đến ${MAX_TABLE}.`);
  }
  if (!tableToken || typeof tableToken !== 'string' || tableToken.trim() === '') {
    throw new Error('Mã QR bàn không hợp lệ (tableToken thiếu).');
  }

  localStorage.setItem('tableNumber', String(Number(tableNumber)));
  localStorage.setItem('tableToken', tableToken.trim());

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tableContextUpdated', {
      detail: { tableNumber: Number(tableNumber), tableToken: tableToken.trim() }
    }));
  }
}

/**
 * Xóa thông tin bàn khỏi localStorage.
 */
export function clearTableContext() {
  localStorage.removeItem('tableNumber');
  localStorage.removeItem('tableToken');

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tableContextUpdated', {
      detail: { tableNumber: null, tableToken: null }
    }));
  }
}

let processingScan = null;

async function createTableSession() {
  const { data } = await axios.post(API_URL + '/api/tables/session');
  localStorage.setItem('tableSessionToken', data.sessionToken);
  return data.sessionToken;
}

export function processUrlTableParams(searchString) {
  const search = searchString ?? window.location.search;
  const params = new URLSearchParams(search);
  if (!params.has('table')) return Promise.resolve({ processed: false, status: 'NO_QUERY' });
  if (processingScan) return processingScan;
  const accept = () => acceptScannedTable(params);
  const scan = typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('cafesync-table-scan', accept) : accept();
  processingScan = scan.finally(() => { processingScan = null; });
  return processingScan;
}

async function acceptScannedTable(params) {
  const tableNumber = Number(params.get('table'));
  const tableToken = params.get('tableToken')?.trim();
  // Remove credentials from the address before awaiting user input.
  const url = new URL(window.location.href);
  url.searchParams.delete('table');
  url.searchParams.delete('tableToken');
  window.history.replaceState(window.history.state, document.title, url.pathname + url.search + url.hash);
  if (!isValidTableNumber(params.get('table')) || !tableToken) {
    return { processed: true, status: 'INVALID_TABLE_NUMBER', message: 'Mã QR bàn không hợp lệ. Vui lòng quét lại.' };
  }
  const current = getTableContext();
  if (current.hasValidContext && current.tableNumber !== tableNumber) {
    const result = await showConfirm('Chuyển bàn?', 'Chuyển từ bàn ' + current.tableNumber + ' sang bàn ' + tableNumber + '?');
    if (!result.isConfirmed) return { processed: true, status: 'CANCELLED' };
  }
  try {
    let sessionToken = localStorage.getItem('tableSessionToken');
    if (!sessionToken) sessionToken = await createTableSession();
    let response;
    try {
      response = await withLocation(geo => axios.post(API_URL + '/api/tables/scan', { tableNumber, tableToken, sessionToken, ...(geo && { geo }) }));
    } catch (error) {
      if (error.response?.data?.code !== 'TABLE_SESSION_EXPIRED') throw error;
      sessionToken = await createTableSession();
      response = await withLocation(geo => axios.post(API_URL + '/api/tables/scan', { tableNumber, tableToken, sessionToken, ...(geo && { geo }) }));
    }
    localStorage.setItem('tableSessionToken', response.data.sessionToken);
    setTableContext(tableNumber, tableToken);
    clearBrowseOnly();
    return { processed: true, status: 'CONTEXT_SAVED', tableNumber, message: 'Đã kết nối bàn ' + tableNumber };
  } catch (error) {
    // Ở xa quán: bỏ bàn đã lưu từ trước để khách không còn nhãn "Đang gọi món tại Bàn".
    if (error.response?.data?.code === 'TABLE_LOCATION_DENIED') clearTableContext();
    return { processed: true, status: 'INVALID_TABLE_NUMBER', message: error.response?.data?.message || 'Không xác minh được bàn. Vui lòng thử lại.' };
  }
}
