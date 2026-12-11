// Digital signatures for certificates (Ed25519).
//
// When a certificate is issued we sign "id|batch_id|cert_hash|issued_at".
// Anyone with the PUBLIC key can check the signature; only the server's PRIVATE
// key can create one. If someone edits the certificate row in the database
// (e.g. swaps the hash), the signature no longer matches -> verification fails.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

let cachedKey = null;

function privateKey() {
  if (cachedKey) return cachedKey;
  if (config.signingPrivateKey) {
    // Cloud: the key comes from a secret environment variable
    cachedKey = crypto.createPrivateKey(config.signingPrivateKey.replace(/\\n/g, '\n'));
  } else if (fs.existsSync(config.signingKeyPath)) {
    cachedKey = crypto.createPrivateKey(fs.readFileSync(config.signingKeyPath));
  } else if (!config.isProduction) {
    // Development: create a key the first time it is needed
    const { privateKey: key } = crypto.generateKeyPairSync('ed25519');
    fs.mkdirSync(path.dirname(config.signingKeyPath), { recursive: true });
    fs.writeFileSync(config.signingKeyPath, key.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    cachedKey = key;
  } else {
    throw new Error('No signing key: set SIGNING_PRIVATE_KEY');
  }
  return cachedKey;
}

/** The exact text that gets signed. issuedUs = issued_at in microseconds since 1970 (from SQL). */
export function certificatePayload(certId, batchId, certHash, issuedUs) {
  return `${certId}|${batchId}|${certHash}|${issuedUs}`;
}

export function sign(payload) {
  return crypto.sign(null, Buffer.from(payload), privateKey()).toString('base64url');
}

export function verify(payload, signature) {
  if (!signature) return false;
  try {
    const pub = crypto.createPublicKey(privateKey());
    return crypto.verify(null, Buffer.from(payload), pub, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * Short token placed in the QR link (22 characters).
 *
 * It signs id|batch|issued_at but NOT the file fingerprint, because the QR code is
 * printed inside the generated PDF: the fingerprint of a file cannot be known before
 * the file (including its QR code) exists. Ed25519 always gives the same signature
 * for the same input, so the server can recompute the token instead of storing it.
 * A forged or guessed QR code cannot produce the right token without the private key.
 */
export function qrToken(certId, batchId, issuedUs) {
  return sign(`qr|${certId}|${batchId}|${issuedUs}`).slice(0, 22);
}

/** Token in a lot's QR link (same idea as qrToken): proves our server made that QR code. */
export function lotToken(lotId, batchCode) {
  return sign(`lot|${lotId}|${batchCode}`).slice(0, 22);
}

export function publicKeyPem() {
  return crypto.createPublicKey(privateKey()).export({ type: 'spki', format: 'pem' });
}

/** SQL expression giving issued_at as exact microseconds (JS Dates only keep milliseconds). */
export const ISSUED_US_SQL = 'floor(extract(epoch FROM issued_at) * 1000000)::bigint::text';
