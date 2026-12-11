// Trace and recall over the tree of lots (SQL functions batch_ancestors / batch_descendants,
// migrations/sql/010_trace_recall.sql).
import { HttpError } from '../middleware/errors.js';

/** The original harvest batch a lot came from (the batch itself if it is not a lot). */
export const rootOf = (tx, batchId) => tx.value(
  'SELECT batch_id FROM batch_ancestors($1) ORDER BY depth DESC LIMIT 1', [batchId]);

/** The chain from the harvest batch down to this lot, with the purchase at each step. */
export function chainOf(tx, lotId) {
  return tx.all(`
    SELECT b.id, b.batch_code, b.crop_type, b.initial_weight_kg, a.depth,
           s.quantity_kg AS bought_kg, s.sold_at, l.name AS bought_at
    FROM batch_ancestors($1) a
    JOIN batches b ON b.id = a.batch_id
    LEFT JOIN sales s ON s.lot_batch_id = b.id
    LEFT JOIN locations l ON l.id = s.location_id
    ORDER BY a.depth DESC`, [lotId]);
}

/** Recall covering this batch (on it or on anything it came from), or null. */
export const recallOf = (tx, batchId) => tx.one('SELECT * FROM batch_recall($1)', [batchId]);

/**
 * Full trace for analysts: the whole tree from the harvest batch, who bought each lot,
 * what is left of it, and which lots are under recall.
 */
export async function traceTree(tx, batchId) {
  const root = await rootOf(tx, batchId);
  if (!root) throw new HttpError(404, 'Batch not found');
  const nodes = await tx.all(`
    SELECT d.batch_id AS id, d.parent_batch_id, d.depth, b.batch_code, b.crop_type, b.status,
           b.initial_weight_kg, st.sold_kg, st.remaining_kg,
           s.quantity_kg AS bought_kg, s.sold_at, u.id AS buyer_id, u.name AS buyer, l.name AS bought_at,
           (SELECT r.recall_id FROM batch_recall(d.batch_id) r) AS recall_id
    FROM batch_descendants($1) d
    JOIN batches b ON b.id = d.batch_id
    LEFT JOIN batch_stock st ON st.batch_id = d.batch_id
    LEFT JOIN sales s ON s.lot_batch_id = d.batch_id
    LEFT JOIN users u ON u.id = s.buyer_id
    LEFT JOIN locations l ON l.id = s.location_id
    ORDER BY d.path`, [root]);
  // Who holds produce from this harvest, and how much (lots bought, at any depth)
  const buyers = await tx.all(`
    SELECT u.id, u.name, u.email, count(*) AS lots, sum(s.quantity_kg) AS total_kg
    FROM batch_descendants($1) d
    JOIN sales s ON s.lot_batch_id = d.batch_id
    JOIN users u ON u.id = s.buyer_id
    GROUP BY u.id, u.name, u.email ORDER BY total_kg DESC`, [root]);
  const recalls = await tx.all(`
    SELECT r.id, r.batch_id, b.batch_code, r.reason, r.created_at, u.name AS initiated_by
    FROM batch_descendants($1) d
    JOIN recalls r ON r.batch_id = d.batch_id
    JOIN batches b ON b.id = r.batch_id
    JOIN users u ON u.id = r.initiated_by
    ORDER BY r.created_at`, [root]);
  return { root_batch_id: root, requested_batch_id: batchId, nodes, buyers, recalls };
}

/** Recall a batch and everything made from it. Returns the affected lots and buyers. */
export async function recallBatch(tx, user, batchId, reason) {
  const batch = await tx.one('SELECT id, batch_code FROM batches WHERE id = $1 FOR UPDATE', [batchId]);
  if (!batch) throw new HttpError(404, 'Batch not found');
  const existing = await recallOf(tx, batchId);
  if (existing) {
    throw new HttpError(409, existing.recalled_batch_id === batchId
      ? 'This batch is already recalled'
      : 'This lot is already covered by a recall of the batch it came from');
  }
  const recall = await tx.one(
    'INSERT INTO recalls (batch_id, reason, initiated_by) VALUES ($1, $2, $3) RETURNING id, created_at',
    [batchId, reason, user.id]);
  const lots = await tx.all(`
    SELECT b.id, b.batch_code, d.depth, st.remaining_kg
    FROM batch_descendants($1) d JOIN batches b ON b.id = d.batch_id
    LEFT JOIN batch_stock st ON st.batch_id = d.batch_id
    ORDER BY d.path`, [batchId]);
  // everyone who bought a lot that is now recalled (the recalled lot itself included)
  const buyers = await tx.all(`
    SELECT DISTINCT u.id, u.name, u.email
    FROM batch_descendants($1) d JOIN sales s ON s.lot_batch_id = d.batch_id JOIN users u ON u.id = s.buyer_id
    ORDER BY u.name`, [batchId]);
  return { recall: { ...recall, batch_id: batchId, batch_code: batch.batch_code, reason }, lots, buyers };
}
