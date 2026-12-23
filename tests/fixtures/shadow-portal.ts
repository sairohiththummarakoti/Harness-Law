/** Test-only line transport. Keep the real authorization and manifest readers alive. */
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { dispatchContextShadow, type ShadowJob } from '../../lib/context-management/shadow.ts';
import { assignment, fixture } from './context-portal.ts';

const f = await fixture(2);
const original = Buffer.from('%PDF-1.4 fake');
f.sql.prepare("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.contentHash',?,'$.bytes',?)")
  .run(createHash('sha256').update(original).digest('hex'), original.length);
for (const doc of f.state.documents) {
  doc.bytes = original.length;
  doc.associations.push({ criterion: 'C04', status: 'confirmed', actor: 'synthetic', revision: 8 });
}
f.save();
const catalog = f.sql.prepare('SELECT id,object_key,metadata_json FROM evidence_objects ORDER BY id').all()
  .map(row => {
    const meta = JSON.parse(String(row.metadata_json));
    return { id: String(row.id), key: String(row.object_key).slice(3), hash: meta.contentHash, version: meta.storageVersion };
  });
let job: ShadowJob;
let activeRef = assignment.runRef;
let cancelled = false;
const b64 = (value: Uint8Array) => Buffer.from(value).toString('base64');

type Request = { op: string; ref: string; offset: number; manifest: string; correlation: string;
  receipts: Record<string, string>; revision: number; config: string };

async function respond(r: Request) {
  // Offline producer setup, outside the consumer boundary.
  if (r.op === 'catalog') return catalog;
  if (r.op === 'dispatch') {
    const byVersion = new Map<string, string>();
    f.context.describe = async ({ objectId, versionDigest }) => {
      byVersion.set(versionDigest, objectId);
      return { origin: 'original', receipt: { versionDigest, artifactRef: 'ref_' + versionDigest.slice(0, 32),
        artifactDigest: r.receipts[objectId] } };
    };
    let wire = '';
    activeRef = 'ref_' + r.revision.toString(16).padStart(32, '0');
    await dispatchContextShadow(f.context, { ...assignment, runRef: activeRef, stage: 'evidence_review',
      requestRevision: r.revision, configDigest: r.config }, {
      enabled: true,
      async send(message, resolver) { job = resolver; wire = b64(message); },
    });
    const header = JSON.parse(new TextDecoder().decode(await job.readAuthorized()));
    const page = JSON.parse(new TextDecoder().decode(await job.readPage(header.manifestRef, 0)));
    return { wire, pins: page.items.map((item: {versionDigest: string}) => ({
      item, objectId: byVersion.get(item.versionDigest),
    })) };
  }
  if (r.op === 'deny') { f.tracker.actor = 'denied'; return true; }
  if (r.op === 'replace') {
    f.sql.exec("UPDATE evidence_objects SET metadata_json=json_set(metadata_json,'$.storageVersion','v2') WHERE rowid=1");
    return true;
  }
  if (r.op === 'cancel') { cancelled = true; return true; }
  if (r.ref !== activeRef) throw Error('DENIED');
  if (r.op === 'binding') return job.resolveRun(r.ref);
  if (r.op === 'header') return b64(await job.readAuthorized());
  if (r.op === 'page') return b64(await job.readPage(r.manifest, r.offset));
  if (r.op === 'cancelled') {
    await job.readAuthorized();
    if (r.correlation !== assignment.correlationId) throw Error('DENIED');
    return cancelled;
  }
  throw Error('BLOCKED');
}

for await (const line of createInterface({ input: process.stdin })) {
  try {
    const value = await respond(JSON.parse(line));
    process.stdout.write(JSON.stringify({ value }) + '\n');
  } catch (error) {
    const code = error instanceof Error && ['STALE', 'DENIED'].includes(error.message) ? error.message : 'BLOCKED';
    process.stdout.write(JSON.stringify({ code }) + '\n');
  }
}
