-- Settings ▸ Sessions and devices: what signed in (browser/OS from the user agent, masked IP).
alter table sessions add column if not exists user_agent text;
alter table sessions add column if not exists ip text;
