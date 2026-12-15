import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';

const origin = process.env.NEXTPLAY_URL ?? 'http://127.0.0.1:8080';
const password = 'Test-only nextplay password';

async function request(path, { method = 'GET', body, token, expect = 200 } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(origin + path, { method, headers, body: JSON.stringify(body) });
  const data = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expect, `${method} ${path} → ${JSON.stringify(data)}`);
  return data;
}

const api = (path, options) => request('/api/v1' + path, options);

async function newAccount() {
  const email = `${randomUUID()}@example.test`;
  const user = await api('/users', { method: 'POST', body: { email, password }, expect: 201 });
  assert.deepEqual(Object.keys(user).sort(), ['email', 'id']);
  const session = await api('/auth/token', { method: 'POST', body: { email, password } });
  assert.equal(session.user.id, user.id);
  return session.accessToken;
}

test('catalogue and published OpenAPI', async () => {
  await request('/health');
  const contract = await request('/openapi.json');
  assert.equal(contract.openapi, '3.1.0');
  const backlogView = contract.paths['/backlogs/{backlogId}/view'].get;
  assert.deepEqual(backlogView.security, [{ bearerAuth: [] }]);
  assert.deepEqual(backlogView.parameters.filter(parameter => parameter.in === 'query').map(parameter => parameter.name),
    ['page', 'pageSize', 'status', 'platform', 'genre']);
  const { items, total } = await api('/games?q=Portal%202');
  assert.equal(total, 1);
  assert.equal(items[0].title, 'Portal 2');
  assert.match(items[0].artwork.url, /^https:\/\//);
  assert.ok((await api('/games/genres')).includes('Metroidvania'));
  const filtered = await api('/games?q=PC&genre=Metroidvania');
  assert.ok(filtered.total > 1);
  assert.ok(filtered.items.every(item => item.genre === 'Metroidvania' && item.platforms.includes('PC')));
  const page = await api('/games?q=Nintendo%20Switch&pageSize=3&page=2');
  assert.equal(page.items.length, 3);
  assert.ok(page.items.every(item => item.platforms.includes('Nintendo Switch')));
  const literal = await api('/games?q=%5B');
  assert.equal(literal.total, 0);
  await api('/games?page=0', { expect: 422 });
  const item = await api(`/games/${items[0].id}`);
  assert.equal(item.title, 'Portal 2');
});

test('published response schemas match the catalogue and authorized backlog view', async () => {
  const { paths, components } = await request('/openapi.json');
  const validator = new Ajv2020({ allErrors: true, strict: false, validateFormats: false });
  function conforms(path, status, data) {
    const schema = paths[path].get.responses[status].content['application/json'].schema;
    const validate = validator.compile({ ...schema, components });
    assert.ok(validate(data), JSON.stringify(validate.errors));
  }

  const catalogue = await api('/games?q=Portal+2');
  conforms('/games', 200, catalogue);
  const [game] = catalogue.items;
  conforms('/games/{gameId}', 200, await api('/games/' + game.id));

  const token = await newAccount();
  const { id } = await api('/backlogs', { method: 'POST', token, body: { name: 'Contract check' }, expect: 201 });
  await api('/backlogs/' + id + '/items', {
    method: 'POST', token, body: { gameId: game.id, platform: 'PC' }, expect: 201
  });
  const path = '/backlogs/' + id + '/view';
  conforms('/backlogs/{backlogId}/view', 200, await api(path, { token }));
  conforms('/backlogs/{backlogId}/view', 401, await api(path, { expect: 401 }));
});

test('owner can manage lists while another account has no access', async () => {
  const first = await newAccount();
  const second = await newAccount();
  await api('/backlogs', { expect: 401 });
  await api('/backlogs', { token: 'not-a-token', expect: 401 });
  const { items: [portal] } = await api('/games?q=Portal%202');
  let list = await api('/backlogs', { method: 'POST', token: first, body: { name: 'Playing next' }, expect: 201 });
  const path = `/backlogs/${list.id}`;
  const itemPath = `${path}/items/${portal.id}`;
  list = await api(path, { method: 'PATCH', token: first, body: { name: 'Co-op queue' } });
  assert.equal(list.name, 'Co-op queue');
  assert.deepEqual(await api('/backlogs', { token: second }), []);
  await api(path, { token: second, expect: 404 });
  await api(`${path}/view`, { token: second, expect: 404 });
  await api(path, { method: 'PATCH', token: second, body: { name: 'Other name' }, expect: 404 });
  await api(path, { method: 'DELETE', token: second, expect: 404 });
  const addition = { gameId: portal.id, platform: 'PlayStation 3' };
  await api(`${path}/items`, { method: 'POST', token: second, body: addition, expect: 404 });
  await api(`${path}/items`, { method: 'POST', token: first, body: { gameId: randomUUID(), platform: 'PC' }, expect: 422 });
  await api(`${path}/items`, { method: 'POST', token: first, body: { ...addition, platform: 'PlayStation 5' }, expect: 422 });
  await api(`${path}/items`, { method: 'POST', token: first, body: { gameId: portal.id }, expect: 422 });

  const additions = await Promise.all([1, 2].map(() => fetch(origin + '/api/v1' + path + '/items', {
    method: 'POST', headers: { Authorization: `Bearer ${first}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(addition)
  })));
  assert.deepEqual(additions.map(response => response.status).sort(), [201, 409]);
  await Promise.all(additions.map(response => response.json()));
  await api(itemPath, { method: 'PATCH', token: second, body: { notes: 'different' }, expect: 404 });
  await api(itemPath, { method: 'DELETE', token: second, expect: 404 });
  await api(itemPath, { method: 'PATCH', token: first, body: { rating: 6 }, expect: 422 });
  await api(itemPath, { method: 'PATCH', token: first, body: { platform: 'PlayStation 5' }, expect: 422 });
  const updated = await api(itemPath, { method: 'PATCH', token: first, body: { platform: 'Nintendo Switch' } });
  assert.equal(updated.platform, 'Nintendo Switch');
  const note = 'Resume chapter three.';
  for (const status of ['planned', 'playing', 'dropped', 'completed']) {
    const saved = await api(itemPath, { method: 'PATCH', token: first, body: { status, rating: 4, notes: note } });
    assert.equal(saved.status, status);
  }
  let view = await api(`${path}/view`, { token: first });
  assert.equal(view.total, 1);
  assert.equal(view.stale, false);
  const saved = view.items[0];
  assert.equal(saved.status, 'completed');
  assert.equal(saved.rating, 4);
  assert.equal(saved.notes, note);
  assert.equal(saved.game.title, 'Portal 2');
  assert.equal(saved.platform, 'Nintendo Switch');
  await api(`${path}/export.csv`, { token: second, expect: 404 });
  await api(itemPath, { method: 'PATCH', token: first, body: { notes: '=1+2' } });
  const download = await fetch(origin + '/api/v1' + path + '/export.csv', { headers: { Authorization: `Bearer ${first}` } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type'), /text\/csv/);
  assert.match(await download.text(), /"Portal 2","Nintendo Switch","completed","4","'=1\+2"/);
  await api(itemPath, { method: 'PATCH', token: first, body: { rating: null, notes: '' } });
  await api(itemPath, { method: 'DELETE', token: first, expect: 204 });
  view = await api(`${path}/view`, { token: first });
  assert.equal(view.total, 0);
  await api(path, { method: 'DELETE', token: first, expect: 204 });
});

test('the gateway keeps private responses out of browser caches', async () => {
  const token = await newAccount();
  const response = await fetch(origin + '/api/v1/backlogs', {
    headers: { Authorization: 'Bearer ' + token }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), []);

  const expired = await fetch(origin + '/api/v1/backlogs', {
    headers: { Authorization: 'Bearer invalid-token' }
  });
  assert.equal(expired.status, 401);
  assert.equal(expired.headers.get('www-authenticate'), 'Bearer');
  assert.equal(expired.headers.get('cache-control'), 'no-store');
  assert.equal((await expired.json()).code, 'invalid_token');
});

test('private backlog filters, progress summary and suggestions apply to the full list', async () => {
  const token = await newAccount();
  const other = await newAccount();
  const { id } = await api('/backlogs', { method: 'POST', token, body: { name: 'Weekend games' }, expect: 201 });
  const path = `/backlogs/${id}`;
  async function add(title, platform) {
    const { items: [game] } = await api('/games?' + new URLSearchParams({ q: title }));
    return api(`${path}/items`, { method: 'POST', token, body: { gameId: game.id, platform }, expect: 201 });
  }
  const hades = await add('Hades', 'PC');
  const portal = await add('Portal 2', 'Nintendo Switch');
  const tunic = await add('Tunic', 'Nintendo Switch');

  const unfiltered = await api(`${path}/view?pageSize=1`, { token });
  assert.equal(unfiltered.items[0].gameId, hades.gameId);
  assert.equal(unfiltered.overview.suggestion.gameId, hades.gameId);
  assert.equal(unfiltered.overview.averageRating, null);
  assert.equal(unfiltered.overview.resume, null);

  const save = (item, body) => api(`${path}/items/${item.gameId}`, { method: 'PATCH', token, body });
  await save(hades, { status: 'playing', rating: 5 });
  await save(portal, { status: 'playing', rating: 4, notes: 'Resume chapter three.' });

  const filteredPath = `${path}/view?pageSize=1&status=planned&platform=Nintendo+Switch`;
  await api(filteredPath, { expect: 401 });
  await api(filteredPath, { token: other, expect: 404 });
  const filtered = await api(filteredPath, { token });
  assert.deepEqual(filtered.items.map(item => item.gameId), [tunic.gameId]);
  assert.equal(filtered.total, 1);
  assert.equal(filtered.overview.total, 3);
  assert.deepEqual(filtered.overview.counts, { planned: 1, playing: 2, completed: 0, dropped: 0 });
  assert.equal(filtered.overview.averageRating, 4.5);
  assert.deepEqual(filtered.overview.platforms, ['Nintendo Switch', 'PC']);
  assert.deepEqual(filtered.overview.resume, {
    gameId: portal.gameId, title: 'Portal 2', platform: 'Nintendo Switch', notes: 'Resume chapter three.', position: 2
  });
  assert.deepEqual(filtered.overview.suggestion, {
    gameId: tunic.gameId, title: 'Tunic', genre: tunic.snapshot.genre, platform: 'Nintendo Switch'
  });
  const empty = await api(`${filteredPath}&genre=Puzzle`, { token });
  assert.equal(empty.total, 0);
  assert.equal(empty.overview.suggestion, null);
  assert.equal(empty.overview.counts.playing, 2);
  await api(`${path}/view?status=unknown`, { token, expect: 422 });
  await api(`${path}/view?genre=Puzzle&genre=Action`, { token, expect: 422 });
});

test('Smart API returns public catalogue games matching the requested platform', async () => {
  const result = await api('/smart/recommendations', {
    method: 'POST', body: { platform: 'Nintendo Switch', mood: 'relax' }
  });
  assert.ok(['llm', 'catalogue'].includes(result.source));
  assert.equal(result.recommendations.length, 1);
  const [{ game, reason }] = result.recommendations;
  assert.ok(game.platforms.includes('Nintendo Switch'));
  assert.equal((await api('/games/' + game.id)).title, game.title);
  assert.ok(reason.length > 0);
  await api('/smart/recommendations', { method: 'POST', body: { mood: 'unexpected' }, expect: 422 });
  const empty = await api('/smart/recommendations', { method: 'POST', body: { platform: 'Unavailable' } });
  assert.deepEqual(empty.recommendations, []);
});

test('Wikidata metadata uses the stored game ID and always returns usable catalogue fields', async () => {
  const { items: [portal] } = await api('/games?q=Portal%202');
  assert.equal(portal.wikidataId, 'Q279446');
  const path = '/games/' + portal.id + '/wikidata';
  const result = await api(path);
  assert.equal(result.sourceUrl, 'https://www.wikidata.org/wiki/Q279446');
  assert.ok(result.label && result.description);
  if (!result.wikidataFields.includes('description')) assert.equal(result.description, portal.description);
  if (result.status !== 'local') {
    const cached = await api(path);
    assert.equal(cached.status, 'cache');
    assert.equal(cached.description, result.description);
    assert.equal(new Date(cached.fetchedAt).getTime(), new Date(result.fetchedAt).getTime());
  }
  await api('/games/' + randomUUID() + '/wikidata', { expect: 404 });
});

test('catalogue title searches tolerate keyboard apostrophes and keep punctuation literal', async () => {
  for (const q of ["Baldur's Gate", 'Baldur\u2019s Gate']) {
    const { items } = await api('/games?' + new URLSearchParams({ q }));
    assert.deepEqual(items.map(game => game.title), ['Baldur\u2019s Gate 3']);
  }
  const literal = await api('/games?' + new URLSearchParams({ q: "Baldur's.*" }));
  assert.equal(literal.total, 0);
});

test('backlog summaries expose current counts without private item details', async () => {
  const token = await newAccount();
  const lists = [];
  for (const name of ['Weekend', 'Next month']) {
    lists.push(await api('/backlogs', { method: 'POST', token, body: { name }, expect: 201 }));
  }
  const { items: [game] } = await api('/games?q=Portal+2');
  const path = '/backlogs/' + lists[0].id + '/items';
  await api(path, { method: 'POST', token, body: { gameId: game.id, platform: 'PC' }, expect: 201 });
  await api(path + '/' + game.id, { method: 'PATCH', token, body: { notes: 'Only in the full list' } });

  const summaries = await api('/backlogs', { token });
  assert.equal(summaries.length, 2);
  for (const { id, name, createdAt } of lists) {
    const itemCount = id === lists[0].id ? 1 : 0;
    assert.deepEqual(summaries.find(row => row.id === id), { id, name, createdAt, itemCount });
  }
  await api(path + '/' + game.id, { method: 'DELETE', token, expect: 204 });
  assert.ok((await api('/backlogs', { token })).every(row => row.itemCount === 0));
});

test('CSV export preserves quoted multiline notes, Unicode and unrated games', async () => {
  const token = await newAccount();
  const { id } = await api('/backlogs', { method: 'POST', token, body: { name: 'Export' }, expect: 201 });
  const path = '/backlogs/' + id;
  const { items: [portal] } = await api('/games?q=Portal+2');
  const { items: [tunic] } = await api('/games?q=Tunic');
  const added = [];
  for (const game of [portal, tunic]) {
    const body = { gameId: game.id, platform: 'PC' };
    added.push(await api(path + '/items', { method: 'POST', token, body, expect: 201 }));
  }
  const notes = 'Chapter "A", room 2\nCaf\u00e9';
  await api(path + '/items/' + portal.id, { method: 'PATCH', token, body: { notes, rating: 5 } });
  const response = await fetch(origin + '/api/v1' + path + '/export.csv', {
    headers: { Authorization: 'Bearer ' + token }
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /attachment; filename="nextplay-backlog.csv"/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const csv = Buffer.from(await response.arrayBuffer()).toString('utf8');
  assert.equal(csv, [
    '\uFEFF"Game","Platform","Status","Rating","Notes","Added at"',
    '"Portal 2","PC","planned","5","Chapter ""A"", room 2\nCaf\u00e9","' + added[0].addedAt + '"',
    '"Tunic","PC","planned","","","' + added[1].addedAt + '"',
    ''
  ].join('\r\n'));
});

test('the gateway serves the production PWA and every file needed for offline startup', async () => {
  const shell = await fetch(origin + '/');
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get('cache-control'), 'no-cache');
  const html = await shell.text();
  assert.match(html, /rel="manifest" href="\/manifest.webmanifest"/);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]);
  assert.ok(assets.some(path => path.endsWith('.js')));
  assert.ok(assets.some(path => path.endsWith('.css')));

  const manifest = await request('/manifest.webmanifest');
  assert.equal(manifest.display, 'standalone');
  assert.equal(new URL(manifest.start_url, shell.url).pathname, '/');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes).sort(), ['192x192', '512x512']);
  const media = { js: /javascript/, css: /text\/css/, png: /image\/png/ };
  for (const path of [...assets, ...manifest.icons.map(icon => icon.src), '/sw.js']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), media[path.split('.').at(-1)], path);
    if (path === '/sw.js') assert.equal(response.headers.get('cache-control'), 'no-cache');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 0, path);
    const icon = manifest.icons.find(icon => icon.src === path);
    if (icon) assert.equal(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20), icon.sizes);
  }
});

test('Swagger UI serves the gateway contract and the local interactive client', async () => {
  const page = await fetch(origin + '/docs/');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<title>NextPlay Gateway API<\/title>/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self';/);
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)];
  assert.ok(scripts.length > 0);
  for (const [, path] of scripts) {
    const url = new URL(path, page.url);
    assert.equal(url.origin, new URL(origin).origin);
    const script = await fetch(url);
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    await script.body.cancel();
  }
  assert.deepEqual(await request('/docs/json'), await request('/openapi.json'));
});

test('Swagger examples reproduce the Portal 2 walkthrough through the gateway', async () => {
  const { paths } = await request('/openapi.json');
  function example(path, method) {
    return paths[path][method].requestBody.content['application/json'].example;
  }

  const credentials = example('/users', 'post');
  assert.deepEqual(credentials, example('/auth/token', 'post'));
  const body = { ...credentials, email: randomUUID() + '+' + credentials.email };
  await api('/users', { method: 'POST', body, expect: 201 });
  const { accessToken: token } = await api('/auth/token', { method: 'POST', body });
  const { id } = await api('/backlogs', {
    method: 'POST', token, body: example('/backlogs', 'post'), expect: 201
  });
  const path = '/backlogs/' + id;
  const addition = example('/backlogs/{backlogId}/items', 'post');
  await api(path + '/items', { method: 'POST', token, body: addition, expect: 201 });
  const edit = example('/backlogs/{backlogId}/items/{gameId}', 'patch');
  await api(path + '/items/' + addition.gameId, { method: 'PATCH', token, body: edit });

  const view = await api(path + '/view', { token });
  assert.equal(view.overview.resume.title, 'Portal 2');
  assert.equal(view.overview.resume.notes, edit.notes);
  assert.equal(view.overview.averageRating, edit.rating);
  await api(path, { method: 'DELETE', token, expect: 204 });
});

test('the public platform list covers all catalogue pages', async () => {
  const contract = await request('/openapi.json');
  assert.ok(contract.paths['/games/platforms'].get.responses[200]);
  const platforms = new Set();
  let page = 1;
  while (true) {
    const data = await api('/games?page=' + page);
    for (const game of data.items) {
      for (const platform of game.platforms) platforms.add(platform);
    }
    if (page * data.pageSize >= data.total) break;
    page++;
  }
  assert.deepEqual(await api('/games/platforms'), [...platforms].sort((a, b) => a.localeCompare(b)));
});
