import { env } from 'cloudflare:workers';
import { getAppUser } from '@/app/auth';
import { getAdminAccess } from '@/lib/admin/access';
import { handleEvidenceAsk, type AskAwsConfig } from '@/lib/evidence-ask';

export const dynamic = 'force-dynamic';

type AskEnv = Partial<Record<'HARNESS_ADMIN_OWNER_EMAIL' | 'HARNESS_RAG_FUNCTION' | 'HARNESS_RAG_REGION' | 'HARNESS_RAG_ACCESS_KEY_ID' | 'HARNESS_RAG_SECRET_ACCESS_KEY' | 'HARNESS_RAG_SESSION_TOKEN' | 'HARNESS_S3_REGION' | 'HARNESS_S3_ACCESS_KEY_ID' | 'HARNESS_S3_SECRET_ACCESS_KEY' | 'HARNESS_S3_SESSION_TOKEN', string>>;

/** rag-ask credentials: HARNESS_RAG_* when set, otherwise the evidence-storage IAM user (HARNESS_S3_*). */
function askConfig(values: AskEnv): AskAwsConfig | null {
  const ownKeys = !!values.HARNESS_RAG_ACCESS_KEY_ID;
  const accessKeyId = (ownKeys ? values.HARNESS_RAG_ACCESS_KEY_ID : values.HARNESS_S3_ACCESS_KEY_ID)?.trim();
  const secretAccessKey = (ownKeys ? values.HARNESS_RAG_SECRET_ACCESS_KEY : values.HARNESS_S3_SECRET_ACCESS_KEY)?.trim();
  const region = (values.HARNESS_RAG_REGION || values.HARNESS_S3_REGION || '').trim();
  if (!accessKeyId || !secretAccessKey || !region) return null;
  return { functionName: values.HARNESS_RAG_FUNCTION || 'rag-ask', region, accessKeyId, secretAccessKey, sessionToken: (ownKeys ? values.HARNESS_RAG_SESSION_TOKEN : values.HARNESS_S3_SESSION_TOKEN) || undefined };
}

export async function POST(request: Request) {
  const values = env as unknown as AskEnv;
  const appUser = await getAppUser();
  return handleEvidenceAsk(request, {
    getUser: async () => appUser,
    async getAdminRole(user) {
      if (!env.DB || !appUser || appUser.userId !== user.userId) return null;
      return (await getAdminAccess(env.DB, appUser, values.HARNESS_ADMIN_OWNER_EMAIL))?.role ?? null;
    },
    // Attorneys: return the client user IDs assigned to this attorney once the portal stores them.
    config: askConfig(values),
  });
}
