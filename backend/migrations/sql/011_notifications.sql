-- Live alerts: the database itself raises events.
--
--  - A new HIGH fraud flag      -> pg_notify, so open analyst dashboards update at once
--  - A certificate is revoked   -> a notification for every buyer holding a lot of that batch
--  - A batch is recalled        -> a notification for every buyer holding a lot made from it
--
-- pg_notify is transactional: the message goes out only when the transaction commits, so
-- nobody is ever alerted about a change that was rolled back. The API LISTENs on the
-- channel 'agritrust_live' and forwards each message to the right open browser tabs.

CREATE TABLE notifications (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id     BIGINT       NOT NULL REFERENCES users (id),
    kind        TEXT         NOT NULL CHECK (kind IN ('CERT_REVOKED', 'RECALL')),
    title       TEXT         NOT NULL,
    body        TEXT         NOT NULL,
    batch_id    BIGINT       REFERENCES batches (id),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    read_at     TIMESTAMPTZ
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

-- Each user sees and marks only their own. Only the triggers below create notifications.
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY notifications_read ON notifications FOR SELECT USING (user_id = app_user_id());
CREATE POLICY notifications_mark ON notifications FOR UPDATE USING (user_id = app_user_id());
GRANT SELECT ON notifications TO app_user;
GRANT UPDATE (read_at) ON notifications TO app_user;

-- ---------------------------------------------------------------- push to the API
CREATE FUNCTION live_push_notification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('agritrust_live', json_build_object(
        'type', 'notification', 'id', NEW.id, 'user_id', NEW.user_id, 'kind', NEW.kind,
        'title', NEW.title, 'body', left(NEW.body, 1000), 'batch_id', NEW.batch_id)::text);
    RETURN NULL;
END;
$$;
CREATE TRIGGER notifications_live AFTER INSERT ON notifications
    FOR EACH ROW EXECUTE FUNCTION live_push_notification();

CREATE FUNCTION live_push_flag() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('agritrust_live', json_build_object(
        'type', 'flag', 'id', NEW.id, 'rule_code', NEW.rule_code, 'severity', NEW.severity,
        'score', NEW.score, 'source', NEW.detected_by, 'summary', left(NEW.evidence->>'summary', 300))::text);
    RETURN NULL;
END;
$$;
CREATE TRIGGER fraud_flags_live AFTER INSERT ON fraud_flags
    FOR EACH ROW WHEN (NEW.severity = 'HIGH') EXECUTE FUNCTION live_push_flag();

-- ---------------------------------------------------------------- who must be told
-- SECURITY DEFINER: runs with the owner's rights, so it can find every buyer of the lots
-- (whoever made the change) and insert notifications for other users.

-- Buyers holding lots made from a batch, with the codes of their lots
CREATE FUNCTION lot_holders(p_batch BIGINT)
RETURNS TABLE (buyer_id BIGINT, lot_codes TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT s.buyer_id, string_agg(b.batch_code, ', ' ORDER BY b.batch_code)
    FROM batch_descendants(p_batch) d
    JOIN sales s ON s.lot_batch_id = d.batch_id
    JOIN batches b ON b.id = d.batch_id
    GROUP BY s.buyer_id
$$;

CREATE FUNCTION notify_certificate_revoked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    INSERT INTO notifications (user_id, kind, title, body, batch_id)
    SELECT h.buyer_id, 'CERT_REVOKED',
           format('Certificate revoked: %s', b.batch_code),
           format('The certificate of batch %s (%s) was revoked after a fraud investigation. '
                  'Your lots from it (%s) can no longer be sold as certified.', b.batch_code, b.crop_type, h.lot_codes),
           NEW.batch_id
    FROM lot_holders(NEW.batch_id) h
    JOIN batches b ON b.id = NEW.batch_id;
    RETURN NULL;
END;
$$;
CREATE TRIGGER certificates_revoked_notify AFTER UPDATE OF status ON certificates
    FOR EACH ROW WHEN (NEW.status = 'REVOKED' AND OLD.status IS DISTINCT FROM 'REVOKED')
    EXECUTE FUNCTION notify_certificate_revoked();

CREATE FUNCTION notify_recall() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    INSERT INTO notifications (user_id, kind, title, body, batch_id)
    SELECT h.buyer_id, 'RECALL',
           format('Recall: %s (%s)', b.batch_code, b.crop_type),
           format('Produce from batch %s is recalled: %s. Stop selling your lots %s and set them aside.',
                  b.batch_code, NEW.reason, h.lot_codes),
           NEW.batch_id
    FROM lot_holders(NEW.batch_id) h
    JOIN batches b ON b.id = NEW.batch_id;
    RETURN NULL;
END;
$$;
CREATE TRIGGER recalls_notify AFTER INSERT ON recalls
    FOR EACH ROW EXECUTE FUNCTION notify_recall();
