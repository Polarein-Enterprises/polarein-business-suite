-- 7.6 (Aman 22 Dec): a join request to a closed teamspace with no pages must still reach the owners' Inbox.
-- A notice may have no anchor page; its link lives in detail.href. Safe to run twice.
ALTER TABLE notifications ALTER COLUMN page_id DROP NOT NULL;
