// Analyst: the case file. Evidence, the batches' journeys (suspicious steps in red), certificates,
// notes, history, and the decision.
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth'
import Timeline from '../components/Timeline'
import { Alert, Button, Card, Field, Loading, Page, Select, StatusBadge, Table, Textarea, cap, fmtDate, fmtDateTime, fmtKg, useAction, useLoad } from '../components/ui'

function Evidence({ evidence }) {
  const { summary, fingerprint: _f, batch_ids: _b, batch_codes: _c, ...facts } = evidence
  return (
    <>
      <p className="font-medium text-slate-800">{summary}</p>
      <div className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        {Object.entries(facts).map(([k, v]) => (
          <div key={k} className="flex gap-2"><span className="w-40 shrink-0 text-slate-500">{k.replaceAll('_', ' ')}</span><span className="break-all font-mono">{Array.isArray(v) ? v.join(', ') : String(v)}</span></div>
        ))}
      </div>
    </>
  )
}

function Assign({ c, onDone }) {
  const analysts = useLoad(() => api.get('/cases/analysts'))
  const { user } = useAuth()
  const [to, setTo] = useState('')
  const act = useAction()
  const assign = async (id) => { if (await act.run(() => api.patch(`/cases/${c.id}`, { assigned_to: Number(id) }))) onDone() }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        {c.assigned_to !== user.id && <Button onClick={() => assign(user.id)} busy={act.busy}>Assign to me</Button>}
        {analysts.data?.length > 0 && (
          <>
            <div className="min-w-48"><Select value={to} onChange={(e) => setTo(e.target.value)} placeholder="Or choose an analyst…" options={analysts.data.map((a) => ({ value: a.id, label: a.name }))} /></div>
            <Button variant="secondary" disabled={!to} onClick={() => assign(to)}>Assign</Button>
          </>
        )}
      </div>
      {act.error && <p className="text-sm text-red-700">{act.error}</p>}
    </div>
  )
}

function Decide({ c, onDone }) {
  const [decision, setDecision] = useState('FRAUD')
  const [note, setNote] = useState('')
  const evidenceCerts = (c.evidence.certificate_ids ?? []).map(Number)
  const [revoke, setRevoke] = useState(evidenceCerts)
  const act = useAction()
  const submit = async (e) => {
    e.preventDefault()
    const body = { decision, note, ...(decision === 'FRAUD' && evidenceCerts.length ? { revoke_certificate_ids: revoke } : {}) }
    if (await act.run(() => api.post(`/cases/${c.id}/decision`, body))) onDone()
  }
  const toggle = (id) => setRevoke(revoke.includes(id) ? revoke.filter((x) => x !== id) : [...revoke, id])
  return (
    <form onSubmit={submit} className="space-y-3">
      <Alert>{act.error}</Alert>
      <div className="grid grid-cols-2 gap-2">
        {[['FRAUD', 'Fraud', 'border-red-500 bg-red-50 text-red-800'], ['NOT_FRAUD', 'Not fraud', 'border-emerald-500 bg-emerald-50 text-emerald-800']].map(([v, label, active]) => (
          <button type="button" key={v} onClick={() => setDecision(v)}
            className={`rounded-lg border-2 px-3 py-2 text-sm font-semibold ${decision === v ? active : 'border-slate-200 text-slate-600'}`}>{label}</button>
        ))}
      </div>
      {decision === 'FRAUD' && evidenceCerts.length > 0 && (
        <div className="text-sm">
          <p className="mb-1 font-medium text-slate-700">Revoke these certificates</p>
          <p className="mb-2 text-xs text-slate-500">With a reused certificate, the original may be genuine: untick it to revoke only the copies.</p>
          {c.certificates.filter((x) => evidenceCerts.includes(x.id)).map((x) => (
            <label key={x.id} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" checked={revoke.includes(x.id)} onChange={() => toggle(x.id)} />
              #{x.id} on {x.batch_code}, issued {fmtDate(x.issued_at)} by {x.inspector}
            </label>
          ))}
        </div>
      )}
      <p className="text-xs text-slate-500">
        {decision === 'FRAUD' ? 'Confirms the flag, revokes the ticked certificates (buyers then see INVALID) and flags the batches.' : 'Dismisses the flag. It will not be raised again unless new evidence appears.'}
      </p>
      <Field label="Reason (required)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} minLength={5} required /></Field>
      <Button type="submit" variant={decision === 'FRAUD' ? 'danger' : 'primary'} busy={act.busy}>Close case as {decision.replace('_', ' ')}</Button>
    </form>
  )
}

function Notes({ c, onDone }) {
  const [note, setNote] = useState('')
  const act = useAction()
  const add = async (e) => {
    e.preventDefault()
    if (await act.run(() => api.post(`/cases/${c.id}/notes`, { note }))) { setNote(''); onDone() }
  }
  return (
    <div className="space-y-3">
      {c.notes.length === 0 && <p className="text-sm text-slate-500">No notes yet.</p>}
      {c.notes.map((n) => (
        <div key={n.id} className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
          <div className="text-xs text-slate-500">{n.author} · {fmtDateTime(n.created_at)}</div>
          <div className="mt-0.5 whitespace-pre-wrap">{n.note}</div>
        </div>
      ))}
      {c.status !== 'CLOSED' && (
        <form onSubmit={add} className="space-y-2">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you find? Who did you call?" required />
          <Button type="submit" variant="secondary" busy={act.busy}>Add note</Button>
          {act.error && <p className="text-sm text-red-700">{act.error}</p>}
        </form>
      )}
    </div>
  )
}

export default function CasePage() {
  const { id } = useParams()
  const { user } = useAuth()
  const res = useLoad(() => api.get(`/cases/${id}`), [id])
  if (res.loading && !res.data) return <Loading />
  if (res.error) return <Page title="Case"><Alert>{res.error.message}</Alert></Page>
  const c = res.data
  const canDecide = c.status !== 'CLOSED' && c.status !== 'OPEN' && (c.assigned_to === user.id || user.role === 'ADMIN')

  return (
    <Page
      title={`Case #${c.id}: ${c.rule_name}`}
      subtitle={`Opened by ${c.opened_by_name} on ${fmtDateTime(c.opened_at)} · assigned to ${c.assigned_to_name ?? 'nobody'}`}
      actions={<div className="flex gap-2"><StatusBadge value={c.severity} /><StatusBadge value={c.status} />{c.decision && <StatusBadge value={c.decision} />}</div>}
    >
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card title={`Evidence · score ${c.score}/100`}><Evidence evidence={c.evidence} /></Card>

          {c.batches.map((b) => (
            <Card key={b.id} title={<span>Batch <Link to={`/batches/${b.id}`} className="text-emerald-700 hover:underline">{b.batch_code}</Link></span>} actions={<StatusBadge value={b.status} />}>
              <p className="mb-4 text-sm text-slate-600">{cap(b.crop_type)} · {fmtKg(b.initial_weight_kg)} · harvested {fmtDate(b.harvest_date)} · {b.farm} ({b.farmer})</p>
              <Timeline events={b.timeline} />
            </Card>
          ))}

          {c.certificates.length > 0 && (
            <Card title="Certificates">
              <Table
                rows={c.certificates}
                rowClass={(x) => ((c.evidence.certificate_ids ?? []).map(Number).includes(x.id) ? 'bg-amber-50' : '')}
                columns={[
                  { key: 'id', label: 'No.', render: (x) => `#${x.id}` },
                  { key: 'batch_code', label: 'Batch' },
                  { key: 'grade', label: 'Grade' },
                  { key: 'inspector', label: 'Inspector' },
                  { key: 'issued_at', label: 'Issued', render: (x) => fmtDate(x.issued_at) },
                  { key: 'cert_hash', label: 'Fingerprint (SHA-256)', render: (x) => <span className="font-mono text-xs">{x.cert_hash.slice(0, 16)}…</span> },
                  { key: 'status', label: 'Status', render: (x) => <StatusBadge value={x.status} /> },
                ]}
              />
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          {c.status !== 'CLOSED' && (
            <Card title="Assignment"><Assign c={c} onDone={res.reload} /></Card>
          )}
          {canDecide && <Card title="Decision"><Decide c={c} onDone={res.reload} /></Card>}
          {c.status === 'CLOSED' && (
            <Alert kind={c.decision === 'FRAUD' ? 'error' : 'success'}>
              Closed as <b>{c.decision.replace('_', ' ')}</b> on {fmtDateTime(c.closed_at)}. The flag is {c.flag_status.toLowerCase()}.
            </Alert>
          )}
          <Card title="Notes"><Notes c={c} onDone={res.reload} /></Card>
          <Card title="History (from the audit log)">
            <ol className="space-y-2 text-xs">
              {c.history.map((h) => (
                <li key={h.id} className="flex gap-2">
                  <span className="w-24 shrink-0 text-slate-500">{fmtDateTime(h.created_at)}</span>
                  <span>
                    <b>{h.actor}</b> {h.action.toLowerCase()} {h.entity_type.replace('_', ' ')}
                    {h.new_status && <> → <StatusBadge value={h.new_status} /></>}
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </Page>
  )
}
