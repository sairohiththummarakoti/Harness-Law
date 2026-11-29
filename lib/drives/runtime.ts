import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { database } from '@/lib/api';
import { createDriveRepository } from './repository';
import type { DriveDependencies } from './service';
import { getAccountConsent, hasStorageConsent } from '@/lib/account-consent';

export function driveDependencies(): DriveDependencies {
  const db = database();
  const repository = createDriveRepository(db);
  return {
    env: env as unknown as Record<string, unknown>,
    repository: { ...repository, async caseRead(ownerId) {
      const state = await repository.caseRead(ownerId);
      if (state) state.consent = hasStorageConsent(await getAccountConsent(db, ownerId));
      return state;
    } },
    getUser: getAppUser,
    development: process.env.NODE_ENV === 'development',
  };
}
