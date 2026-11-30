# GitHub Codespaces Setup

1. Open the repository in **GitHub Codespaces** (configured via `.devcontainer/devcontainer.json` with Node 22 and AWS CLI).
2. `postCreateCommand` automatically runs `npm ci && npm run db:migrate:check`.
3. Create `.dev.vars` locally (never commit secrets) following `ENVIRONMENT_CONFIGURATION.md`.
4. Start the dev server:
   ```bash
   npm run dev
   ```
5. Initialize & migrate local D1 after first boot:
   ```bash
   npm run db:migrate:local
   ```
6. Run verification:
   ```bash
   npm run typecheck && npm test
   ```
