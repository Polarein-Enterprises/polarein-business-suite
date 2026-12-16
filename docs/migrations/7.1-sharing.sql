-- 7.1 Google-style sharing (docs/SHARING.md). Additive: older code keeps working against these columns.
alter table pages add column if not exists editors_can_share boolean not null default false;
alter table pages add column if not exists viewers_can_download boolean not null default true;
-- Owner of a teamspace page after "Transfer ownership" (null: its creator). My pages use owner_id as before.
alter table pages add column if not exists page_owner_id uuid references users(id) on delete set null;

-- A share can end on its own (Viewer and Commenter only), and "Anyone in the workspace" is a share with no person or teamspace.
alter table page_shares add column if not exists expires_at timestamptz;
alter table page_shares add column if not exists workspace_wide boolean not null default false;
alter table page_shares drop constraint if exists page_shares_one_principal;
alter table page_shares add constraint page_shares_one_principal
  check ((user_id is not null)::int + (teamspace_id is not null)::int + workspace_wide::int = 1);
create unique index if not exists page_shares_workspace on page_shares (page_id) where workspace_wide;

-- "Anyone with the link" can also be Editor (signed-in members edit; signed-out visitors can still only comment).
alter table share_links drop constraint if exists share_links_level;
alter table share_links add constraint share_links_level check (level in ('view', 'comment', 'edit'));

-- Request access: someone without access asks the owner and sharers; approving creates the share.
create table if not exists page_access_requests (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references pages(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  message text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  level page_level,
  resolved_by uuid references users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists page_access_requests_pending on page_access_requests (page_id, user_id) where status = 'pending';

-- Security review: a link lifts a signed-in member only after they opened it with its token (/s/<token>).
create table if not exists share_link_redemptions (
  link_id uuid not null references share_links(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  redeemed_at timestamptz not null default now(),
  primary key (link_id, user_id)
);
