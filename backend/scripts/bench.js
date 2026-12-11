// Performance study: indexes and table partitioning, measured with EXPLAIN ANALYZE.
//
//   npm run bench                 300,000 events (default)
//   npm run bench -- --rows 1000000
//
// Builds three copies of an events table in a scratch schema "bench", fills them with the
// same synthetic rows (a year of events for 20,000 batches), runs the same queries on each,
// and writes docs/performance-report.md. The scratch schema is dropped at the end, so the
// real tables are never touched.
//   plain        no index except the primary key
//   indexed      + B-tree on (batch_id, event_time), like the real batch_events table
//   partitioned  one partition per month (PARTITION BY RANGE), same index on every partition
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { config } from '../src/config.js';

const argAt = process.argv.indexOf('--rows');
const ROWS = argAt > 0 ? Number(process.argv[argAt + 1]) : 300_000;
const BATCHES = 20_000;
const RUNS = 5; // each query runs 5 times; the median is reported
const OUT = path.join(config.backendDir, '..', 'docs', 'performance-report.md');

const client = new pg.Client({ connectionString: config.databaseUrl });
const q = (sql, params) => client.query(sql, params);

async function build() {
  await q('DROP SCHEMA IF EXISTS bench CASCADE');
  await q('CREATE SCHEMA bench');
  const columns = `id BIGINT NOT NULL, batch_id BIGINT NOT NULL, event_type TEXT NOT NULL,
                   weight_kg NUMERIC(12, 2), event_time TIMESTAMPTZ NOT NULL`;
  await q(`CREATE TABLE bench.plain (${columns}, PRIMARY KEY (id))`);
  await q(`CREATE TABLE bench.indexed (${columns}, PRIMARY KEY (id))`);
  // A partitioned table's primary key must include the partition column
  await q(`CREATE TABLE bench.partitioned (${columns}, PRIMARY KEY (id, event_time)) PARTITION BY RANGE (event_time)`);
  for (let m = 1; m <= 12; m++) {
    const from = `2026-${String(m).padStart(2, '0')}-01`;
    const to = m === 12 ? '2027-01-01' : `2026-${String(m + 1).padStart(2, '0')}-01`;
    await q(`CREATE TABLE bench.partitioned_2026_${String(m).padStart(2, '0')} PARTITION OF bench.partitioned
             FOR VALUES FROM ('${from}') TO ('${to}')`);
  }

  // The same pseudo-random rows in every table (setseed makes random() repeatable)
  await q('SELECT setseed(0.42)');
  await q(`INSERT INTO bench.plain
    SELECT g, 1 + floor(random() * ${BATCHES})::bigint,
           (ARRAY['CREATED','STORED_IN','STORED_OUT','PICKED_UP','SHIPPED','DELIVERED','SOLD'])[1 + floor(random() * 7)::int],
           round((500 + random() * 5500)::numeric, 2),
           timestamptz '2026-01-01' + random() * interval '364 days'
    FROM generate_series(1, ${ROWS}) g`);
  await q('INSERT INTO bench.indexed SELECT * FROM bench.plain');
  await q('INSERT INTO bench.partitioned SELECT * FROM bench.plain');
  await q('CREATE INDEX ON bench.indexed (batch_id, event_time)');
  await q('CREATE INDEX ON bench.indexed (event_time)');
  await q('CREATE INDEX ON bench.partitioned (batch_id, event_time)'); // created on every partition
  for (const t of ['plain', 'indexed', 'partitioned']) await q(`VACUUM ANALYZE bench.${t}`);
}

const QUERIES = [
  {
    id: 'Q1', title: 'Journey of one batch (verify page, batch page)',
    sql: (t) => `SELECT * FROM bench.${t} WHERE batch_id = 4242 ORDER BY event_time`,
  },
  {
    id: 'Q2', title: 'Deliveries in one month (dashboard, daily scan window)',
    sql: (t) => `SELECT count(*) FROM bench.${t}
                 WHERE event_time >= '2026-11-01' AND event_time < '2026-12-01' AND event_type = 'DELIVERED'`,
  },
  {
    id: 'Q3', title: 'Weight-change check over one month (LAG window function)',
    sql: (t) => `SELECT count(*) FROM (
                   SELECT weight_kg, lag(weight_kg) OVER (PARTITION BY batch_id ORDER BY event_time) AS prev
                   FROM bench.${t} WHERE event_time >= '2026-11-01' AND event_time < '2026-12-01') x
                 WHERE prev IS NOT NULL AND abs(weight_kg - prev) / prev > 0.05`,
  },
];

/** Plan facts from EXPLAIN (ANALYZE, FORMAT JSON): time, scan types, tables touched. */
function planFacts(plan) {
  const scans = new Set();
  const relations = new Set();
  const walk = (node) => {
    if (/Scan/.test(node['Node Type'])) {
      scans.add(node['Node Type']);
      if (node['Relation Name']) relations.add(node['Relation Name']);
    }
    for (const child of node.Plans ?? []) walk(child);
  };
  walk(plan.Plan);
  return { ms: plan['Execution Time'], scans: [...scans], relations: [...relations] };
}

async function measure(sql) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const { rows } = await q(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
    runs.push(planFacts(rows[0]['QUERY PLAN'][0]));
  }
  runs.sort((a, b) => a.ms - b.ms);
  return runs[Math.floor(RUNS / 2)];
}

/** Removing the oldest month: DELETE rows vs DETACH a partition (rolled back afterwards). */
async function archiveTest() {
  const timed = async (sql) => {
    await q('BEGIN');
    const start = process.hrtime.bigint();
    await q(sql);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    await q('ROLLBACK');
    return ms;
  };
  return {
    del: await timed(`DELETE FROM bench.indexed WHERE event_time < '2026-02-01'`),
    detach: await timed('ALTER TABLE bench.partitioned DETACH PARTITION bench.partitioned_2026_01'),
  };
}

const ms = (x) => (x < 10 ? x.toFixed(2) : x < 100 ? x.toFixed(1) : Math.round(x).toString());
const scanText = (f) => `${f.scans.join(', ')}${f.relations.length > 1 ? ` on ${f.relations.length} tables` : ''}`;

try {
  await client.connect();
  console.log(`Building bench tables with ${ROWS.toLocaleString('en-IN')} events...`);
  const t0 = Date.now();
  await build();
  console.log(`  built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const results = [];
  for (const query of QUERIES) {
    const row = { ...query };
    for (const t of ['plain', 'indexed', 'partitioned']) row[t] = await measure(query.sql(t));
    results.push(row);
    console.log(`${query.id}  plain ${ms(row.plain.ms)} ms   indexed ${ms(row.indexed.ms)} ms   partitioned ${ms(row.partitioned.ms)} ms`);
  }
  const archive = await archiveTest();
  console.log(`Archive a month: DELETE ${ms(archive.del)} ms, DETACH PARTITION ${ms(archive.detach)} ms`);
  const sizes = (await q(`SELECT pg_size_pretty(pg_total_relation_size('bench.plain')) AS plain,
                                 pg_size_pretty(pg_total_relation_size('bench.indexed')) AS indexed`)).rows[0];
  const pg_version = (await q('SHOW server_version')).rows[0].server_version;

  const speedup = (a, b) => (a / b < 10 ? `${(a / b).toFixed(1)}x` : `${Math.round(a / b)}x`);
  const [q1, q2, q3] = results;
  const md = [
    '# Performance study: indexes and partitioning', '',
    `Generated by \`npm run bench\` on ${new Date().toISOString().slice(0, 10)} (PostgreSQL ${pg_version}).`,
    `Synthetic data: **${ROWS.toLocaleString('en-IN')} events** for ${BATCHES.toLocaleString('en-IN')} batches over one year,`,
    'loaded into three copies of an events table. Each query ran 5 times; the table shows the median',
    '`Execution Time` from `EXPLAIN (ANALYZE)`.', '',
    '| Table | What it has |', '|---|---|',
    '| plain | primary key only |',
    '| indexed | + B-tree on `(batch_id, event_time)` and on `event_time` (the real `batch_events` table has the first one) |',
    '| partitioned | `PARTITION BY RANGE (event_time)`, one partition per month, B-tree on `(batch_id, event_time)` in each |', '',
    '## Results', '',
    '| Query | plain | indexed | partitioned |', '|---|---|---|---|',
    ...results.map((r) => `| **${r.id}** ${r.title} | ${ms(r.plain.ms)} ms<br>${scanText(r.plain)} | ${ms(r.indexed.ms)} ms<br>${scanText(r.indexed)} | ${ms(r.partitioned.ms)} ms<br>${scanText(r.partitioned)} |`),
    `| **Archive** remove the oldest month | DELETE: ${ms(archive.del)} ms (on indexed) | | DETACH PARTITION: ${ms(archive.detach)} ms |`, '',
    '## What the numbers show', '',
    `- **Q1, one batch's journey:** the index turns a full table scan into an index lookup, **${speedup(q1.plain.ms, q1.indexed.ms)} faster**. This is the query behind every certificate check and batch page, which is why the real \`batch_events\` table has an index on \`(batch_id, event_time)\`. Partitioning does not help here: the query has no date filter, so all ${q1.partitioned.relations.length} monthly partitions are searched.`,
    `- **Q2 and Q3, one month of data:** partition pruning reads only the November partition (${q2.partitioned.relations.join(', ')}) instead of the whole year, **${speedup(q2.plain.ms, q2.partitioned.ms)} faster** than the plain table for Q2 and ${speedup(q3.plain.ms, q3.partitioned.ms)} for the window-function check. A separate index on \`event_time\` also helps (indexed column), but the partition is smaller to scan, sort and keep in memory.`,
    `- **Archiving:** dropping a month by \`DELETE\` touches every row and leaves dead rows for VACUUM; \`DETACH PARTITION\` is a catalog change that takes ${ms(archive.detach)} ms however big the month is. That matters for the audit log, which only ever grows.`,
    `- **Cost of indexes:** the indexed copy is ${sizes.indexed} on disk versus ${sizes.plain} for the plain one, and every insert must update the indexes. Index only what the application actually queries.`, '',
    '## Decision for AgriTrust', '',
    '- **Indexes:** the real schema indexes exactly the access paths used: `batch_events (batch_id, event_time)` for journeys, `certificates (cert_hash)` for reuse checks, `sales (batch_id)`, `batches (parent_batch_id)` for lot trees, and `audit_logs (entity_type, entity_id)` for case history.',
    '- **Partitioning: not yet.** With a few thousand events, every table fits in memory and partitioning would only add complexity (the primary key must include the date, and foreign keys to a partitioned table are harder). It pays off at millions of rows: `batch_events` and `audit_logs` by month would be the first candidates, mainly for fast archiving and month-window scans.',
    '- **Measure before changing:** `EXPLAIN (ANALYZE)` on the real query, as here, shows whether an index or a partition is actually used.', '',
  ].join('\n');
  await fs.writeFile(OUT, md);
  console.log(`Report written to ${OUT}`);
} catch (err) {
  console.error(`Benchmark failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await q('DROP SCHEMA IF EXISTS bench CASCADE').catch(() => {});
  await client.end();
}
