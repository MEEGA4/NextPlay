import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const workerCode = await readFile(new URL('../client/public/sw.js', import.meta.url), 'utf8');
const origin = 'http://127.0.0.1:8080';
const portal = { id: 'adc2f356-d488-51cb-86f1-4545f11bfc41', title: 'Portal 2', genre: 'Puzzle', platforms: ['PC'] };
const tunic = { id: '64b715cf-2bd2-4c36-ab4a-7130283fc651', title: 'Tunic', genre: 'Adventure', platforms: ['Nintendo Switch'] };

function loadWorker({ fetch, savedGames, savedShell, storageError }) {
  const handlers = new Map();
  runInNewContext(workerCode, {
    URL, Response, fetch,
    caches: {
      open: async () => {
        if (storageError === 'open') throw new DOMException('Storage blocked', 'SecurityError');
        return {
          match: async key => key === '/' ? savedShell && new Response(savedShell) : savedGames && Response.json(savedGames),
          put: async (key, response) => {
            if (storageError === 'put') throw new DOMException('Storage full', 'QuotaExceededError');
            if (key === '/') savedShell = await response.text();
            else savedGames = await response.json();
          }
        };
      }
    },
    self: {
      location: new URL(origin),
      addEventListener: (type, handler) => handlers.set(type, handler)
    }
  });
  function request(path, options) {
    let result;
    const { mode, ...init } = options ?? {};
    const request = new Request(new URL(path, origin), init);
    handlers.get('fetch')({
      request: mode === 'navigate' ? { url: request.url, method: request.method, headers: request.headers, mode } : request,
      respondWith: response => { result = response; }
    });
    return result;
  }
  request.refresh = () => {
    let result;
    handlers.get('message')({ data: 'save-catalogue', waitUntil: promise => { result = promise; } });
    return result;
  };
  return request;
}

const upstreamUnavailable = () => Response.json({
  code: 'catalog_unavailable', message: 'Catalogue unavailable.'
}, { status: 503 });

test('public catalogue search, genres, and details use saved results during a 503', async () => {
  const request = loadWorker({ fetch: async () => upstreamUnavailable(), savedGames: [portal, tunic] });
  const result = await request('/api/v1/games?q=PC&genre=Puzzle&pageSize=1');
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { items: [portal], page: 1, pageSize: 1, total: 1, cached: true });
  assert.deepEqual(await (await request('/api/v1/games/genres')).json(), ['Adventure', 'Puzzle']);
  assert.deepEqual(await (await request('/api/v1/games/' + portal.id)).json(), portal);
});

test('the service worker preserves errors it cannot recover', async () => {
  const empty = loadWorker({ fetch: async () => upstreamUnavailable() });
  const missing = await empty('/api/v1/games');
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).code, 'catalog_unavailable');

  const invalid = loadWorker({ fetch: async () => Response.json({ code: 'invalid_input' }, { status: 422 }), savedGames: [portal] });
  const badQuery = await invalid('/api/v1/games?page=0');
  assert.equal(badQuery.status, 422);
  assert.equal((await badQuery.json()).code, 'invalid_input');
});

test('offline results are replaced by live results when the network returns', async () => {
  let online = false;
  const request = loadWorker({ savedGames: [portal], fetch: async () => {
    if (!online) throw new TypeError('Network unavailable');
    return Response.json({ items: [tunic], page: 1, pageSize: 12, total: 1 });
  } });
  assert.deepEqual((await (await request('/api/v1/games')).json()).items, [portal]);
  online = true;
  const live = await (await request('/api/v1/games')).json();
  assert.deepEqual(live.items, [tunic]);
  assert.equal(live.cached, undefined);
});

test('authenticated requests and private lists bypass the service worker', () => {
  const request = loadWorker({ fetch: () => { throw new Error('Private request was intercepted'); }, savedGames: [portal] });
  assert.equal(request('/api/v1/games', { headers: { Authorization: 'Bearer test' } }), undefined);
  assert.equal(request('/api/v1/backlogs'), undefined);
});

test('refresh replaces the snapshot only after every catalogue page succeeds', async () => {
  let secondPage = false;
  const request = loadWorker({ savedGames: [portal], fetch: async input => {
    if (typeof input !== 'string') return upstreamUnavailable();
    if (input.includes('page=1')) return Response.json({ items: [tunic], pageSize: 1, total: 2 });
    return secondPage ? Response.json({ items: [portal] }) : upstreamUnavailable();
  } });

  await request.refresh();
  assert.deepEqual((await (await request('/api/v1/games')).json()).items, [portal]);

  secondPage = true;
  await request.refresh();
  assert.deepEqual((await (await request('/api/v1/games')).json()).items, [tunic, portal]);
});

test('gateway errors use saved games and preserve the original response with no snapshot', async () => {
  for (const status of [502, 504]) {
    const fetch = async () => new Response('Gateway error', { status });
    const saved = loadWorker({ fetch, savedGames: [portal] });
    const recovered = await saved('/api/v1/games');
    assert.equal(recovered.status, 200);
    assert.deepEqual((await recovered.json()).items, [portal]);

    const empty = loadWorker({ fetch });
    const failure = await empty('/api/v1/games');
    assert.equal(failure.status, status);
    assert.equal(await failure.text(), 'Gateway error');
  }
});

test('duplicate items across catalogue pages leave the previous snapshot intact', async () => {
  const request = loadWorker({ savedGames: [tunic], fetch: async input => {
    if (typeof input !== 'string') return upstreamUnavailable();
    return Response.json({ items: [portal], pageSize: 1, total: 2 });
  } });
  await request.refresh();
  assert.deepEqual((await (await request('/api/v1/games')).json()).items, [tunic]);
});

test('navigation opens the saved app shell during a gateway outage', async () => {
  const request = loadWorker({ fetch: async () => new Response('Gateway timeout', { status: 504 }), savedShell: '<main>NextPlay</main>' });
  const result = await request('/', { mode: 'navigate' });
  assert.equal(result.status, 200);
  assert.equal(await result.text(), '<main>NextPlay</main>');

  const empty = loadWorker({ fetch: async () => new Response('Gateway timeout', { status: 504 }) });
  assert.equal((await empty('/', { mode: 'navigate' })).status, 504);
});

test('a full or blocked browser cache still serves online navigation and assets', async () => {
  for (const storageError of ['open', 'put']) {
    const request = loadWorker({ fetch: async req => new Response(new URL(req.url).pathname), storageError });
    const shell = await request('/', { mode: 'navigate' });
    assert.equal(await shell.text(), '/');
    const bundle = await request('/assets/client.js');
    assert.equal(await bundle.text(), '/assets/client.js');
  }
});

test('blocked storage preserves the original gateway response during an outage', async () => {
  const request = loadWorker({ fetch: async () => upstreamUnavailable(), storageError: 'open' });
  for (const response of [await request('/', { mode: 'navigate' }), await request('/api/v1/games')]) {
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'catalog_unavailable');
  }
});

test('offline title searches accept keyboard and typographic apostrophes', async () => {
  const game = { ...portal, title: 'Baldur\u2019s Gate 3' };
  const request = loadWorker({ fetch: async () => upstreamUnavailable(), savedGames: [game] });
  for (const q of ["Baldur's", 'BALDUR\u2019S']) {
    const response = await request('/api/v1/games?' + new URLSearchParams({ q }));
    assert.deepEqual((await response.json()).items, [game]);
  }
});

test('offline filters and pagination respect the catalogue limits', async () => {
  const request = loadWorker({ fetch: async () => upstreamUnavailable(), savedGames: [portal, tunic] });
  for (const params of ['page=0', 'page=1.5', 'page=10001', 'pageSize=25', 'pageSize=', 'q=' + 'a'.repeat(81),
    'genre=' + 'a'.repeat(61)]) {
    const response = await request('/api/v1/games?' + params);
    assert.equal(response.status, 422, params);
    assert.equal((await response.json()).code, 'invalid_input');
  }
  const response = await request('/api/v1/games?page=2&pageSize=1');
  assert.deepEqual(await response.json(), { items: [tunic], page: 2, pageSize: 1, total: 2, cached: true });
});

test('offline platform choices include every platform once', async () => {
  const request = loadWorker({
    fetch: async () => upstreamUnavailable(),
    savedGames: [portal, { ...tunic, platforms: ['Nintendo Switch', 'PC'] }]
  });
  assert.deepEqual(await (await request('/api/v1/games/platforms')).json(), ['Nintendo Switch', 'PC']);
});
