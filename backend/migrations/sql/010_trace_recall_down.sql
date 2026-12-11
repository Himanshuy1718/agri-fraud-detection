-- Undo 010_trace_recall.sql
DROP FUNCTION batch_recall(BIGINT);
DROP TABLE recalls;
DROP FUNCTION batch_ancestors(BIGINT);
DROP FUNCTION batch_descendants(BIGINT);
