// PUBLIC certificate verification: what a buyer sees after scanning the QR code.
// No login needed. Every verification is recorded (verifications table + audit chain).
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { asUser, audit, cleanIp } from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { ISSUED_US_SQL, certificatePayload, qrToken, verify } from '../lib/signing.js';
import { schemas } from '../schemas.js';
import { batchSummary, batchTimeline } from '../services/batches.js';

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
      timeline: await batchTimeline(tx, cert.batch_id, { isPublic: true }),
    };
  });
  if (!result) throw new HttpError(404, 'No certificate with this ID: treat as INVALID');
  return result;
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

export default router;
