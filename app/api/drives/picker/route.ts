import { driveDependencies } from '@/lib/drives/runtime';
import { handleDrivePickerToken } from '@/lib/drives/service';

export const dynamic = 'force-dynamic';
export function GET(request: Request) { return handleDrivePickerToken(request, driveDependencies()); }
