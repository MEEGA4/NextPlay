import { ApiError, callJson } from '../http.mjs';

const moods = {
  story: { label: 'a story to get immersed in', genres: ['Role-playing', 'Adventure', 'Survival horror'] },
  challenge: { label: 'a demanding challenge', genres: ['Action RPG', 'Roguelike', 'Metroidvania', 'Platformer'] },
  relax: { label: 'a relaxed session', genres: ['Simulation', 'Exploration', 'Puzzle'] },
  'co-op': { label: 'something to play together', genres: ['Co-op adventure'] }
};

function chooseCandidates(rows, { platform, mood }) {
  const preferred = moods[mood]?.genres ?? [];
  return rows.filter(game => !platform || game.platforms.includes(platform))
    .map(game => ({ game, priority: preferred.indexOf(game.genre) }))
    .sort((a, b) => (a.priority < 0 ? 99 : a.priority) - (b.priority < 0 ? 99 : b.priority))
    .slice(0, 10).map(({ game }) => game);
}

async function askModel(candidates, criteria) {
  const base = process.env.SMART_API_BASE_URL;
  const model = process.env.SMART_API_MODEL || 'nextplay-local';
  if (!base) return null;

  const list = candidates.map(({ title, genre, description }, index) => ({ pick: index + 1, title, genre, description }));
  const schema = {
    type: 'object', additionalProperties: false, required: ['pick', 'reason'],
    properties: {
      pick: { type: 'integer', minimum: 1, maximum: list.length },
      reason: { type: 'string', minLength: 8, maxLength: 280 }
    }
  };
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.SMART_API_KEY) headers.Authorization = `Bearer ${process.env.SMART_API_KEY}`;
  try {
    const response = await fetch(new URL('chat/completions', base.replace(/\/?$/, '/')), {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({
        model, temperature: 0.15, max_tokens: 144,
        response_format: { type: 'json_schema', json_schema: { name: 'game_pick', strict: true, schema } },
        messages: [
          { role: 'system', content: 'Pick exactly one game from the given catalogue. Reply in JSON. Give one short, natural English sentence on why it fits the criteria. Use only facts in the list.' },
          { role: 'user', content: JSON.stringify({ mood: moods[criteria.mood]?.label ?? 'any', genre: criteria.genre, platform: criteria.platform, games: list }) }
        ]
      })
    });
    if (!response.ok) return null;
    const body = await response.json();
    const choice = JSON.parse(body.choices[0].message.content);
    const game = candidates[choice.pick - 1];
    if (Number.isInteger(choice.pick) && game && typeof choice.reason === 'string') {
      const reason = choice.reason.trim();
      if (reason.length >= 8 && reason.length <= 280) return { game, reason, model };
    }
  } catch {
    // Catalogue suggestions remain available when the model cannot return a valid result.
  }
  return null;
}

export async function recommend(catalogue, criteria) {
  const params = new URLSearchParams({ pageSize: '24', genre: criteria.genre ?? '' });
  const first = await callJson(catalogue, '/v1/games?' + params);
  if (first.status !== 200) throw new ApiError(503, 'catalog_unavailable', 'The catalogue is unavailable. Try again shortly.');
  const paths = Array.from({ length: Math.ceil(first.data.total / first.data.pageSize) - 1 }, (_, index) =>
    '/v1/games?' + new URLSearchParams({ ...Object.fromEntries(params), page: String(index + 2) }));
  const pages = await Promise.all(paths.map(path => callJson(catalogue, path)));
  if (pages.some(page => page.status !== 200)) throw new ApiError(503, 'catalog_unavailable', 'The catalogue is unavailable. Try again shortly.');

  const candidates = chooseCandidates([first, ...pages].flatMap(page => page.data.items), criteria);
  if (!candidates.length) return { source: 'catalogue', recommendations: [] };
  const pick = await askModel(candidates, criteria);
  if (pick) return { source: 'llm', model: pick.model, recommendations: [{ game: pick.game, reason: pick.reason }] };
  return { source: 'catalogue', recommendations: [{ game: candidates[0], reason: candidates[0].description }] };
}
