-- Fix: buyers record the SOLD event, but the insert policy on batch_events did not list
-- BUYER, so the database refused every purchase. Found by tests/api/events.test.js.
-- (Which event type each role may record is still checked by the API.)
DROP POLICY batch_events_insert ON batch_events;
CREATE POLICY batch_events_insert ON batch_events FOR INSERT
    WITH CHECK (app_role() IN ('ADMIN', 'SYSTEM', 'WAREHOUSE', 'TRANSPORTER', 'FARMER', 'BUYER')
                AND (app_role() IN ('ADMIN', 'SYSTEM') OR recorded_by = app_user_id()));
