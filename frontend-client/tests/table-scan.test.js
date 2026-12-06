import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function environment({ accepted = true, failure = false } = {}) {
  const stored = new Map();
  const requests = [];
  const source = fs.readFileSync(new URL('../src/utils/tableContext.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/export /g, '');
  const context = {
    URL, URLSearchParams, Promise, API_URL: 'http://mock',
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    document: { title: 'Test' },
    window: { location: { href: 'http://mock/?table=21&tableToken=test' }, history: { replaceState() {} }, dispatchEvent() {} },
    showConfirm: async () => ({ isConfirmed: accepted }),
    axios: { post: async (url, body) => {
      if (url.endsWith('/session')) return { data: { sessionToken: 'initial-session' } };
      requests.push(body);
      if (body.sessionToken === 'expired') {
        const error = new Error('Expired session');
        error.response = { data: { code: 'TABLE_SESSION_EXPIRED' } };
        throw error;
      }
      if (failure) throw new Error('Invalid QR');
      return { data: { sessionToken: 'updated-session' } };
    } },
  };
  vm.createContext(context);
  vm.runInContext(source + '\nthis.scan = processUrlTableParams; this.save = setTableContext; this.current = getTableContext;', context);
  return { context, requests };
}

test('a newly confirmed scan replaces table 20 with verified table 21', async () => {
  const { context, requests } = environment();
  context.save(20, 'old');
  await context.scan('?table=21&tableToken=new');
  assert.equal(context.current().tableNumber, 21);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].sessionToken, 'initial-session');
});

test('cancelling a table switch preserves the existing table without writing', async () => {
  const { context, requests } = environment({ accepted: false });
  context.save(20, 'old');
  await context.scan('?table=21&tableToken=new');
  assert.equal(context.current().tableNumber, 20);
  assert.equal(requests.length, 0);
});

test('rejected QR keeps the old table and simultaneous scans make one request', async () => {
  const { context, requests } = environment({ failure: true });
  context.save(20, 'old');
  await Promise.all([context.scan('?table=21&tableToken=new'), context.scan('?table=21&tableToken=new')]);
  assert.equal(context.current().tableNumber, 20);
  assert.equal(requests.length, 1);
});

test('an expired proof is renewed before retrying a verified table scan', async () => {
  const { context, requests } = environment();
  context.localStorage.setItem('tableSessionToken', 'expired');
  await context.scan('?table=21&tableToken=new');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].sessionToken, 'initial-session');
  assert.equal(context.current().tableNumber, 21);
});
