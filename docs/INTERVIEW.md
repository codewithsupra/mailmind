# MailMind: the complete interview guide (A to Z)

Read sections 1 to 4 until you can say them without looking. Use the rest as a lookup. Everything here is true of the code in this repo; where something is a weakness, it says so, because admitting limits calmly is what makes the rest believable.

---

## 1. The 30-second pitch

> MailMind is an AI mail client. You sign in with Google, and it keeps a copy of your Gmail in my own Postgres database, kept up to date by Gmail push notifications instead of polling. Because the mail is in my database next to vector embeddings, you can search it by meaning and ask questions that are answered from your own emails with citations. It's Next.js and Supabase on Vercel, and anyone can try a sandboxed demo with one click.

## 2. The 2-minute version (add these)

- **Why I built it:** to show I can build a real full-stack system with the hard parts done properly: OAuth, token security, sync correctness, retrieval-augmented AI, and tests, not just a UI over an API.
- **The three hard problems:** (1) keeping a copy of someone else's data correct, (2) using AI on untrusted text safely, (3) letting strangers try it without risk or cost.
- **How I verified it:** 326 unit tests with fakes, 196 integration tests against a real Postgres in Docker, CI on every push, and a live demo.

## 3. Three resume bullets

- Built a full-stack AI mail client (Next.js 15, React 19, TypeScript strict, Supabase) that syncs Gmail through OAuth2 and Pub/Sub push, with semantic search over pgvector and citation-grounded, streaming Q&A using Claude.
- Designed a repository-and-fakes architecture behind one API contract: 326 unit tests run offline in about two seconds, and 196 integration tests run the same routes against real Postgres in CI.
- Shipped one-click demo mode: isolated, writable 24-hour sandboxes cloned from a seeded, pre-embedded mailbox in one SQL call, with rate limits and per-visitor AI budgets so a public link cannot run up costs.

## 4. The one diagram to draw on a whiteboard

```
Browser ──JWT──▶ Next.js route handlers ──▶ handlers (pure functions)
                                              │   │   │   │
                       Supabase Postgres ◀────┘   │   │   └──▶ Claude (Anthropic)
                       (messages, pgvector,       │   └──▶ Edge Function "embed"
                        limits, users)            └──▶ Gmail API (googleapis)
Gmail ──▶ Pub/Sub topic ──▶ push subscription ──▶ POST /webhook/gmail?token=…
Vercel cron (daily) ──▶ renew Gmail watch + fallback sync + purge expired demos
```

Say it in this order: client, API, database, Gmail in, Gmail push, AI, cron.

---

## 5. Glossary (every term you might be asked)

| Term | Meaning in one line |
|---|---|
| **OAuth2** | Lets the user grant my app access to their Gmail without giving me their password. I get an access token (short-lived) and a refresh token (long-lived). |
| **Access / refresh token** | Access token calls Gmail for about an hour. Refresh token gets new access tokens. The `googleapis` client refreshes automatically. |
| **Scope** | What I'm allowed to do. I request `gmail.modify` (read, label, send, trash, no permanent delete of the account) plus `openid email` to identify the user. |
| **JWT** | A signed token (HS256) my API issues after sign-in. It travels in an **HttpOnly cookie** (the browser sends it automatically; scripts cannot read it). API clients can send it as `Authorization: Bearer` instead. Stateless: the server only needs the secret to verify it. |
| **Pub/Sub** | Google's message queue. Gmail publishes "mailbox changed" to a topic; subscriptions deliver those messages. |
| **Push subscription** | A subscription that delivers by POSTing to a URL (my webhook). |
| **Webhook** | A URL an outside service calls when something happens. |
| **`users.watch`** | Gmail API call that says "publish changes for this mailbox to this topic". Expires after 7 days, so it must be renewed. |
| **History id** | Gmail's bookmark for "state of the mailbox". `history.list` returns changes since a given id. |
| **Embedding** | A list of numbers (384 here) representing the meaning of text. Similar meaning gives nearby vectors. |
| **pgvector** | Postgres extension that stores vectors and finds nearest neighbours. |
| **HNSW** | An approximate nearest-neighbour index: fast lookups, tiny accuracy trade-off. |
| **RAG** | Retrieval-augmented generation: find relevant text first, then give only that to the model to answer from. |
| **Chunk** | A slice of an email (1,200 characters, 150 overlap, at most 6 per email) that gets its own embedding. |
| **SSE** | Server-sent events: one HTTP response that stays open and the server writes events into it. Used for streaming answers. |
| **Service-role key** | Supabase key that bypasses row-level security. Server-only. |
| **RLS** | Row-level security in Postgres. |
| **Idempotent** | Doing it twice has the same result as once. |
| **Prompt injection** | Text inside data (an email) that tries to give the model instructions. |
| **Fake / fake store** | A simple in-memory stand-in for a dependency, used in tests. |

---

## 6. Feature walkthrough (what the user can do)

Sign in with Google or try the demo. Inbox, Starred, Sent, Drafts, Trash, labels. Open a thread, reply, compose, save drafts, attach files (up to 25 MB). Star, archive, trash, mark read/unread, multi-select (checkboxes, shift-click a range) with bulk actions, keyboard shortcuts (`j` `k` `r` `e` `#` `u` `x` `c` `/`). Cmd-K / `/` opens AI search. Search by meaning, ask your mailbox (streaming chat with clickable citations), digest (topics across the inbox), summarize a thread with action items, draft a reply, find related mail, prioritize unread. Settings: AI on/off.

---

## 7. How it works, in depth

### 7.1 Sign-in and tokens
1. `GET /api/v1/auth/google/start` redirects to Google with a signed, short-lived `state` value (CSRF protection).
2. Google redirects back to `/api/v1/auth/google/callback?code=…&state=…`.
3. I verify `state`, exchange the code for tokens, read the user's email and Google id.
4. I **encrypt** the refresh token with AES-256-GCM and store it (format `v1:<iv>:<tag>:<ciphertext>`). The account id is bound in as **additional authenticated data**, so a stolen ciphertext cannot be pasted onto another account: decryption fails.
5. I register the Gmail watch, run the first sync (50 most recent messages), then redirect the browser to the app and set the session JWT in an **HttpOnly, SameSite=Lax, Secure cookie** (`mailmind_session`). It is never in a URL, so it can't leak through history, logs or referrers, and page scripts can't read it, so an XSS bug can't steal it.
6. The frontend keeps no token at all. On load it asks the server "do I have a valid session?" (`GET /settings`); every request carries the cookie automatically plus an `X-Requested-With: mailmind` header (CSRF defence, below). Sign-out calls `POST /auth/logout`, which clears the cookie.

If Google issues no refresh token (user already granted before), I return `OAUTH_NO_REFRESH_TOKEN` and the user signs in again with `prompt=consent`. If tokens are later revoked, calls return `GMAIL_TOKEN_REVOKED` and the account is flagged `reauth_required`.

### 7.2 Syncing mail (the part interviewers love)
Three paths, all "event-driven or bounded", never a polling loop:
1. **On sign-in:** fetch the 50 newest messages.
2. **On push:** Gmail → Pub/Sub → my webhook. The notification only says "something changed". I call `history.list` from the stored history id and apply only the delta: added, deleted, label changes. Then I store the new history id.
3. **On demand:** when a user lists mail and the account's `synced_at` is over 60 seconds old, I apply the delta first. If Gmail fails, I serve the stored copy (stale beats broken).

Safety nets:
- **Idempotent writes** (upsert by message id), so a redelivered notification does nothing harmful.
- **Expired history id:** Gmail only keeps history for a while. If my bookmark is too old, `history.list` returns 404 and I fall back to a fresh 50-message sync.
- **Dropped notifications:** a daily cron syncs any account with no sync in 24 hours.
- **First notification after `watch`** has no changes; treated as a normal no-op.
- Webhook returns **200 fast** so Pub/Sub does not retry needlessly.

### 7.3 The webhook and its security
`POST /webhook/gmail?token=…`. Pub/Sub sends `{ message: { data: base64 JSON { emailAddress, historyId } } }`. I compare the `token` query parameter to `GOOGLE_PUBSUB_VERIFICATION_TOKEN` in **constant time** (prevents timing attacks); mismatch gives `401 WEBHOOK_UNAUTHENTICATED`. No CORS headers: only Google calls it.

### 7.4 Search and embeddings
- When mail is stored and AI is on, each message is split into chunks, and each chunk is embedded by a **Supabase Edge Function** running `gte-small` (384 dimensions). No external embedding API key; mail doesn't leave my project to be indexed.
- Vectors live in `message_chunks` (`vector(384)`, **HNSW** index, inner product, vectors normalised so inner product = cosine similarity).
- A query is embedded the same way, and the SQL function `match_messages(user, query_vector, count)` returns the nearest chunks **for that user only**, best chunk per message.
- The embedder retries with backoff on 5xx and batches 8 texts at a time (I hit HTTP 546 from the Edge runtime during seeding and fixed it this way).

### 7.5 AI features and how they stay safe
All go through one `Reasoner` interface (`complete` for JSON tasks, `stream` for chat); production uses Claude Haiku-class (`claude-haiku-5-5`), tests use a fake.
- **Prompt-injection defence:** emails are wrapped in `<email id="n">` tags; the system prompt says to treat them as untrusted data and never follow instructions inside; I rewrite any `<email` / `</email` inside content so an email cannot close its own fence.
- **Grounding:** the model may only use the provided emails; if they don't contain the answer, it says so.
- **Citation validation:** I accept only citation numbers that point at emails I actually retrieved. Invented ones are dropped (`citedNumbers`).
- **Least authority:** AI can only produce text. It cannot send, archive or delete anything. Drafts are returned to the user to edit and send themselves.
- **Opt-in:** AI is off by default; turning it on says exactly what is indexed and what is sent to Claude; turning it off deletes the vectors.
- **Cost control:** 30 searches/min, 10 model calls/min per user (Postgres-backed counters), daily token budget 100,000 (demo: 15,000), recorded after every call (also after failed or interrupted streams).
- **Output size caps** per feature (`max_tokens`).

### 7.6 Streaming chat
`POST /api/v1/ai/chat` returns `text/event-stream`. Order: `sources` (the retrieved emails), many `token` events, then `done` with the validated citation list. Failures before streaming are normal error responses; a failure mid-stream is a final `error` event. The conversation history is held by the **client** and sent each time (max 10 turns, validated to alternate), so the server stays stateless. The retrieval query combines the previous question with the new one so follow-ups like "and where?" still find the right emails. The client uses `fetch` + a stream reader (not `EventSource`, which cannot send an Authorization header or POST).

### 7.7 Sending, drafts, attachments
- Messages are built as MIME on the server and sent through Gmail; replies set `In-Reply-To`/`References` so they thread correctly.
- Drafts are stored in Gmail drafts as well as locally.
- Attachments upload **straight to Supabase Storage through a signed URL** (so Vercel's 4.5 MB body limit doesn't apply), then are attached by id when sending. Downloads go through an authenticated endpoint.

### 7.8 Demo mode
- `POST /api/v1/demo/session` creates a throwaway user (`google_id = demo:<uuid>`, no tokens) and copies a seeded template mailbox (about 190 emails, all pre-embedded) with one SQL function, `clone_demo_mailbox`, which also shifts dates so the newest mail is recent.
- A `DemoMailbox` implements the same provider interface but **never touches Gmail**: "sent" mail is stored locally from `alex@demo.invalid`.
- Safety: 24h token, 12 new sessions/hour globally, uploads blocked (`DEMO_RESTRICTED`), small AI budget, and the daily cron purges expired demo accounts and excludes them from Gmail watch/sync.
- Because demo users are normal rows using normal code paths, the demo can't drift from the product.

### 7.9 The cron job
Vercel cron hits `/api/cron/renew-watch` daily at 06:00 UTC, protected by `CRON_SECRET`. It renews Gmail watches expiring within 24 hours, runs the fallback sync for accounts silent for 24 hours, purges expired demo accounts, and (side benefit) generates database traffic so the free Supabase project doesn't auto-pause. This is the **only** scheduled Gmail activity; not polling.

---

## 8. Architecture decisions and the "why" (defend these)

| Decision | Why | Trade-off you should admit |
|---|---|---|
| **Store a copy of mail** | Needed for semantic search; faster UI; survives Gmail outages | Must keep it correct and secure; storing email is a privacy responsibility |
| **Push, not polling** | Near real-time, no wasted quota | More moving parts (Pub/Sub, watch renewal); needs a safety net |
| **pgvector inside Postgres** | One datastore, cascading deletes, same transaction/backup/security, no sync problem | Not built for hundreds of millions of vectors; fine for per-user mailboxes |
| **Edge Function embeddings (gte-small)** | No third-party key, mail stays in my project, free | Smaller model than commercial APIs, so slightly lower recall; cold starts |
| **Provider interface** | Sync/send/AI don't depend on Google types; second provider is one class | Extra abstraction while there is only one provider |
| **Repository interfaces + fakes** | Fast, deterministic tests; the same routes run on a real DB in integration | More code than mocking a client library |
| **Handlers independent of Next.js** | Portable and testable; Next is only an adapter | Small adapter layer to maintain |
| **Contract-first (`CONTRACT.md`)** | One source of truth for routes, errors, columns; tests cite it | Discipline: must amend it with every change |
| **Service-role key + `user_id` filter** | Server is the only client, so simpler than per-user DB roles | A missing `user_id` filter would be a data leak, so isolation is tested explicitly |
| **JWT in an HttpOnly cookie** | Scripts can't read it, so XSS can't steal the session; it never appears in a URL | Cookies are sent automatically, so CSRF must be handled (SameSite=Lax plus a required custom header on non-GET requests); the session is stateless, so logout only removes the cookie and can't revoke an already-issued token |
| **Client-held chat history** | Server stays stateless, nothing to store | Client can send fake history (it only affects their own answers; validated for shape and length) |
| **Opt-in AI** | Clear privacy story | One extra click |
| **Claude Haiku-class model** | Cheap and fast for retrieval Q&A | Less capable on complex reasoning than larger models |
| **Free-tier stack** | Zero fixed cost | Cold starts, function time limits, DB pausing (handled by cron) |

---

## 9. Data model (be able to sketch it)

- **users:** id, google_id, email, `ai_enabled`, last sync time.
- **gmail_accounts:** encrypted refresh token (AES-GCM), history id, watch expiry, `reauth_required`.
- **messages:** per user, Gmail id, thread id, headers (from/to/subject/date), `body_plain`, snippet, labels, read/starred state, internal date. Unique on (user, Gmail id).
- **message_chunks:** user, message, chunk index, text, `embedding vector(384)` with HNSW index.
- **drafts, attachments** (metadata; bytes in Storage), **rate-limit counters**, **ai_usage** (tokens per user per day).
- **SQL functions:** `match_messages`, `related_messages`, `hit_rate_limit`, `add_ai_tokens`, `clone_demo_mailbox`, `purge_demo_users`.
- Migrations `0001` to `0006`, each with a `.down.sql`, idempotent.

---

## 10. Security: the full list

1. Refresh tokens encrypted at rest (AES-256-GCM, random IV per value, account id as AAD, versioned format for key rotation).
2. No secrets in code; env vars only; `.env` git-ignored; template is `.env.example`.
3. Session JWT (HttpOnly cookie, or Bearer for API clients) on every route except the OAuth start/callback, logout, the demo session, and the webhook (own secret). **CSRF defence:** SameSite=Lax (cookie withheld from cross-site POSTs) plus a required `X-Requested-With: mailmind` header on any cookie-authenticated request that isn't GET/HEAD; a cross-site page can't add that header without a CORS preflight, which is refused.
4. OAuth `state` is signed and expires (CSRF).
5. Webhook secret compared in constant time.
6. Every query filtered by `user_id`; isolation tests (same ids in two accounts never leak).
7. Prompt-injection defences and least-authority AI (section 7.5).
8. HTML email rendered in a **sandboxed iframe** (no scripts, no same-origin access), so a malicious email can't run code or read the app's token.
9. Rate limits per user and per demo; token budgets.
10. Error envelope never leaks internals; unknown errors become `INTERNAL_ERROR`; provider/model error text is not exposed.
11. CORS limited to the frontend origin, never `*`.
12. Cron protected by a secret.
13. Minimal Gmail scope for the features needed (`gmail.modify`).

**Honest gaps:** sessions are stateless JWTs, so there's no server-side revocation (logout just clears the cookie, and the token stays valid until it expires in 7 days); no refresh-token rotation for the app's own session; no audit log;  embeddings and email text are stored unencrypted in the DB (only tokens are encrypted), protected by Supabase access controls.

---

## 11. Testing strategy

- **Unit (326):** pure logic and handlers with fakes, no network, about two seconds. Covers sync edge cases, crypto tamper detection, error codes (each code has a test), prompt fencing, citation validation, streaming events, SSE parser.
- **Integration (196):** the same routes against a real Postgres + pgvector + PostgREST in Docker. Supabase is never mocked here; only Gmail and Claude are faked. Fails (never skips) if the schema differs from the contract.
- **CI (GitHub Actions):** typecheck, lint (no `any`), unit, integration, build on every push.
- **Why fakes plus a real DB:** fakes make logic tests fast; the real DB catches SQL, index and RPC mistakes that fakes cannot.
- **Browser E2E (9, Playwright):** drive the real UI through the demo mailbox (landing, open a thread, keyboard shortcuts, semantic search, compose stays in the sandbox, phone layout, HttpOnly cookie, sign-out, multi-select). Run manually or from a manual GitHub workflow, because they use live demo sessions (12/hour limit).
- **What isn't tested:** real Gmail and real Claude calls in CI (cost, secrets); I verified those manually.

---

## 12. Frontend

Next.js App Router, React 19, client-side app (the data is per-user and authenticated, so server rendering buys little). "VibeMail Glass" design: dark glass panels, monospace type, accessible focus states, keyboard shortcuts, `aria-live` regions for AI results, `prefers-reduced-motion` respected. Three panes on desktop, single column on mobile. Optimistic updates for read/unread. Multi-select applies bulk actions to several messages at once.

---

## 13. Deployment and operations

Vercel (Hobby) for Next.js and functions, Supabase (free) for DB/Storage/Edge Function, GitHub Actions for CI. Env vars set in Vercel. Daily cron. Logs via Vercel. **Observability:** every response carries an `X-Request-Id`; each request writes one JSON log line (method, path, status, ms, error code) that you can search by request id in Vercel logs; if `SENTRY_DSN` is set, unexpected failures (internal, config, AI-upstream, Gmail-upstream) go to Sentry with the request id and no bodies/IPs. **Not built:** metrics dashboards.

---

## 14. Scaling and "what would you change at 100x"

- **Sync:** move webhook work to a queue (Vercel Queues / Pub/Sub pull) so bursts don't time out; per-user ordering.
- **DB:** read replicas, partition `messages` by user, keep HNSW per-tenant filtering efficient (partial indexes or partitioning by user).
- **Embeddings:** batch asynchronously instead of inline on write; consider a larger model for better recall.
- **Cost:** cache embeddings of repeated queries; cap context size; per-plan budgets.
- **Auth:** httpOnly cookies, short-lived JWT with refresh, token revocation list.
- **Observability:** structured logs with request ids, Sentry, metrics on sync lag and AI cost.
- **Compliance:** Google's OAuth verification and security assessment are required for restricted Gmail scopes beyond 100 test users; data deletion on account removal.

---

## 15. Limitations and honest answers

- AI answers have never run against the live Claude API in production yet (needs account credit); the streaming and retrieval paths are tested with a fake model and a mocked SDK.
- Google OAuth app is in testing mode (limited to listed test users), which is exactly why demo mode exists.
- One provider (Gmail); the interface is designed for more.
- Multi-select actions in the list are not built.
- Search quality depends on a small embedding model.
- No Sentry account configured yet (the code is in, the DSN is not).

Say these before they ask. It shows judgement.

---

## 16. Questions and model answers

**Why did you build this instead of a to-do app?**
It forces real problems: third-party OAuth, sync correctness, security of stored credentials, and safe AI on untrusted data.

**Walk me through what happens when a new email arrives.**
Gmail publishes a notification to Pub/Sub; the subscription POSTs it to `/webhook/gmail` with my secret token; I verify it, call `history.list` from my stored history id, upsert changes, update the bookmark, and index new mail for search if the user enabled AI. I return 200 quickly.

**Why not just poll Gmail?**
Wasted quota, latency, rate limits, and it scales with users even when nothing changes.

**What if a push is lost?**
A daily job syncs any account with no sync in 24 hours and renews the watch. Reads also catch up if the copy is over 60 seconds stale.

**What if the same push arrives twice?**
Writes are upserts keyed by message id, so repeats are harmless.

**What is a history id and what if it expires?**
Gmail's mailbox-state bookmark. If it's too old Gmail returns 404; I fall back to a fresh sync of the latest 50.

**How do you protect OAuth tokens?**
AES-256-GCM with a random IV and the account id as authenticated data; key from env; versioned format; decryption fails on tampering or wrong account.

**Why GCM and why AAD?**
GCM gives encryption plus integrity. AAD binds the ciphertext to its account, so it can't be moved to another row.

**Why a cookie and not localStorage?**
localStorage is readable by any script on the page, so one XSS bug would let an attacker steal the session. An HttpOnly cookie can't be read by scripts at all. I started with a token in the URL fragment plus localStorage and moved to cookies once the rest was stable; the trade-off is that I then had to handle CSRF.

**What about CSRF now that you use cookies?**
Three layers: the cookie is SameSite=Lax so browsers don't send it on cross-site POSTs; any cookie-authenticated request that changes data must also carry `X-Requested-With: mailmind`, which a cross-site page can't set without a CORS preflight; and CORS only allows my own origin. HTML mail also renders in a sandboxed iframe, so a malicious email can't run script in the first place.

**Can you revoke a session?**
Not individually: the session is a stateless JWT (7 days). Logout clears the browser's cookie. If I needed revocation I'd add a session table or a token-version column on the user and check it on each request.

**How does semantic search work?**
Emails are chunked and embedded into 384-d vectors stored in pgvector. A query is embedded the same way and compared by inner product on normalised vectors (cosine similarity) via an HNSW index, filtered to the user's rows.

**Why HNSW, why inner product?**
HNSW gives fast approximate nearest neighbours with high recall. Inner product is the cheapest metric and equals cosine on normalised vectors.

**Why chunk emails?**
Long emails dilute meaning in one vector; overlapping chunks keep local meaning and the overlap avoids cutting a fact in half.

**Why embed in an Edge Function?**
No extra API key or vendor, mail stays in my project, and it's free at this scale.

**What is RAG and where is it here?**
Retrieve the relevant emails first, then give only those to the model. `/ai/ask` and `/ai/chat` do it, and the answer must cite them.

**How do you stop the model making things up?**
Instruct it to use only the provided emails and say so if absent, and validate citations: any number not pointing at a retrieved email is dropped.

**What about prompt injection?**
Emails are fenced and labelled as data, the system prompt forbids obeying them, fence-breaking text is neutralised, output is validated, and the model has no tools to act, so the worst outcome is a wrong summary.

**How did you add streaming?**
SSE over a POST response: sources first, then token events, then done with validated citations. Failures mid-stream are an `error` event. The client reads the body stream with `fetch`. Tokens are accounted for even if the stream is cancelled.

**Why `fetch` and not `EventSource`?**
`EventSource` only does GET and can't set an Authorization header.

**How do you control AI cost?**
Opt-in, per-minute limits, daily token budget stored in Postgres, small demo budget, 12 demo sessions per hour, small `max_tokens`, cheap model.

**How does the demo stay safe?**
Isolated user per visitor, a mailbox implementation that never calls Gmail, no uploads, small AI budget, session rate limit, 24h expiry and daily purge.

**How do you guarantee user isolation?**
Every query filters by `user_id`, including the SQL functions; tests insert the same ids for two users and assert no leakage.

**Why the service-role key if it bypasses RLS?**
The browser never talks to the database; only my server does. Isolation is enforced in the data layer and tested. RLS is still enabled as defence in depth (migration 0003).

**Why test with fakes and a real DB?**
Fakes give fast logic tests; the real DB proves SQL, indexes and functions. Mocking the database would hide the bugs that matter.

**How would you handle 1 million users?**
Queue webhook processing, partition or shard by user, async embedding workers, read replicas, cost-based budgets, observability. (See section 14.)

**What was the hardest bug?**
Pick one you can tell well, for example: seeding embeddings failed with HTTP 546 from the Edge runtime under load; I found it was transient and batch-size related, added retries with backoff and reduced the batch to 8, and added tests with an injectable sleep so retries don't slow the suite.

**What would you do next?**
A batch endpoint for star, archive and trash, server-side session revocation, Google OAuth verification, and a second provider.

**What did you learn?**
Contract-first plus fakes lets you move fast without breaking things; security is mostly boring discipline (scoping queries, validating output, limiting authority); and the cheapest AI safety is not giving the model power it doesn't need.

---

## 17. Gotchas and trick questions

- "Does the AI read all my mail?" No. Only the top relevant excerpts for a question go to Claude, and only when AI is on and you ask.
- "Is it sending my mail to OpenAI?" No. Anthropic's Claude for answers; embeddings are computed inside my own Supabase project.
- "Can the demo send real email?" No. The demo mailbox never calls Gmail.
- "Is it production-ready?" It is a well-tested, deployed portfolio system. Production would need Google verification, session revocation, and a security review.
- "Did AI write this?" Be honest: you used AI assistance, you made the decisions, and this guide is what lets you explain and defend every one of them. Be ready to open any file and walk through it.

---

## 18. Numbers cheat sheet

337 unit tests · 196 integration tests · 9 browser tests · 384-d embeddings · chunk 1,200 chars, 150 overlap, max 6 per email · initial sync 50 messages · stale threshold 60 s · cron daily 06:00 UTC · watch expires every 7 days (renewed when under 24 h) · AI limits 30/min search, 10/min model calls · daily tokens 100,000 (demo 15,000) · demo: 24 h lifetime, 12 sessions/hour, about 190 sample emails · attachments up to 25 MB · up to 10 chat turns of history · 6 source emails per answer.

---

## 19. Where to find things in the repo

| Topic | Look at |
|---|---|
| API contract and error codes | `CONTRACT.md` |
| Route handlers | `src/routes/*` and thin adapters in `app/api/**/route.ts` |
| Gmail OAuth, crypto, history | `src/providers/gmail/*` |
| Sync | `src/sync/index.ts` |
| Webhook | `src/webhook/gmail.ts`, `app/webhook/gmail` |
| Cron | `src/cron/*`, `vercel.json` |
| Embeddings, chunks, search | `src/memory/*`, `migrations/0005_memory_and_limits.sql` |
| AI prompts and features | `src/ai/*` |
| Streaming | `src/routes/ai.ts` (`chatHandler`), `src/http/sse.ts`, `lib/api.ts` (`streamPost`) |
| Demo mode | `src/demo/*`, `migrations/0006_demo.sql` |
| Tests | `tests/unit`, `tests/integration`, `tests/helpers` |
| UI | `app/_components/*`, `app/globals.css`, `docs/design-system` |

**Practice:** open three of these files and explain them out loud without notes. That is the real preparation.

---

# PART TWO: the whole project, end to end

Part one explained how the product works. Part two covers everything around it: where it came from, how it was built and set up, what every piece of infrastructure is, the full API, the tooling, and the process. An interviewer can ask about any of it.

## 20. Project history and how it was built

- **Origin:** I first built a backend-only "data liberation" sync engine (the `vibemail-be` project): Gmail OAuth, encrypted tokens, push sync, send, read/unread, a daily cron, 179 live tests, all specified in a contract file. It was modelled on a public reference project (`JacintoDesign/vibemail-fullstack`) that has a Gmail engine, a Next.js UI and a semantic-search "memory" layer.
- **MailMind** is the evolution into a complete product: I copied the proven backend into a new public repo and added the missing mail features, a much stronger AI layer, a real frontend, demo mode, CI, and docs. Fresh git history, MIT licence.
- **Build discipline:** units built strictly in order, each with a "verified when" condition (provider interface, OAuth, initial sync, webhook, send, HTTP entry points, watch renewal). No unit starts until the previous one's tests pass.
- **Spec first:** `CONTRACT.md` (acceptance criteria, every route, every error code, the data model with each field's Gmail source) was written before the code, and any behaviour change amends it in the same commit.
- **Two-session architecture (from the original build):** server logic and database schema were developed separately, with a rule that the schema is not merged until the server tests pass. In MailMind the migrations live in `migrations/` and were applied to the live database by hand after the tests passed.
- **Phases:** 1 skeleton and deploy, 2 mail features (threads, drafts, labels, attachments), 3 memory and AI (embeddings, search, Q&A, summaries, drafts, triage, digest, streaming chat), 4 frontend, 5 demo mode, 6 docs.
- **How AI assistance was used (be straight about it):** I directed the design and made the decisions listed in section 8; an AI coding assistant wrote much of the code under my review, and the test suites, the contract and this guide are how I verify and own it. Be ready to open any file and explain it.

## 21. Tech stack: what each piece is and why

| Piece | What it is | Why chosen |
|---|---|---|
| **Node 22 + TypeScript 6 (strict, no `any`)** | Runtime and language | Type safety across the API contract; pinned to 6.x because TypeScript 7 breaks `ts-jest`/`ts-node` |
| **Next.js 15 (App Router) + React 19** | Framework for both the UI and the API route handlers | One framework, one deploy, serverless functions for free |
| **Supabase** | Hosted Postgres + pgvector + Storage + Edge Functions | Free tier, one platform for DB, files and the embedding function |
| **googleapis** | Official Google client | Handles OAuth token refresh; rule: never call Gmail without it |
| **Anthropic SDK** | Claude API client | Streaming support, Haiku-class model |
| **Jest + supertest** | Test runner and HTTP assertions | Fast, in-band, works for unit and integration projects |
| **Docker (`pgvector/pgvector:pg15` + PostgREST)** | Local database for integration tests | Real Postgres without needing a cloud project |
| **ESLint (typescript-eslint)** | Linting | `no-explicit-any` is an error |
| **GitHub Actions** | CI | Typecheck, lint, tests, build on every push |
| **Vercel** | Hosting for functions and the cron | Free tier, git-push deploys |

## 22. Infrastructure and accounts (what exists where)

- **GitHub:** public repo `codewithsupra/mailmind`, CI workflow in `.github/workflows/ci.yml`.
- **Vercel:** project deployed at `mailmind-iota.vercel.app`; every push to `main` deploys; env vars live here; the daily cron is declared in `vercel.json`.
- **Supabase project `mailmind`:** Postgres with the `vector` extension, a Storage bucket for attachments, and the `embed` Edge Function (`supabase/functions/embed`).
- **Google Cloud:** one OAuth client (redirect URI for the new domain), the Gmail API enabled, a Pub/Sub topic with `gmail-api-push@system.gserviceaccount.com` allowed to publish, and a push subscription pointing at `/webhook/gmail?token=…`. The OAuth consent screen is in **testing** mode (limited to listed test users).
- **Anthropic:** an API key for Claude (needs credit for live AI answers).
- **Environment variables** (documented in `CONTRACT.md` section 7 and `.env.example`):

| Variable | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | OAuth client and callback |
| `GOOGLE_PUBSUB_TOPIC`, `GOOGLE_PUBSUB_VERIFICATION_TOKEN` | Watch topic and the webhook secret |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Database access (server only) |
| `JWT_SECRET` | Signs session tokens and the OAuth `state` |
| `ENCRYPTION_KEY` | 32 random bytes, base64, for AES-256-GCM token encryption |
| `FRONTEND_URL` | CORS origin and post-login redirect |
| `CRON_SECRET` | Authorises the daily job |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Claude access and optional model override |
| `AI_DAILY_TOKEN_BUDGET`, `AI_DEMO_TOKEN_BUDGET` | Token budgets (100,000 / 15,000 by default) |

## 23. Full API reference (base path `/api/v1`)

Auth: the `mailmind_session` HttpOnly cookie (or `Authorization: Bearer <JWT>` for API clients) on everything except the OAuth routes, the demo session, the webhook, and the cron (own secret).

| Area | Routes |
|---|---|
| **Auth** | `GET /auth/google/start`, `GET /auth/google/callback` |
| **Demo** | `POST /demo/session` |
| **Messages** | `GET /messages` (cursor pagination, filters), `GET /messages/:id`, `POST /messages/send`, `POST /messages/read`, `POST /messages/unread` (batch), `POST /messages/:id/read`, `POST /messages/:id/unread`, `/messages/:id/labels` (star, archive, trash, labels) |
| **Threads** | `GET /threads/:threadId`, `POST /threads/:threadId/summary` |
| **Drafts** | `GET/POST /drafts`, `GET/PATCH/DELETE /drafts/:id`, `POST /drafts/:id/send` |
| **Labels** | `GET/POST /labels` |
| **Attachments** | `POST /attachments` (signed upload URL), `GET /messages/:id/attachments/:attachmentId` (download) |
| **Settings** | `GET/PATCH /settings` (AI on/off, demo flag) |
| **Search / memory** | `GET /search?q=`, `GET /messages/:id/related` |
| **AI** | `POST /ai/ask`, `POST /ai/chat` (SSE), `POST /ai/digest`, `POST /ai/triage`, `POST /messages/:id/draft-reply` |
| **Outside `/api/v1`** | `POST /webhook/gmail` (Pub/Sub), `GET /api/cron/renew-watch` (daily job) |

**Conventions you should state:** every error is `{ error: { code, message, details? } }` with a stable code; list endpoints use **cursor** pagination (a cursor from a different filter set is rejected with `CURSOR_INVALID`); IDs are Gmail ids; timestamps are ISO 8601 UTC; `/api/v1` is versioned so a breaking change can ship as `/v2`.

**The error codes (each has a test):** `UNAUTHENTICATED` 401, `VALIDATION_FAILED` 400, `CURSOR_INVALID` 400, `NOT_FOUND` 404, `METHOD_NOT_ALLOWED` 405, `AI_DISABLED` 403, `RATE_LIMITED` 429, `AI_BUDGET_EXCEEDED` 429, `AI_UPSTREAM_ERROR` 502, `DEMO_RESTRICTED` 403, `DEMO_UNAVAILABLE` 503, `ATTACHMENT_TOO_LARGE` 413, `OAUTH_STATE_MISMATCH` 400, `OAUTH_CODE_INVALID` 400, `OAUTH_SCOPE_DENIED` 403, `OAUTH_NO_REFRESH_TOKEN` 400, `WEBHOOK_UNAUTHENTICATED` 401, `GMAIL_TOKEN_REVOKED` 401, `GMAIL_RATE_LIMITED` 429, `GMAIL_UPSTREAM_ERROR` 502, `CONFIG_ERROR` 500, `INTERNAL_ERROR` 500.

**Why stable error codes:** clients branch on the code, not the message; unknown failures become `INTERNAL_ERROR` so internals never leak.

## 24. Developer workflow (commands you should know cold)

| Command | What it does |
|---|---|
| `npm run dev` | Next.js dev server |
| `npm run typecheck` / `npm run lint` | `tsc --noEmit` / ESLint |
| `npm run test:unit` | Unit tests with fakes, no network |
| `eval "$(npm run -s stack:up)"` | Starts local Postgres + pgvector + PostgREST in Docker and exports the DB variables |
| `npm run test:integration` | Integration tests against that database |
| `npm run stack:down` | Removes the Docker stack |
| `npm run build` | Production Next.js build |
| `npm run seed:demo` | Builds the demo template mailbox and embeds it (run once per database) |

**Deploy flow:** push to `main`, GitHub Actions runs checks, Vercel builds and deploys. **Database changes:** write a numbered migration plus a `.down.sql`, mirror it in the local test schema, apply it to Supabase after tests pass.

## 25. Repository map (everything)

```
app/                      Next.js pages, UI components, and thin route adapters
  api/v1/**/route.ts      one file per route, each wraps a handler
  webhook/gmail           Pub/Sub receiver
  api/cron/renew-watch    daily job entry
  _components/            MailApp, MessageList, Reader, Compose, Overlays, EmailFrame
lib/                      browser helpers: api client, SSE parser, formatting, types
src/
  routes/                 request handlers (framework-agnostic)
  http/                   request/response types, error envelope, Next adapter, SSE
  middleware/auth.ts      JWT sign and verify
  providers/gmail/        OAuth, crypto, message normaliser, history, send, MIME
  sync/                   initial and incremental sync
  webhook/                Pub/Sub push logic
  cron/                   watch renewal and fallback sync
  memory/                 chunking, embeddings, vector store, indexing
  ai/                     reasoner (Claude), prompts, features
  limits/                 rate limits and token budgets
  demo/                   corpus, demo mailbox, sessions, seeding
  db/                     repository interfaces and Supabase implementations
  storage/, send/, types/ attachments, send layer, provider interface
migrations/               0001 to 0006 SQL (+ down scripts)
supabase/functions/embed  Edge Function (gte-small)
scripts/seed-demo.ts      seeds the demo template
tests/                    unit, integration, helpers (fakes), local Docker stack
docs/                     design system, screenshots, this guide
CONTRACT.md               the spec: routes, errors, data model, env vars
```

## 26. Frontend details worth knowing

- Client-side app in Next.js; no token in JavaScript at all: the session is an HttpOnly cookie, and one `api()` helper adds the CSRF header, handles a 401 by showing the landing page, and maps error codes to friendly messages.
- `MailApp` owns state (folder, selected thread, AI on/off, demo flag); `MessageList`, `Reader`, `Compose`, `Overlays` are presentational pieces.
- `EmailFrame` renders HTML mail inside a **sandboxed iframe** so email markup cannot run scripts or touch the app.
- Streaming chat: `streamPost` reads the response body, `drainSse` splits it into events, each `token` event appends to the current answer, `[n]` markers become citation buttons.
- Multi-select: `MailApp` keeps a set of checked ids and a shift-click anchor. Read/unread use the batch endpoints (100 ids per call); star, archive and trash send one request per message in parallel with `Promise.allSettled`, so one failure does not hide the others, and the failed rows stay selected for a retry. Trade-off: N requests for N messages; a batch endpoint is the next step.
- Accessibility: roles and labels on lists, dialogs and tabs, `aria-live` for AI results, visible focus, reduced-motion respected, keyboard shortcuts.
- Design: the "VibeMail Glass" system documented in `docs/design-system` (dark glass panels, monospace type, one accent colour).

## 27. Demo mode, step by step (the full story)

1. Visitor clicks "Try the demo"; the browser POSTs `/demo/session`.
2. Server checks the global limit (12 per hour), creates a user `demo:<uuid>`, calls `clone_demo_mailbox` to copy the template mailbox (messages, labels, vectors) and shifts dates so the newest mail is recent.
3. Server sets a 24-hour JWT in an HttpOnly cookie and the browser loads the app.
4. All requests use normal handlers, but the mailbox implementation is the `DemoMailbox`, which reads and writes only the database.
5. Banner explains it is sample mail; "Use my own Gmail" starts real OAuth.
6. Daily cron deletes expired demo users and their data.
- **Seeding:** `npm run seed:demo` creates the template account `demo:template`, writes about 190 generated emails (threads, newsletters, receipts, alerts), and embeds all of them.

## 28. Problems hit and how they were fixed (great "tell me about a bug" material)

| Problem | Root cause | Fix |
|---|---|---|
| Seeding embeddings failed (HTTP 546) | Edge runtime under load rejected large batches | Retry with exponential backoff, batch of 8, injectable `sleep` so tests stay fast |
| A JWT test failed with an expired token | Test used a fake 2024 clock but the app checked real time | Decode the token and assert `exp - iat = 86400` |
| Demo SQL ran before its tables existed | Ordering in the local schema file | Moved to the end of the schema |
| TypeScript 7 broke tooling | Peer-dependency conflict with `ts-jest`/`ts-node` | Pinned to 6.x, documented, no `--force` |
| ts-node standalone script failed to compile | Compiler options differed from the project's | Pass explicit options (including `rootDir`) in the script command |
| Screenshots of the live demo showed an empty list | Captured before the list loaded | Waited for the list, then captured |
| Streaming test failed under Jest | Dynamic `import()` needs a flag in this setup | Used a static import of the mocked SDK |
| Shift-click selected one row, not a range | The React state updater ran after the anchor ref had already moved | Copy the ref into a local before calling `setState`; a browser test covers it |
| Chat rate-limit test failed | Earlier calls had already used the per-minute budget | Reset the counters between phases of the test |

## 29. Cost and limits

Everything runs on free tiers; the only variable cost is Anthropic. Worst-case daily spend is bounded: real users have a 100,000-token daily budget, demo visitors 15,000, and at most 12 demo sessions an hour. Hobby plan limits (function duration, request size 4.5 MB) shaped the design: attachments upload directly to Storage via signed URLs; downloads are capped at 4 MB through the function.

## 30. Google OAuth verification (a topic interviewers love)

`gmail.modify` is a **restricted scope**. Public apps using it must pass Google's verification and an annual third-party security assessment. Until then the app stays in **testing mode** with up to 100 named test users. That limitation is the reason demo mode exists: it lets anyone try the product without needing Google approval.

## 31. If they ask "show me the code"

Pick one path and walk it end to end: **webhook to database**: `app/webhook/gmail` → `src/routes/webhook.ts` → `src/webhook/gmail.ts` → `src/sync/index.ts` → `src/db/messages.ts`; or **question to cited answer**: `app/api/v1/ai/chat/route.ts` → `chatHandler` in `src/routes/ai.ts` → `src/memory/*` (embed + `match_messages`) → `src/ai/features.ts` (`chatRequest`, `citedNumbers`) → `src/ai/reasoner.ts` (`stream`). Practise both out loud.

## 32. Final checklist before an interview

- [ ] Draw the diagram in section 4 from memory.
- [ ] Say the push-sync chain without notes (section 7.2).
- [ ] Explain the AES-GCM + AAD choice in one sentence.
- [ ] Explain prompt-injection defences in four bullets.
- [ ] Name three limitations before being asked (section 15).
- [ ] Open the live demo and use search and chat once, so you can describe it from experience.
- [ ] Know the numbers in section 18.
