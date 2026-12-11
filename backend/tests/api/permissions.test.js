// Role-permission matrix: for every protected endpoint, exactly the listed roles get
// past the role check (an admin always may); every other role gets 403.
// Allowed roles may still get 404/422 here: the requests use a non-existent id or an
// empty body on purpose, so nothing is changed. What matters is "not 403".
import { beforeAll, describe, expect, it } from 'vitest';
import { api, loginAs } from './helpers.js';

const ROLES = ['FARMER', 'WAREHOUSE', 'TRANSPORTER', 'INSPECTOR', 'BUYER', 'ANALYST', 'ADMIN'];
const ALL = ROLES.filter((r) => r !== 'ADMIN');
const NONE = 999999; // no such record

// [method, path, roles allowed besides ADMIN]
const MATRIX = [
  ['post', '/farms', ['FARMER']],
  ['put', `/farms/${NONE}/crops`, ['FARMER']],
  ['get', '/farms', ALL],
  ['post', '/batches', ['FARMER']],
  ['get', '/batches', ALL],
  ['post', `/batches/${NONE}/sales`, ['BUYER']],
  ['get', '/sales/mine', ['BUYER']],
  ['get', `/batches/${NONE}/trace`, ['ANALYST']],
  ['post', `/batches/${NONE}/recall`, ['ANALYST']],
  ['get', '/recalls', ['ANALYST']],
  ['get', `/batches/${NONE}/qr`, ['BUYER', 'FARMER', 'ANALYST']],
  ['post', '/shipments', ['TRANSPORTER']],
  ['post', `/shipments/${NONE}/deliver`, ['TRANSPORTER']],
  ['post', '/certificates', ['INSPECTOR']],
  ['post', '/certificates/generate', ['INSPECTOR']],
  ['get', '/certificates', ['INSPECTOR', 'ANALYST', 'FARMER', 'BUYER']],
  ['get', `/certificates/${NONE}/qr`, ['INSPECTOR', 'FARMER', 'ANALYST']],
  ['get', `/certificates/${NONE}/file`, ['INSPECTOR', 'FARMER', 'ANALYST']],
  ['get', '/fraud/flags', ['ANALYST']],
  ['get', '/fraud/stats', ['ANALYST']],
  ['get', '/fraud/rules', ['ANALYST']],
  ['patch', '/fraud/rules/CERT_REUSE', []],
  ['post', '/cases', ['ANALYST']],
  ['get', '/cases', ['ANALYST']],
  ['post', `/cases/${NONE}/decision`, ['ANALYST']],
  ['get', '/audit', []],
  ['get', '/audit/verify', []],
  ['get', '/admin/users', []],
  ['post', '/admin/users', []],
  ['post', `/admin/users/${NONE}/reset-password`, []],
  ['post', `/admin/users/${NONE}/review`, []],
  ['post', '/admin/locations', []],
];

const tokens = {};
beforeAll(async () => {
  for (const role of ROLES) tokens[role] = (await loginAs(role)).auth;
});

describe('role permissions', () => {
  it.each(MATRIX)('%s %s', async (method, path, allowed) => {
    const results = {};
    for (const role of ROLES) results[role] = (await api()[method](path).set(tokens[role]).send({})).status;

    const expected = Object.fromEntries(ROLES.map((r) => [r, r === 'ADMIN' || allowed.includes(r) ? 'allowed' : 403]));
    const actual = Object.fromEntries(ROLES.map((r) => [r, results[r] === 403 ? 403 : 'allowed']));
    expect(actual).toEqual(expected);
    // and nobody hit a server error
    expect(Object.values(results).filter((s) => s >= 500)).toEqual([]);
  });

  it('public endpoints need no login, protected ones answer 401 without a token', async () => {
    expect((await api().get('/health')).status).toBe(200);
    expect((await api().get(`/verify/${NONE}?sig=x`)).status).not.toBe(401);
    for (const [method, path] of MATRIX) expect((await api()[method](path).send({})).status).toBe(401);
  });
});
