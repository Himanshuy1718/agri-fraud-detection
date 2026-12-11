// Request validation with Zod: bad input is rejected (422) before any SQL runs.
// The same schemas also generate the request-body docs on /docs.
import { z } from 'zod';

const role = z.enum(['FARMER', 'WAREHOUSE', 'INSPECTOR', 'TRANSPORTER', 'BUYER', 'ANALYST', 'ADMIN']);
const weight = z.number().positive().max(1_000_000);
const id = z.coerce.number().int().positive();
const lat = z.number().min(-90).max(90);
const lon = z.number().min(-180).max(180);
const when = z.iso.datetime({ offset: true }).transform((s) => new Date(s));

export const schemas = {
  login: z.object({
    email: z.email(),
    password: z.string().min(1).max(200),
  }),

  userCreate: z.object({
    name: z.string().trim().min(1).max(100),
    email: z.email(),
    password: z.string().min(8).max(200),
    role,
  }),

  // Self sign-up: only farmers and buyers; everyone else is created by an admin
  signup: z.object({
    name: z.string().trim().min(2).max(100),
    email: z.email(),
    password: z.string().min(8, 'Use at least 8 characters').max(200),
    role: z.enum(['FARMER', 'BUYER'], { error: 'You can sign up as a farmer or a buyer only' }),
    phone: z.string().trim().regex(/^\+?[0-9][0-9 -]{8,16}[0-9]$/, 'Enter a valid phone number'),
    note: z.string().trim().max(500).optional(),
  }),

  passwordChange: z.object({
    current_password: z.string().min(1).max(200),
    new_password: z.string().min(8, 'Use at least 8 characters').max(200),
  }),

  passwordReset: z.object({
    temporary_password: z.string().min(8, 'Use at least 8 characters').max(200),
  }),

  userReview: z.object({
    decision: z.enum(['APPROVE', 'REJECT']),
    note: z.string().trim().max(500).optional(),
  }).refine((b) => b.decision === 'APPROVE' || (b.note?.length ?? 0) >= 5,
    { message: 'Give a reason (at least 5 characters) when rejecting', path: ['note'] }),

  locationCreate: z.object({
    name: z.string().trim().min(1).max(150),
    type: z.enum(['WAREHOUSE', 'MARKET', 'COLLECTION']),
    lat,
    lon,
    managed_by: id.nullish(),
  }),

  farmCreate: z.object({
    name: z.string().trim().min(1).max(150),
    lat,
    lon,
    acreage_ha: z.number().positive().max(100_000),
  }),

  farmCrop: z.object({
    crop_type: z.string().trim().min(1).max(50),
    area_ha: z.number().positive().max(100_000),
  }),

  batchCreate: z.object({
    farm_id: id,
    crop_type: z.string().trim().min(1).max(50),
    initial_weight_kg: weight,
    harvest_date: z.iso.date(),
  }),

  saleCreate: z.object({
    quantity_kg: weight.nullish(), // default: everything that is left
    location_id: id,
    sold_at: when.nullish(), // default: now
    note: z.string().max(500).nullish(),
  }),

  recallCreate: z.object({
    reason: z.string().trim().min(10, 'Explain the reason (at least 10 characters)').max(500),
  }),

  eventCreate: z.object({
    event_type: z.enum(['STORED_IN', 'STORED_OUT', 'PICKED_UP']), // purchases: POST /batches/:id/sales
    location_id: id,
    weight_kg: weight.nullish(),
    event_time: when.nullish(), // default: now
    note: z.string().max(500).nullish(),
  }),

  shipmentCreate: z.object({
    batch_id: id,
    to_location_id: id,
    from_location_id: id.nullish(), // default: where the batch currently is
    weight_kg: weight,
    shipped_at: when.nullish(), // default: now
  }),

  shipmentDeliver: z.object({
    weight_kg: weight,
    delivered_at: when.nullish(), // default: now
  }),

  certificateIssue: z.object({
    batch_id: id,
    grade: z.enum(['A', 'B', 'C']),
    valid_days: z.coerce.number().int().min(1).max(730).default(180),
  }),

  // Query strings (always arrive as text)
  batchQuery: z.object({
    status: z.enum(['CREATED', 'IN_STORAGE', 'IN_TRANSIT', 'DELIVERED', 'SOLD', 'FLAGGED']).optional(),
    crop_type: z.string().max(50).optional(),
    farm_id: id.optional(),
    q: z.string().max(50).optional(),
    include_lots: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  }),
  idParam: id,

  flagQuery: z.object({
    status: z.enum(['NEW', 'IN_CASE', 'DISMISSED', 'CONFIRMED', 'OPEN']).optional(), // OPEN = NEW or IN_CASE
    severity: z.enum(['LOW', 'MED', 'HIGH']).optional(),
    rule: z.string().max(40).optional(),
    batch_id: id.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  }),

  caseOpen: z.object({
    flag_id: id,
    assign_to_me: z.boolean().default(true),
  }),

  caseAssign: z.object({ assigned_to: id }),

  caseNote: z.object({ note: z.string().trim().min(1).max(5000) }),

  caseDecision: z.object({
    decision: z.enum(['FRAUD', 'NOT_FRAUD']),
    note: z.string().trim().min(5).max(5000), // every decision must be explained
    // FRAUD only: which certificates to revoke (default: every certificate in the evidence)
    revoke_certificate_ids: z.array(id).optional(),
  }),

  caseQuery: z.object({
    status: z.enum(['OPEN', 'ASSIGNED', 'INVESTIGATING', 'CLOSED', 'ACTIVE']).optional(), // ACTIVE = not closed
    mine: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  }),

  auditQuery: z.object({
    entity_type: z.string().max(50).optional(),
    entity_id: z.string().max(100).optional(),
    action: z.string().max(50).optional(),
    actor_id: id.optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    offset: z.coerce.number().int().min(0).default(0),
  }),

  ruleUpdate: z.object({
    enabled: z.boolean().optional(),
    threshold: z.record(z.string(), z.number()).optional(),
  }).refine((b) => b.enabled !== undefined || b.threshold !== undefined, 'Send enabled and/or threshold'),
};
