-- Sequence for human-readable batch codes (AGR-<year>-<number>).
-- A sequence is concurrency-safe: two batches created at the same instant
-- can never get the same number.
CREATE SEQUENCE batch_code_seq START WITH 100001;
GRANT USAGE ON SEQUENCE batch_code_seq TO app_user;
