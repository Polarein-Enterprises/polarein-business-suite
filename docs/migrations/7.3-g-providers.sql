-- 7.3 meeting providers. Adds Webex and "Other link" as credential rows, Webex per-person grants, and meetings.options
-- (waiting room, auto-transcribe prompt, reminder, dial-in, series id, recurrence rule).
begin;
alter table integration_credentials drop constraint if exists integration_credentials_provider;
alter table integration_credentials add constraint integration_credentials_provider check (provider in ('anthropic','deepgram','sarvam','google','zoom','microsoft','email','voice_embed','storage','jitsi','webex','other'));
alter table user_connections drop constraint if exists user_connections_provider;
alter table user_connections add constraint user_connections_provider check (provider in ('google','zoom','microsoft','webex'));
alter table meetings add column if not exists options jsonb not null default '{}'::jsonb;
alter table meetings drop constraint if exists meetings_platform;
alter table meetings add constraint meetings_platform check (platform in ('none','google_meet','zoom','teams','jitsi','other','webex'));
commit;
