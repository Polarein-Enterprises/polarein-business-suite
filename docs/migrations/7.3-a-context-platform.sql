-- 7.3 build plan, phase A/B DRAFT. NOT APPLIED. Context, platform link, scheduling, attendee invites, guest scope.
-- Apply with psql after review; mirror every change in src/server/db/schema.ts. Idempotent.
begin;

-- 1. Context: every meeting belongs to one context (docs/spec/7.3-build-plan.md section 4).
--    teamspace  : created inside a teamspace; context_id = teamspace id; pages.teamspace_id is set to it, so access follows membership.
--    page       : linked to a page or table row (client, deal, task); context_id = that page id (same value as linked_page_id).
--    client     : linked to a client company page; guests of that client may be invited (same storage as page, flagged for UI/filters).
--    calendar_event : made from a 7.4 calendar event; context_id = calendar_events.id (no FK until 7.4 tables exist).
--    personal   : ad hoc, private to owner and invitees.
alter table meetings add column if not exists context_type text not null default 'personal';
alter table meetings add column if not exists context_id uuid;
alter table meetings add column if not exists teamspace_id uuid references teamspaces(id) on delete set null;
alter table meetings drop constraint if exists meetings_context_type;
alter table meetings add constraint meetings_context_type check (context_type in ('teamspace','page','client','calendar_event','personal'));
alter table meetings drop constraint if exists meetings_context_consistent;
alter table meetings add constraint meetings_context_consistent check ((context_type = 'personal') = (context_id is null));
-- How the context grants access: 'follow' = everyone who can open the context (teamspace members, or people who can open the page); 'invitees_only' = only owner, attendees and explicit shares.
alter table meetings add column if not exists context_access text not null default 'invitees_only';
alter table meetings drop constraint if exists meetings_context_access;
alter table meetings add constraint meetings_context_access check (context_access in ('follow','invitees_only'));
create index if not exists meetings_teamspace on meetings (teamspace_id, held_at desc) where teamspace_id is not null;
create index if not exists meetings_context on meetings (context_type, context_id);
-- Backfill: meetings that already have a linked page become page-context meetings.
update meetings set context_type = 'page', context_id = linked_page_id where linked_page_id is not null and context_id is null;

-- 2. Scheduling: a meeting can be planned before it is held. held_at stays the sort key (planned start until it happens).
alter table meetings add column if not exists scheduled_end timestamptz;
alter table meetings add column if not exists time_zone text;
alter table meetings add column if not exists agenda text;
alter table meetings add column if not exists location text;
alter table meetings drop constraint if exists meetings_status_v;
alter table meetings add constraint meetings_status_v check (status in ('scheduled','recording','paused','processing','ready','failed','cancelled','not_recorded'));
alter table meetings drop constraint if exists meetings_mode;
alter table meetings add constraint meetings_mode check (mode in ('in_person','online','upload','phone_call','notes_only'));
-- consent is captured when recording starts, so a scheduled meeting has none yet.
alter table meetings alter column consent_ack_by drop not null;
alter table meetings alter column consent_ack_at drop not null;
alter table meetings alter column consent_version drop not null;
alter table meetings alter column consent_text drop not null;
alter table meetings alter column language set default 'en';

-- 3. Video platform link.
alter table meetings add column if not exists platform text not null default 'none';
alter table meetings add column if not exists join_url text;
alter table meetings add column if not exists platform_meeting_id text;      -- Meet space code, Zoom id, Teams id, Jitsi room
alter table meetings add column if not exists platform_status text not null default 'none';
alter table meetings add column if not exists platform_error text;           -- plain language, for the "Connect <provider>" or retry state
alter table meetings add column if not exists platform_created_by uuid references users(id);
alter table meetings add column if not exists external_event_id text;        -- Google Calendar event id when the link came from the Calendar API
alter table meetings add column if not exists external_calendar_id text;
alter table meetings drop constraint if exists meetings_platform;
alter table meetings add constraint meetings_platform check (platform in ('none','google_meet','zoom','teams','jitsi','other'));
alter table meetings drop constraint if exists meetings_platform_status;
alter table meetings add constraint meetings_platform_status check (platform_status in ('none','pending','ready','needs_connection','failed'));
alter table meetings drop constraint if exists meetings_join_url;
alter table meetings add constraint meetings_join_url check (join_url is null or join_url ~ '^https://');
-- a ready link must exist; a link is never faked
alter table meetings drop constraint if exists meetings_link_ready;
alter table meetings add constraint meetings_link_ready check (platform_status <> 'ready' or join_url is not null);
create unique index if not exists meetings_external_event on meetings (workspace_id, external_event_id) where external_event_id is not null;

-- 4. Attendees: role, answer, and how they were invited.
alter table meeting_attendees add column if not exists role text not null default 'attendee';
alter table meeting_attendees add column if not exists rsvp text not null default 'pending';
alter table meeting_attendees add column if not exists invited_at timestamptz;
alter table meeting_attendees add column if not exists invited_via text;      -- in_app, calendar, link_copied, none
alter table meeting_attendees add column if not exists guest_user_id uuid references users(id);  -- a guest/client account (users.role = 'guest') matched by email
alter table meeting_attendees drop constraint if exists meeting_attendees_role;
alter table meeting_attendees add constraint meeting_attendees_role check (role in ('host','attendee','optional'));
alter table meeting_attendees drop constraint if exists meeting_attendees_rsvp;
alter table meeting_attendees add constraint meeting_attendees_rsvp check (rsvp in ('pending','accepted','declined','tentative'));
create index if not exists meeting_attendees_email on meeting_attendees (lower(email)) where email is not null;

-- 5. Guest scope: what a guest/client sees through the meeting page share (extends meeting_share_scopes, PRD MT-13).
alter table meeting_share_scopes add column if not exists include_agenda boolean not null default true;
alter table meeting_share_scopes add column if not exists include_join_link boolean not null default true;
alter table meeting_share_scopes add column if not exists include_attendees boolean not null default true;
alter table meeting_share_scopes add column if not exists is_guest boolean not null default false;
alter table meeting_share_scopes add column if not exists expires_at timestamptz;

commit;
