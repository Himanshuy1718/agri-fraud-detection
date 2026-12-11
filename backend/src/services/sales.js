// Partial sales: a buyer buys some (or all) of a batch, and that portion becomes a
// child lot of its own that can be sold on again (wholesaler -> retailer).
import { HttpError } from '../middleware/errors.js';
import { checkNotBeforeLastEvent, checkNotFuture, lockBatch } from './batches.js';
import { checkRealtime } from './fraudEngine.js';
import { recallOf } from './lineage.js';

// Only produce that has reached a market can be bought. FLAGGED = an analyst confirmed fraud.
const BUYABLE = ['DELIVERED', 'SOLD'];

/** Measured weight, sold so far and what is left (batch_stock view, all buyers included). */
export const batchStock = (tx, batchId) => tx.one(
  'SELECT measured_kg, measured_at_event, sold_kg, sales_count, remaining_kg FROM batch_stock WHERE batch_id = $1',
  [batchId]);

/**
 * Record a purchase. Runs inside the buyer's transaction (row-level security applies).
 *
 * Buying MORE than is left is recorded, not refused: the sale happened, and refusing it
 * would hide the evidence. The OVERSOLD rule flags it instead (same idea as storing a
 * reused certificate rather than rejecting it).
 */
export async function recordSale(tx, user, batchId, input) {
  const locked = await lockBatch(tx, batchId); // a second purchase of the same batch waits here
  if (!locked) throw new HttpError(404, 'Batch not found');
  if (!BUYABLE.includes(locked.status)) {
    throw new HttpError(422, `Only batches delivered to a market can be bought (this one is ${locked.status})`);
  }
  const recall = await recallOf(tx, batchId);
  if (recall) throw new HttpError(409, `This produce is under recall and may not be sold: ${recall.reason}`);
  const when = input.sold_at ?? new Date();
  checkNotFuture(when);
  await checkNotBeforeLastEvent(tx, batchId, when);
  const place = await tx.one('SELECT id, name FROM locations WHERE id = $1', [input.location_id]);
  if (!place) throw new HttpError(422, 'Unknown location');

  const before = await batchStock(tx, batchId);
  const quantity = input.quantity_kg ?? Number(before.remaining_kg);
  if (!(quantity > 0)) {
    throw new HttpError(422, 'Nothing is left in this batch. Enter the quantity you bought (quantity_kg).');
  }

  const parent = await tx.one(
    'SELECT batch_code, farm_id, crop_type, harvest_date FROM batches WHERE id = $1', [batchId]);

  // 1. The SOLD event in the batch's journey (no weight: it would look like a weight loss)
  const event = await tx.one(
    `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by, note)
     VALUES ($1, 'SOLD', $2, NULL, $3, $4, $5) RETURNING id`,
    [batchId, place.id, when, user.id, `${quantity} kg bought${input.note ? ` - ${input.note}` : ''}`]);

  // 2. The child lot: the bought portion, with its own code (AGR-2026-00440-1, -2, ...)
  const n = Number(await tx.value('SELECT count(*) FROM batches WHERE parent_batch_id = $1', [batchId])) + 1;
  const lot = await tx.one(
    `INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, status, created_by, parent_batch_id)
     VALUES ($1, $2, $3, $4, $5, 'DELIVERED', $6, $7) RETURNING id, batch_code`,
    [`${parent.batch_code}-${n}`, parent.farm_id, parent.crop_type, quantity, parent.harvest_date, user.id, batchId]);
  await tx.query(
    `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by, note)
     VALUES ($1, 'CREATED', $2, $3, $4, $5, $6)`,
    [lot.id, place.id, quantity, when, user.id, `Lot bought from ${parent.batch_code}`]);

  // 3. The sale itself
  const sale = await tx.one(
    `INSERT INTO sales (batch_id, buyer_id, quantity_kg, location_id, sold_at, event_id, lot_batch_id, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, quantity_kg, sold_at`,
    [batchId, user.id, quantity, place.id, when, event.id, lot.id, input.note ?? null]);

  // 4. Nothing left (within 0.5% for scales and rounding) -> the batch is SOLD
  const after = await batchStock(tx, batchId);
  if (after.measured_kg != null && Number(after.remaining_kg) <= Math.max(1, Number(after.measured_kg) * 0.005)) {
    await tx.query(`UPDATE batches SET status = 'SOLD' WHERE id = $1 AND status <> 'SOLD'`, [batchId]);
  }

  // 5. Real-time fraud check: has more been sold than the batch weighed?
  const fraudFlags = await checkRealtime(tx, 'saleRecorded', { batchId });
  return { sale: { ...sale, location: place.name }, lot, stock: after, fraud_flags: fraudFlags };
}

/** A buyer's own purchases, newest first, with what is left of each lot. */
export function myPurchases(tx, buyerId) {
  return tx.all(`
    SELECT s.id, s.quantity_kg, s.sold_at, s.note, l.name AS location,
           s.batch_id, p.batch_code, p.crop_type, f.name AS farm_name,
           s.lot_batch_id, lot.batch_code AS lot_code, st.remaining_kg AS lot_remaining_kg
    FROM sales s
    JOIN batches p ON p.id = s.batch_id
    JOIN farms f ON f.id = p.farm_id
    JOIN locations l ON l.id = s.location_id
    LEFT JOIN batches lot ON lot.id = s.lot_batch_id
    LEFT JOIN batch_stock st ON st.batch_id = s.lot_batch_id
    WHERE s.buyer_id = $1
    ORDER BY s.sold_at DESC, s.id DESC`, [buyerId]);
}

/** Purchases of one batch that the caller may see (row-level security filters them). */
export function batchSales(tx, batchId) {
  return tx.all(`
    SELECT s.id, s.quantity_kg, s.sold_at, l.name AS location, u.name AS buyer,
           s.lot_batch_id, lot.batch_code AS lot_code
    FROM sales s
    JOIN users u ON u.id = s.buyer_id
    JOIN locations l ON l.id = s.location_id
    LEFT JOIN batches lot ON lot.id = s.lot_batch_id
    WHERE s.batch_id = $1
    ORDER BY s.sold_at, s.id`, [batchId]);
}
