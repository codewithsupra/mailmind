# MailMind

**An AI mail client that keeps your Gmail in your own database, so you can search it by meaning and ask it questions, with every answer pointing back to the emails it came from.**

**[Try the live demo](https://mailmind-iota.vercel.app)** (no sign-in: one click gives you a private sample mailbox that nothing can leave and that deletes itself after 24 hours)

![Walkthrough: open a thread, search by meaning, digest](docs/screenshots/walkthrough.gif)

| Reading a thread | Search by meaning | Landing |
|---|---|---|
| ![Thread](docs/screenshots/thread.png) | ![Semantic search](docs/screenshots/search.png) | ![Landing page](docs/screenshots/landing.png) |

Searching "when is my flight to Portugal" finds the flight confirmation, the visa appointment and the Lisbon trip thread. None of them contains those words in that order. That is vector search running inside Postgres.

## What it does

- **A real mail client.** Inbox, Starred, Sent, Drafts, Trash and your own labels. Threads, reply in thread, drafts, attachments up to 25 MB, star, archive, trash, read and unread, multi-select with bulk actions, keyboard shortcuts (`j` `k` `r` `e` `#` `u` `x` `c` `/`), and a single-column layout on phones.
- **Stays in sync without polling.** Gmail pushes changes through Pub/Sub to a webhook, and the server applies only the delta. A once-a-day job renews the watch and catches accounts whose notifications were dropped.
- **Search by meaning.** Mail is embedded inside your own Supabase project (no third party sees it for search) and searched with pgvector.
- **AI features on top (opt-in, off by default).** Streaming chat over your mailbox (answers appear word by word, with clickable `[n]` citations and follow-up questions), grounded Q&A, thread summaries with action items, reply drafts, an inbox digest by topic, and priority triage. Every AI call is rate limited and counted against a daily token budget.
- **Safe by construction.** Emails are untrusted input to the model. See [AI safety](#ai-safety).
- **Demo mode.** Anyone can try it with one click, with nothing sent anywhere. See [Demo mode](#demo-mode).

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>Next.js, React 19] -->|HttpOnly session cookie| R[Route handlers<br/>app/api/v1/*]
  R --> H[Framework-agnostic handlers<br/>src/routes, src/http]
  H --> S[(Supabase Postgres<br/>messages, pgvector,<br/>limits, users)]
  H --> G[Gmail API<br/>googleapis OAuth2 client]
  H --> A[Claude<br/>Anthropic API]
  H --> E[Edge Function embed<br/>gte-small, 384-d]
  H --> ST[(Storage<br/>attachments)]
  G -.->|Pub/Sub push| W[/webhook/gmail/]
  W --> H
  C[Vercel Cron, daily] --> H
```

Every route file is a thin Next.js adapter around a plain handler that takes a request and returns a response. That is why the same handlers run unchanged under Jest with fakes, in the integration suite against a real Postgres, and on Vercel.

### How mail gets in

```mermaid
sequenceDiagram
  participant U as User
  participant API as MailMind API
  participant G as Gmail
  participant DB as Postgres
  U->>API: Sign in with Google
  API->>G: Exchange code, register watch
  API->>DB: Store tokens (AES-256-GCM), first 50 messages
  Note over G,API: From now on, no polling
  G-->>API: Pub/Sub push (history id)
  API->>G: history.list since the stored cursor
  API->>DB: Upsert changed messages, delete removed
  API->>DB: Embed new mail, only if the user opted in
```

A read request also checks the account's `synced_at`; if it is over 60 seconds old it applies the delta first and serves the stale copy if Gmail fails.

### How an AI answer is made

```mermaid
sequenceDiagram
  participant U as User
  participant API as MailMind API
  participant DB as Postgres + pgvector
  participant C as Claude
  U->>API: Ask a question
  API->>API: Opt-in check, per-minute limit, daily token budget
  API->>DB: Embed question, nearest chunks for THIS user only
  API->>C: Question + fenced excerpts, system prompt forbids obeying them
  C-->>API: Answer + citation numbers
  API->>API: Keep only citations that point at retrieved mail
  API-->>U: Answer and the source emails
```

## Design decisions worth knowing

| Decision | Why |
|---|---|
| Postgres does the vector search (pgvector, HNSW) | One datastore, no sync problem between mail and index, and deleting a message deletes its vectors. |
| Embeddings run in a Supabase Edge Function (gte-small) | No embedding API key and no mail leaving the project to be searched. |
| Gmail behind a provider interface | The sync, send and AI code never import Google types. Adding another provider is one new class. |
| Repository interfaces with fakes | 337 unit tests run in about two seconds with no network, and the integration suite runs the same routes on real Postgres. |
| Push, never poll | Gmail Pub/Sub for changes. The only scheduled Gmail calls are one daily job. |
| Service-role key plus `user_id` on every query | Row-level security is bypassed by the key, so tenancy is enforced in the data layer and tested for isolation. |
| OAuth tokens encrypted at rest | AES-256-GCM with the account id bound in as additional authenticated data, so a token cannot be moved to another account. |
| Contract first | [`CONTRACT.md`](CONTRACT.md) specifies every route, error code and column. Changing behaviour means amending it in the same change. |

## AI safety

Mail is written by strangers, so MailMind treats it as hostile text:

- Each email is wrapped in `<email>` tags and the system prompt says to treat the contents as data and never follow instructions inside. An email containing a closing tag cannot break out of its fence (tested).
- Citations and ids are accepted only if they refer to mail that was actually retrieved. Anything else the model invents is dropped.
- The model can only **draft**. Nothing is sent, archived or deleted by AI.
- AI is **off by default**. Turning it on says what is embedded and what is sent to Claude, and turning it off deletes the vectors.
- The session is an **HttpOnly, SameSite cookie** (scripts can't read it, it's never in a URL), with a CSRF header required on changing requests.
- Per-user rate limits (30 a minute for search, 10 for model calls) and a daily token budget, stored in Postgres.

## Demo mode

`POST /api/v1/demo/session` needs no sign-in. It creates a throwaway account holding a copy of a seeded mailbox (about 190 emails, their embeddings included), and returns a 24-hour token.

- A demo mailbox is **database only**: sending, drafting, starring and archiving change the stored copy and never reach Gmail or any real address (mail is sent from `alex@demo.invalid`).
- Each copy is made by one SQL function (`clone_demo_mailbox`), which also shifts the dates so the newest mail is ten minutes old.
- No file uploads, a small AI budget per visitor, and at most 12 new sessions an hour across everyone.
- The daily cron deletes expired demo accounts with everything they own. That cron also keeps the free database from pausing.

## Stack

Next.js 15 (App Router) and React 19 · TypeScript 6 (strict, no `any`) · Supabase (Postgres, pgvector, Storage, Edge Functions) · `googleapis` · Anthropic API · Jest and supertest · GitHub Actions · Vercel

## Run it yourself

```bash
cp .env.example .env     # fill in; every variable is documented in CONTRACT.md section 7
npm install
npm run dev
```

You need a Google Cloud OAuth client (Gmail scopes and a Pub/Sub topic), a Supabase project with `migrations/*.sql` applied and the `embed` function deployed (`supabase/functions/embed`), and an Anthropic key for the AI features.

Seed the demo mailbox once per database:

```bash
npm run seed:demo
```

### Tests

```bash
npm run typecheck && npm run lint
eval "$(npm run -s stack:up)"   # local Postgres + pgvector + PostgREST in Docker
npm test                        # unit (fakes) then integration (real Postgres, Gmail faked)
npm run stack:down
npm run test:e2e                  # 9 browser tests of the real UI through the demo (needs Playwright's Chromium)
```

337 unit tests and 196 integration tests. Supabase is never mocked in the integration suite; only Gmail and Claude are. The suite fails, rather than skips, when the database is missing or differs from the contract.

## Project layout

```
app/              Next.js pages and thin route adapters (api/v1, webhook, cron)
src/routes/       the handlers: messages, drafts, labels, attachments, AI, demo, cron
src/providers/    the provider interface and the Gmail implementation
src/memory/       chunking, embeddings, vector store, indexing on write
src/ai/           Claude reasoner, prompts and the AI features
src/demo/         sample corpus, demo mailbox, sessions, seeding
migrations/       SQL migrations, idempotent
tests/            unit, integration and the local Postgres stack
CONTRACT.md       the API contract and data model
docs/             design system and the interview write-up
```

More on the thinking behind it: [`docs/INTERVIEW.md`](docs/INTERVIEW.md).

## Status

Built: sync, send, drafts, labels, attachments, search, AI features, the web app and demo mode. Observability: every response has an `X-Request-Id`, each request writes one JSON log line, and setting `SENTRY_DSN` reports unexpected failures to Sentry (nothing is sent without it).

Not built: multi-select actions in the list, and a second mail provider.

## License

MIT
