// Trace and recall: follow produce through the tree of lots, and stop it everywhere at once.
import QRCode from 'qrcode';
import { Router } from 'express';
import { config } from '../config.js';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { lotToken } from '../lib/signing.js';
import { schemas } from '../schemas.js';
import { recallBatch, traceTree } from '../services/lineage.js';

const router = Router();

// Analyst: the whole tree from the harvest batch, who bought what, what is under recall
router.get('/batches/:id/trace', requireAuth, requireRoles('ANALYST'), async (req, res) => {
  const batchId = schemas.idParam.parse(req.params.id);
  res.json(await asUser(identity(req), (tx) => traceTree(tx, batchId)));
});

// Analyst: recall a batch (contamination, banned pesticide found...) and every lot made from it
router.post('/batches/:id/recall', requireAuth, requireRoles('ANALYST'), async (req, res) => {
  const batchId = schemas.idParam.parse(req.params.id);
  const { reason } = schemas.recallCreate.parse(req.body);
  res.status(201).json(await asUser(identity(req), (tx) => recallBatch(tx, req.user, batchId, reason)));
});

// All recalls, newest first, with how many lots each one covers
router.get('/recalls', requireAuth, requireRoles('ANALYST'), async (req, res) => {
  res.json(await asUser(identity(req), (tx) => tx.all(`
    SELECT r.id, r.batch_id, b.batch_code, b.crop_type, r.reason, r.created_at, u.name AS initiated_by,
           (SELECT count(*) - 1 FROM batch_descendants(r.batch_id)) AS lots_covered
    FROM recalls r JOIN batches b ON b.id = r.batch_id JOIN users u ON u.id = r.initiated_by
    ORDER BY r.created_at DESC`)));
});

// QR code for a lot (or batch): opens the public lot page, which shows where it came from
router.get('/batches/:id/qr', requireAuth, requireRoles('BUYER', 'FARMER', 'ANALYST'), async (req, res) => {
  const batchId = schemas.idParam.parse(req.params.id);
  const batch = await asUser(identity(req), (tx) => tx.one('SELECT id, batch_code FROM batches WHERE id = $1', [batchId]));
  if (!batch) throw new HttpError(404, 'Batch not found');
  const url = `${config.frontendUrl}/lot/${batch.id}?sig=${lotToken(batch.id, batch.batch_code)}`;
  const png = await QRCode.toBuffer(url, { scale: 8, margin: 2 });
  res.type('png').set('Content-Disposition', `inline; filename="${batch.batch_code}-qr.png"`)
    .set('X-Verify-Url', url).send(png);
});

export default router;
