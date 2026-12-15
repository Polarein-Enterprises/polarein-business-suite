-- Inbox redesign (docs/inbox-design.md): archived notifications.
alter table notifications add column if not exists archived_at timestamptz;
