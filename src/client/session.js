const sessionKey = 'nextplay-session';

export function readSession() {
  let session;
  try {
    session = JSON.parse(sessionStorage.getItem(sessionKey));
  } catch {
    // Browsers can deny storage access or restore an incomplete session.
    return null;
  }
  if (!session) return null;
  const fields = [session.accessToken, session.user?.id, session.user?.email];
  if (fields.every(field => typeof field === 'string' && field.length > 0)) return session;
  return null;
}

export function storeSession(session) {
  try {
    if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session));
    else sessionStorage.removeItem(sessionKey);
  } catch {
    // React keeps the session in memory if this tab cannot persist it.
  }
}
