import { randomBytes, randomUUID, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { jwtVerify, SignJWT } from 'jose';
import { MongoClient } from 'mongodb';
import { input, uuidPattern } from '../contract.mjs';
import { ApiError, appWithJson, callJson, handleError, listen } from '../http.mjs';

const app = appWithJson();
const scrypt = promisify(derive);
const jwtSecret = process.env.JWT_SECRET;
if (jwtSecret && Buffer.byteLength(jwtSecret) < 32) throw new Error('JWT_SECRET must be at least 32 bytes.');
const key = jwtSecret ? Buffer.from(jwtSecret) : randomBytes(32);
const jwtOptions = { issuer: 'nextplay-backlog', audience: 'nextplay', algorithms: ['HS256'] };
const catalogue = process.env.CATALOG_URL ?? 'http://127.0.0.1:8001';
const client = new MongoClient(process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27017', {
  serverSelectionTimeoutMS: 2500, waitQueueTimeoutMS: 1500, socketTimeoutMS: 3500
});
const db = client.db('nextplay_backlog');
const users = db.collection('users');
const lists = db.collection('lists');
const ajv = new Ajv2020();
const validId = new RegExp(uuidPattern);
const notFound = () => new ApiError(404, 'backlog_not_found', 'This backlog is unavailable.');
const noItem = () => new ApiError(404, 'item_not_found', 'This game is not in this backlog.');
const invalidPlatform = () => new ApiError(422, 'invalid_platform', 'Choose a platform available for this game.');
const invalidCredentials = () => new ApiError(401, 'invalid_credentials', 'The email or password is incorrect.');

await client.connect();
await users.createIndex({ email: 1 }, { unique: true });
await lists.createIndex({ ownerId: 1, createdAt: 1 });

function body(schema) {
  const validate = ajv.compile(schema);
  return (req, _res, next) => {
    if (!validate(req.body)) {
      const { instancePath, message } = validate.errors[0];
      throw new ApiError(422, 'invalid_input', `${instancePath.slice(1) || 'Request'} ${message}.`);
    }
    next();
  };
}

function listName(raw) {
  const name = raw.trim();
  if (!name) throw new ApiError(422, 'invalid_name', 'Enter a name for your backlog.');
  return name;
}

async function authenticate(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const match = /^Bearer ([^ ]+)$/i.exec(req.get('Authorization') ?? '');
  if (match) {
    try {
      const { payload } = await jwtVerify(match[1], key, { ...jwtOptions, requiredClaims: ['sub', 'exp'] });
      if (validId.test(payload.sub)) {
        req.userId = payload.sub;
        return next();
      }
    } catch {
      // Token failures share the same response so clients can restart their session.
    }
  }
  res.set('WWW-Authenticate', 'Bearer');
  throw new ApiError(401, 'invalid_token', 'Sign in again to access your backlogs.');
}

function ownerFilter(req) {
  return { _id: req.params.backlogId, ownerId: req.userId };
}

const itemView = item => ({ ...item, platform: item.platform ?? null });
const view = ({ _id, name, createdAt, items }) => ({ id: _id, name, createdAt, items: items.map(itemView) });

const userProfile = ({ _id, email }) => ({ id: _id, email });

app.get('/health', async (_req, res) => {
  await client.db('admin').command({ ping: 1 });
  res.json({ status: 'ok' });
});

app.post('/v1/users', body(input.credentials), async (req, res) => {
  const email = req.body.email.toLowerCase();
  const salt = randomBytes(16);
  const hash = await scrypt(req.body.password, salt, 64);
  const user = { _id: randomUUID(), email, salt: salt.toString('hex'), passwordHash: hash.toString('hex'), createdAt: new Date() };
  try {
    await users.insertOne(user);
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'email_in_use', 'An account already uses this email.');
    throw error;
  }
  res.set('Cache-Control', 'no-store').status(201).json(userProfile(user));
});

app.post('/v1/auth/token', body(input.login), async (req, res) => {
  const user = await users.findOne({ email: req.body.email.toLowerCase() });
  const salt = user ? Buffer.from(user.salt, 'hex') : Buffer.alloc(16);
  const hash = await scrypt(req.body.password, salt, 64);
  const expected = user ? Buffer.from(user.passwordHash, 'hex') : Buffer.alloc(64);
  if (!timingSafeEqual(hash, expected) || !user) throw invalidCredentials();
  const accessToken = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setSubject(user._id)
    .setIssuer(jwtOptions.issuer).setAudience(jwtOptions.audience).setIssuedAt().setExpirationTime('1h').sign(key);
  res.set('Cache-Control', 'no-store').json({ accessToken, tokenType: 'Bearer', expiresIn: 3600, user: userProfile(user) });
});

app.use('/v1/backlogs', authenticate);
for (const param of ['backlogId', 'gameId']) {
  app.param(param, (_req, _res, next, value) => {
    if (!validId.test(value)) throw new ApiError(422, 'invalid_id', 'The ID must be a UUID.');
    next();
  });
}

app.get('/v1/backlogs', async (req, res) => {
  const summaries = await lists.aggregate([
    { $match: { ownerId: req.userId } },
    { $sort: { createdAt: 1, _id: 1 } },
    { $project: { _id: 0, id: '$_id', name: 1, createdAt: 1, itemCount: { $size: '$items' } } }
  ]).toArray();
  res.json(summaries);
});

app.post('/v1/backlogs', body(input.name), async (req, res) => {
  const list = { _id: randomUUID(), ownerId: req.userId, name: listName(req.body.name), createdAt: new Date(), items: [] };
  await lists.insertOne(list);
  res.status(201).json(view(list));
});

app.get('/v1/backlogs/:backlogId', async (req, res) => {
  const list = await lists.findOne(ownerFilter(req));
  if (!list) throw notFound();
  res.json(view(list));
});

app.patch('/v1/backlogs/:backlogId', body(input.name), async (req, res) => {
  const list = await lists.findOneAndUpdate(ownerFilter(req), { $set: { name: listName(req.body.name) } }, { returnDocument: 'after' });
  if (!list) throw notFound();
  res.json(view(list));
});

app.delete('/v1/backlogs/:backlogId', async (req, res) => {
  if (!(await lists.deleteOne(ownerFilter(req))).deletedCount) throw notFound();
  res.status(204).end();
});

app.post('/v1/backlogs/:backlogId/items', body(input.add), async (req, res) => {
  const { gameId, platform } = req.body;
  if (!(await lists.findOne(ownerFilter(req), { projection: { _id: 1 } }))) throw notFound();
  const game = await callJson(catalogue, `/v1/games/${gameId}`);
  if (game.status === 404) throw new ApiError(422, 'unknown_game', 'Choose a game from the catalogue.');
  if (game.status !== 200) throw new ApiError(503, 'catalog_unavailable', 'The catalogue is unavailable. Try again shortly.');
  const { id, title, platforms, genre, year, description, artwork } = game.data;
  if (!platforms.includes(platform)) throw invalidPlatform();
  const snapshot = { title, platforms, genre, year, description, artwork };
  const item = { gameId: id, platform, status: 'planned', rating: null, notes: '', addedAt: new Date(), snapshot };
  // Both constraints are checked in the same write so concurrent additions cannot duplicate or overfill the list.
  const added = await lists.updateOne({
    ...ownerFilter(req), 'items.gameId': { $ne: gameId }, 'items.99': { $exists: false }
  }, { $push: { items: item } });
  if (!added.modifiedCount) {
    const list = await lists.findOne(ownerFilter(req));
    if (!list) throw notFound();
    if (list.items.some(entry => entry.gameId === gameId)) {
      throw new ApiError(409, 'duplicate_game', 'This game is already in this backlog.');
    }
    throw new ApiError(409, 'backlog_limit', 'A backlog can contain up to 100 games. Retry if space was just freed.');
  }
  res.status(201).json(item);
});

app.patch('/v1/backlogs/:backlogId/items/:gameId', body(input.edit), async (req, res) => {
  const gameId = req.params.gameId;
  const { platform } = req.body;
  const matchingItem = { gameId };
  if (platform) matchingItem['snapshot.platforms'] = platform;
  const fields = Object.fromEntries(Object.entries(req.body).map(([field, value]) => [`items.$.${field}`, value]));
  const owner = ownerFilter(req);
  const list = await lists.findOneAndUpdate({ ...owner, items: { $elemMatch: matchingItem } },
    { $set: fields, $currentDate: { 'items.$.updatedAt': true } }, { returnDocument: 'after' });
  if (!list) {
    if (platform && await lists.findOne({ ...owner, 'items.gameId': gameId }, { projection: { _id: 1 } })) {
      throw invalidPlatform();
    }
    throw noItem();
  }
  res.json(itemView(list.items.find(item => item.gameId === gameId)));
});

app.delete('/v1/backlogs/:backlogId/items/:gameId', async (req, res) => {
  const gameId = req.params.gameId;
  const result = await lists.updateOne({ ...ownerFilter(req), 'items.gameId': gameId }, { $pull: { items: { gameId } } });
  if (!result.modifiedCount) throw noItem();
  res.status(204).end();
});

app.use((_req, _res, next) => next(new ApiError(404, 'route_not_found', 'This API route does not exist.')));
app.use(handleError);
const server = listen(app, Number(process.env.PORT ?? 8002));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => client.close()));
}
