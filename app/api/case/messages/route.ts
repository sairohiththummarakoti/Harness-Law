import { getAppUser } from '@/app/auth';
import { database, json, readCase, sameOrigin } from '@/lib/api';
import { matchesExpectedAccount } from '@/lib/account-context';

export const dynamic = 'force-dynamic';

export interface WorkspaceMessage {
  id: string;
  caseId: string;
  senderRole: 'attorney' | 'applicant';
  senderName: string;
  body: string;
  createdAt: number;
}

export async function GET(request: Request) {
  const user = await getAppUser();
  if (!user) return json({ error: 'Sign in to view messages.', code: 'session_expired' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) {
    return json({ error: 'Your session changed. Reload before continuing.', code: 'session_changed' }, 401);
  }
  try {
    const db = database();
    const row = await readCase(user.userId);
    if (!row) return json({ messages: [], assignedAttorney: null });

    let assignedAttorney: { name: string; email: string } | null = null;
    try {
      const assignment = await db.prepare(`
        SELECT att.name, att.email
        FROM case_assignments a
        JOIN attorneys att ON att.id = a.attorney_id
        WHERE a.owner_id = ? AND a.case_id = ? AND a.status = 'active'
        LIMIT 1
      `).bind(user.userId, row.case_id).first<{ name: string; email: string }>();
      if (assignment) assignedAttorney = assignment;
    } catch { /* ignore if assignment table unavailable */ }

    const { results } = await db.prepare(`
      SELECT id, case_id, sender_role, sender_name, body, created_at
      FROM client_messages
      WHERE owner_id = ? AND case_id = ?
      ORDER BY created_at ASC
      LIMIT 200
    `).bind(user.userId, row.case_id).all<{
      id: string;
      case_id: string;
      sender_role: 'attorney' | 'applicant';
      sender_name: string;
      body: string;
      created_at: number;
    }>();

    const messages: WorkspaceMessage[] = (results ?? []).map(m => ({
      id: m.id,
      caseId: m.case_id,
      senderRole: m.sender_role,
      senderName: m.sender_name,
      body: m.body,
      createdAt: m.created_at,
    }));

    return json({ messages, assignedAttorney });
  } catch {
    return json({ messages: [], assignedAttorney: null });
  }
}

export async function POST(request: Request) {
  const user = await getAppUser();
  if (!user) return json({ error: 'Sign in again to send a message.', code: 'session_expired' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) {
    return json({ error: 'Your session changed. Reload before continuing.', code: 'session_changed' }, 401);
  }
  if (!sameOrigin(request)) return json({ error: 'Invalid request origin.' }, 403);
  try {
    const payload = await request.json() as { body?: unknown };
    const text = typeof payload.body === 'string' ? payload.body.trim() : '';
    if (!text || text.length > 4000) return json({ error: 'Enter a message (1–4000 characters).' }, 422);

    const db = database();
    const row = await readCase(user.userId);
    if (!row) return json({ error: 'Save your case before sending messages.' }, 404);

    const now = Math.floor(Date.now() / 1000);
    await db.prepare(`
      INSERT INTO client_messages (id, case_id, owner_id, sender_role, sender_id, sender_name, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      `msg-${crypto.randomUUID()}`,
      row.case_id,
      user.userId,
      'applicant',
      user.userId,
      user.displayName || user.email || 'Applicant',
      text,
      now,
    ).run();

    return GET(request);
  } catch {
    return json({ error: 'Could not send message.' }, 500);
  }
}
