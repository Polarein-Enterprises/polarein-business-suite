-- 7.3 default meeting platform is Google Meet. The code default (MEETING_DEFAULTS.defaultPlatform) now covers every
-- organisation that never saved a choice, so unset rows need no change. This moves only rows that still hold the old
-- built-in default (jitsi); an admin's explicit choice of any other platform is left alone. Idempotent, data-only.
begin;
update workspaces
   set settings = jsonb_set(settings, '{meetings,defaultPlatform}', '"google_meet"')
 where settings #>> '{meetings,defaultPlatform}' = 'jitsi';
commit;
