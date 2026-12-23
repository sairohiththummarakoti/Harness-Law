import { buildInventoryJob, type InventoryContext } from './inventory.ts';

export type ShadowJob = Awaited<ReturnType<typeof buildInventoryJob>>;

// Server-only. No route, environment toggle, folder report or queue binding.
export async function dispatchContextShadow(
  context: InventoryContext, assignment: unknown,
  local?: { enabled: true; send: (message: Uint8Array, resolver: ShadowJob) => Promise<void> },
) {
  if (local?.enabled !== true) return;
  const job = await buildInventoryJob(context, assignment);
  await job.readAuthorized();
  await local.send(job.message.slice(), job);
}
