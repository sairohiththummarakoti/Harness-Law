import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { database } from '@/lib/api';
import { createEvidenceObjectCatalog, createEvidenceRepository } from '@/lib/evidence-d1';
import { createConfiguredEvidenceBlobStore } from '@/lib/evidence-blob-store';
import type { EvidenceStorageDependencies } from '@/lib/evidence-storage';
import { getAccountConsent, hasStorageConsent } from '@/lib/account-consent';
import { loadIntegrationConfig } from '@/lib/integrations/config';

/** S3 settings for direct uploads and large-file reads (null when S3 is not configured). */
function directS3() {
  const values = env as unknown as Record<string, unknown>;
  const names = ['HARNESS_S3_BUCKET', 'HARNESS_S3_REGION', 'HARNESS_S3_ACCESS_KEY_ID', 'HARNESS_S3_SECRET_ACCESS_KEY', 'HARNESS_S3_SESSION_TOKEN'];
  try { return loadIntegrationConfig(Object.fromEntries(names.map(name => [name, values[name]]))).s3 ?? null; } catch { return null; }
}

export function evidenceStorageDependencies(): EvidenceStorageDependencies {
  const db = database();
  const repository = createEvidenceRepository(db);
  const catalog = createEvidenceObjectCatalog(db);
  const s3 = directS3();
  return {
    getUser: getAppUser,
    ...repository,
    repository: {
      ...repository.repository,
      async readCase(ownerId) {
        const state = await repository.repository.readCase(ownerId);
        if (state) state.consent = hasStorageConsent(await getAccountConsent(db, ownerId));
        return state;
      },
    },
    store: createConfiguredEvidenceBlobStore(env as unknown as Record<string, unknown>, catalog),
    ...(s3 ? { direct: { s3, catalog, accelerate: String((env as unknown as Record<string, unknown>).HARNESS_S3_ACCELERATE ?? '').toLowerCase() === 'true' } } : {}),
  };
}
