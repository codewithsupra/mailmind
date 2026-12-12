drop function if exists add_ai_tokens(uuid, int);
drop table if exists ai_usage;
drop function if exists hit_rate_limit(uuid, text, int, int);
drop table if exists rate_limits;
drop function if exists related_messages(uuid, text, int);
drop function if exists match_messages(uuid, vector, int);
drop table if exists message_chunks;
alter table users drop column if exists ai_enabled;
