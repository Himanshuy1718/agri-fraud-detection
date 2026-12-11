// The API description shown on /docs (Swagger UI).
// Request-body schemas are generated from the same Zod schemas the routes use,
// so the docs can never drift from the real validation rules.
import { z } from 'zod';
import { schemas } from './schemas.js';

const json = (schema, example) => ({
  required: true,
  content: { 'application/json': { schema: z.toJSONSchema(schema, { io: 'input' }), ...(example && { example }) } },
});
const multipart = (properties, required) => ({
  required: true,
  content: { 'multipart/form-data': { schema: { type: 'object', properties, required } } },
});
const pdf = { type: 'string', format: 'binary', description: 'PDF file' };
const idParam = (name = 'id') => ({ name, in: 'path', required: true, schema: { type: 'integer' } });
const queryParam = (name, schema, description) => ({ name, in: 'query', required: false, schema, description });

// [method, path, tag, summary, extras]
const ROUTES = [
  ['get', '/health', 'health', 'Liveness check (reports database state)', { public: true }],
  ['post', '/auth/login', 'auth', 'Log in: returns a token. Copy access_token into Authorize.', { public: true, body: json(schemas.login, { email: 'inspector1@agritrust.demo', password: 'demo1234' }) }],
  ['get', '/auth/me', 'auth', 'The logged-in user'],

  ['post', '/auth/change-password', 'auth', 'Change your own password (returns a new token; other sessions end)',
    { body: json(schemas.passwordChange, { current_password: 'demo1234', new_password: 'my-new-password' }) }],
  ['post', '/auth/signup', 'auth', 'Farmer or buyer requests an account (stays PENDING until an admin approves)', { public: true,
    body: json(schemas.signup, { name: 'Meena Patil', email: 'meena@example.com', password: 'choose-a-password', role: 'FARMER', phone: '+91 98765 43210', note: 'Onion farmer, Lasalgaon, 3 ha' }) }],
  ['get', '/admin/users', 'admin', 'List users (admin); status=PENDING for sign-ups waiting for approval',
    { params: [queryParam('role', { type: 'string' }), queryParam('status', { type: 'string', enum: ['PENDING', 'ACTIVE', 'REJECTED'] })] }],
  ['post', '/admin/users/{id}/reset-password', 'admin', 'Set a temporary password; the user must change it at next login (admin)',
    { body: json(schemas.passwordReset, { temporary_password: 'temp-pass-2026' }) }],
  ['post', '/admin/users/{id}/review', 'admin', 'Approve or reject a sign-up (admin)',
    { body: json(schemas.userReview, { decision: 'APPROVE', note: 'Land record checked' }) }],
  ['post', '/admin/users', 'admin', 'Create a user (admin)', { body: json(schemas.userCreate) }],
  ['patch', '/admin/users/{id}/active', 'admin', 'Activate or deactivate a user (admin)',
    { params: [idParam()], body: json(z.object({ active: z.boolean() })) }],
  ['post', '/admin/locations', 'admin', 'Add a warehouse, market or collection centre (admin)', { body: json(schemas.locationCreate) }],

  ['get', '/locations', 'reference', 'List places', { params: [queryParam('type', { type: 'string', enum: ['FARM', 'WAREHOUSE', 'MARKET', 'COLLECTION'] })] }],
  ['get', '/crops', 'reference', 'List crops and their limits'],
  ['get', '/signing-key', 'reference', 'Public key that signs certificates', { public: true }],

  ['get', '/farms', 'farms', 'List farms (farmers see only their own, via RLS)'],
  ['post', '/farms', 'farms', 'Register a farm (farmer)', { body: json(schemas.farmCreate) }],
  ['get', '/farms/{id}', 'farms', 'One farm', { params: [idParam()] }],
  ['put', '/farms/{id}/crops', 'farms', 'Set the land (hectares) used for a crop (farmer)', { params: [idParam()], body: json(schemas.farmCrop) }],

  ['get', '/batches', 'batches', 'List batches (filtered by RLS)', {
    params: [queryParam('status', { type: 'string' }), queryParam('crop_type', { type: 'string' }),
      queryParam('farm_id', { type: 'integer' }), queryParam('q', { type: 'string' }, 'Search batch code'),
      queryParam('include_lots', { type: 'boolean' }, 'Also list lots bought from batches (hidden by default)'),
      queryParam('limit', { type: 'integer', default: 50 }), queryParam('offset', { type: 'integer', default: 0 })],
  }],
  ['post', '/batches', 'batches', 'Create a batch (farmer)', { body: json(schemas.batchCreate) }],
  ['get', '/batches/{id}', 'batches', 'Batch details: journey, stock (weighed / sold / left), sales, parent and lots, recall', { params: [idParam()] }],
  ['post', '/batches/{id}/events', 'batches', 'Record an event (warehouse: STORED_IN/OUT, transporter: PICKED_UP)',
    { params: [idParam()], body: json(schemas.eventCreate) }],
  ['get', '/batches/{id}/qr', 'batches', 'QR code PNG for a batch or lot (opens the public lot page)', { params: [idParam()] }],

  ['post', '/batches/{id}/sales', 'sales', 'Buy some or all of a delivered batch or lot (buyer). Creates a lot of your own; selling more than the batch held raises OVERSOLD',
    { params: [idParam()], body: json(schemas.saleCreate, { quantity_kg: 500, location_id: 14, note: 'For my Dadar shop' }) }],
  ['get', '/sales/mine', 'sales', 'My purchases and the lots they became (buyer)'],

  ['get', '/batches/{id}/trace', 'trace & recall', 'Tree of every lot made from the harvest, and who holds them (analyst)', { params: [idParam()] }],
  ['post', '/batches/{id}/recall', 'trace & recall', 'Recall a batch or lot and everything made from it; holders are notified (analyst)',
    { params: [idParam()], body: json(schemas.recallCreate, { reason: 'Lab test found pesticide residue above the legal limit' }) }],
  ['get', '/recalls', 'trace & recall', 'All recalls (analyst)'],

  ['get', '/live', 'live', 'Server-Sent Events stream: HIGH fraud flags (analysts) and your notifications. Swagger cannot show a stream; use curl -N'],
  ['get', '/notifications', 'live', 'Your notifications (recalls, revoked certificates of produce you bought)'],
  ['post', '/notifications/read-all', 'live', 'Mark all your notifications read'],
  ['post', '/notifications/{id}/read', 'live', 'Mark one notification read', { params: [idParam()] }],

  ['get', '/shipments', 'shipments', 'List shipments (transporters see their own)', { params: [queryParam('open_only', { type: 'boolean' })] }],
  ['post', '/shipments', 'shipments', 'Start a shipment (transporter)', { body: json(schemas.shipmentCreate) }],
  ['post', '/shipments/{id}/deliver', 'shipments', 'Mark a shipment as arrived (transporter)', { params: [idParam()], body: json(schemas.shipmentDeliver) }],

  ['post', '/certificates', 'certificates', 'Issue a certificate: upload the PDF for a batch (inspector)', {
    body: multipart({ batch_id: { type: 'integer' }, grade: { type: 'string', enum: ['A', 'B', 'C'] },
      valid_days: { type: 'integer', default: 180 }, file: pdf }, ['batch_id', 'grade', 'file']),
  }],
  ['post', '/certificates/generate', 'certificates',
    'Issue a certificate: the system GENERATES the PDF, with the QR code printed on it (inspector). Then open file_url.',
    { body: json(schemas.certificateIssue, { batch_id: 100, grade: 'A', valid_days: 180 }) }],
  ['get', '/certificates', 'certificates', 'List certificates', { params: [queryParam('batch_id', { type: 'integer' }), queryParam('mine', { type: 'boolean' })] }],
  ['get', '/certificates/{id}', 'certificates', 'One certificate (includes verify_url)', { params: [idParam()] }],
  ['get', '/certificates/{id}/qr', 'certificates', 'QR code PNG that opens the public verify page', { params: [idParam()] }],
  ['get', '/certificates/{id}/file', 'certificates', 'Download the certificate PDF', { params: [idParam()] }],

  ['get', '/verify/{id}', 'public verification', 'Verify a certificate (what the QR code opens)',
    { public: true, params: [idParam(), queryParam('sig', { type: 'string' }, 'Token from the QR link')] }],
  ['get', '/verify/lot/{id}', 'public verification', 'Verify a lot (what a lot QR code opens): chain back to the farm, certificates, recalls',
    { public: true, params: [idParam(), queryParam('sig', { type: 'string' }, 'Token from the lot QR link')] }],
  ['post', '/verify/{id}/file', 'public verification', 'Verify AND check that your PDF copy is the original', {
    public: true, params: [idParam(), queryParam('sig', { type: 'string' })], body: multipart({ file: pdf }, ['file']),
  }],

  ['get', '/fraud/flags', 'fraud', 'List fraud flags, worst first (analyst). Log in as analyst1@agritrust.demo', {
    params: [
      queryParam('status', { type: 'string', enum: ['OPEN', 'NEW', 'IN_CASE', 'DISMISSED', 'CONFIRMED'] }),
      queryParam('severity', { type: 'string', enum: ['LOW', 'MED', 'HIGH'] }),
      queryParam('rule', { type: 'string', enum: ['CERT_REUSE', 'DOUBLE_DELIVERY', 'IMPOSSIBLE_TRAVEL', 'WEIGHT_ANOMALY', 'INSPECTOR_BIAS', 'MASS_BALANCE', 'ML_ANOMALY'] }),
      queryParam('batch_id', { type: 'integer' }),
      queryParam('limit', { type: 'integer', default: 50 }),
      queryParam('offset', { type: 'integer', default: 0 }),
    ],
  }],
  ['get', '/fraud/flags/{id}', 'fraud', 'One flag with its evidence and batches', { params: [idParam()] }],
  ['get', '/fraud/stats', 'fraud', 'Dashboard numbers: open flags by severity and rule, daily trend'],
  ['get', '/fraud/rules', 'fraud', 'The fraud rules, their thresholds and open flag counts'],
  ['patch', '/fraud/rules/{code}', 'fraud', 'Turn a rule on/off or change its thresholds (admin)', {
    params: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' }, example: 'IMPOSSIBLE_TRAVEL' }],
    body: json(schemas.ruleUpdate, { threshold: { max_speed_kmph: 70 } }),
  }],
  ['post', '/fraud/scan', 'fraud', 'Run the full fraud scan now (normally a daily job)'],
  ['get', '/fraud/report', 'fraud', 'Accuracy against the planted fraud: precision and recall per rule'],

  ['post', '/cases', 'cases', 'Open an investigation case from a NEW flag (analyst). Assigned to you by default', {
    body: json(schemas.caseOpen, { flag_id: 1, assign_to_me: true }),
  }],
  ['get', '/cases', 'cases', 'List cases: open ones first, worst first', {
    params: [
      queryParam('status', { type: 'string', enum: ['ACTIVE', 'OPEN', 'ASSIGNED', 'INVESTIGATING', 'CLOSED'] }),
      queryParam('mine', { type: 'boolean' }, 'Only cases assigned to me'),
      queryParam('limit', { type: 'integer', default: 50 }),
      queryParam('offset', { type: 'integer', default: 0 }),
    ],
  }],
  ['get', '/cases/analysts', 'cases', 'Analysts a case can be assigned to'],
  ['get', '/cases/{id}', 'cases', 'Case file: evidence, batch journeys (suspicious events marked), certificates, notes, history', { params: [idParam()] }],
  ['patch', '/cases/{id}', 'cases', 'Assign or reassign the case to an analyst', {
    params: [idParam()], body: json(schemas.caseAssign, { assigned_to: 3 }),
  }],
  ['post', '/cases/{id}/notes', 'cases', 'Add an investigation note', {
    params: [idParam()], body: json(schemas.caseNote, { note: 'Called the market: the batch never arrived there.' }),
  }],
  ['post', '/cases/{id}/decision', 'cases', 'Close the case: FRAUD revokes the certificates and flags the batches; NOT_FRAUD dismisses the flag', {
    params: [idParam()],
    body: json(schemas.caseDecision, { decision: 'FRAUD', note: 'Same certificate file used on two different batches.' }),
  }],

  ['get', '/audit', 'audit', 'Search the audit log, newest first (admin). Log in as admin@agritrust.demo', {
    params: [
      queryParam('entity_type', { type: 'string' }, 'Table name, e.g. certificates, cases, users'),
      queryParam('entity_id', { type: 'string' }),
      queryParam('action', { type: 'string' }, 'INSERT, UPDATE, LOGIN, LOGIN_FAILED, VERIFY, FRAUD_SCAN...'),
      queryParam('actor_id', { type: 'integer' }),
      queryParam('from', { type: 'string', format: 'date-time' }),
      queryParam('to', { type: 'string', format: 'date-time' }),
      queryParam('limit', { type: 'integer', default: 100 }),
      queryParam('offset', { type: 'integer', default: 0 }),
    ],
  }],
  ['get', '/audit/verify', 'audit', 'Check the hash chain: has anyone tampered with the audit log?'],
  ['get', '/audit/summary', 'audit', 'Audit entries counted by table and action'],
];

export function buildOpenApi() {
  const paths = {};
  for (const [method, path, tag, summary, extra = {}] of ROUTES) {
    paths[path] ??= {};
    paths[path][method] = {
      tags: [tag],
      summary,
      ...(extra.params && { parameters: extra.params }),
      ...(extra.body && { requestBody: extra.body }),
      ...(extra.public ? { security: [] } : {}),
      responses: { 200: { description: 'OK' } },
    };
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'AgriTrust API',
      version: '0.3.0',
      description:
        'Certificate fraud detection & investigation platform (ADBMS Project 6).\n\n'
        + '1. Call **POST /auth/login** with a demo account, e.g. `inspector1@agritrust.demo` / `demo1234`.\n'
        + '2. Copy `access_token`, click **Authorize**, paste it.\n'
        + '3. Try the other endpoints.',
    },
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    security: [{ bearerAuth: [] }],
    paths,
  };
}
