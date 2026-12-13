import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { recommend } from '../gateway/smart.mjs';

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

test('model failures use a public game that matches the selected platform', async t => {
  const portal = {
    title: 'Portal 2', genre: 'Puzzle', platforms: ['PC', 'Nintendo Switch'],
    description: 'Solve puzzles with a portal gun.'
  };
  const rows = [
    { ...portal, title: 'PC-only game', platforms: ['PC'] },
    portal
  ];
  const catalogue = await serve(t, (_request, response) => {
    json(response, 200, { items: rows, page: 1, pageSize: 24, total: rows.length });
  });
  let modelCalls = 0;
  let modelStatus = 503;
  const model = await serve(t, (request, response) => {
    request.resume();
    modelCalls++;
    json(response, modelStatus, { choices: [{ message: { content: '{"pick":99,"reason":"An invalid candidate."}' } }] });
  });
  const savedModelUrl = process.env.SMART_API_BASE_URL;
  process.env.SMART_API_BASE_URL = model + '/v1';
  t.after(() => {
    if (savedModelUrl === undefined) delete process.env.SMART_API_BASE_URL;
    else process.env.SMART_API_BASE_URL = savedModelUrl;
  });

  const requested = { platform: 'Nintendo Switch', genre: 'Puzzle' };
  const fallback = { source: 'catalogue', recommendations: [{ game: portal, reason: portal.description }] };
  assert.deepEqual(await recommend(catalogue, requested), fallback);
  modelStatus = 200;
  assert.deepEqual(await recommend(catalogue, requested), fallback);
  assert.deepEqual(await recommend(catalogue, { platform: 'Xbox Series' }), { source: 'catalogue', recommendations: [] });
  assert.equal(modelCalls, 2);
});

test('recommendations find a matching platform beyond the first catalogue page', async t => {
  const games = Array.from({ length: 24 }, (_, index) => ({
    title: 'PC game ' + (index + 1), genre: 'Puzzle', platforms: ['PC'], description: 'A PC puzzle game.'
  }));
  const match = {
    title: 'Console puzzle', genre: 'Puzzle', platforms: ['Nintendo Switch'], description: 'A console puzzle game.'
  };
  const pageNumbers = [];
  const catalogue = await serve(t, (request, response) => {
    const { searchParams } = new URL(request.url, 'http://localhost');
    const page = Number(searchParams.get('page') ?? 1);
    pageNumbers.push(page);
    json(response, 200, { items: page === 1 ? games : [match], page, pageSize: 24, total: 25 });
  });
  const savedModelUrl = process.env.SMART_API_BASE_URL;
  delete process.env.SMART_API_BASE_URL;
  t.after(() => {
    if (savedModelUrl !== undefined) process.env.SMART_API_BASE_URL = savedModelUrl;
  });

  assert.deepEqual(await recommend(catalogue, { platform: 'Nintendo Switch' }), {
    source: 'catalogue', recommendations: [{ game: match, reason: match.description }]
  });
  assert.deepEqual(pageNumbers, [1, 2]);
});

async function startGateway(t, catalogue, backlog) {
  const script = fileURLToPath(new URL('../gateway/server.mjs', import.meta.url));
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CATALOG_URL: catalogue, BACKLOG_URL: backlog },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  });
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (line.startsWith('Listening on ')) return line.slice('Listening on '.length);
  }
  throw new Error('The gateway exited before reporting its address.');
}

test('catalogue downtime preserves the authorized backlog snapshot', { timeout: 5000 }, async t => {
  const gameId = 'c0cc5547-a90a-46e3-8956-38bc522978db';
  const backlogId = '64b715cf-2bd2-4c36-ab4a-7130283fc651';
  const createdAt = '2026-12-10T00:00:00.000Z';
  const snapshot = { title: 'Portal 2', platforms: ['PC'], genre: 'Puzzle', year: 2011, description: 'A puzzle game.' };
  const entry = { gameId, platform: 'PC', status: 'playing', rating: 4, notes: 'Return to chapter 3.', addedAt: createdAt, snapshot };
  const list = { id: backlogId, name: 'Playing next', createdAt, items: [entry] };
  const catalogueCalls = [];
  const catalogue = await serve(t, (request, response) => {
    catalogueCalls.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    request.resume();
    json(response, 503, { code: 'catalog_unavailable', message: 'Catalogue unavailable.' });
  });
  const backlog = await serve(t, (request, response) => {
    if (request.headers.authorization === 'Bearer owner') json(response, 200, list);
    else json(response, 404, { code: 'backlog_not_found', message: 'This backlog is unavailable.' });
  });
  const gateway = await startGateway(t, catalogue, backlog);
  const url = gateway + '/api/v1/backlogs/' + backlogId + '/view';

  const rejected = await fetch(url, { headers: { Authorization: 'Bearer another-account' } });
  assert.equal(rejected.status, 404);
  assert.equal((await rejected.json()).code, 'backlog_not_found');
  assert.equal(catalogueCalls.length, 0);

  const response = await fetch(url, { headers: { Authorization: 'Bearer owner' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const view = await response.json();
  assert.equal(view.stale, true);
  assert.deepEqual(view.items, [{ ...entry, game: { id: gameId, ...snapshot }, stale: true }]);
  assert.deepEqual(catalogueCalls, [{ method: 'POST', url: '/v1/games/lookup', authorization: undefined }]);
});
