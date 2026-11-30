# CI/CD & Deployment

## Workflows
- **Pull Requests & `main` Push (`.github/workflows/ci.yml`):**
  Runs `npm ci`, `npm run db:migrate:check`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`. Never deploys to production automatically.
- **Deployment (`.github/workflows/deploy.yml`):**
  Manual `workflow_dispatch` targeting GitHub Environments (`staging` or `production`). `production` requires GitHub Environment protection/reviewer approval.

## Deployment Steps
1. Build produces `dist/server/wrangler.json` (`vite.config.ts` strips local dev `vars` when `command === "build"`).
2. Apply remote D1 migrations: `npx wrangler d1 migrations apply "$D1_DATABASE_NAME" --remote --config dist/server/wrangler.json`.
3. Deploy Worker: `npx wrangler deploy --config dist/server/wrangler.json`.
