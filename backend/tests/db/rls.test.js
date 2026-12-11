// Row-Level Security: the database itself hides rows a user must not see.
import { describe, expect, it } from 'vitest';
import { makeBatch, makeCrop, makeFarm, makeUser, useTransaction } from './helpers.js';

const t = useTransaction();

/** Exactly what the API does at the start of every request. */
async function actAs(userId, role) {
  await t.db.query('SET LOCAL ROLE app_user');
  await t.db.query(`SELECT set_config('app.current_user_id', $1, true), set_config('app.current_role', $2, true)`,
    [String(userId), role]);
}

const visibleBatches = async (ids) =>
  (await t.db.all('SELECT id FROM batches WHERE id = ANY($1::bigint[]) ORDER BY id', [ids])).map((r) => r.id);

async function twoFarmers() {
  const f1 = await makeUser(t.db, 'FARMER');
  const f2 = await makeUser(t.db, 'FARMER');
  return { f1, f2, b1: await makeBatch(t.db, await makeFarm(t.db, f1), f1), b2: await makeBatch(t.db, await makeFarm(t.db, f2), f2) };
}

describe('row-level security', () => {
  it('lets a farmer see only their own batches', async () => {
    const { f1, b1, b2 } = await twoFarmers();
    await actAs(f1, 'FARMER');
    expect(await visibleBatches([b1, b2])).toEqual([b1]);
  });

  it('lets an analyst see all batches', async () => {
    const { b1, b2 } = await twoFarmers();
    await actAs(await makeUser(t.db, 'ANALYST'), 'ANALYST');
    expect(await visibleBatches([b1, b2])).toEqual([b1, b2]);
  });

  it('shows nothing if the API forgets to say who the user is', async () => {
    const { b1, b2 } = await twoFarmers();
    await t.db.query('SET LOCAL ROLE app_user');
    expect(await visibleBatches([b1, b2])).toEqual([]);
  });

  it("stops a farmer creating a batch on someone else's farm", async () => {
    const f1 = await makeUser(t.db, 'FARMER');
    const otherFarm = await makeFarm(t.db, await makeUser(t.db, 'FARMER'));
    const crop = await makeCrop(t.db);
    await actAs(f1, 'FARMER');
    await expect(t.db.query(`INSERT INTO batches (batch_code, farm_id, crop_type, initial_weight_kg, harvest_date, created_by)
                             VALUES ('X-1', $1, $2, 10, current_date, $3)`, [otherFarm, crop, f1]))
      .rejects.toMatchObject({ code: '42501' });
  });
});
