# MailMind

An AI mail client built on a Gmail data-liberation engine. Your mail is pulled through OAuth into **your own** Postgres, kept in sync by Gmail push notifications (never polling), and exposed through a typed REST API. Semantic search and grounded AI answers are being layered on top.

> Work in progress. Phase 1 (this commit): Next.js app hosting the proven API, CI, deploy pipeline. See `CONTRACT.md` for the API contract.

## Stack
Next.js 15 (App Router) · React 19 · TypeScript 6 (strict) · Supabase Postgres · `googleapis` · Jest + supertest · Vercel

## Develop
```bash
cp .env.example .env   # fill in values
npm install
npm run dev
npm run typecheck && npm run lint && npm test
```
`npm run test:integration` needs a database: `eval "$(npm run -s stack:up)"` starts Postgres + PostgREST in Docker.

## License
MIT
