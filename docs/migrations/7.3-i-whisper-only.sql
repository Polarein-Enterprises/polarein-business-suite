-- 7.3-i: speech is local Whisper + sherpa only. The paid speech services (deepgram, sarvam) and the external voice
-- service (voice_embed) are gone. Additive/idempotent: settings and transcripts that pointed at them now say whisper.
begin;
-- Organisation setting: a stored choice of a retired service becomes "no choice" (the app then uses whisper).
update workspaces
   set settings = jsonb_set(settings, '{meetings,sttProvider}', 'null'::jsonb)
 where settings #>> '{meetings,sttProvider}' in ('deepgram', 'sarvam');
-- Transcripts made by a retired service keep their text; their engine label becomes whisper.
update transcripts set provider = 'whisper' where provider in ('deepgram', 'sarvam');
-- Saved keys for the retired services and the voice service address.
delete from integration_credentials where provider in ('deepgram', 'sarvam', 'voice_embed');
alter table integration_credentials drop constraint if exists integration_credentials_provider;
alter table integration_credentials add constraint integration_credentials_provider check (provider in ('anthropic','google','zoom','microsoft','email','storage','jitsi','webex','other'));
-- Voice profiles made for the old service have no usable embedding format; keep consent, ask people to record again.
update voice_profiles set status = 'failed', error = 'Voice profiles now run on this server. Record again.', embedding = null, model_version = null where model_version is not null and model_version not like '3dspeaker-%';
update meeting_jobs set kind = 'voice_profile' where kind = 'voice_embed';
commit;
