import express from 'express';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function appWithJson() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  return app;
}

export function handleError(error, _req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof ApiError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  if (error.type === 'entity.parse.failed') {
    return res.status(422).json({ code: 'invalid_json', message: 'Send a valid JSON body.' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ code: 'body_too_large', message: 'The request body is too large.' });
  }
  if (error.name?.startsWith('Mongo')) {
    console.error(error.name);
    return res.status(503).json({ code: 'database_unavailable', message: 'The database is unavailable. Try again shortly.' });
  }
  console.error(error);
  res.status(500).json({ code: 'internal_error', message: 'An unexpected error occurred.' });
}

export async function callJson(origin, path, { method = 'GET', body, authorization } = {}) {
  const headers = { Accept: 'application/json' };
  if (authorization) headers.Authorization = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const response = await fetch(origin + path, {
      method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(4500), redirect: 'error'
    });
    const data = response.status === 204 ? undefined : await response.json();
    return { status: response.status, data };
  } catch {
    throw new ApiError(503, 'service_unavailable', 'A required service is unavailable. Try again shortly.');
  }
}

export function listen(app, port) {
  return app.listen(port, process.env.HOST ?? '127.0.0.1', () => {
    console.log(`Listening on port ${port}`);
  });
}
