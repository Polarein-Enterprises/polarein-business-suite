-- 7.9 tables: the last row number each table handed out, so a number is never used again (PRD TB-1).
-- Additive and idempotent. Apply to the dev DB:  psql postgres://localhost:5432/pbs -v ON_ERROR_STOP=1 -f docs/migrations/7.9-tables.sql
-- Live DB: only after review and Aman's yes, after a backup:  docker exec -i pbs-db-1 psql -U pbs -d pbs -v ON_ERROR_STOP=1 < docs/migrations/7.9-tables.sql
alter table pages add column if not exists row_counter integer;
update pages t set row_counter = m.n
  from (select parent_id, max(row_number) as n from pages where row_number is not null and parent_id is not null group by parent_id) m
  where t.id = m.parent_id and t.kind = 'database' and t.row_counter is null;
