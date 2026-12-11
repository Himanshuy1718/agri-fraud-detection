// Admin: search the tamper-evident audit log and check its hash chain.
import { useState } from 'react'
import { api, qs } from '../api/client'
import { Alert, Button, Card, Field, Input, Page, Select, Table, fmtDateTime, useAction, useLoad } from '../components/ui'

const TABLES = ['users', 'farms', 'farm_crops', 'batches', 'batch_events', 'shipments', 'certificates', 'fraud_flags', 'fraud_rules', 'cases', 'case_notes', 'locations']
const ACTIONS = ['INSERT', 'UPDATE', 'DELETE', 'LOGIN', 'LOGIN_FAILED', 'SIGNUP', 'PASSWORD_CHANGED', 'PASSWORD_CHANGE_FAILED', 'PASSWORD_RESET', 'VERIFY', 'FRAUD_SCAN', 'RULE_UPDATE']
const PAGE = 50

function ChainBadge() {
  const act = useAction()
  const [result, setResult] = useState(null)
  const check = async () => setResult(await act.run(() => api.get('/audit/verify')))
  return (
    <Card title="Tamper check">
      <p className="mb-3 text-sm text-slate-600">
        Every row stores the SHA-256 hash of the previous row. Recomputing the chain shows whether anyone edited or deleted a row directly in the database.
      </p>
      <Button onClick={check} busy={act.busy}>Verify the hash chain</Button>
      <div className="mt-3">
        <Alert>{act.error}</Alert>
        {result && (
          <div className={`flex items-center gap-3 rounded-lg border-2 px-4 py-3 ${result.is_valid ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-red-300 bg-red-50 text-red-900'}`}>
            <span className={`flex h-9 w-9 items-center justify-center rounded-full text-lg font-bold text-white ${result.is_valid ? 'bg-emerald-600' : 'bg-red-600'}`}>{result.is_valid ? '✓' : '✕'}</span>
            <span className="text-sm font-semibold">{result.message}</span>
          </div>
        )}
      </div>
    </Card>
  )
}

function Change({ row }) {
  const { old_value: before, new_value: after } = row
  if (!before && !after) return null
  // For updates, show only the fields that changed
  const keys = Object.keys({ ...before, ...after }).filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]))
  return (
    <div className="mt-1 space-y-0.5 font-mono text-[11px] text-slate-600">
      {keys.slice(0, 8).map((k) => (
        <div key={k} className="truncate">
          {k}: {before && <span className="text-red-700 line-through">{JSON.stringify(before[k])}</span>} {after && <span className="text-emerald-800">{JSON.stringify(after[k])}</span>}
        </div>
      ))}
      {keys.length > 8 && <div>… {keys.length - 8} more fields</div>}
    </div>
  )
}

export default function AuditPage() {
  const [f, setF] = useState({ entity_type: '', action: '', entity_id: '', actor_id: '' })
  const [applied, setApplied] = useState(f)
  const [offset, setOffset] = useState(0)
  const [open, setOpen] = useState(null)
  const log = useLoad(() => api.get(`/audit${qs({ ...applied, limit: PAGE, offset })}`), [applied, offset])
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })

  return (
    <Page title="Audit log" subtitle="Every change, login and verification, recorded by database triggers. Rows cannot be edited or deleted.">
      <ChainBadge />
      <Card title={`Entries${log.data ? ` (${log.data.total.toLocaleString('en-IN')})` : ''}`}>
        <form onSubmit={(e) => { e.preventDefault(); setApplied(f); setOffset(0) }} className="mb-4 grid gap-3 sm:grid-cols-5">
          <Field label="Table"><Select value={f.entity_type} onChange={set('entity_type')} placeholder="All" options={TABLES.map((v) => ({ value: v, label: v }))} /></Field>
          <Field label="Action"><Select value={f.action} onChange={set('action')} placeholder="All" options={ACTIONS.map((v) => ({ value: v, label: v }))} /></Field>
          <Field label="Record id"><Input value={f.entity_id} onChange={set('entity_id')} placeholder="e.g. 94" /></Field>
          <Field label="User id"><Input value={f.actor_id} onChange={set('actor_id')} placeholder="e.g. 2" /></Field>
          <div className="flex items-end"><Button type="submit" className="w-full">Search</Button></div>
        </form>
        <Alert>{log.error?.message}</Alert>
        <Table
          rows={log.data?.items}
          onRowClick={(r) => setOpen(open === r.id ? null : r.id)}
          columns={[
            { key: 'id', label: '#', render: (r) => <span className="text-slate-500">{r.id}</span> },
            { key: 'created_at', label: 'When', render: (r) => fmtDateTime(r.created_at) },
            { key: 'actor', label: 'Who', render: (r) => (r.actor ? <>{r.actor} <span className="text-xs text-slate-500">({r.actor_role?.toLowerCase()})</span></> : <span className="text-slate-400">system</span>) },
            { key: 'action', label: 'Action', render: (r) => <span className="font-semibold">{r.action}</span> },
            {
              key: 'entity', label: 'What',
              render: (r) => (
                <div>
                  {r.entity_type}{r.entity_id && ` #${r.entity_id}`}
                  {open === r.id && <Change row={r} />}
                </div>
              ),
            },
            { key: 'ip', label: 'IP', render: (r) => <span className="text-xs text-slate-500">{r.ip ?? '–'}</span> },
            { key: 'row_hash', label: 'Hash', render: (r) => <span className="font-mono text-xs text-slate-500" title={r.row_hash}>{r.row_hash.slice(0, 10)}…</span> },
          ]}
        />
        {log.data && log.data.total > PAGE && (
          <div className="mt-4 flex items-center justify-between text-sm">
            <span className="text-slate-500">{offset + 1}–{Math.min(offset + PAGE, log.data.total)} of {log.data.total}. Click a row to see what changed.</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Newer</Button>
              <Button variant="secondary" disabled={offset + PAGE >= log.data.total} onClick={() => setOffset(offset + PAGE)}>Older</Button>
            </div>
          </div>
        )}
      </Card>
    </Page>
  )
}
