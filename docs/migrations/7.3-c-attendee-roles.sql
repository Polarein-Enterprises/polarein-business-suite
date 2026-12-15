-- 7.3 phase C: attendee role "viewer" (an attendee who can read but not edit). host = Editor, attendee = Attendee.
alter table meeting_attendees drop constraint if exists meeting_attendees_role;
alter table meeting_attendees add constraint meeting_attendees_role check (role in ('host','attendee','optional','viewer'));
