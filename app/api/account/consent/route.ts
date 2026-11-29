import { getAppUser } from '@/app/auth';
import { database, json, sameOrigin, readCase, parseCase } from '@/lib/api';
import { matchesExpectedAccount } from '@/lib/account-context';
import { acceptAccountConsent, STORAGE_CONSENT_VERSION, withdrawAccountConsent } from '@/lib/account-consent';
import { readLimitedBody } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await getAppUser();
  if (!user) return json({ error: 'Sign in to save your account preferences.', code: 'session_expired' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) return json({ error: 'Your session changed. Reload before continuing.', code: 'session_changed' }, 401);
  if (!sameOrigin(request)) return json({ error: 'Save this choice from Harness Law.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return json({ error: 'Send preferences as JSON.' }, 415);
  try {
    const bytes = await readLimitedBody(request, 2048);
    if (!bytes) return json({ error: 'This request is too large.' }, 413);
    let body: { action?: unknown; accepted?: unknown; version?: unknown };
    try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { return json({ error: 'Invalid request.' }, 400); }
    if (!body || typeof body !== 'object') return json({ error: 'Invalid request.' }, 400);
    if (body.action === 'accept') {
      if (body.accepted !== true || body.version !== STORAGE_CONSENT_VERSION) return json({ error: 'Review and select the agreement before continuing.' }, 422);
      await acceptAccountConsent(database(), user.userId);
    } else if (body.action === 'withdraw') {
      await withdrawAccountConsent(database(), user.userId);
    } else return json({ error: 'Choose whether to accept or withdraw permission.' }, 422);
    const row = await readCase(user.userId);
    return json({ ok: true, ...(row ? { state: parseCase(row), revision: row.revision } : {}) });
  } catch { return json({ error: 'Your preference could not be saved. Please try again.' }, 503); }
}
