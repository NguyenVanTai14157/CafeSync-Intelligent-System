import axios from 'axios';
import { useSyncExternalStore } from 'react';
import API_URL from '../config';

const cache = new Map();
const transport = axios.getAdapter(axios.defaults.adapter);
const revisions = new Map();
const listeners = new Set();
export function invalidateData(resource = 'all') {
  for (const [key, entry] of cache) {
    if (resource === 'all' || resource === 'reconnect' || entry.resource === resource ||
        (resource === 'orders' && ['reports', 'recommendations', 'orders'].includes(entry.resource))) cache.delete(key);
  }
  revisions.set(resource, (revisions.get(resource) || 0) + 1);
  listeners.forEach(listener => listener());
  window.dispatchEvent(new CustomEvent('serverDataChanged', { detail: { resource } }));
}
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export function useDataRevision(resource = 'all') {
  return useSyncExternalStore(subscribe, () => {
    if (resource === 'all') return [...revisions.values()].reduce((sum, value) => sum + value, 0);
    const resources = resource === 'catalog' ? ['products', 'categories', 'toppings'] : [resource];
    return resources.reduce((sum, name) => sum + (revisions.get(name) || 0), 0) + (revisions.get('reconnect') || 0);
  });
}
export function installCache(client) {
  client.defaults.adapter = async config => {
    const url = new URL(axios.getUri(config), window.location.origin);
    const resource = url.pathname.split('/')[2];
    const eligible = config.method === 'get' && !url.pathname.endsWith('/reports/pending-orders') &&
      ['products', 'categories', 'toppings', 'users', 'reports', 'recommendations'].includes(resource);
    const key = url.href + JSON.stringify(config.params || {}) + String(config.headers?.Authorization || localStorage.getItem('token') || localStorage.getItem('userToken') || '');
    const saved = cache.get(key);
    if (eligible && saved && saved.expires > Date.now()) {
      return { ...saved.response, data: structuredClone(saved.response.data), config };
    }
    const generation = [...revisions.values()].reduce((sum, value) => sum + value, 0);
    const response = await transport(config);
    if (eligible && response.status === 200 && generation === [...revisions.values()].reduce((sum, value) => sum + value, 0)) {
      cache.set(key, { resource, expires: Date.now() + 60000, response: { ...response, data: structuredClone(response.data) } });
    }
    if (!['get', 'head', 'options'].includes(config.method) && response.status < 300 && !url.pathname.endsWith('/pos-payment-status')) {
      const tableStatusUpdate = config.method === 'put' && /^\/api\/tables\/[^/]+\/status$/.test(url.pathname);
      invalidateData(tableStatusUpdate ? 'table-status' : resource);
    }
    return response;
  };
}
installCache(axios);
const events = new EventSource(API_URL + '/api/events');
events.onmessage = event => {
  try {
    const { resource } = JSON.parse(event.data);
    if (resource === 'payments') {
      window.dispatchEvent(new Event('paymentConfirmed'));
      return;
    }
    invalidateData(resource);
  }
  catch { /* Ignore incomplete messages and reconnect automatically. */ }
};

if (import.meta.hot) import.meta.hot.dispose(() => events.close());
