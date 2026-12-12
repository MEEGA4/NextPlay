export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = 'GET', body, token, signal, csv = false } = {}) {
  const headers = { Accept: csv ? 'text/csv, application/json' : 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch('/api/v1' + path, { method, headers, body: JSON.stringify(body), signal });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new RequestError(0, 'Could not reach NextPlay. Check the connection and try again.');
  }
  if (response.status === 204) return null;
  if (response.ok && csv) return response.blob();
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new RequestError(response.status, 'NextPlay returned an unreadable response. Try again.');
  }
  if (!response.ok) throw new RequestError(response.status, data?.message ?? 'Something went wrong. Try again.');
  return data;
}
