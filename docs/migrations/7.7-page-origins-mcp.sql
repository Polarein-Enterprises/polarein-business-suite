-- 7.7 close-out: rows and pages made by Claude through the MCP connector record page_origins with source 'mcp' (source_id = the grant id). Idempotent.
alter table page_origins drop constraint if exists page_origins_source;
alter table page_origins add constraint page_origins_source check (source in ('meeting', 'form', 'api', 'mcp'));
