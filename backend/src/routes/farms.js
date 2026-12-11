// Farms, and the land each farm uses per crop (needed for the mass-balance fraud rule).
import { Router } from 'express';
import { asUser } from '../db.js';
import { identity, requireAuth, requireRoles } from '../middleware/auth.js';
import { HttpError } from '../middleware/errors.js';
import { schemas } from '../schemas.js';

const router = Router();
router.use('/farms', requireAuth);

const FARM_SQL = `
  SELECT f.id, f.name, f.acreage_ha, f.farmer_id, u.name AS farmer_name,
         f.location_id, l.lat, l.lon, f.created_at,
         coalesce((SELECT json_agg(json_build_object('crop_type', fc.crop_type, 'area_ha', fc.area_ha)
                                   ORDER BY fc.crop_type)
                   FROM farm_crops fc WHERE fc.farm_id = f.id), '[]') AS crops
  FROM farms f
  JOIN users u ON u.id = f.farmer_id
  JOIN locations l ON l.id = f.location_id`;

// Farmers see only their own farms: enforced by row-level security, not by this code
router.get('/farms', async (req, res) => {
  res.json(await asUser(identity(req), (tx) => tx.all(`${FARM_SQL} ORDER BY f.id`)));
});

router.post('/farms', requireRoles('FARMER'), async (req, res) => {
  const b = schemas.farmCreate.parse(req.body);
  const farm = await asUser(identity(req), async (tx) => {
    const loc = await tx.one(
      `INSERT INTO locations (name, type, lat, lon, managed_by) VALUES ($1, 'FARM', $2, $3, $4) RETURNING id`,
      [b.name, b.lat, b.lon, req.user.id]);
    const { id } = await tx.one(
      'INSERT INTO farms (farmer_id, location_id, name, acreage_ha) VALUES ($1, $2, $3, $4) RETURNING id',
      [req.user.id, loc.id, b.name, b.acreage_ha]);
    return tx.one(`${FARM_SQL} WHERE f.id = $1`, [id]);
  });
  res.status(201).json(farm);
});

router.get('/farms/:id', async (req, res) => {
  const farmId = schemas.idParam.parse(req.params.id);
  const farm = await asUser(identity(req), (tx) => tx.one(`${FARM_SQL} WHERE f.id = $1`, [farmId]));
  if (!farm) throw new HttpError(404, 'Farm not found');
  res.json(farm);
});

// Set how many hectares of the farm are used for one crop (insert or update)
router.put('/farms/:id/crops', requireRoles('FARMER'), async (req, res) => {
  const farmId = schemas.idParam.parse(req.params.id);
  const b = schemas.farmCrop.parse(req.body);
  const farm = await asUser(identity(req), async (tx) => {
    const f = await tx.one('SELECT id, farmer_id, acreage_ha FROM farms WHERE id = $1', [farmId]);
    if (!f || (req.user.role !== 'ADMIN' && f.farmer_id !== req.user.id)) throw new HttpError(404, 'Farm not found');
    if (!(await tx.one('SELECT 1 FROM crop_profiles WHERE crop_type = $1', [b.crop_type]))) {
      throw new HttpError(422, `Unknown crop '${b.crop_type}'. See GET /crops`);
    }
    const used = await tx.value(
      'SELECT coalesce(sum(area_ha), 0) FROM farm_crops WHERE farm_id = $1 AND crop_type <> $2',
      [farmId, b.crop_type]);
    if (used + b.area_ha > f.acreage_ha) throw new HttpError(422, "Total crop area would exceed the farm's acreage");

    await tx.query(
      `INSERT INTO farm_crops (farm_id, crop_type, area_ha) VALUES ($1, $2, $3)
       ON CONFLICT (farm_id, crop_type) DO UPDATE SET area_ha = EXCLUDED.area_ha`,
      [farmId, b.crop_type, b.area_ha]);
    return tx.one(`${FARM_SQL} WHERE f.id = $1`, [farmId]);
  });
  res.json(farm);
});

export default router;
