import { handleDirectUpload } from '@/lib/evidence-direct-upload';
import { evidenceStorageDependencies } from '@/lib/evidence-repository';

export const dynamic = 'force-dynamic';
/** Direct browser -> S3 uploads up to 100 MB: step "start" (presigned PUT), then step "complete" (verify + attach). */
export function POST(request: Request) { return handleDirectUpload(request, evidenceStorageDependencies()); }
