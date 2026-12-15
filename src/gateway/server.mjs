import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { backlogFilters, input, openapi, statuses, uuidPattern } from '../contract.mjs';
import { ApiError, callJson } from '../http.mjs';
import { recommend } from './smart.mjs';

const app = Fastify({
  bodyLimit: 16 * 1024, trustProxy: process.env.TRUST_PROXY === 'loopback' ? 'loopback' : false,
  ajv: { customOptions: { removeAdditional: false } }
});
const prefix = '/api/v1';
const clientPath = fileURLToPath(new URL('../client/dist/', import.meta.url));
const catalogue = process.env.CATALOG_URL ?? 'http://127.0.0.1:8001';
const backlog = process.env.BACKLOG_URL ?? 'http://127.0.0.1:8002';
const validId = new RegExp(uuidPattern);
await app.register(helmet, { contentSecurityPolicy: { directives: {
  upgradeInsecureRequests: null,
  imgSrc: ["'self'", 'data:', 'https://shared.fastly.steamstatic.com', 'https://cdn.prod.website-files.com', 'https://zelda.nintendo.com']
} } });

await app.register(rateLimit, {
  global: false, timeWindow: '1 minute',
  errorResponseBuilder: () => new ApiError(429, 'rate_limited', 'Too many attempts. Wait one minute and try again.')
});
await app.register(swagger, { openapi: { info: openapi.info }, transformObject: () => openapi });
await app.register(swaggerUi, {
  routePrefix: '/docs',
  theme: { title: 'NextPlay Gateway API' },
  uiConfig: { validatorUrl: null },
  staticCSP: {
    'default-src': "'self'", 'base-uri': "'self'", 'frame-ancestors': "'self'", 'object-src': "'none'",
    'script-src': "'self'", 'img-src': ["'self'", 'data:'], 'font-src': ["'self'", 'data:'],
    // Swagger UI injects one style block while mounting. Keep other inline styles blocked.
    'style-src': ["'self'", "'sha256-RL3ie0nH+Lzz2YNqQN83mnU0J1ot4QL7b99vMdIX99w='"]
  }
});

app.setErrorHandler((error, _req, reply) => {
  if (error instanceof ApiError) return reply.code(error.status).send({ code: error.code, message: error.message });
  if (error.validation) return reply.code(422).send({ code: 'invalid_input', message: 'Check the request fields.' });
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return reply.code(413).send({ code: 'body_too_large', message: 'The request body is too large.' });
  }
  if (error.statusCode === 400 || error.statusCode === 415) {
    return reply.code(422).send({ code: 'invalid_json', message: 'Send a valid JSON body.' });
  }
  console.error(error);
  return reply.code(500).send({ code: 'internal_error', message: 'An unexpected error occurred.' });
});

function relay(reply, { status, data }) {
  if (status === 204) return reply.code(204).send();
  if (status === 401 && data.code === 'invalid_token') reply.header('WWW-Authenticate', 'Bearer');
  return reply.code(status).send(data);
}

function proxy(origin, privateRoute = false) {
  return async (req, reply) => {
    const result = await callJson(origin, '/v1' + req.url.slice(prefix.length), {
      method: req.method,
      body: req.body,
      authorization: privateRoute ? req.headers.authorization : undefined
    });
    return relay(reply, result);
  };
}

function paginationValue(value, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    throw new ApiError(422, 'invalid_pagination', 'Use a valid page and page size.');
  }
  return Number(value);
}

const rateOptions = max => ({ config: { rateLimit: { max } } });

await app.register(async api => {
  api.addHook('onRequest', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); });
  for (const path of ['/games', '/games/genres', '/games/platforms', '/games/:gameId']) api.get(path, proxy(catalogue));
  api.get('/games/:gameId/wikidata', rateOptions(60), proxy(catalogue));
  for (const path of ['/users', '/auth/token']) api.post(path, rateOptions(30), proxy(backlog));
  api.post('/smart/recommendations', { ...rateOptions(10), schema: { body: input.smart } },
    async req => recommend(catalogue, req.body));
  api.get('/backlogs/:backlogId/view', {
    schema: { querystring: { type: 'object', properties: backlogFilters } }
  }, backlogView);
  api.get('/backlogs/:backlogId/export.csv', exportBacklog);
  for (const [url, method] of [
    ['/backlogs', ['GET', 'POST']],
    ['/backlogs/:backlogId', ['GET', 'PATCH', 'DELETE']],
    ['/backlogs/:backlogId/items', 'POST'],
    ['/backlogs/:backlogId/items/:gameId', ['PATCH', 'DELETE']]
  ]) {
    api.route({ url, method, handler: proxy(backlog, true) });
  }
  api.setNotFoundHandler((_req, reply) => reply.code(404).send({
    code: 'route_not_found', message: 'This API route does not exist.'
  }));
}, { prefix });

function backlogOverview(items, matchesPreferences) {
  const counts = Object.fromEntries(statuses.map(status => [status, 0]));
  const platforms = new Set();
  const genres = new Set();
  let rated = 0;
  let ratingTotal = 0;
  let latestActivity = '';
  let resume = null;
  let suggestion = null;

  for (const item of items) {
    const { gameId, platform, status, rating, notes, snapshot: { title, genre } } = item;
    counts[status]++;
    if (platform) platforms.add(platform);
    genres.add(genre);
    if (rating != null) {
      ratingTotal += rating;
      rated++;
    }
    const activity = item.updatedAt ?? item.addedAt;
    if (status === 'playing' && activity >= latestActivity) {
      latestActivity = activity;
      resume = { gameId, title, platform, notes, position: counts.playing };
    }
    if (!suggestion && status === 'planned' && matchesPreferences(item)) {
      suggestion = { gameId, title, platform, genre };
    }
  }

  return {
    total: items.length, counts, averageRating: rated ? ratingTotal / rated : null,
    platforms: [...platforms].sort(), genres: [...genres].sort(), resume, suggestion
  };
}

async function backlogView(req, reply) {
  const { backlogId } = req.params;
  if (!validId.test(backlogId)) throw new ApiError(422, 'invalid_id', 'The backlog ID must be a UUID.');
  const authorization = req.headers.authorization;
  const owned = await callJson(backlog, `/v1/backlogs/${backlogId}`, { authorization });
  if (owned.status !== 200) return relay(reply, owned);
  const page = paginationValue(req.query.page, 1, 10000);
  const pageSize = paginationValue(req.query.pageSize, 12, 24);
  const { status, platform, genre } = req.query;
  const { items, ...list } = owned.data;
  const matchesPreferences = item => (!platform || item.platform === platform) && (!genre || item.snapshot.genre === genre);
  const matching = items.filter(item => (!status || item.status === status) && matchesPreferences(item));
  const selection = matching.slice((page - 1) * pageSize, page * pageSize);
  let liveGames = [];
  if (selection.length) {
    try {
      const lookup = await callJson(catalogue, '/v1/games/lookup', {
        method: 'POST', body: { ids: selection.map(item => item.gameId) }
      });
      if (lookup.status === 200) liveGames = lookup.data;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 503) throw error;
    }
  }
  const gamesById = new Map(liveGames.map(game => [game.id, game]));
  const entries = selection.map(item => {
    const liveGame = gamesById.get(item.gameId);
    return { ...item, game: liveGame ?? { id: item.gameId, ...item.snapshot }, stale: !liveGame };
  });
  return {
    ...list, page, pageSize, total: matching.length, items: entries, stale: entries.some(item => item.stale),
    overview: backlogOverview(items, matchesPreferences)
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  // Quoting preserves separators, while the apostrophe prevents interpretation as a spreadsheet formula.
  const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

async function exportBacklog(req, reply) {
  const { backlogId } = req.params;
  if (!validId.test(backlogId)) throw new ApiError(422, 'invalid_id', 'The backlog ID must be a UUID.');
  const owned = await callJson(backlog, '/v1/backlogs/' + backlogId, { authorization: req.headers.authorization });
  if (owned.status !== 200) return relay(reply, owned);
  const rows = [
    ['Game', 'Platform', 'Status', 'Rating', 'Notes', 'Added at'],
    ...owned.data.items.map(item => [item.snapshot.title, item.platform, item.status, item.rating, item.notes, item.addedAt])
  ];
  const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return reply.header('Content-Disposition', 'attachment; filename="nextplay-backlog.csv"')
    .type('text/csv; charset=utf-8').send('\uFEFF' + csv);
}

app.get('/health', async () => {
  const results = await Promise.all([callJson(catalogue, '/health'), callJson(backlog, '/health')]);
  if (results.some(result => result.status !== 200)) {
    throw new ApiError(503, 'service_unavailable', 'A required service is unavailable.');
  }
  return { status: 'ok' };
});
app.get('/openapi.json', () => openapi);
await app.register(staticFiles, {
  root: clientPath,
  setHeaders: (reply, path) => {
    if (path.endsWith('.html') || path.endsWith('sw.js')) reply.header('Cache-Control', 'no-cache');
  }
});
const address = await app.listen({ port: Number(process.env.PORT ?? 8080), host: process.env.HOST ?? '127.0.0.1' });
console.log(`Listening on ${address}`);
