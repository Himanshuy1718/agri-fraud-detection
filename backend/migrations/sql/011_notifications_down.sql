-- Undo 011_notifications.sql
DROP TRIGGER recalls_notify ON recalls;
DROP TRIGGER certificates_revoked_notify ON certificates;
DROP TRIGGER fraud_flags_live ON fraud_flags;
DROP FUNCTION notify_recall(), notify_certificate_revoked(), lot_holders(BIGINT), live_push_flag();
DROP TABLE notifications;
DROP FUNCTION live_push_notification();
