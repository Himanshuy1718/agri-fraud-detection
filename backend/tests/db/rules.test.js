// Each fraud rule, tested directly on its SQL view: it catches the fraud (positive)
// and leaves normal data alone (negative). Every test is rolled back afterwards.
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeBatch, makeCrop, makeFarm, makeLocation, makeUser, useTransaction } from './helpers.js';

const ctx = useTransaction();
const HOUR = 3600 * 1000;
const at = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR);

/** Candidates of one rule view that mention the given batch (or inspector / farm). */
const candidates = (view, key, value) =>
  ctx.db.all(`SELECT dedupe_key, severity::text AS severity, score, evidence FROM ${view} WHERE evidence->$1 @> to_jsonb($2::bigint)`, [key, value]);

async function setup() {
  const farmer = await makeUser(ctx.db, 'FARMER');
  const farm = await makeFarm(ctx.db, farmer);
  return { farmer, farm, batch: await makeBatch(ctx.db, farm, farmer) };
}

const event = (batchId, type, { weight = null, hoursAgo, by, location }) => ctx.db.query(
  `INSERT INTO batch_events (batch_id, event_type, location_id, weight_kg, event_time, recorded_by)
   VALUES ($1, $2, $3, $4, $5, $6)`, [batchId, type, location, weight, at(hoursAgo), by]);

const certificate = async (batchId, inspectorId, { content = crypto.randomUUID(), grade = 'B' } = {}) =>
  ctx.db.query(`INSERT INTO certificates (batch_id, inspector_id, grade, valid_until, cert_hash, s3_key)
                VALUES ($1, $2, $3, now() + interval '180 days', $4, 'test/cert.pdf')`,
  [batchId, inspectorId, grade, crypto.createHash('sha256').update(content).digest('hex')]);

describe('CERT_REUSE', () => {
  it('flags the same certificate file on two batches (HIGH)', async () => {
    const a = await setup();
    const b = await setup();
    const inspector = await makeUser(ctx.db, 'INSPECTOR');
    await certificate(a.batch, inspector, { content: 'one-pdf' });
    await certificate(b.batch, inspector, { content: 'one-pdf' });
    const [c] = await candidates('fraud_candidates_cert_reuse', 'batch_ids', a.batch);
    expect(c.severity).toBe('HIGH');
    expect(c.evidence.batch_ids.map(Number).sort()).toEqual([a.batch, b.batch].sort());
  });

  it('does not flag different files, or the same file issued twice for one batch', async () => {
    const a = await setup();
    const b = await setup();
    const inspector = await makeUser(ctx.db, 'INSPECTOR');
    await certificate(a.batch, inspector, { content: 'pdf-a' });
    await certificate(b.batch, inspector, { content: 'pdf-b' });
    await certificate(a.batch, inspector, { content: 'pdf-a' }); // re-issued for the same batch
    expect(await candidates('fraud_candidates_cert_reuse', 'batch_ids', a.batch)).toHaveLength(0);
  });
});

describe('DOUBLE_DELIVERY', () => {
  it('flags a batch delivered twice (HIGH)', async () => {
    const { farmer, batch } = await setup();
    const market = await makeLocation(ctx.db, 'MARKET');
    await event(batch, 'DELIVERED', { hoursAgo: 5, by: farmer, location: market, weight: 990 });
    await event(batch, 'DELIVERED', { hoursAgo: 4, by: farmer, location: market, weight: 990 });
    const [c] = await candidates('fraud_candidates_double_delivery', 'batch_ids', batch);
    expect(c?.severity).toBe('HIGH');
  });

  it('does not flag one delivery followed by several partial sales', async () => {
    const { farmer, batch } = await setup();
    const market = await makeLocation(ctx.db, 'MARKET');
    await event(batch, 'DELIVERED', { hoursAgo: 5, by: farmer, location: market, weight: 990 });
    await event(batch, 'SOLD', { hoursAgo: 4, by: farmer, location: market });
    await event(batch, 'SOLD', { hoursAgo: 3, by: farmer, location: market });
    expect(await candidates('fraud_candidates_double_delivery', 'batch_ids', batch)).toHaveLength(0);
  });
});

describe('OVERSOLD (tolerance 2%; HIGH above 10%)', () => {
  // A batch weighed 1,000 kg on delivery, then sold in parts of the given sizes
  async function sold(parts) {
    const { farmer, batch } = await setup();
    const market = await makeLocation(ctx.db, 'MARKET');
    const buyer = await makeUser(ctx.db, 'BUYER');
    await event(batch, 'DELIVERED', { hoursAgo: 10, by: farmer, location: market, weight: 1000 });
    for (const [i, kg] of parts.entries()) {
      const { id } = await ctx.db.one(
        `INSERT INTO batch_events (batch_id, event_type, location_id, event_time, recorded_by)
         VALUES ($1, 'SOLD', $2, $3, $4) RETURNING id`, [batch, market, at(9 - i), buyer]);
      await ctx.db.query(
        `INSERT INTO sales (batch_id, buyer_id, quantity_kg, location_id, sold_at, event_id)
         VALUES ($1, $2, $3, $4, $5, $6)`, [batch, buyer, kg, market, at(9 - i), id]);
    }
    return candidates('fraud_candidates_oversold', 'batch_ids', batch);
  }

  it('flags 1,400 kg sold from a 1,000 kg batch (HIGH) and 1,050 kg (MED)', async () => {
    const [high] = await sold([600, 500, 300]);
    expect(high.severity).toBe('HIGH');
    expect(Number(high.evidence.sold_kg)).toBe(1400);
    expect(Number(high.evidence.over_pct)).toBe(40);
    const [med] = await sold([700, 350]);
    expect(med.severity).toBe('MED');
  });

  it('does not flag three buyers sharing exactly the batch, or 1% over (scales)', async () => {
    expect(await sold([400, 350, 250])).toHaveLength(0);
    expect(await sold([500, 510])).toHaveLength(0);
  });

  it('measures against the latest weighing, not the harvest weight', async () => {
    // 1,000 kg delivered, later re-weighed at 900 kg in storage: 950 kg sold is too much
    const { farmer, batch } = await setup();
    const market = await makeLocation(ctx.db, 'MARKET');
    const buyer = await makeUser(ctx.db, 'BUYER');
    await event(batch, 'DELIVERED', { hoursAgo: 10, by: farmer, location: market, weight: 1000 });
    await event(batch, 'STORED_IN', { hoursAgo: 8, by: farmer, location: market, weight: 900 });
    const { id } = await ctx.db.one(`INSERT INTO batch_events (batch_id, event_type, location_id, event_time, recorded_by)
      VALUES ($1, 'SOLD', $2, $3, $4) RETURNING id`, [batch, market, at(7), buyer]);
    await ctx.db.query(`INSERT INTO sales (batch_id, buyer_id, quantity_kg, location_id, sold_at, event_id)
      VALUES ($1, $2, 950, $3, $4, $5)`, [batch, buyer, market, at(7), id]);
    const [c] = await candidates('fraud_candidates_oversold', 'batch_ids', batch);
    expect(Number(c.evidence.measured_kg)).toBe(900);
  });
});

describe('IMPOSSIBLE_TRAVEL (max 80 km/h; HIGH below half the minimum time)', () => {
  async function trip(distanceKm, hours) {
    const { batch } = await setup();
    const transporter = await makeUser(ctx.db, 'TRANSPORTER');
    const [from, to] = [await makeLocation(ctx.db, 'FARM'), await makeLocation(ctx.db, 'MARKET')];
    await ctx.db.query(`INSERT INTO shipments (batch_id, transporter_id, from_location_id, to_location_id, distance_km, shipped_at, delivered_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7)`, [batch, transporter, from, to, distanceKm, at(hours + 1), at(1)]);
    return candidates('fraud_candidates_impossible_travel', 'batch_ids', batch);
  }

  it('flags 500 km in 2 h (250 km/h) as HIGH', async () => {
    const [c] = await trip(500, 2);
    expect(c.severity).toBe('HIGH');
    expect(Number(c.evidence.avg_speed_kmph)).toBe(250);
  });

  it('flags 500 km in 5 h (100 km/h) as MED', async () => {
    expect((await trip(500, 5))[0].severity).toBe('MED');
  });

  it('does not flag 500 km in 8 h (62.5 km/h)', async () => {
    expect(await trip(500, 8)).toHaveLength(0);
  });
});

describe('WEIGHT_ANOMALY (test crop: may lose 5%, gain 1%)', () => {
  async function weighings(...weights) {
    const { farmer, batch } = await setup();
    const store = await makeLocation(ctx.db, 'WAREHOUSE');
    for (const [i, w] of weights.entries()) await event(batch, 'STORED_IN', { weight: w, hoursAgo: 10 - i, by: farmer, location: store });
    return candidates('fraud_candidates_weight_anomaly', 'batch_ids', batch);
  }

  it('flags a 10% loss (stolen or swapped produce)', async () => {
    const [c] = await weighings(1000, 900);
    expect(Number(c.evidence.change_pct)).toBe(-10);
  });

  it('flags a 3% gain (water or stones added)', async () => {
    expect(await weighings(1000, 1030)).toHaveLength(1);
  });

  it('does not flag a normal 3% drying loss', async () => {
    expect(await weighings(1000, 970)).toHaveLength(0);
  });

  it('compares consecutive weighings (LAG), not just first and last', async () => {
    // 1000 -> 960 (-4%, fine) -> 1000 (+4.2%, too much gain): flagged although first = last
    expect(await weighings(1000, 960, 1000)).toHaveLength(1);
  });
});

describe('INSPECTOR_BIAS (z-score over inspectors with 20+ certificates)', () => {
  async function inspectorsWithRates(rates) {
    const { batch } = await setup();
    const ids = [];
    for (const rate of rates) {
      const inspector = await makeUser(ctx.db, 'INSPECTOR');
      ids.push(inspector);
      for (let i = 0; i < 20; i++) await certificate(batch, inspector, { grade: i < rate * 20 ? 'A' : 'B' });
    }
    return ids;
  }

  it('flags the inspector who gives grade A far more often than the others', async () => {
    const ids = await inspectorsWithRates([0.4, 0.45, 0.5, 0.4, 0.45, 0.5, 0.4, 0.45, 1.0]);
    const biased = ids.at(-1);
    const [c] = await candidates('fraud_candidates_inspector_bias', 'inspector_ids', biased);
    expect(Number(c.evidence.z_score)).toBeGreaterThan(2);
    for (const fair of ids.slice(0, -1)) expect(await candidates('fraud_candidates_inspector_bias', 'inspector_ids', fair)).toHaveLength(0);
  });

  it('does not flag anyone when the inspectors grade alike', async () => {
    const ids = await inspectorsWithRates([0.4, 0.45, 0.5, 0.45, 0.4, 0.5]);
    for (const id of ids) expect(await candidates('fraud_candidates_inspector_bias', 'inspector_ids', id)).toHaveLength(0);
  });
});

describe('MASS_BALANCE (test crop: at most 10,000 kg per hectare)', () => {
  async function farmWithHarvests(harvests) {
    const farmer = await makeUser(ctx.db, 'FARMER');
    const farm = await makeFarm(ctx.db, farmer);
    const crop = await makeCrop(ctx.db);
    await ctx.db.query('INSERT INTO farm_crops (farm_id, crop_type, area_ha) VALUES ($1, $2, 1)', [farm, crop]);
    for (const [kg, date] of harvests) {
      await ctx.db.query(`INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, created_by)
        VALUES ($1, $2, $3, $4, $5, $6)`, [`MB-${crypto.randomUUID().slice(0, 8)}`, farm, crop, kg, date, farmer]);
    }
    return candidates('fraud_candidates_mass_balance', 'farm_ids', farm);
  }

  it('flags 1 ha producing 12,000 kg in one year (over two batches)', async () => {
    const [c] = await farmWithHarvests([[7000, '2026-03-01'], [5000, '2026-09-01']]);
    expect(c.severity).toBe('HIGH');
    expect(Number(c.evidence.produced_kg)).toBe(12000);
  });

  it('does not flag 9,000 kg, or two years of 8,000 kg each', async () => {
    expect(await farmWithHarvests([[9000, '2026-03-01']])).toHaveLength(0);
    expect(await farmWithHarvests([[8000, '2025-03-01'], [8000, '2026-03-01']])).toHaveLength(0);
  });

  it('does not count lots bought from a batch a second time', async () => {
    const farmer = await makeUser(ctx.db, 'FARMER');
    const farm = await makeFarm(ctx.db, farmer);
    const crop = await makeCrop(ctx.db);
    await ctx.db.query('INSERT INTO farm_crops (farm_id, crop_type, area_ha) VALUES ($1, $2, 1)', [farm, crop]);
    const { id: parent } = await ctx.db.one(`INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, created_by)
      VALUES ($1, $2, $3, 8000, '2026-03-01', $4) RETURNING id`, [`MB-${crypto.randomUUID().slice(0, 8)}`, farm, crop, farmer]);
    // two lots of 4,000 kg bought from it: 8,000 kg of produce, not 16,000
    for (const n of [1, 2]) {
      await ctx.db.query(`INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, created_by, parent_batch_id)
        VALUES ($1, $2, $3, 4000, '2026-03-01', $4, $5)`, [`MB-${crypto.randomUUID().slice(0, 8)}-${n}`, farm, crop, farmer, parent]);
    }
    expect(await candidates('fraud_candidates_mass_balance', 'farm_ids', farm)).toHaveLength(0);
  });
});
