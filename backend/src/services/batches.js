// Shared queries about a batch: details, journey, shipments, certificates.
// Used by the batch routes, shipments, and the public verification page.
import { HttpError } from '../middleware/errors.js';

export const BATCH_SQL = `
  SELECT b.id, b.batch_code, b.crop_type, b.initial_weight_kg, b.harvest_date,
         b.status, b.created_at, b.farm_id, f.name AS farm_name,
         l.lat AS farm_lat, l.lon AS farm_lon, b.parent_batch_id,
         st.measured_kg, st.sold_kg, st.remaining_kg
  FROM batches b
  JOIN farms f ON f.id = b.farm_id
  JOIN locations l ON l.id = f.location_id
  LEFT JOIN batch_stock st ON st.batch_id = b.id`;

// Average speed of a delivered shipment, in km/h (NULL while still on the road)
export const AVG_SPEED_SQL = `
  CASE WHEN s.delivered_at IS NOT NULL THEN
    round(s.distance_km / greatest(extract(epoch FROM s.delivered_at - s.shipped_at) / 3600, 0.001), 1)
  END`;

export const batchSummary = (tx, batchId) => tx.one(`${BATCH_SQL} WHERE b.id = $1`, [batchId]);

/** Every event in time order. The public view hides WHO recorded it (privacy). */
export function batchTimeline(tx, batchId, { isPublic = false } = {}) {
  return tx.all(`
    SELECT e.id, e.event_type, e.event_time, e.weight_kg, e.note, e.shipment_id,
           l.name AS location, l.type AS location_type,
           ${isPublic ? '' : 'u.name AS recorded_by,'} u.role AS recorded_by_role
    FROM batch_events e
    JOIN locations l ON l.id = e.location_id
    JOIN users u ON u.id = e.recorded_by
    WHERE e.batch_id = $1
    ORDER BY e.event_time, e.id`, [batchId]);
}

export function batchShipments(tx, batchId) {
  return tx.all(`
    SELECT s.id, s.distance_km, s.shipped_at, s.delivered_at,
           lf.name AS from_location, lt.name AS to_location, u.name AS transporter,
           ${AVG_SPEED_SQL} AS avg_speed_kmph
    FROM shipments s
    JOIN locations lf ON lf.id = s.from_location_id
    JOIN locations lt ON lt.id = s.to_location_id
    JOIN users u ON u.id = s.transporter_id
    WHERE s.batch_id = $1 ORDER BY s.shipped_at`, [batchId]);
}

export function batchCertificates(tx, batchId) {
  return tx.all(`
    SELECT c.id, c.grade, c.issued_at, c.valid_until, c.cert_hash, c.status, u.name AS inspector
    FROM certificates c JOIN users u ON u.id = c.inspector_id
    WHERE c.batch_id = $1 ORDER BY c.issued_at`, [batchId]);
}

export async function currentLocationId(tx, batchId) {
  const row = await tx.one(
    'SELECT location_id FROM batch_events WHERE batch_id = $1 ORDER BY event_time DESC, id DESC LIMIT 1',
    [batchId]);
  return row ? row.location_id : null;
}

/** Lock the batch row until the transaction ends, so two requests cannot race on it. */
export const lockBatch = (tx, batchId) =>
  tx.one('SELECT id, status::text AS status FROM batches WHERE id = $1 FOR UPDATE', [batchId]);

/** A new event cannot be earlier than what already happened to the batch (no backdating). */
export async function checkNotBeforeLastEvent(tx, batchId, when) {
  const last = await tx.value('SELECT max(event_time) FROM batch_events WHERE batch_id = $1', [batchId]);
  if (last && when < last) {
    throw new HttpError(422, `Time is before the batch's latest event (${last.toISOString()})`);
  }
}

/** Times may be a few minutes ahead (clock differences) but not in the future. */
export function checkNotFuture(when) {
  if (when.getTime() > Date.now() + 5 * 60 * 1000) throw new HttpError(422, 'Time cannot be in the future');
}
