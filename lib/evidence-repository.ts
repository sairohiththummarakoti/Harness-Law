import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { database } from '@/lib/api';
import { createEvidenceObjectCatalog, createEvidenceRepository } from '@/lib/evidence-d1';
import { createConfiguredEvidenceBlobStore } from '@/lib/evidence-blob-store';
import type { EvidenceStorageDependencies } from '@/lib/evidence-storage';
import { getAccountConsent, hasStorageConsent } from '@/lib/account-consent';

export function evidenceStorageDependencies(): EvidenceStorageDependencies {
  const db = database();
  const repository = createEvidenceRepository(db);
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
    store: createConfiguredEvidenceBlobStore(env as unknown as Record<string, unknown>, createEvidenceObjectCatalog(db)),
  };
}
