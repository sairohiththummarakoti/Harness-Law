import { z } from 'zod';
import { evidenceSchema } from '../validation.ts';

export const CONTEXT_VERSION = 'context.v1';
const ref = z.string().regex(/^ref_[0-9a-f]{32}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const revision = evidenceSchema.shape.version.min(1);
const id = evidenceSchema.shape.id.regex(/^[A-Za-z0-9_.:-]+$/);
const objectId = z.string().regex(/^upload-[0-9a-f]{64}$/);
const label = z.string().min(1).max(128).refine(value =>
  value !== 'null' && !value.includes(' ') && value.isWellFormed() &&
  Array.from(value).every(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127));
const criterion = evidenceSchema.shape.associations.element.shape.criterion;

export const contextMessage = z.object({
  schemaVersion: z.literal(CONTEXT_VERSION), runRef: ref,
}).strict();

const derived = z.object({
  artifactRef: ref, digest, objectId, storageVersion: label,
  locator: z.object({
    chunkId: z.string().regex(/^[0-9a-f]{64}::[0-9]{4,10}$/).nullable(),
    page: z.number().int().min(1).max(10000).nullable(),
  }).strict().nullable(),
}).strict();

// Private resolver response for one attachment. No request body is spread into this object.
export const contextSnapshot = contextMessage.extend({
  correlationId: ref, snapshotRef: ref, scopeRef: ref, caseId: id, revision,
  requestRevision: revision, criterion, stage: z.literal('context'),
  selection: z.object({ caseId: id, revision, folderId: id.nullable(), manifestRef: ref }).strict(),
  source: z.object({
    caseId: id, id: objectId, version: revision, objectId, storageVersion: label,
    contentHash: digest, derived: derived.nullable(),
  }).strict(),
  policy: z.object({ policyRef: ref, version: label }).strict().nullable(),
  configDigest: digest,
}).strict().superRefine(({ caseId, revision, selection, source }, ctx) => {
  const artifact = source.derived;  
  const chunk = artifact?.locator?.chunkId;
  if (selection.caseId !== caseId || source.caseId !== caseId || selection.revision !== revision ||
      (artifact && (artifact.objectId !== source.objectId || artifact.storageVersion !== source.storageVersion)) ||
      (chunk && chunk.split('::')[0] !== source.objectId.slice(7))) {
    ctx.addIssue({ code: 'custom', message: 'inconsistent_binding' });
  }
});

export type ContextSnapshot = z.infer<typeof contextSnapshot>;

// v2 selects a whole case or a folder tree. All assignment fields are server-side.
export const inventoryMessage = contextMessage.extend({ schemaVersion: z.literal('context.v2') });
export const planningStage = z.enum(['context', 'evidence_review', 'assessment', 'conflict_resolution',
  'claim_generation', 'drafting', 'validation', 'repair', 'incremental_regeneration']);
export const inventoryAssignment = inventoryMessage.extend({
  correlationId: ref, caseId: id, revision, requestRevision: revision, criterion,
  stage: planningStage, folderId: id.nullable(),
  policy: z.object({ policyRef: ref, version: label }).strict().nullable(), configDigest: digest,
});
export const inventorySnapshot = inventoryAssignment.extend({
  scopeRef: ref, snapshotRef: ref, manifestRef: ref, inventoryDigest: digest,
  count: z.number().int().min(0).max(200),
});
export const artifactReceipt = z.object({
  versionDigest: digest, artifactRef: ref, artifactDigest: digest,
}).strict();
export const inventoryObservation = z.object({
  origin: z.enum(['original', 'harness_document', 'draft', 'internal_legal', 'derived_summary']),
  state: z.enum(['pending', 'failed', 'unreadable']).optional(),
  receipt: artifactReceipt.optional(),
}).strict();

// Live scope comes from portal authorization independently of the stored request.
interface AuthorizedResolution {
  current: Pick<ContextSnapshot, 'scopeRef' | 'caseId' | 'revision'>;
  snapshot: unknown;
}

export async function serializeContextJob(
  runRef: string, resolveAuthorized: (ref: string) => Promise<AuthorizedResolution | null>,
) {
  const message = contextMessage.parse({ schemaVersion: CONTEXT_VERSION, runRef });
  const resolution = await resolveAuthorized(message.runRef);
  if (!resolution) throw new Error('denied');
  const { current } = resolution;
  const snapshot = contextSnapshot.parse(resolution.snapshot);
  if (snapshot.runRef !== message.runRef || snapshot.scopeRef !== current.scopeRef ||
      snapshot.caseId !== current.caseId || snapshot.revision !== current.revision) {
    throw new Error('inconsistent_binding');
  }
  const encoder = new TextEncoder();
  return {
    message: encoder.encode(JSON.stringify(message)),
    snapshot: encoder.encode(JSON.stringify(snapshot)),
  };
}
