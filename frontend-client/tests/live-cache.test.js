import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('catalog cache survives navigation and order events, then refreshes on a menu change', async () => {
  let calls = 0;
  const transport = async config => ({ status: 200, data: [{ price: ++calls }], config });
  const axios = { defaults: { adapter: transport }, getAdapter: adapter => adapter, getUri: config => config.url };
  const context = {
    axios, URL, Map, Date, structuredClone, API_URL: 'http://mock',
    localStorage: { getItem: () => null },
    window: { location: { origin: 'http://mock' }, dispatchEvent() {} },
    Event: class {},
    EventSource: class {},
  };
  let source = fs.readFileSync(new URL('../src/utils/liveData.js', import.meta.url), 'utf8');
  source = source.replace(/^import .*;$/gm, '').replace(/^if \(import.meta.hot\).*$/gm, '').replace(/export /g, '');
  vm.createContext(context);
  vm.runInContext(source + '\nthis.invalidate = invalidateData;', context);
  const get = () => axios.defaults.adapter({ method: 'get', url: 'http://mock/api/products' });
  const first = await get();
  first.data[0].price = 999;
  assert.equal((await get()).data[0].price, 1);
  context.invalidate('orders');
  await get();
  assert.equal(calls, 1);
  context.invalidate('products');
  assert.equal((await get()).data[0].price, 2);
  assert.equal(calls, 2);
});
