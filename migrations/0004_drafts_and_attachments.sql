-- 0004: drafts and attachment metadata on stored messages. Idempotent: safe to re-run.
--
-- draft_id: Gmail's draft id for a message created or edited through the draft endpoints (null otherwise).
-- attachments: [{ id, filename, mimeType, sizeBytes }] for files attached to the message.

alter table messages add column if not exists draft_id text;
alter table messages add column if not exists attachments jsonb not null default '[]'::jsonb;

create unique index if not exists messages_user_draft_id_key
  on messages (user_id, draft_id) where draft_id is not null;
