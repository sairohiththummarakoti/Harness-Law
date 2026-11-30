import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { matchesExpectedAccount } from '@/lib/account-context';
import { database, json } from '@/lib/api';
import { applyProcessingEvent, type ProcessingState } from '@/lib/processing/pipeline';

export const dynamic = 'force-dynamic';

const VALID_STATES = new Set<ProcessingState>([
  'uploaded',
  'quarantined',
  'scanning',
  'extracting',
  'ai_analysis',
  'ready',
  'rejected',
  'failed',
]);

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function workerSecret(): string | null {
  const runtime = env as unknown as Record<string, unknown>;
  const proc = typeof process !== 'undefined' ? (process.env as Record<string, unknown>) : {};
  const val = runtime.HARNESS_WORKER_SECRET ?? proc.HARNESS_WORKER_SECRET;
  return typeof val === 'string' && val.trim().length >= 16 ? val.trim() : null;
}

export async function GET(request: Request) {
  const user = await getAppUser();
  if (!user) return json({ error: 'Sign in to view processing status.', code: 'session_expired' }, 401);
  if (!matchesExpectedAccount(request, user.userId)) return json({ error: 'Session mismatch.', code: 'session_changed' }, 401);

  const objectId = new URL(request.url).searchParams.get('objectId')?.trim();
  if (!objectId) return json({ error: 'objectId is required.' }, 400);

  const row = await database()
    .prepare('SELECT id, metadata_json, deleted_at FROM evidence_objects WHERE id = ? AND owner_id = ?')
    .bind(objectId, user.userId)
    .first<{ id: string; metadata_json: string; deleted_at: string | null }>();

  if (!row || row.deleted_at) return json({ error: 'Evidence object not found.' }, 404);
  const meta = JSON.parse(row.metadata_json) as Record<string, unknown>;

  return json({
    objectId: row.id,
    processingStatus: meta.processingStatus ?? 'quarantined',
    processingUpdatedAt: meta.processingUpdatedAt ?? null,
    processingHistory: Array.isArray(meta.processingHistory) ? meta.processingHistory : [],
    extractedTextKey: meta.extractedTextKey ?? null,
    status: meta.status ?? 'needs_attention',
  });
}

export async function POST(request: Request) {
  const secret = workerSecret();
  if (!secret) return json({ error: 'Worker secret is not configured.' }, 503);

  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || !constantTimeEqual(token, secret)) {
    return json({ error: 'Unauthorized worker callback.' }, 401);
  }

  try {
    const body = await request.json() as {
      objectId?: string;
      eventId?: string;
      state?: string;
      detail?: string;
      extractedTextKey?: string;
      scanClean?: boolean;
      pages?: number;
      language?: string;
      excerpt?: string;
    };

    const objectId = typeof body.objectId === 'string' ? body.objectId.trim() : '';
    const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
    const state = typeof body.state === 'string' ? (body.state.trim() as ProcessingState) : null;

    if (!objectId || !eventId || !state || !VALID_STATES.has(state)) {
      return json({ error: 'objectId, eventId, and a valid processing state are required.' }, 422);
    }

    const db = database();
    const row = await db
      .prepare('SELECT id, metadata_json, deleted_at FROM evidence_objects WHERE id = ?')
      .bind(objectId)
      .first<{ id: string; metadata_json: string; deleted_at: string | null }>();

    if (!row || row.deleted_at) return json({ error: 'Evidence object not found.' }, 404);
    const meta = JSON.parse(row.metadata_json) as Record<string, unknown>;
    const applied = applyProcessingEvent(meta, {
      objectId,
      eventId,
      state,
      detail: body.detail,
      extractedTextKey: body.extractedTextKey,
      scanClean: body.scanClean,
      pages: body.pages,
      language: body.language,
      excerpt: body.excerpt,
    });

    if (applied.changed) {
      await db
        .prepare('UPDATE evidence_objects SET metadata_json = ? WHERE id = ?')
        .bind(JSON.stringify(applied.metadata), objectId)
        .run();
    }

    return json({ ok: true, duplicate: applied.duplicate, state: applied.metadata.processingStatus });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to update processing status.' }, 409);
  }
}
