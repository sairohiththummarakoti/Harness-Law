import handler from "vinext/server/fetch-handler";
import { scheduledIntegrationJobs } from "../lib/integrations/runtime";

const worker = {
  scheduled(_event: ScheduledController, env: Cloudflare.Env, ctx: ExecutionContext) {
    ctx.waitUntil(scheduledIntegrationJobs(env));
  },
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
    return handler.fetch(request, env, ctx);
  },
};

export default worker;
