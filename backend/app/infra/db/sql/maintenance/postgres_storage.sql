-- PostgreSQL 17. Run in a fresh psql session against the intended database.
-- Catalog statistics and file sizes only. No row scans or optional extensions.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

SELECT current_database() AS database_name,
       current_timestamp AS sampled_at,
       stats_reset,
       current_setting('track_counts') AS track_counts,
       current_setting('autovacuum') AS autovacuum
FROM pg_stat_database
WHERE datname = current_database();

-- pg_table_size includes TOAST and its indexes. Split them out once.
WITH sizes AS MATERIALIZED (
    SELECT c.oid,
           c.reltuples::bigint AS planner_rows,
           pg_table_size(c.oid) AS table_bytes,
           COALESCE(pg_total_relation_size(NULLIF(c.reltoastrelid, 0::oid)), 0) AS toast_bytes,
           pg_indexes_size(c.oid) AS index_bytes
    FROM pg_class AS c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
)
SELECT s.relname,
       t.table_bytes + t.index_bytes AS total_bytes,
       t.table_bytes - t.toast_bytes AS heap_bytes,
       t.toast_bytes,
       t.index_bytes,
       t.planner_rows,
       s.n_live_tup,
       s.n_dead_tup,
       s.n_mod_since_analyze,
       s.last_analyze,
       s.last_autoanalyze,
       s.last_vacuum,
       s.last_autovacuum
FROM sizes AS t
JOIN pg_stat_user_tables AS s ON s.relid = t.oid
ORDER BY total_bytes DESC, s.relname;

-- Include every access method, including the knowledge BM25 index.
SELECT s.relname,
       s.indexrelname,
       am.amname,
       pg_total_relation_size(s.indexrelid) AS index_bytes,
       i.indisvalid,
       i.indisready,
       s.idx_scan,
       s.last_idx_scan
FROM pg_stat_user_indexes AS s
JOIN pg_index AS i ON i.indexrelid = s.indexrelid
JOIN pg_class AS c ON c.oid = s.indexrelid
JOIN pg_am AS am ON am.oid = c.relam
WHERE s.schemaname = 'public'
ORDER BY index_bytes DESC, s.relname, s.indexrelname;

ROLLBACK;
