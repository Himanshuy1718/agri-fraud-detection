// PUBLIC certificate verification: what a buyer sees after scanning the QR code.
// No login needed. Every verification is recorded (verifications table + audit chain).
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { asUser, audit, cleanIp } from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { ISSUED_US_SQL, certificatePayload, lotToken, qrToken, verify } from '../lib/signing.js';
import { schemas } from '../schemas.js';
import { batchSummary, batchTimeline } from '../services/batches.js';
import { chainOf, recallOf, rootOf } from '../services/lineage.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024 } });

/** Constant-time comparison, so response timing reveals nothing about the right value. */
function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function runVerification(req, certId, sig, providedHash) {
  const ip = req.ip;
  // Role SYSTEM: the public page may read certificate and batch data, nothing else
  const result = await asUser({ role: 'SYSTEM', ip }, async (tx) => {
    const cert = await tx.one(`
      SELECT c.id, c.batch_id, c.grade, c.issued_at, c.valid_until, c.cert_hash,
             c.status::text AS status, c.signature, u.name AS inspector, ${ISSUED_US_SQL} AS issued_us
      FROM certificates c JOIN users u ON u.id = c.inspector_id WHERE c.id = $1`, [certId]);
    if (!cert) {
      await audit(tx, { action: 'VERIFY', entity: 'certificates', entityId: certId, details: { result: 'NOT_FOUND' }, ip });
      return null; // committed, then answered with 404 below
    }

    const invalid = [];
    const warnings = [];

    // 1. The QR token must be the one only our private key can make (stops forged or guessed QR codes)
    const tokenOk = Boolean(sig && safeEqual(sig, qrToken(cert.id, cert.batch_id, cert.issued_us)));
    if (!tokenOk) invalid.push("The QR code's security token does not match this certificate");

    // 2. The signature must still match the data (detects edits made directly in the database)
    const signatureOk = verify(certificatePayload(cert.id, cert.batch_id, cert.cert_hash, cert.issued_us), cert.signature);
    if (!signatureOk) invalid.push('Digital signature check failed: the record may have been altered');

    // 3. Status and expiry
    if (cert.status === 'REVOKED') invalid.push('This certificate has been revoked');
    const expired = cert.valid_until < new Date();
    if (expired) invalid.push('This certificate has expired');
    const recall = await recallOf(tx, cert.batch_id);
    if (recall) invalid.push(recallText(recall));

    // 4. Optional: the buyer's own copy of the PDF must be byte-for-byte the original
    let fileMatch = null;
    if (providedHash != null) {
      fileMatch = safeEqual(providedHash, cert.cert_hash);
      if (!fileMatch) invalid.push('The uploaded PDF does not match the original (it was modified)');
    }

    // 5. Suspicion: the same file on another batch, or open fraud alerts
    const reused = await tx.all(
      `SELECT b.batch_code FROM certificates c JOIN batches b ON b.id = c.batch_id
       WHERE c.cert_hash = $1 AND c.batch_id <> $2`, [cert.cert_hash, cert.batch_id]);
    if (reused.length) {
      warnings.push(`The same certificate file is also attached to other batch(es): ${reused.map((r) => r.batch_code).join(', ')}`);
    }
    if (cert.status === 'FLAGGED') warnings.push('This certificate is under fraud investigation');
    const openFlags = await tx.all(`
      SELECT r.name, f.severity::text AS severity
      FROM fraud_flags f JOIN fraud_rules r ON r.code = f.rule_code
      WHERE f.status IN ('NEW', 'IN_CASE') AND f.severity <> 'LOW'  -- LOW = statistical hint only, not shown to buyers
        AND (f.evidence @> $1::jsonb OR f.evidence @> $2::jsonb)`,
      [JSON.stringify({ certificate_ids: [cert.id] }), JSON.stringify({ batch_ids: [cert.batch_id] })]);
    for (const f of openFlags) warnings.push(`Open fraud alert: ${f.name} (${f.severity})`);

    const verdict = invalid.length ? 'INVALID' : warnings.length ? 'FLAGGED' : 'VALID';
    const batch = await batchSummary(tx, cert.batch_id);

    await tx.query(
      `INSERT INTO verifications (certificate_id, ip, user_agent, provided_hash, result)
       VALUES ($1, $2::inet, $3, $4, $5::verification_result)`,
      [cert.id, cleanIp(ip), (req.get('user-agent') || '').slice(0, 300), providedHash, verdict]);
    await audit(tx, { action: 'VERIFY', entity: 'certificates', entityId: cert.id, ip,
      details: { result: verdict, reasons: [...invalid, ...warnings], file_checked: providedHash != null } });

    return {
      result: verdict,
      reasons: [...invalid, ...warnings],
      checks: {
        qr_token_valid: tokenOk,
        signature_valid: signatureOk,
        status: cert.status,
        expired,
        file_hash_matches: fileMatch,
      },
      certificate: {
        id: cert.id, grade: cert.grade, inspector: cert.inspector,
        issued_at: cert.issued_at, valid_until: cert.valid_until, cert_hash: cert.cert_hash,
      },
      batch: {
        batch_code: batch.batch_code, crop_type: batch.crop_type, farm_name: batch.farm_name,
        initial_weight_kg: batch.initial_weight_kg, harvest_date: batch.harvest_date, status: batch.status,
      },
      recall: recall ? { reason: recall.reason, created_at: recall.created_at } : null,
      timeline: await batchTimeline(tx, cert.batch_id, { isPublic: true }),
    };
  });
  if (!result) throw new HttpError(404, 'No certificate with this ID: treat as INVALID');
  return result;
}

// Date in Indian time, written the way the website shows dates (e.g. 12 Dec 2026)
const recallDate = (d) => d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
const recallText = (r) => `RECALLED on ${recallDate(r.created_at)}: ${r.reason}. Do not sell or eat.`;

/**
 * Public check of a LOT (a portion bought from a batch). Its QR code opens /lot/123?sig=...
 * Shows where the lot came from (up the tree to the harvest batch), whether that harvest is
 * certified, any recall, and open fraud alerts anywhere in the chain.
 */
async function verifyLot(req, lotId, sig) {
  const ip = req.ip;
  return asUser({ role: 'SYSTEM', ip }, async (tx) => {
    const lot = await tx.one('SELECT id, batch_code, crop_type, initial_weight_kg FROM batches WHERE id = $1', [lotId]);
    if (!lot) {
      await audit(tx, { action: 'VERIFY_LOT', entity: 'batches', entityId: lotId, details: { result: 'NOT_FOUND' }, ip });
      return null;
    }
    const invalid = [];
    const warnings = [];
    const tokenOk = Boolean(sig && safeEqual(sig, lotToken(lot.id, lot.batch_code)));
    if (!tokenOk) invalid.push("The QR code's security token does not match this lot");

    const chain = await chainOf(tx, lot.id);
    const rootId = await rootOf(tx, lot.id);
    const recall = await recallOf(tx, lot.id);
    if (recall) invalid.push(recallText(recall));

    const certificates = (await tx.all(
      `SELECT c.id, c.grade, c.status::text AS status, c.valid_until, u.name AS inspector
       FROM certificates c JOIN users u ON u.id = c.inspector_id WHERE c.batch_id = $1 ORDER BY c.issued_at`, [rootId]))
      .map((c) => ({ ...c, usable: c.status !== 'REVOKED' && c.valid_until > new Date() }));
    if (certificates.length && !certificates.some((c) => c.usable)) {
      invalid.push("The harvest batch's certificate was revoked or has expired");
    }

    const flags = await tx.all(`
      SELECT r.name, f.severity::text AS severity
      FROM fraud_flags f JOIN fraud_rules r ON r.code = f.rule_code
      WHERE f.status IN ('NEW', 'IN_CASE') AND f.severity <> 'LOW'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.evidence->'batch_ids') x
                    WHERE x::text::bigint = ANY ($1::bigint[]))`, [chain.map((c) => c.id)]);
    for (const f of flags) warnings.push(`Open fraud alert in this lot's history: ${f.name} (${f.severity})`);

    const verdict = invalid.length ? 'INVALID' : warnings.length ? 'FLAGGED' : 'VALID';
    await audit(tx, { action: 'VERIFY_LOT', entity: 'batches', entityId: lot.id, ip,
      details: { result: verdict, reasons: [...invalid, ...warnings] } });
    const harvest = await batchSummary(tx, rootId);
    return {
      result: verdict,
      reasons: [...invalid, ...warnings],
      certified: certificates.some((c) => c.usable),
      lot: { batch_code: lot.batch_code, crop_type: lot.crop_type, quantity_kg: lot.initial_weight_kg },
      chain: chain.map(({ id: _id, ...step }) => step), // no internal ids on the public page
      harvest: {
        batch_code: harvest.batch_code, farm_name: harvest.farm_name,
        harvest_date: harvest.harvest_date, initial_weight_kg: harvest.initial_weight_kg,
      },
      certificates: certificates.map(({ id, ...c }) => ({ certificate_id: id, ...c })),
      recall: recall ? { reason: recall.reason, created_at: recall.created_at } : null,
      timeline: await batchTimeline(tx, rootId, { isPublic: true }),
    };
  });
}

const sigOf = (req) => (typeof req.query.sig === 'string' ? req.query.sig.slice(0, 100) : null);

// What the QR code opens: /verify/123?sig=...
router.get('/verify/:id', async (req, res) => {
  const certId = schemas.idParam.parse(req.params.id);
  res.json(await runVerification(req, certId, sigOf(req), null));
});

// Same, plus: "is my PDF copy the original?" (upload it as "file")
router.post('/verify/:id/file', upload.single('file'), async (req, res) => {
  const certId = schemas.idParam.parse(req.params.id);
  if (!req.file) throw new HttpError(422, 'Attach the PDF as "file"');
  const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  res.json(await runVerification(req, certId, sigOf(req), hash));
});

// What a lot's QR code opens: /lot/123?sig=...
router.get('/verify/lot/:id', async (req, res) => {
  const lotId = schemas.idParam.parse(req.params.id);
  const result = await verifyLot(req, lotId, sigOf(req));
  if (!result) throw new HttpError(404, 'No lot with this ID: treat as INVALID');
  res.json(result);
});

export default router;
