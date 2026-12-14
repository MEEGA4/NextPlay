import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSession, storeSession } from '../client/session.js';
import { api, RequestError } from '../client/api.js';

test('a non-JSON gateway failure retains its status and uses a readable message', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('<h1>Gateway timeout</h1>', { status: 504 }));
  await assert.rejects(api('/games'), error =>
    error instanceof RequestError && error.status === 504 && error.message === 'NextPlay returned an unreadable response. Try again.');
});

test('API error messages and aborted response bodies are preserved', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Sign in again.' }, { status: 401 }));
  await assert.rejects(api('/backlogs'), { status: 401, message: 'Sign in again.' });

  const aborted = new DOMException('Aborted', 'AbortError');
  fetch.mock.mockImplementation(async () => ({ status: 200, json: async () => { throw aborted; } }));
  await assert.rejects(api('/games'), error => error === aborted);
});

test('a CSV export accepts CSV and rejects a successful HTML response', async t => {
  const csv = 'Game,Platform';
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(csv, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8' }
  }));
  const options = { csv: true, token: 'test-token' };
  const path = '/backlogs/list/export.csv';
  assert.equal(await (await api(path, options)).text(), csv);

  fetch.mock.mockImplementation(async () => new Response('<html>Maintenance</html>', {
    headers: { 'Content-Type': 'text/html' }
  }));
  await assert.rejects(api(path, options), { status: 200, message: 'NextPlay did not return a CSV file. Try again.' });
});

test('session restore ignores damaged data and supports sign-out', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor);
    else delete globalThis.sessionStorage;
  });
  const session = { accessToken: 'test-token', user: { id: 'owner', email: 'owner@example.test' } };
  let saved = '{';
  const storage = {
    getItem: () => saved,
    setItem: (_key, value) => { saved = value; },
    removeItem: () => { saved = null; }
  };
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
  assert.equal(readSession(), null);
  saved = JSON.stringify({ user: session.user });
  assert.equal(readSession(), null);
  storeSession(session);
  assert.deepEqual(readSession(), session);
  storeSession(null);
  assert.equal(readSession(), null);

  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true, get() { throw new DOMException('Storage blocked', 'SecurityError'); }
  });
  assert.equal(readSession(), null);
  assert.doesNotThrow(() => storeSession(session));
  assert.doesNotThrow(() => storeSession(null));
});
