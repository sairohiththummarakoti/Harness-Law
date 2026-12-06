import { env } from 'cloudflare:workers';
import { acceptAttorneyInvite, AttorneyInviteError, inspectAttorneyInvite } from '@/lib/attorney/invites';
import { authJson, isSameOrigin } from '@/lib/auth/runtime';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!env.DB) return authJson({ error: 'Service unavailable.' }, 503);
  const token = new URL(request.url).searchParams.get('token') ?? '';
  const result = await inspectAttorneyInvite(env.DB, token);
  if (!result.valid) return authJson({ valid: false, error: result.error }, 400);
  return authJson(result);
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return authJson({ error: 'Invalid origin.' }, 403);
  if (!env.DB) return authJson({ error: 'Service unavailable.' }, 503);
  try {
    const body = await request.json() as { token?: unknown; password?: unknown };
    const token = typeof body.token === 'string' ? body.token : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const result = await acceptAttorneyInvite(env.DB, request.url, token, password);
    return authJson({ ok: true, redirectTo: result.redirectTo, name: result.name, email: result.email }, 200, result.headers);
  } catch (err) {
    if (err instanceof AttorneyInviteError) return authJson({ error: err.message, code: err.code }, err.status);
    console.error('[attorney-accept-error]', err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    return authJson({ error: 'Could not complete attorney registration.' }, 500);
  }
}
