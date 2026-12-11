// Trace and recall (analysts): the whole tree of lots made from a harvest batch, who holds
// how much of it, and a recall that reaches every lot and buyer below the recalled one.
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api/client'
import { BatchLink } from '../components/shared'
import { Alert, Badge, Button, Card, Field, Loading, Page, Select, StatusBadge, Table, Textarea, cap, fmtDate, fmtDateTime, fmtKg, useAction, useLoad } from '../components/ui'

function Tree({ nodes, requested }) {
  return (
    <ul className="space-y-1">
      {nodes.map((n) => (
        <li
          key={n.id}
          style={{ marginLeft: `${n.depth * 1.75}rem` }}
          className={`rounded-lg border px-3 py-2 text-sm ${n.id === requested ? 'border-emerald-400 bg-emerald-50' : 'border-slate-200'}`}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {n.depth > 0 && <span className="text-slate-400">└</span>}
            <BatchLink id={n.id} code={n.batch_code} />
            <span>{fmtKg(n.depth === 0 ? n.initial_weight_kg : n.bought_kg)}</span>
            {n.buyer && <span className="text-slate-600">bought by <span className="font-medium">{n.buyer}</span> at {n.bought_at}, {fmtDateTime(n.sold_at)}</span>}
            {n.depth === 0 && <span className="text-slate-600">harvest batch</span>}
            <span className="text-slate-500">· {fmtKg(n.remaining_kg)} left</span>
            <StatusBadge value={n.status} />
            {n.recall_id && <Badge color="red">RECALLED</Badge>}
            {Number(n.remaining_kg) < 0 && <Badge color="red">OVERSOLD</Badge>}
          </div>
        </li>
      ))}
    </ul>
  )
}

function RecallForm({ nodes, requested, onDone }) {
  const [target, setTarget] = useState(String(requested))
  const [reason, setReason] = useState('')
  const [result, setResult] = useState(null)
  const act = useAction()
  const open = nodes.filter((n) => !n.recall_id)

  const submit = async (e) => {
    e.preventDefault()
    const r = await act.run(() => api.post(`/batches/${target}/recall`, { reason }),
      (x) => `Recall issued for ${x.recall.batch_code}: ${x.lots.length} lot(s) covered, ${x.buyers.length} buyer(s) notified.`)
    if (r) { setResult(r); setReason(''); onDone() }
  }
  if (!open.length) return <p className="text-sm text-slate-600">Everything in this tree is already recalled.</p>
  return (
    <form onSubmit={submit} className="space-y-3">
      <Alert>{act.error}</Alert>
      <Alert kind="success">{act.message}</Alert>
      {result?.buyers.length > 0 && (
        <p className="text-sm text-slate-600">Notified: {result.buyers.map((b) => b.name).join(', ')}</p>
      )}
      <Field label="What to recall" hint="The recall covers this lot and every lot made from it, not the batch it came from.">
        <Select value={target} onChange={(e) => setTarget(e.target.value)}
          options={open.map((n) => ({ value: String(n.id), label: `${'  '.repeat(n.depth)}${n.batch_code}${n.depth === 0 ? ' (whole harvest)' : ''}` }))} />
      </Field>
      <Field label="Reason" hint="Buyers see this, e.g. lab result, contamination found, banned pesticide.">
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} minLength={10} maxLength={500} required />
      </Field>
      <Button type="submit" variant="danger" busy={act.busy}>Issue recall</Button>
    </form>
  )
}

export default function TracePage() {
  const { id } = useParams()
  const trace = useLoad(() => api.get(`/batches/${id}/trace`), [id])
  if (trace.loading && !trace.data) return <Loading />
  if (trace.error) return <Page title="Trace"><Alert>{trace.error.message}</Alert></Page>
  const t = trace.data
  const root = t.nodes[0]

  return (
    <Page
      title={`Trace ${root.batch_code}`}
      subtitle={`${cap(root.crop_type)} · ${t.nodes.length - 1} lot(s) made from this harvest · ${t.buyers.length} buyer(s)`}
      actions={<Link to={`/batches/${id}`} className="text-sm font-medium text-emerald-700 hover:underline">Back to the batch</Link>}
    >
      {t.recalls.length > 0 && (
        <Alert>
          {t.recalls.map((r) => (
            <p key={r.id}><span className="font-semibold">Recall of {r.batch_code}</span> on {fmtDate(r.created_at)} by {r.initiated_by}: {r.reason}</p>
          ))}
        </Alert>
      )}
      <Card title="Where the produce went">
        <Tree nodes={t.nodes} requested={t.requested_batch_id} />
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Who holds produce from this harvest">
          <Table
            rows={t.buyers}
            empty="Nobody has bought from this harvest yet."
            columns={[
              { key: 'name', label: 'Buyer' },
              { key: 'email', label: 'Email' },
              { key: 'lots', label: 'Lots' },
              { key: 'total_kg', label: 'Bought', render: (b) => fmtKg(b.total_kg) },
            ]}
          />
        </Card>
        <Card title="Recall">
          <RecallForm nodes={t.nodes} requested={t.requested_batch_id} onDone={trace.reload} />
        </Card>
      </div>
    </Page>
  )
}
