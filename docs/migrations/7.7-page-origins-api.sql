-- 7.7 phase 9b: rows and pages made through the REST API record page_origins with source 'api' (source_id = the token id). Idempotent.
alter table page_origins drop constraint if exists page_origins_source;
alter table page_origins add constraint page_origins_source check (source in ('meeting', 'form', 'api'));
