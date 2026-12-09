# Working on Rundo

- Use Node 24.4+ and the pnpm version pinned in `package.json`. Run `pnpm check` and `pnpm build` before marking production changes verified. Use `bash scripts/verify-clean-preview.sh` for clean-tree verification with the frozen lockfile and the additional proof scripts. The default tests do not call a real Agent.
- Keep scheduling and safety logic in `packages/core`, wire it in the server, and keep Channels and device bridges thin. SQLite is the default; PostgreSQL is optional. Do not add a required Redis service.
- Keep production entry points free of test doubles. Use `tests/helpers`, Vitest, MSW and synthetic stdio peers; use no live credentials or real customer payloads in tests.
- Preserve owner, workspace, original thread, and exact approval boundaries. Keep provider thought content and raw tool data out of persisted output, the main session, and channel replies.
- This file guides contributors to Rundo. It is not a template to overwrite an enrolled project's files or to grant an Agent permissions.
