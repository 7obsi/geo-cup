// API Worker. Reached through the Pages Function at /api/* (service binding),
// or directly by `wrangler dev` during development.

import { checkTournamentName } from '../shared/validate';
import { randomCode, randomToken, sha256Hex } from './security';
import { json, TournamentDO, type Env } from './tournament';

export { TournamentDO };

const TOURNAMENT_PATH = /^\/api\/t\/([A-Za-z0-9]{4,8})(?:\/|$)/;

async function createTournament(request: Request, env: Env): Promise<Response> {
  if (Number(request.headers.get('content-length') ?? 0) > 10_000) return json(413, { error: 'Request too large.' });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: 'Invalid JSON.' });
  }
  const name = checkTournamentName((body as { name?: unknown } | null)?.name);
  if (!name.ok) return json(400, { error: name.error });

  const adminToken = randomToken();
  const adminTokenHash = await sha256Hex(adminToken);
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomCode();
    const stub = env.TOURNAMENTS.get(env.TOURNAMENTS.idFromName(code));
    if (await stub.init(code, name.value, adminTokenHash)) return json(201, { code, adminToken });
  }
  return json(503, { error: 'Could not allocate a tournament code. Please try again.' });
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/health') return json(200, { ok: true });
    if (pathname === '/api/tournaments') {
      return request.method === 'POST' ? createTournament(request, env) : json(405, { error: 'Method not allowed.' });
    }
    const match = TOURNAMENT_PATH.exec(pathname);
    if (match) {
      const code = match[1].toUpperCase();
      return env.TOURNAMENTS.get(env.TOURNAMENTS.idFromName(code)).fetch(request);
    }
    return json(404, { error: 'Not found.' });
  },
} satisfies ExportedHandler<Env>;
