import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { loadIntegrationConfig } from '@/lib/integrations/config';
import { handleHarnessAction, handleHarnessDocuments, handleHarnessOpen, handleHarnessRequest } from '@/lib/harness-documents';

export const dynamic = 'force-dynamic';

function s3Config() {
  const runtimeEnv = env as unknown as Record<string, unknown>;
  const procEnv = typeof process !== 'undefined' ? (process.env as Record<string, unknown>) : {};
  const pick = (name: string) => runtimeEnv[name] ?? procEnv[name];
  return loadIntegrationConfig({
    HARNESS_S3_BUCKET: pick('HARNESS_S3_BUCKET'), HARNESS_S3_REGION: pick('HARNESS_S3_REGION'),
    HARNESS_S3_ACCESS_KEY_ID: pick('HARNESS_S3_ACCESS_KEY_ID'), HARNESS_S3_SECRET_ACCESS_KEY: pick('HARNESS_S3_SECRET_ACCESS_KEY'),
    HARNESS_S3_SESSION_TOKEN: pick('HARNESS_S3_SESSION_TOKEN'),
  }).s3 ?? null;
}

export async function GET(request: Request) {
  const user = await getAppUser();
  if (new URL(request.url).searchParams.has('file')) return handleHarnessOpen(request, { getUser: async () => user, s3: s3Config() });
  return handleHarnessDocuments({ getUser: async () => user, s3: s3Config() });
}

export async function POST(request: Request) {
  const user = await getAppUser();
  return handleHarnessRequest(request, { getUser: async () => user, s3: s3Config() });
}

export async function PATCH(request: Request) {
  const user = await getAppUser();
  return handleHarnessAction(request, { getUser: async () => user, s3: s3Config() });
}
