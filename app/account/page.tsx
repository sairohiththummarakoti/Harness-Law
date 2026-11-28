import { redirect } from 'next/navigation';
import { requireAppUser } from '../auth';

export const dynamic = 'force-dynamic';

export default async function AccountPage() {
  await requireAppUser();
  redirect('/workspace?view=account');
}
