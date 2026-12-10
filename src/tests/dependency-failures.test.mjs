import assert from 'node:assert/strict';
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
