# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is
MailMind: Next.js 15 app (App Router) hosting a Gmail-to-Supabase sync engine and REST API at `/api/v1`, plus an AI memory layer (in progress). `CONTRACT.md` is the API source of truth; amend it in the same change as any API change.

## Commands
- `npm run typecheck` / `npm run lint` / `npm run build`
- `npm run test:unit` (fakes, no network); `npm run test:integration` needs a DB: `eval "$(npm run -s stack:up)"` (Docker) or live Supabase env vars. `npm test` runs both in separate processes.
- Single test: `npx jest --selectProjects unit -t "<name>"`

## Architecture
- `app/**/route.ts` files are thin: they wrap a framework-agnostic `Handler` from `src/routes/*` with `clientRoute`/`serverRoute` (`src/http/next.ts`: Web Request in, Response out, method check, CORS, error envelope).
- Business logic lives in `src/` (providers/gmail, sync, db, webhook, cron). Supabase is only touched under `src/db/`.
- Tests drive the real route files through `tests/helpers/server.ts`.

## Never do
- No `any`. No plaintext OAuth tokens. No polling Gmail (Pub/Sub push; only the daily cron). No hardcoded credentials.
- Do not upgrade TypeScript past 6.x. Service-role queries must always filter by `user_id`.
- Errors use the `{ error: { code, message, details? } }` envelope with codes from CONTRACT.md.
