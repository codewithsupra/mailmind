# Talking about MailMind

## The 30-second pitch

MailMind is a mail client that copies your Gmail into your own Postgres through OAuth and push notifications, then lets you search it by meaning and ask questions answered from your own mail with citations. It runs on Next.js and Supabase, and anyone can try it live without signing in.

## Resume bullets

- Built a full-stack AI mail client (Next.js 15, React 19, TypeScript strict, Supabase) that syncs Gmail through OAuth2 and Pub/Sub push, with semantic search over pgvector and citation-grounded Q&A using Claude.
- Designed a repository-and-fakes architecture behind one API contract: 326 unit tests run offline in about two seconds, and 196 integration tests run the same routes against real Postgres in CI.
- Shipped one-click demo mode: isolated, writable 24-hour sandboxes cloned from a seeded, pre-embedded mailbox in one SQL call, with rate limits and per-visitor AI budgets so a public link cannot run up costs.

## Questions you should expect

**Why store a copy of the mail instead of calling Gmail on demand?**
Search by meaning needs vectors next to the text, and Gmail has no semantic search. A local copy also makes the app fast and lets reads survive a Gmail outage. The cost is keeping the copy correct, which is why sync is push-based with a daily safety net.

**How do you keep the copy in sync?**
Gmail sends a Pub/Sub notification with a history id. The server calls `history.list` from its stored cursor and applies only the changes. Notifications can be dropped, so a daily job renews the watch and syncs any account with no sync in 24 hours. A read also applies the delta if the copy is over a minute old.

**Why Postgres for vector search and not a vector database?**
The vectors belong to messages: deleting a message cascades to its vectors, a user's mail and index are one transaction boundary, and there is one thing to back up and secure. At this scale (thousands of messages per user) HNSW in pgvector is more than fast enough.

**What stops one user seeing another's mail?**
The server uses the service-role key, which bypasses row-level security, so every query filters by `user_id`, including the SQL functions behind vector search. Tests check that the same message id in two accounts never leaks between them.

**What about prompt injection from an email?**
Emails are fenced and labelled as untrusted data, the system prompt forbids following instructions inside them, and the model's output is validated: citations must point at retrieved mail, and the model can only produce a draft, never act. The worst a malicious email can do is make a summary strange.

**How do you control AI cost on a public demo?**
AI is opt-in for real accounts. Demo visitors get their own small token budget, per-minute limits apply to everyone, and only 12 demo sessions can start per hour across all visitors. The worst case daily cost is therefore bounded by arithmetic, not by hope.

**What would you do differently or add next?**
Stream answers token by token, add multi-select in the list, store embeddings per thread for better long-conversation recall, and add a second provider (the interface exists for it). I would also add end-to-end browser tests for the main flows.

## Trade-offs I made on purpose

- **One framework.** Next.js route handlers instead of a separate backend, with framework-agnostic handlers underneath so nothing depends on Next.
- **Repository interfaces over mocking a client library.** More code up front, much faster and more honest tests.
- **Opt-in AI.** A little friction for the sake of a clear privacy story.
- **Demo as real accounts.** Demo visitors use the same code paths as real users (only the mailbox underneath differs), so the demo cannot drift from the product.

## Numbers to remember

About 190 sample emails per demo mailbox · 384-dimension embeddings · 326 unit and 196 integration tests · daily token budget 100,000 (15,000 in the demo) · 24-hour demo lifetime · 12 demo sessions an hour.
