const CACHE = 'nextplay-pwa-v2';
const CATALOGUE = '/nextplay-offline-catalogue';
const GAMES = '/api/v1/games';
const OUTAGE_STATUSES = new Set([502, 503, 504]);

async function saveCatalogue(cache) {
  const first = await fetch(GAMES + '?page=1&pageSize=24', { credentials: 'omit', cache: 'no-store' });
  if (!first.ok) return;
  const data = await first.json();
  const pages = Math.ceil(data.total / data.pageSize);
  const items = [...data.items];
  for (let page = 2; page <= pages; page++) {
    const response = await fetch(GAMES + '?page=' + page + '&pageSize=24', { credentials: 'omit', cache: 'no-store' });
    if (!response.ok) return;
    items.push(...(await response.json()).items);
  }
  // A changing catalogue can shift items between pages while we read them.
  if (items.length !== data.total || new Set(items.map(game => game.id)).size !== items.length) return;
  await cache.put(CATALOGUE, Response.json(items));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const shell = await fetch('/', { cache: 'reload' });
    if (!shell.ok) throw new Error('Cannot save the NextPlay app shell.');
    const markup = await shell.clone().text();
    const assets = [...markup.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]);
    await cache.addAll(['/manifest.webmanifest', '/icons/nextplay-192.png', '/icons/nextplay-512.png', ...assets]);
    await cache.put('/', shell);
    await saveCatalogue(cache).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const versions = await caches.keys();
    await Promise.all(versions.filter(key => key.startsWith('nextplay-pwa-') && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

let catalogueRefresh;

self.addEventListener('message', event => {
  if (event.data !== 'save-catalogue') return;
  catalogueRefresh ??= caches.open(CACHE)
    .then(saveCatalogue)
    .catch(() => {})
    .finally(() => { catalogueRefresh = undefined; });
  event.waitUntil(catalogueRefresh);
});

// Storage can be revoked or fill up after installation. Keep the network response usable.
const readCached = key => caches.open(CACHE).then(cache => cache.match(key)).catch(() => undefined);
const saveResponse = (key, response) => caches.open(CACHE)
  .then(cache => cache.put(key, response.clone())).catch(() => {});

async function offlineCatalogue(url, upstreamError) {
  const saved = await readCached(CATALOGUE);
  if (!saved) return upstreamError ?? Response.json({ code: 'offline', message: 'Reconnect to save the catalogue for offline use.' }, { status: 503 });
  const games = await saved.json();
  if (url.pathname === GAMES + '/genres' || url.pathname === GAMES + '/platforms') {
    const values = url.pathname.endsWith('/platforms')
      ? games.flatMap(game => game.platforms)
      : games.map(game => game.genre);
    return Response.json([...new Set(values)].sort((a, b) => a.localeCompare(b)));
  }
  if (url.pathname !== GAMES) {
    const game = games.find(item => url.pathname === GAMES + '/' + item.id);
    return game ? Response.json(game) : Response.json({ code: 'game_not_found', message: 'This game is not in the saved catalogue.' }, { status: 404 });
  }
  const normalize = value => value.toLowerCase().replaceAll('\u2019', "'");
  const params = url.searchParams;
  const rawQuery = params.get('q') ?? '';
  const rawGenre = params.get('genre') ?? '';
  const page = Number(params.get('page') ?? 1);
  const pageSize = Number(params.get('pageSize') ?? 12);
  if (!Number.isInteger(page) || page < 1 || page > 10000 ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 24 ||
      [...rawQuery].length > 80 || [...rawGenre].length > 60) {
    return Response.json({
      code: 'invalid_input', message: 'Check the game ID or search parameters.'
    }, { status: 422 });
  }
  const query = normalize(rawQuery.trim());
  const genre = rawGenre.trim();
  const filtered = games.filter(game => (!genre || game.genre === genre) && (!query ||
    [game.title, ...game.platforms].some(value => normalize(value).includes(query))));
  return Response.json({ items: filtered.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: filtered.length, cached: true });
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('Authorization')) return;
  if (url.pathname === GAMES || url.pathname === GAMES + '/genres' || url.pathname === GAMES + '/platforms' || /^\/api\/v1\/games\/[\da-f-]{36}$/.test(url.pathname)) {
    event.respondWith(fetch(request).then(
      response => OUTAGE_STATUSES.has(response.status) ? offlineCatalogue(url, response) : response,
      () => offlineCatalogue(url)
    ));
  } else if (url.pathname === '/' && request.mode === 'navigate') {
    event.respondWith((async () => {
      const response = await fetch(request).catch(() => undefined);
      if (response?.ok) await saveResponse('/', response);
      if (!response || OUTAGE_STATUSES.has(response.status)) {
        return (await readCached('/')) ?? response ?? Response.error();
      }
      return response;
    })());
  } else if (/^\/(assets|icons)\//.test(url.pathname) || url.pathname === '/manifest.webmanifest') {
    event.respondWith((async () => {
      const cached = await readCached(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await saveResponse(request, response);
      return response;
    })());
  }
});
