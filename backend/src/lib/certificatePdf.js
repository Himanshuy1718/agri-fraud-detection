// Builds the certificate PDF: all batch details, the grade, the inspector,
// and the QR code that opens the public verification page.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

const GREEN = '#166534';
const GREY = '#4b5563';

const fmtDate = (d) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtKg = (kg) => `${Number(kg).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const certificateNumber = (id, issuedAt) =>
  `AGT-CERT-${new Date(issuedAt).getUTCFullYear()}-${String(id).padStart(6, '0')}`;

const GRADE_MEANING = {
  A: 'Grade A - premium quality: uniform size and colour, no visible defects',
  B: 'Grade B - good quality: minor defects in size, colour or shape',
  C: 'Grade C - fair quality: suitable for processing or local markets',
};

/**
 * @param c {object} certificate details: id, issuedAt, validUntil, grade, batchCode, farmName,
 *                   farmerName, crop, quantityKg, harvestDate, inspectorName, verifyUrl
 * @returns {Promise<Buffer>} the PDF file
 */
export async function buildCertificatePdf(c) {
  const qrPng = await QRCode.toBuffer(c.verifyUrl, { scale: 6, margin: 1 });
  const doc = new PDFDocument({
    size: 'A4',
    margin: 50,
    info: { Title: `Certificate ${certificateNumber(c.id, c.issuedAt)}`, Author: 'AgriTrust', Subject: c.batchCode },
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const { width } = doc.page;
  const left = 50;
  const right = width - 50;

  // Header band
  doc.rect(0, 0, width, 110).fill(GREEN);
  doc.fillColor('white').font('Helvetica-Bold').fontSize(22).text('AGRITRUST CERTIFICATION BODY', left, 32, { align: 'center' });
  doc.font('Helvetica').fontSize(12).text('Certificate of Grade & Organic Compliance', left, 64, { align: 'center' });

  // Certificate number and grade badge
  doc.fillColor('black').font('Helvetica-Bold').fontSize(13)
    .text(`Certificate No: ${certificateNumber(c.id, c.issuedAt)}`, left, 135);
  doc.roundedRect(right - 90, 128, 90, 34, 6).fill(GREEN);
  doc.fillColor('white').fontSize(16).text(`GRADE ${c.grade}`, right - 90, 138, { width: 90, align: 'center' });

  // Details table
  const rows = [
    ['Batch code', c.batchCode],
    ['Farm / producer', c.farmName],
    ['Farmer', c.farmerName],
    ['Crop', cap(c.crop)],
    ['Quantity certified', fmtKg(c.quantityKg)],
    ['Harvest date', fmtDate(c.harvestDate)],
    ['Grade', GRADE_MEANING[c.grade]],
    ['Inspection standard', 'AgriTrust organic & grading standard: residue-free cultivation, field and lot inspection'],
    ['Date of issue', fmtDate(c.issuedAt)],
    ['Valid until', fmtDate(c.validUntil)],
  ];
  let y = 185;
  for (const [label, value] of rows) {
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(GREY).text(label, left, y, { width: 140 });
    doc.font('Helvetica').fillColor('black').text(value, left + 150, y, { width: right - left - 150 });
    y = Math.max(doc.y, y + 14) + 9;
    doc.moveTo(left, y - 4).lineTo(right, y - 4).lineWidth(0.5).strokeColor('#e5e7eb').stroke();
  }

  // Statement
  y += 10;
  doc.font('Helvetica').fontSize(10.5).fillColor('black').text(
    `This is to certify that the batch described above was inspected on ${fmtDate(c.issuedAt)} and found to `
    + `comply with the stated grade and standard. This certificate applies ONLY to batch ${c.batchCode} and the `
    + 'quantity shown. Any use for other produce is fraud.', left, y, { width: right - left, align: 'justify' });

  // Inspector signature block (left) and QR code (right)
  y = doc.y + 40;
  doc.font('Helvetica-Oblique').fontSize(14).text(c.inspectorName, left, y);
  doc.moveTo(left, y + 22).lineTo(left + 200, y + 22).lineWidth(0.8).strokeColor('black').stroke();
  doc.font('Helvetica').fontSize(9.5).fillColor(GREY).text('Authorised inspector', left, y + 27);

  const qrSize = 120;
  doc.image(qrPng, right - qrSize, y - 25, { width: qrSize });
  doc.fontSize(8.5).fillColor(GREY).text('Scan to verify authenticity', right - qrSize - 10, y + qrSize - 18, { width: qrSize + 20, align: 'center' });

  // Footer
  doc.fontSize(8).fillColor(GREY).text(
    'Digitally signed by AgriTrust (Ed25519). Altering this file in any way, or using it for another batch, '
    + `will show as INVALID or FLAGGED when verified.\nVerify: ${c.verifyUrl}\n`
    + 'Demo certificate generated for the AgriTrust ADBMS project.',
    left, doc.page.height - 95, { width: right - left, align: 'center' });

  doc.end();
  return done;
}
