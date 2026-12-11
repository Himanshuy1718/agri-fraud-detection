// Batches: create, list, view, and record events in their journey.
import { Router } from 'express';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { schemas } from '../schemas.js';
import {
  BATCH_SQL, batchCertificates, batchShipments, batchSummary, batchTimeline,
  checkNotBeforeLastEvent, checkNotFuture, lockBatch,
} from '../services/batches.js';
import { checkRealtime } from '../services/fraudEngine.js';
import { recallOf } from '../services/lineage.js';
import { batchSales, myPurchases, recordSale } from '../services/sales.js';

const router = Router();
router.use('/batches', requireAuth);

// Which manual events each role may record (shipments and sales have their own endpoints)
const EVENTS_BY_ROLE = {
  WAREHOUSE: ['STORED_IN', 'STORED_OUT'],
  TRANSPORTER: ['PICKED_UP'],
  ADMIN: ['STORED_IN', 'STORED_OUT', 'PICKED_UP'],
};
// How an event changes the batch status
const STATUS_AFTER = { STORED_IN: 'IN_STORAGE' };

async function batchDetail(tx, batchId) {
  const batch = await batchSummary(tx, batchId);
  if (!batch) return null;
  return {
    ...batch,
    timeline: await batchTimeline(tx, batchId),
    shipments: await batchShipments(tx, batchId),
    certificates: await batchCertificates(tx, batchId),
    sales: await batchSales(tx, batchId),
    recall: await recallOf(tx, batchId), // on this batch or on the batch it came from
    // the batch this lot was bought from, and the lots bought from this batch
    parent: batch.parent_batch_id
      ? await tx.one('SELECT id, batch_code FROM batches WHERE id = $1', [batch.parent_batch_id]) : null,
    lots: await tx.all(
      `SELECT b.id, b.batch_code, b.initial_weight_kg, b.status, st.remaining_kg
       FROM batches b LEFT JOIN batch_stock st ON st.batch_id = b.id
       WHERE b.parent_batch_id = $1 ORDER BY b.id`, [batchId]),
  };
}

// List with filters. Row-level security decides WHICH rows each role can see.
router.get('/batches', async (req, res) => {
  const q = schemas.batchQuery.parse(req.query);
  const where = `
    WHERE ($1::batch_status IS NULL OR b.status = $1::batch_status)
      AND ($2::text IS NULL OR b.crop_type = $2)
      AND ($3::bigint IS NULL OR b.farm_id = $3)
      AND ($4::text IS NULL OR b.batch_code ILIKE '%' || $4 || '%')
      AND ($5 OR b.parent_batch_id IS NULL)`; // lots bought from a batch: only when asked for
  const params = [q.status ?? null, q.crop_type ?? null, q.farm_id ?? null, q.q ?? null, q.include_lots];
  const result = await asUser(identity(req), async (tx) => ({
    total: await tx.value(`SELECT count(*) FROM batches b ${where}`, params),
    items: await tx.all(`${BATCH_SQL} ${where} ORDER BY b.created_at DESC, b.id DESC LIMIT $6 OFFSET $7`,
      [...params, q.limit, q.offset]),
  }));
  res.json(result);
});

router.post('/batches', requireRoles('FARMER'), async (req, res) => {
  const b = schemas.batchCreate.parse(req.body);
  if (b.harvest_date > new Date().toISOString().slice(0, 10)) {
    throw new HttpError(422, 'Harvest date cannot be in the future');
  }
  const batch = await asUser(identity(req), async (tx) => {
    const farm = await tx.one('SELECT id, farmer_id, location_id FROM farms WHERE id = $1', [b.farm_id]);
    if (!farm || (req.user.role !== 'ADMIN' && farm.farmer_id !== req.user.id)) {
      throw new HttpError(404, 'Farm not found');
    }
    if (!(await tx.one('SELECT 1 FROM farm_crops WHERE farm_id = $1 AND crop_type = $2', [farm.id, b.crop_type]))) {
      throw new HttpError(422, `Register the land used for '${b.crop_type}' first (PUT /farms/${farm.id}/crops)`);
    }
    // Batch code from a sequence: unique even if two farmers click at the same moment
    const { id } = await tx.one(
      `INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, created_by)
       VALUES ('AGR-' || to_char(now(), 'YYYY') || '-' || nextval('batch_code_seq'), $1, $2, $3, $4, $5)
       RETURNING id`, [farm.id, b.crop_type, b.initial_weight_kg, b.harvest_date, req.user.id]);
    // The journey always starts with a CREATED event at the farm
    await tx.query(
      `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by)
       VALUES ($1, 'CREATED', $2, $3, now(), $4)`, [id, farm.location_id, b.initial_weight_kg, req.user.id]);
    // Real-time fraud check: has this farm now produced more than its land can grow?
    const fraudFlags = await checkRealtime(tx, 'batchCreated', { batchId: id });
    return { ...(await batchDetail(tx, id)), fraud_flags: fraudFlags };
  });
  res.status(201).json(batch);
});

router.get('/batches/:id', async (req, res) => {
  const batchId = schemas.idParam.parse(req.params.id);
  const batch = await asUser(identity(req), (tx) => batchDetail(tx, batchId));
  // A farmer asking for someone else's batch gets 404: RLS made it invisible
  if (!batch) throw new HttpError(404, 'Batch not found');
  res.json(batch);
});

// Warehouse: STORED_IN / STORED_OUT, transporter: PICKED_UP, buyer: SOLD
router.post('/batches/:id/events', async (req, res) => {
  const batchId = schemas.idParam.parse(req.params.id);
  const b = schemas.eventCreate.parse(req.body);
  if (!(EVENTS_BY_ROLE[req.user.role] ?? []).includes(b.event_type)) {
    throw new HttpError(403, `Role ${req.user.role} may not record ${b.event_type}`);
  }
  const when = b.event_time ?? new Date();
  checkNotFuture(when);
  if (b.weight_kg == null) throw new HttpError(422, 'weight_kg is required for this event');

  const event = await asUser(identity(req), async (tx) => {
    if (!(await lockBatch(tx, batchId))) throw new HttpError(404, 'Batch not found');
    await checkNotBeforeLastEvent(tx, batchId, when);
    if (!(await tx.one('SELECT 1 FROM locations WHERE id = $1', [b.location_id]))) {
      throw new HttpError(422, 'Unknown location');
    }
    const row = await tx.one(
      `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by, note)
       VALUES ($1, $2::event_type, $3, $4, $5, $6, $7)
       RETURNING id, event_type, event_time, weight_kg`,
      [batchId, b.event_type, b.location_id, b.weight_kg ?? null, when, req.user.id, b.note ?? null]);
    if (STATUS_AFTER[b.event_type]) {
      await tx.query('UPDATE batches SET status = $1::batch_status WHERE id = $2', [STATUS_AFTER[b.event_type], batchId]);
    }
    // Real-time fraud check: weight changed too much since the last weighing?
    const fraudFlags = await checkRealtime(tx, 'eventRecorded', { batchId });
    return { ...row, fraud_flags: fraudFlags };
  });
  res.status(201).json(event);
});

// Buyer: buy some or all of a delivered batch. The portion becomes a lot of its own.
router.post('/batches/:id/sales', requireRoles('BUYER'), async (req, res) => {
  const batchId = schemas.idParam.parse(req.params.id);
  const input = schemas.saleCreate.parse(req.body);
  res.status(201).json(await asUser(identity(req), (tx) => recordSale(tx, req.user, batchId, input)));
});

// Buyer: my purchases and the lots they became
router.get('/sales/mine', requireAuth, requireRoles('BUYER'), async (req, res) => {
  res.json(await asUser(identity(req), (tx) => myPurchases(tx, req.user.id)));
});

export default router;
