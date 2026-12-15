export const uuidPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
export const statuses = ['planned', 'playing', 'completed', 'dropped'];

const str = { type: 'string' };
const integer = { type: 'integer' };
const boolean = { type: 'boolean' };
const id = { type: 'string', pattern: uuidPattern };
const date = { type: 'string', format: 'date-time' };
const email = { type: 'string', maxLength: 254, pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' };
const status = { type: 'string', enum: statuses };
const rating = { type: ['integer', 'null'], minimum: 1, maximum: 5 };
const notes = { type: 'string', maxLength: 2000 };
const platform = { type: 'string', minLength: 1, maxLength: 60 };
const genre = { type: 'string', minLength: 1, maxLength: 60 };
const array = items => ({ type: 'array', items });
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', additionalProperties: false, properties, required
});

export const backlogFilters = { status, platform, genre };

export const input = {
  credentials: object({ email, password: { type: 'string', minLength: 8, maxLength: 128, writeOnly: true } }),
  login: object({ email, password: { type: 'string', minLength: 1, maxLength: 128, writeOnly: true } }),
  name: object({ name: { type: 'string', minLength: 1, maxLength: 80 } }),
  add: object({ gameId: id, platform }),
  smart: object({ platform, genre,
    mood: { type: 'string', enum: ['story', 'challenge', 'relax', 'co-op'] } }, []),
  edit: { ...object({ status, rating, notes, platform }, []), minProperties: 1 }
};

const ref = name => ({ $ref: `#/components/schemas/${name}` });
const page = { type: 'integer', minimum: 1, maximum: 10000, default: 1 };
const size = (limit, initial) => ({ type: 'integer', minimum: 1, maximum: limit, default: initial });
const query = (name, schema) => ({ in: 'query', name, schema });
const pathId = name => ({ in: 'path', name, required: true, schema: id });
const json = schema => ({ 'application/json': { schema } });
const baseBacklog = { id, name: str, createdAt: date };
const gameFields = { title: str, genre: str, year: integer, platforms: array(str), description: str };
const artwork = ref('Artwork');
const optionalUri = { type: ['string', 'null'], format: 'uri' };
const optionalQid = { type: ['string', 'null'], pattern: '^Q[1-9][0-9]*$' };
const externalGameFields = { wikidataId: optionalQid, officialWebsite: optionalUri };
const itemFields = {
  gameId: id, platform: { anyOf: [platform, { type: 'null' }] }, status, rating, notes, addedAt: date, snapshot: ref('GameSnapshot')
};
const activityFields = { ...itemFields, updatedAt: date };
const backlogPick = { gameId: id, title: str, platform: itemFields.platform };
const paging = { page: integer, pageSize: integer, total: integer };
const errorDescriptions = {
  401: 'Invalid credentials or bearer token',
  404: 'Resource unavailable to this caller',
  409: 'Duplicate account, duplicate item or backlog limit',
  413: 'Request body too large',
  422: 'Invalid input',
  429: 'Too many requests for this endpoint',
  500: 'Unexpected server error',
  503: 'Service unavailable'
};

const demoAccount = { email: 'player@example.test', password: 'OnlyForThisDemo!42' };
const requestExamples = new Map([
  [input.credentials, demoAccount],
  [input.login, demoAccount],
  [input.name, { name: 'Playing next' }],
  [input.add, { gameId: 'adc2f356-d488-51cb-86f1-4545f11bfc41', platform: 'Nintendo Switch' }],
  [input.edit, { status: 'playing', rating: 4, notes: 'Resume chapter three.' }],
  [input.smart, { platform: 'Nintendo Switch', genre: 'Puzzle', mood: 'relax' }]
]);

function operation(summary, success, result, { parameters, body, secured = false, errors = [], media = 'application/json' } = {}) {
  const responses = {
    [success]: result ? { description: 'Success', content: { [media]: { schema: result } } } : { description: 'Deleted' }
  };
  const codes = [...new Set([...(secured ? [401] : []), ...(body ? [413] : []), ...errors, 500, 503])];
  for (const code of codes) responses[code] = { description: errorDescriptions[code], content: json(ref('Error')) };
  return {
    summary, parameters, security: secured ? [{ bearerAuth: [] }] : undefined, responses,
    requestBody: body ? {
      required: true,
      content: { 'application/json': { schema: body, example: requestExamples.get(body) } }
    } : undefined
  };
}

const protectedRoute = { secured: true };
const backlogPath = [pathId('backlogId')];
const itemPath = [...backlogPath, pathId('gameId')];
const backlogRoute = { secured: true, parameters: backlogPath };
const itemRoute = { secured: true, parameters: itemPath };

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'NextPlay Gateway API', version: '1.0.0',
    description: 'Try POST /users with a unique test email and a throwaway password. Use the same values in POST /auth/token. ' +
      'Paste only the accessToken value into Authorize. Create a backlog and use its id with the Portal 2 examples below.'
  },
  servers: [{ url: '/api/v1' }],
  paths: {
    '/games': { get: operation('Search by title or platform and filter by genre', 200, ref('GamePage'), {
      parameters: [query('q', { ...str, maxLength: 80 }), query('genre', { ...str, maxLength: 60 }),
        query('page', page), query('pageSize', size(24, 12))], errors: [422]
    }) },
    '/games/genres': { get: operation('List catalogue genres', 200, array(str)) },
    '/games/platforms': { get: operation('List platforms represented in the catalogue', 200, array(str)) },
    '/smart/recommendations': { post: operation('Recommend a game from the catalogue', 200, ref('Recommendations'), {
      body: input.smart, errors: [422, 429]
    }) },
    '/games/{gameId}': { get: operation('Get a game', 200, ref('Game'), {
      parameters: [pathId('gameId')], errors: [404, 422]
    }) },
    '/games/{gameId}/wikidata': { get: operation('Get Wikidata metadata with local fallback', 200, ref('GameEnrichment'), {
      parameters: [pathId('gameId')], errors: [404, 422, 429]
    }) },
    '/users': { post: operation('Register an account', 201, ref('User'), { body: input.credentials, errors: [409, 422, 429] }) },
    '/auth/token': { post: operation('Sign in and obtain a bearer token', 200, ref('Session'), {
      body: input.login, errors: [401, 422, 429]
    }) },
    '/backlogs': {
      get: operation('List private backlogs', 200, array(ref('BacklogSummary')), protectedRoute),
      post: operation('Create a private backlog', 201, ref('Backlog'), { ...protectedRoute, body: input.name, errors: [422] })
    },
    '/backlogs/{backlogId}': {
      get: operation('Read a private backlog', 200, ref('Backlog'), { ...backlogRoute, errors: [404, 422] }),
      patch: operation('Rename a private backlog', 200, ref('Backlog'), { ...backlogRoute, body: input.name, errors: [404, 422] }),
      delete: operation('Delete a private backlog', 204, null, { ...backlogRoute, errors: [404, 422] })
    },
    '/backlogs/{backlogId}/view': {
      get: operation('Filter a private backlog and read its progress overview', 200, ref('BacklogView'), {
        ...backlogRoute, parameters: [
          ...backlogPath, query('page', page), query('pageSize', size(24, 12)),
          ...Object.entries(backlogFilters).map(([name, schema]) => query(name, schema))
        ], errors: [404, 422]
      })
    },
    '/backlogs/{backlogId}/export.csv': {
      get: operation('Download the complete private backlog as CSV', 200, str, {
        ...backlogRoute, media: 'text/csv', errors: [404, 422]
      })
    },
    '/backlogs/{backlogId}/items': {
      post: operation('Add a game on a supported platform', 201, ref('Item'), { ...backlogRoute, body: input.add, errors: [404, 409, 422] })
    },
    '/backlogs/{backlogId}/items/{gameId}': {
      patch: operation('Update the platform, progress, rating or notes', 200, ref('Item'), { ...itemRoute, body: input.edit, errors: [404, 422] }),
      delete: operation('Remove a game', 204, null, { ...itemRoute, errors: [404, 422] })
    }
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: object({ code: str, message: str }),
      Artwork: object({ url: { ...str, format: 'uri' }, sourceUrl: { ...str, format: 'uri' } }),
      Recommendations: object({
        source: { type: 'string', enum: ['llm', 'catalogue'] }, model: str,
        recommendations: array(object({ game: ref('Game'), reason: str }))
      }, ['source', 'recommendations']),
      GameSnapshot: object({ ...gameFields, artwork }, Object.keys(gameFields)),
      Game: object({ id, ...gameFields, artwork, ...externalGameFields }),
      GameView: object({ id, ...gameFields, artwork, ...externalGameFields }, ['id', ...Object.keys(gameFields)]),
      GameEnrichment: object({
        status: { type: 'string', enum: ['wikidata', 'cache', 'local'] },
        wikidataId: optionalQid, sourceUrl: optionalUri, fetchedAt: { type: ['string', 'null'], format: 'date-time' },
        label: str, description: str, officialWebsite: optionalUri,
        wikidataFields: array({ type: 'string', enum: ['label', 'description', 'officialWebsite'] })
      }),
      GamePage: object({ ...paging, items: array(ref('Game')) }),
      User: object({ id, email }),
      Session: object({ accessToken: str, tokenType: { const: 'Bearer' }, expiresIn: integer, user: ref('User') }),
      BacklogSummary: object({ ...baseBacklog, itemCount: integer }),
      Backlog: object({ ...baseBacklog, items: array(ref('Item')) }),
      Item: object(activityFields, Object.keys(itemFields)),
      ItemView: object({ ...activityFields, game: ref('GameView'), stale: boolean }, [...Object.keys(itemFields), 'game', 'stale']),
      BacklogOverview: object({
        total: { ...integer, description: 'Number of games in the full backlog.' },
        counts: object(Object.fromEntries(statuses.map(value => [value, integer]))),
        averageRating: { type: ['number', 'null'], description: 'Mean rating among rated games in the full backlog.' },
        platforms: array(platform), genres: array(genre),
        resume: { description: 'Most recently edited game in progress.', anyOf: [
          object({ ...backlogPick, notes, position: { ...integer, description: 'One-based position among all playing games.' } }),
          { type: 'null' }
        ] },
        suggestion: { description: 'First planned game matching the selected platform and genre.', anyOf: [
          object({ ...backlogPick, genre }), { type: 'null' }
        ] }
      }),
      BacklogView: object({
        ...baseBacklog, ...paging, total: { ...integer, description: 'Number of games matching the current filters.' },
        items: array(ref('ItemView')), stale: boolean, overview: ref('BacklogOverview')
      })
    }
  }
};
