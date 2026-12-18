-- MT-4: progress text of a long meeting's summary ("part 2 of 3"); empty otherwise.
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "summary_progress" text;

-- MT-14: the workspace notice is replaced only where it is still the old default (audio is now deleted once the transcript is final).
-- Meetings already recorded keep the notice they were started with (meetings.consent_text is not touched).
UPDATE workspaces
SET settings = jsonb_set(settings, '{meetings,consentText}', to_jsonb('This meeting will be recorded and turned into a transcript and notes. Please tell everyone who is here or on the call. The audio is deleted as soon as the transcript is ready. Only the transcript and notes are kept.'::text))
WHERE settings->'meetings'->>'consentText' = 'This meeting will be recorded and turned into a transcript and notes. Please tell everyone who is here or on the call. The audio is kept for {days} days and then deleted once the owner or an Admin confirms. The transcript and notes are kept.';
