// Transporter: start a shipment (pick up a batch) and record its delivery.
import { useState } from 'react'
import { api } from '../api/client'
import { BatchLink, BatchPicker, FraudAlerts, toIso, useLocations } from '../components/shared'
import { Alert, Button, Card, Field, Input, Page, Select, Table, fmtDateTime, useAction, useLoad } from '../components/ui'

function StartShipment({ onDone }) {
  const [batch, setBatch] = useState(null)
  const [to, setTo] = useState('')
  const [weight, setWeight] = useState('')
  const [when, setWhen] = useState('')
  const places = useLocations()
  const act = useAction()
  const destinations = (places.data ?? []).filter((p) => p.type !== 'FARM')

  const submit = async (e) => {
    e.preventDefault()
    const s = await act.run(
      () => api.post('/shipments', { batch_id: batch.id, to_location_id: Number(to), weight_kg: Number(weight), shipped_at: toIso(when) }),
      (r) => `Shipment started: ${r.from_location} → ${r.to_location} (${r.distance_km} km by road).`)
    if (s) { setBatch(null); setWeight(''); setWhen(''); onDone() }
  }
  return (
    <Card title="Pick up a batch">
      <form onSubmit={submit} className="space-y-3">
        <Alert>{act.error}</Alert>
        <Alert kind="success">{act.message}</Alert>
        <BatchPicker value={batch} onChange={(b) => { setBatch(b); if (b) setWeight(b.initial_weight_kg) }} />
        <Field label="Destination">
          <Select value={to} onChange={(e) => setTo(e.target.value)} placeholder="Choose a warehouse or market…" required
            options={destinations.map((p) => ({ value: p.id, label: `${p.name} (${p.type.toLowerCase()})` }))} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Weight loaded (kg)"><Input type="number" step="0.01" min="0.01" value={weight} onChange={(e) => setWeight(e.target.value)} required /></Field>
          <Field label="Departure time" hint="Leave empty for now"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
        </div>
        <Button type="submit" busy={act.busy} disabled={!batch}>Start shipment</Button>
      </form>
    </Card>
  )
}

function DeliverForm({ shipment, onDone }) {
  const [weight, setWeight] = useState('')
  const [when, setWhen] = useState('')
  const [result, setResult] = useState(null)
  const act = useAction()
  const submit = async (e) => {
    e.preventDefault()
    const r = await act.run(() => api.post(`/shipments/${shipment.id}/deliver`, { weight_kg: Number(weight), delivered_at: toIso(when) }))
    if (r) { setResult(r); onDone() }
  }
  if (result) {
    return (
      <div className="space-y-2">
        <Alert kind="success">Delivered: {result.avg_speed_kmph} km/h on average.</Alert>
        <FraudAlerts flags={result.fraud_flags} />
      </div>
    )
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field label="Weight at arrival (kg)"><Input type="number" step="0.01" min="0.01" value={weight} onChange={(e) => setWeight(e.target.value)} required /></Field>
      <Field label="Arrival time"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
      <Button type="submit" busy={act.busy}>Mark delivered</Button>
      {act.error && <p className="w-full text-sm text-red-700">{act.error}</p>}
    </form>
  )
}

export default function TransporterPage() {
  const open = useLoad(() => api.get('/shipments?open_only=true'))
  const all = useLoad(() => api.get('/shipments'))
  const reload = () => { open.reload(); all.reload() }
  return (
    <Page title="Shipments" subtitle="Record pick-up and delivery with the weight. Distance and speed are calculated for you.">
      <div className="grid gap-6 lg:grid-cols-2">
        <StartShipment onDone={reload} />
        <Card title="On the road">
          {open.data?.length === 0 && <p className="text-sm text-slate-500">No open shipments.</p>}
          <div className="space-y-4">
            {open.data?.map((s) => (
              <div key={s.id} className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 text-sm">
                  <BatchLink id={s.batch_id} code={s.batch_code} />: {s.from_location} → {s.to_location}
                  <span className="text-slate-500"> · {s.distance_km} km · left {fmtDateTime(s.shipped_at)}</span>
                </div>
                <DeliverForm shipment={s} onDone={reload} />
              </div>
            ))}
          </div>
        </Card>
      </div>
      <Card title="My shipments">
        <Table
          rows={all.data}
          columns={[
            { key: 'batch_code', label: 'Batch', render: (s) => <BatchLink id={s.batch_id} code={s.batch_code} /> },
            { key: 'route', label: 'Route', render: (s) => `${s.from_location} → ${s.to_location}` },
            { key: 'distance_km', label: 'Distance', render: (s) => `${s.distance_km} km` },
            { key: 'shipped_at', label: 'Shipped', render: (s) => fmtDateTime(s.shipped_at) },
            { key: 'delivered_at', label: 'Delivered', render: (s) => fmtDateTime(s.delivered_at) },
            { key: 'avg_speed_kmph', label: 'Avg speed', render: (s) => (s.avg_speed_kmph == null ? '–' : `${s.avg_speed_kmph} km/h`) },
          ]}
        />
      </Card>
    </Page>
  )
}
