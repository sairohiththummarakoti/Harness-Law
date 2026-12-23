import type { z } from 'zod';
import { hasStorageConsent, type AccountConsent } from '../account-consent.ts';
import { getAttorneyAccess } from '../attorney/access.ts';
import { sha256Hex } from '../evidence-ask.ts';
import { evidenceDeletionSelection } from '../evidence-deletion.ts';
import { folderIntegrityError } from '../evidence-folders.ts';
import type { AppUser } from '../identity.ts';
import type { CaseState, Evidence } from '../model.ts';
import { inventoryAssignment, inventoryMessage, inventoryObservation, inventorySnapshot } from './contract.ts';

type Assignment = z.infer<typeof inventoryAssignment>;
type ManifestState = 'available' | 'pending' | 'failed' | 'unreadable' | 'missing_derived';
type CatalogRow = { id: string; object_key: string; metadata_json: string; deleted_at: string | null };
const PAGE = 25;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const hash = (value: unknown) => sha256Hex(bytes(value));
const opaque = async (value: unknown) => 'ref_' + (await hash(value)).slice(0, 32);

export interface ManifestStore {
  // Atomic insert or identical replay. Never replace an existing manifest.
  putIfAbsent(key: string, pages: readonly string[]): Promise<void>;
  read(key: string, offset: number): Promise<string | null>;
}

export interface InventoryContext {
  db: Pick<D1Database, 'prepare' | 'batch'>;
  getUser(): Promise<AppUser | null>;
  ownerId: string; // effective owner from the server, never the assignment
  store: ManifestStore;
  describe?(pin: Readonly<{ scopeRef: string; objectId: string; versionDigest: string }>):
    Promise<z.infer<typeof inventoryObservation>>;
}

class InventoryError extends Error {}
function stop(code: 'DENIED' | 'STALE' | 'BLOCKED'): never { throw new InventoryError(code); }

async function guarded<T>(read: () => Promise<T>) {
  try { return await read(); }
  catch (error) {
    if (error instanceof InventoryError) throw error;
    return stop('BLOCKED');
  }
}

async function access(ctx: InventoryContext, job: Assignment) {
  const { db, ownerId } = ctx;
  const user = await ctx.getUser();
  if (!user?.userId || !ownerId) stop('DENIED');
  let assignment = null;
  if (user.userId !== ownerId) {
    const attorney = await getAttorneyAccess(db, user);
    if (!attorney || attorney.userId !== user.userId) stop('DENIED');
    assignment = await db.prepare(`SELECT a.id, a.assigned_at FROM case_assignments a
      JOIN cases c ON c.owner_id=a.owner_id AND c.case_id=a.case_id
      WHERE a.attorney_id=? AND a.owner_id=? AND a.case_id=? AND a.status='active'`)
      .bind(attorney.attorneyId, ownerId, job.caseId).first<{ id: string; assigned_at: number }>();
    if (!assignment) stop('DENIED');
  }
  // getAccountConsent may INSERT legacy permission. This read side must never migrate.
  const consent = await db.prepare('SELECT * FROM account_storage_consents WHERE owner_id = ?')
    .bind(ownerId).first<AccountConsent>();
  if (!consent || !hasStorageConsent(consent)) stop('DENIED');
  const row = await db.prepare('SELECT revision, state_json FROM cases WHERE owner_id=? AND case_id=?')
    .bind(ownerId, job.caseId).first<{ revision: number; state_json: string }>();
  if (!row) stop('DENIED');
  const state: CaseState = JSON.parse(row.state_json);
  if (state.id !== job.caseId || state.mode !== 'personal' || !state.consent) stop('DENIED');
  if (row.revision !== job.revision || state.revision !== row.revision) stop('STALE');
  if (state.documents.length > 200 || folderIntegrityError(state)) stop('BLOCKED');
  if (job.folderId && !state.folders?.some(f => f.id === job.folderId)) stop('DENIED');
  const scopeRef = await opaque(['scope', user.userId, ownerId, state.id, assignment?.id,
    assignment?.assigned_at, consent.policy_version, consent.recorded_at, consent.accepted_at]);
  return { scopeRef, state };
}

async function entry(ctx: InventoryContext, scopeRef: string, doc: Evidence, row: CatalogRow, owner: string,
                     criterion: Assignment['criterion']) {
  if (row.deleted_at !== null) return null;
  const meta = JSON.parse(row.metadata_json);
  if (meta.objectId !== row.id || meta.sample || (meta.uploadReplacementSourceId ?? row.id) !== doc.id)
    stop('DENIED');
  const key = row.object_key;
  // Only portal upload namespaces. Folder slug and hash reflect the original location.
  const s3 = key.startsWith('s3:users/' + owner + '/') &&
    /^s3:users\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\/files\/[a-f0-9]{64}\/upload-[a-f0-9]{64}-[^/]+$/.test(key) &&
    key.split('/').at(-1)?.startsWith(row.id + '-');
  const r2 = key === 'quarantine/' + owner + '/' + row.id;
  const legacy = key.startsWith('users/' + owner + '/') && key.includes('/files/');
  if (!s3 && !r2 && !legacy) {
    if (/^(?:s3:)?users\/[^/]+\/harness-documents\//.test(key)) return null;
    stop('DENIED');
  }
  if (!legacy && meta.storageBackend && meta.storageBackend !== (s3 ? 's3' : 'r2')) stop('DENIED');
  const sourceRef = await opaque(['source', scopeRef, doc.id]);
  const versionDigest = await hash([scopeRef, doc.id, doc.version, row.id, key, meta.storageBackend,
    meta.storageVersion, meta.contentHash, meta.bytes, doc.bytes, doc.folderId, doc.associations]);
  const pinned = !legacy && /^[a-f0-9]{64}$/.test(meta.contentHash) && meta.bytes === doc.bytes &&
    (r2 || (typeof meta.storageVersion === 'string' && meta.storageVersion && meta.storageVersion !== 'null'));
  const description = ctx.describe && inventoryObservation.parse(
    await ctx.describe(Object.freeze({ scopeRef, objectId: row.id, versionDigest })));
  if (description && description.origin !== 'original') return null;
  const receipt = description?.receipt;
  if (receipt && receipt.versionDigest !== versionDigest) stop('STALE');
  let state: ManifestState = 'missing_derived';
  if (!pinned || doc.status === 'rejected' || meta.status === 'rejected' || meta.processingStatus === 'rejected') state = 'unreadable';
  else if (meta.processingStatus === 'failed') state = 'failed';
  else if (description?.state) state = description.state;
  else if (['uploaded', 'quarantined', 'scanning', 'extracting', 'ai_analysis'].includes(meta.processingStatus)) state = 'pending';
  else if (receipt && s3) state = 'available';
  const classified = doc.associations.some(a => a.criterion === criterion && a.status === 'confirmed');
  return Object.freeze({
    sourceRef, versionDigest, kind: 'original', state,
    classification: classified ? 'confirmed_association' : 'unclassified',
    artifactRef: state === 'available' ? receipt?.artifactRef : null,
    artifactDigest: state === 'available' ? receipt?.artifactDigest : null,
  });
}

async function scan(ctx: InventoryContext, job: Assignment) {
  const { scopeRef, state } = await access(ctx, job);
  const selected = job.folderId
    ? evidenceDeletionSelection(state, { kind: 'folder', id: job.folderId }).documents : state.documents;
  const docs = selected.filter(d => !d.sample);
  if (new Set(docs.map(d => d.id)).size !== docs.length ||
      new Set(docs.map(d => d.objectId)).size !== docs.length) stop('BLOCKED');
  const owner = await sha256Hex(ctx.ownerId);
  const items = [];
  for (let offset = 0; offset < docs.length; offset += PAGE) {
    const part = docs.slice(offset, offset + PAGE);
    if (part.some(d => !d.objectId || !Number.isSafeInteger(d.version) || d.version < 1)) stop('BLOCKED');
    const { results } = await ctx.db.prepare(`SELECT id, object_key, deleted_at,
      json_object('objectId',json_extract(metadata_json,'$.objectId'),
        'sample',json_extract(metadata_json,'$.sample'),
        'uploadReplacementSourceId',json_extract(metadata_json,'$.uploadReplacementSourceId'),
        'storageBackend',json_extract(metadata_json,'$.storageBackend'),
        'storageVersion',json_extract(metadata_json,'$.storageVersion'),
        'contentHash',json_extract(metadata_json,'$.contentHash'),
        'bytes',json_extract(metadata_json,'$.bytes'),
        'status',json_extract(metadata_json,'$.status'),
        'processingStatus',json_extract(metadata_json,'$.processingStatus')) AS metadata_json
      FROM evidence_objects WHERE owner_id=? AND case_id=? AND id IN (SELECT value FROM json_each(?))`)
      .bind(ctx.ownerId, job.caseId, JSON.stringify(part.map(d => d.objectId))).all<CatalogRow>();
    if ((await access(ctx, job)).scopeRef !== scopeRef) stop('DENIED');
    const byId = new Map(results.map(row => [row.id, row]));
    for (const doc of part) {
      const row = byId.get(doc.objectId!);
      if (!row) stop('DENIED');
      const item = await entry(ctx, scopeRef, doc, row, owner, job.criterion);
      if (item) items.push(item);
    }
  }
  items.sort((a, b) => a.sourceRef < b.sourceRef ? -1 : a.sourceRef > b.sourceRef ? 1 : 0);
  const inventoryDigest = await hash(items);
  return { scopeRef, items, inventoryDigest };
}

async function capture(ctx: InventoryContext, job: Assignment) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await scan(ctx, job);
    const after = await scan(ctx, job);
    const live = await access(ctx, job);
    if (before.scopeRef !== after.scopeRef || live.scopeRef !== after.scopeRef) stop('DENIED');
    if (before.inventoryDigest === after.inventoryDigest) return after;
  }
  return stop('STALE');
}

export async function buildInventoryJob(ctx: InventoryContext, input: unknown) {
  return guarded(async () => {
    const job = inventoryAssignment.parse(input);
    const { scopeRef, items, inventoryDigest } = await capture(ctx, job);
    // This key survives changed bytes for the same assignment so claims can detect conflicts.
    const internalRef = await opaque(['run', scopeRef, job.runRef, job.criterion, job.stage, job.requestRevision]);
    const snapshotRef = await opaque(['snapshot', scopeRef, job, inventoryDigest]);
    const manifestRef = await opaque(['manifest', snapshotRef, inventoryDigest]);
    const header = inventorySnapshot.parse({ ...job, scopeRef, snapshotRef, manifestRef, inventoryDigest, count: items.length });
    const digest = await hash(header);
    const pages: string[] = [];
    for (let offset = 0; offset < items.length; offset += PAGE) {
      pages.push(JSON.stringify({ manifestRef, offset, items: items.slice(offset, offset + PAGE) }));
    }
    await ctx.store.putIfAbsent(manifestRef, Object.freeze(pages));
    const hashes = await Promise.all(pages.map(page => sha256Hex(page)));
    const check = async () => {
      const current = await scan(ctx, job);
      if (current.scopeRef !== scopeRef || (await access(ctx, job)).scopeRef !== scopeRef) stop('DENIED');
      if (current.inventoryDigest !== inventoryDigest) stop('STALE');
    };
    await check();
    return Object.freeze({
      message: bytes(inventoryMessage.parse({ schemaVersion: job.schemaVersion, runRef: job.runRef })),
      digest, scopeRef, manifestRef,
      resolveRun: (ref: string) => guarded(async () => {
        if (ref !== job.runRef || (await access(ctx, job)).scopeRef !== scopeRef) stop('DENIED');
        return Object.freeze({ internal_ref: internalRef, scope_ref: scopeRef, digest });
      }),
      readAuthorized: () => guarded(async () => { await check(); return bytes(header); }),
      readPage: (ref: string, offset: number) => guarded(async () => {
        if (ref !== manifestRef || !Number.isSafeInteger(offset) || offset < 0 || offset >= header.count || offset % PAGE)
          stop('DENIED');
        await check();
        const page = await ctx.store.read(ref, offset);
        if (!page || await sha256Hex(page) !== hashes[offset / PAGE]) stop('STALE');
        await check();
        return new TextEncoder().encode(page);
      }),
    });
  });
}
