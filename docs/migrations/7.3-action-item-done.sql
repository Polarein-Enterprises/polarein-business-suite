-- 7.3: action items get a done state, separate from status (proposed / sent / dismissed). Linked to the notes page checkbox.
alter table meeting_action_items add column if not exists done_at timestamptz;
alter table meeting_action_items add column if not exists done_by uuid references users(id);
