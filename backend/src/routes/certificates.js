// Certificates: issue (upload a PDF, or let the system generate one), view, QR code, download.
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { buildCertificatePdf, certificateNumber } from '../lib/certificatePdf.js';
import { certificatePayload, qrToken, sign } from '../lib/signing.js';
import { getStorage } from '../lib/storage.js';
import { schemas } from '../schemas.js';
import { checkRealtime } from '../services/fraudEngine.js';

const router = Router();
router.use('/certificates', requireAuth);

// Keep the uploaded PDF in memory (we hash it before saving), with a size limit
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024 } });
const DAY_MS = 24 * 3600 * 1000;

const CERT_SQL = `
  SELECT c.id, c.batch_id, b.batch_code, b.crop_type, c.inspector_id, u.name AS inspector,
         c.grade, c.issued_at, c.valid_until, c.cert_hash, c.status, c.s3_key,
         floor(extract(epoch FROM c.issued_at) * 1000000)::bigint::text AS issued_us
  FROM certificates c
  JOIN batches b ON b.id = c.batch_id
  JOIN users u ON u.id = c.inspector_id`;

/** The link inside the QR code: the public verify page + a token only the server can make. */
export const verifyUrl = (certId, batchId, issuedUs) =>
  `${config.frontendUrl}/verify/${certId}?sig=${qrToken(certId, batchId, issuedUs)}`;

// Never send storage internals to the client; add the certificate number and verification link
function toPublic(cert) {
  const { s3_key: _key, issued_us: issuedUs, ...rest } = cert;
  return {
    ...rest,
    certificate_number: certificateNumber(cert.id, cert.issued_at),
    verify_url: verifyUrl(cert.id, cert.batch_id, issuedUs),
    file_url: `/certificates/${cert.id}/file`,
  };
}

async function getCert(tx, certId) {
  const cert = await tx.one(`${CERT_SQL} WHERE c.id = $1`, [certId]);
  if (!cert) throw new HttpError(404, 'Certificate not found');
  return cert;
}

/**
 * Shared by upload and generate. Steps:
 * 1. reserve the certificate id (the generated PDF prints it, so we need it before inserting)
 * 2. get the PDF bytes (uploaded file, or built now with the QR code inside)
 * 3. SHA-256 fingerprint, and look for the same fingerprint on OTHER batches (reuse = evidence)
 * 4. insert the row and sign id|batch|fingerprint|issued_at with the server's private key
 * 5. store the file
 */
async function issueCertificate(tx, { batchId, grade, validDays, inspectorId, makePdf }) {
  const batch = await tx.one(`
    SELECT b.id, b.batch_code, b.crop_type, b.initial_weight_kg, b.harvest_date,
           f.name AS farm_name, u.name AS farmer_name
    FROM batches b JOIN farms f ON f.id = b.farm_id JOIN users u ON u.id = f.farmer_id
    WHERE b.id = $1`, [batchId]);
  if (!batch) throw new HttpError(404, 'Batch not found');

  const certId = await tx.value(`SELECT nextval(pg_get_serial_sequence('certificates', 'id'))`);
  const issuedAt = new Date();
  const issuedUs = String(issuedAt.getTime() * 1000); // microseconds, same as ISSUED_US_SQL
  const validUntil = new Date(issuedAt.getTime() + validDays * DAY_MS);

  const data = await makePdf({ certId, issuedAt, validUntil, batch });
  const certHash = crypto.createHash('sha256').update(data).digest('hex');
  const key = `certificates/${certHash}.pdf`; // same file -> same key, stored once

  const reusedFrom = await tx.all(
    `SELECT c.id AS certificate_id, b.batch_code FROM certificates c JOIN batches b ON b.id = c.batch_id
     WHERE c.cert_hash = $1 AND c.batch_id <> $2`, [certHash, batchId]);

  const signature = sign(certificatePayload(certId, batchId, certHash, issuedUs));
  await tx.query(
    `INSERT INTO certificates (id, batch_id, inspector_id, grade, issued_at, valid_until, cert_hash, signature, s3_key)
     OVERRIDING SYSTEM VALUE
     VALUES ($1, $2, $3, $4::cert_grade, $5, $6, $7, $8, $9)`,
    [certId, batchId, inspectorId, grade, issuedAt, validUntil, certHash, signature, key]);
  await getStorage().save(key, data, 'application/pdf');

  // Real-time fraud check: reuse of this file, and this inspector's grading pattern
  const fraudFlags = await checkRealtime(tx, 'certificateIssued', { batchId, inspectorId });
  return {
    ...toPublic(await getCert(tx, certId)),
    reuse_detected: reusedFrom.length > 0, reused_from: reusedFrom, fraud_flags: fraudFlags,
  };
}

// Option 1: upload a PDF made elsewhere (how certification bodies usually work)
router.post('/certificates', requireRoles('INSPECTOR'), upload.single('file'), async (req, res) => {
  const b = schemas.certificateIssue.parse(req.body);
  const data = req.file?.buffer;
  if (!data) throw new HttpError(422, 'Attach the certificate PDF as "file"');
  if (!data.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new HttpError(422, 'The file is not a PDF');

  const result = await asUser(identity(req), (tx) => issueCertificate(tx, {
    batchId: b.batch_id, grade: b.grade, validDays: b.valid_days, inspectorId: req.user.id,
    makePdf: async () => data,
  }));
  res.status(201).json(result);
});

// Option 2: the system generates the certificate PDF, with the QR code printed on it
router.post('/certificates/generate', requireRoles('INSPECTOR'), async (req, res) => {
  const b = schemas.certificateIssue.parse(req.body);
  const result = await asUser(identity(req), (tx) => issueCertificate(tx, {
    batchId: b.batch_id, grade: b.grade, validDays: b.valid_days, inspectorId: req.user.id,
    makePdf: ({ certId, issuedAt, validUntil, batch }) => buildCertificatePdf({
      id: certId,
      issuedAt,
      validUntil,
      grade: b.grade,
      batchCode: batch.batch_code,
      farmName: batch.farm_name,
      farmerName: batch.farmer_name,
      crop: batch.crop_type,
      quantityKg: batch.initial_weight_kg,
      harvestDate: batch.harvest_date,
      inspectorName: req.user.name,
      verifyUrl: verifyUrl(certId, b.batch_id, String(issuedAt.getTime() * 1000)),
    }),
  }));
  res.status(201).json(result);
});

router.get('/certificates', requireRoles('INSPECTOR', 'ANALYST', 'FARMER', 'BUYER'), async (req, res) => {
  const batchId = req.query.batch_id ? schemas.idParam.parse(req.query.batch_id) : null;
  const mine = req.query.mine === 'true';
  const rows = await asUser(identity(req), (tx) => tx.all(
    `${CERT_SQL} WHERE ($1::bigint IS NULL OR c.batch_id = $1) AND (NOT $2 OR c.inspector_id = $3)
     ORDER BY c.issued_at DESC LIMIT 200`, [batchId, mine, req.user.id]));
  res.json(rows.map(toPublic));
});

router.get('/certificates/:id', async (req, res) => {
  const certId = schemas.idParam.parse(req.params.id);
  res.json(toPublic(await asUser(identity(req), (tx) => getCert(tx, certId))));
});

// The QR code as a PNG image; scanning it opens the public verify page
router.get('/certificates/:id/qr', requireRoles('INSPECTOR', 'FARMER', 'ANALYST'), async (req, res) => {
  const certId = schemas.idParam.parse(req.params.id);
  const cert = await asUser(identity(req), (tx) => getCert(tx, certId));
  const png = await QRCode.toBuffer(verifyUrl(cert.id, cert.batch_id, cert.issued_us), { scale: 8, margin: 2 });
  res.type('png').set('Content-Disposition', `inline; filename="cert-${certId}-qr.png"`).send(png);
});

// Download the PDF (opens in the browser). Farmers need it to print and attach to their produce.
router.get('/certificates/:id/file', requireRoles('INSPECTOR', 'ANALYST', 'FARMER'), async (req, res) => {
  const certId = schemas.idParam.parse(req.params.id);
  const cert = await asUser(identity(req), (tx) => getCert(tx, certId));
  let data;
  try {
    data = await getStorage().load(cert.s3_key);
  } catch {
    throw new HttpError(404, 'File not available (seed certificates have no PDF)');
  }
  res.type('pdf').set({
    'Content-Disposition': `inline; filename="${certificateNumber(cert.id, cert.issued_at)}.pdf"`,
    'Content-Description': 'File Transfer', // makes Swagger show a "Download file" link instead of raw text
  }).send(data);
});

export default router;
