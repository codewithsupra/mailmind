-- 0006: demo mode. Idempotent.
-- Demo accounts are ordinary users rows whose google_id starts with 'demo:'. One template account ('demo:template')
-- holds the seeded mailbox and its embeddings; each visitor gets a copy made by clone_demo_mailbox, with all dates
-- shifted so the newest message is ten minutes old. Deleting a user cascades to its messages, chunks and limits.

create or replace function clone_demo_mailbox(p_src uuid, p_dst uuid)
returns int language plpgsql as $fn$
declare
  shift interval;
  n int;
begin
  select (now() - interval '10 minutes') - max(internal_date) into shift from messages where user_id = p_src;
  if shift is null then return 0; end if;

  insert into messages (user_id, gmail_id, thread_id, history_id, from_name, from_address, to_address, cc, bcc, subject,
                        date_header, message_id_header, in_reply_to, body_plain, body_html, snippet, label_ids, is_read,
                        is_starred, internal_date, size_estimate, draft_id, attachments, synced_at)
  select p_dst, gmail_id, thread_id, history_id, from_name, from_address, to_address, cc, bcc, subject,
         date_header + shift, message_id_header, in_reply_to, body_plain, body_html, snippet, label_ids, is_read,
         is_starred, internal_date + shift, size_estimate, draft_id, attachments, now()
  from messages where user_id = p_src;
  get diagnostics n = row_count;

  insert into message_chunks (user_id, gmail_id, chunk_index, content, embedding)
  select p_dst, gmail_id, chunk_index, content, embedding from message_chunks where user_id = p_src;
  return n;
end
$fn$;

-- Deletes demo accounts created before p_before (never the template) and returns how many.
create or replace function purge_demo_users(p_before timestamptz)
returns int language plpgsql as $fn$
declare n int;
begin
  delete from users where google_id like 'demo:%' and google_id <> 'demo:template' and created_at < p_before;
  get diagnostics n = row_count;
  return n;
end
$fn$;

revoke execute on function clone_demo_mailbox, purge_demo_users from anon, authenticated, public;
