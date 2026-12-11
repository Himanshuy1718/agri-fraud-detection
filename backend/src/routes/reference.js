// Reference data for dropdowns (places, crops) and the public signing key.
import { Router } from 'express';
import { asUser } from '../db.js';
import { identity, requireAuth } from '../middleware/auth.js';
import { publicKeyPem } from '../lib/signing.js';

const router = Router();

router.get('/locations', requireAuth, async (req, res) => {
  const type = req.query.type ?? null;
  res.json(await asUser(identity(req), (tx) => tx.all(
    `SELECT id, name, type, lat, lon FROM locations
     WHERE ($1::location_type IS NULL OR type = $1::location_type) ORDER BY type, name`, [type])));
});

router.get('/crops', requireAuth, async (req, res) => {
  res.json(await asUser(identity(req), (tx) => tx.all('SELECT * FROM crop_profiles ORDER BY crop_type')));
});

// Public: anyone can check certificate signatures with this key
router.get('/signing-key', (req, res) => {
  res.json({ algorithm: 'Ed25519', public_key_pem: publicKeyPem() });
});

export default router;
