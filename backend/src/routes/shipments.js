// Shipments: a transporter moves a batch from one place to another.
import { Router } from 'express';
import { asUser } from '../db.js';
import { roadKm } from '../lib/geo.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { schemas } from '../schemas.js';
import {
  AVG_SPEED_SQL, checkNotBeforeLastEvent, checkNotFuture, currentLocationId, lockBatch,
} from '../services/batches.js';
import { checkRealtime } from '../services/fraudEngine.js';

const router = Router();
router.use('/shipments', requireAuth);

const SHIPMENT_SQL = `
  SELECT s.id, s.batch_id, b.batch_code, s.transporter_id, u.name AS transporter,
         s.from_location_id, lf.name AS from_location, s.to_location_id, lt.name AS to_location,
         lt.type AS to_location_type, s.distance_km, s.shipped_at, s.delivered_at,
         ${AVG_SPEED_SQL} AS avg_speed_kmph
  FROM shipments s
  JOIN batches b ON b.id = s.batch_id
  JOIN users u ON u.id = s.transporter_id
  JOIN locations lf ON lf.id = s.from_location_id
  JOIN locations lt ON lt.id = s.to_location_id`;

// Transporters see only their own shipments (row-level security)
router.get('/shipments', async (req, res) => {
  const openOnly = req.query.open_only === 'true';
  res.json(await asUser(identity(req), (tx) => tx.all(
    `${SHIPMENT_SQL} WHERE (NOT $1 OR s.delivered_at IS NULL) ORDER BY s.shipped_at DESC LIMIT 200`, [openOnly])));
});

// Start a shipment: the transporter picks up the batch
router.post('/shipments', requireRoles('TRANSPORTER'), async (req, res) => {
  const b = schemas.shipmentCreate.parse(req.body);
  const shippedAt = b.shipped_at ?? new Date();
  checkNotFuture(shippedAt);

  const shipment = await asUser(identity(req), async (tx) => {
    // FOR UPDATE: a second request for the same batch waits here until we finish
    if (!(await lockBatch(tx, b.batch_id))) throw new HttpError(404, 'Batch not found');
    if (await tx.one('SELECT id FROM shipments WHERE batch_id = $1 AND delivered_at IS NULL', [b.batch_id])) {
      throw new HttpError(409, 'This batch is already in transit');
    }
    await checkNotBeforeLastEvent(tx, b.batch_id, shippedAt);

    const fromId = b.from_location_id ?? (await currentLocationId(tx, b.batch_id));
    if (fromId === b.to_location_id) throw new HttpError(422, 'From and to locations must differ');
    const places = await tx.all('SELECT id, lat, lon FROM locations WHERE id = ANY($1::bigint[])',
      [[fromId, b.to_location_id]]);
    const from = places.find((p) => p.id === fromId);
    const to = places.find((p) => p.id === b.to_location_id);
    if (!from || !to) throw new HttpError(422, 'Unknown location');
    const distance = roadKm(from.lat, from.lon, to.lat, to.lon);

    const { id } = await tx.one(
      `INSERT INTO shipments (batch_id, transporter_id, from_location_id, to_location_id, distance_km, shipped_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [b.batch_id, req.user.id, fromId, b.to_location_id, distance, shippedAt]);
    await tx.query(
      `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by, shipment_id)
       VALUES ($1, 'SHIPPED', $2, $3, $4, $5, $6)`, [b.batch_id, fromId, b.weight_kg, shippedAt, req.user.id, id]);
    await tx.query(`UPDATE batches SET status = 'IN_TRANSIT' WHERE id = $1`, [b.batch_id]);
    return tx.one(`${SHIPMENT_SQL} WHERE s.id = $1`, [id]);
  });
  res.status(201).json(shipment);
});

// Mark a shipment as arrived (at a market -> DELIVERED, at a warehouse -> STORED_IN)
router.post('/shipments/:id/deliver', requireRoles('TRANSPORTER'), async (req, res) => {
  const shipmentId = schemas.idParam.parse(req.params.id);
  const b = schemas.shipmentDeliver.parse(req.body);
  const deliveredAt = b.delivered_at ?? new Date();
  checkNotFuture(deliveredAt);

  const shipment = await asUser(identity(req), async (tx) => {
    const s = await tx.one(
      `SELECT s.id, s.batch_id, s.to_location_id, s.delivered_at, l.type::text AS to_type
       FROM shipments s JOIN locations l ON l.id = s.to_location_id
       WHERE s.id = $1 FOR UPDATE OF s`, [shipmentId]);
    if (!s) throw new HttpError(404, 'Shipment not found');
    // The lock above means two "deliver" clicks cannot both get past this check
    if (s.delivered_at) throw new HttpError(409, 'This shipment was already delivered');
    await lockBatch(tx, s.batch_id);

    // The database CHECK rejects delivered_at <= shipped_at (returned as 422)
    await tx.query('UPDATE shipments SET delivered_at = $1 WHERE id = $2', [deliveredAt, shipmentId]);
    const toWarehouse = s.to_type === 'WAREHOUSE';
    await tx.query(
      `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by, shipment_id)
       VALUES ($1, $2::event_type, $3, $4, $5, $6, $7)`,
      [s.batch_id, toWarehouse ? 'STORED_IN' : 'DELIVERED', s.to_location_id, b.weight_kg, deliveredAt,
        req.user.id, shipmentId]);
    await tx.query('UPDATE batches SET status = $1::batch_status WHERE id = $2',
      [toWarehouse ? 'IN_STORAGE' : 'DELIVERED', s.batch_id]);
    // Real-time fraud check: too fast for the distance? weight changed? delivered twice?
    const fraudFlags = await checkRealtime(tx, 'shipmentDelivered', { batchId: s.batch_id });
    return { ...(await tx.one(`${SHIPMENT_SQL} WHERE s.id = $1`, [shipmentId])), fraud_flags: fraudFlags };
  });
  res.json(shipment);
});

export default router;
