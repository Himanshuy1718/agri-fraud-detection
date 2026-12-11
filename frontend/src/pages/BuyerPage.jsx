// Buyer (trader / wholesaler / retailer): check the certificate, then buy some or all of a
// delivered batch. Each purchase becomes a lot of your own, with its own QR code.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { BatchLink, BatchPicker, FraudAlerts, LotQr, toIso, useLocations } from '../components/shared'
import { Alert, Button, Card, Field, Input, Page, Select, StatusBadge, Table, Textarea, cap, fmtDateTime, fmtKg, useAction, useLoad } from '../components/ui'

function PurchaseForm({ onDone }) {
  const [batch, setBatch] = useState(null)
  const [quantity, setQuantity] = useState('')
  const [location, setLocation] = useState('')
  const [when, setWhen] = useState('')
  const [note, setNote] = useState('')
  const [result, setResult] = useState(null)
  const markets = useLocations('MARKET')
  const act = useAction()

  const left = batch?.remaining_kg == null ? null : Number(batch.remaining_kg)
  const tooMuch = left != null && quantity !== '' && Number(quantity) > left * 1.02

  const submit = async (e) => {
    e.preventDefault()
    setResult(null)
    const r = await act.run(() => api.post(`/batches/${batch.id}/sales`, {
      quantity_kg: quantity ? Number(quantity) : null, location_id: Number(location),
      sold_at: toIso(when), note: note || null,
    }), (x) => `Bought ${fmtKg(x.sale.quantity_kg)} of ${batch.batch_code}. Your lot: ${x.lot.batch_code}.`)
    if (r) { setResult(r); setBatch(null); setQuantity(''); setNote(''); setWhen(''); onDone?.() }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Alert>{act.error}</Alert>
      <Alert kind="success">{act.message}</Alert>
      <FraudAlerts flags={result?.fraud_flags} />
      <BatchPicker value={batch} onChange={setBatch} status="DELIVERED" includeLots />
      {batch && left != null && (
        <p className="text-sm text-slate-600">
          Weighed {fmtKg(batch.measured_kg)} · sold so far {fmtKg(batch.sold_kg)} · <span className="font-semibold text-slate-900">{fmtKg(left)} left</span>
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Quantity bought (kg)" hint={left != null ? `Empty = everything that is left (${fmtKg(left)})` : 'Empty = everything that is left'}>
          <Input type="number" step="0.01" min="0.01" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </Field>
        <Field label="Market">
          <Select value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Choose…" required
            options={(markets.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
        </Field>
        <Field label="Time" hint="Leave empty for now"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
      </div>
      {tooMuch && (
        <Alert kind="warning">That is more than is left in this batch. The purchase will be recorded, and analysts will be alerted that the batch is oversold.</Alert>
      )}
      <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      <Button type="submit" busy={act.busy} disabled={!batch}>Record purchase</Button>
    </form>
  )
}

export default function BuyerPage() {
  const delivered = useLoad(() => api.get('/batches?status=DELIVERED&include_lots=true&limit=100'))
  const mine = useLoad(() => api.get('/sales/mine'))
  const navigate = useNavigate()
  const reload = () => { delivered.reload(); mine.reload() }

  return (
    <Page title="Purchases" subtitle="Before paying a premium, scan the certificate QR code. Then record what you bought: a whole batch or part of it.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="1. Check the certificate">
          <p className="text-sm text-slate-600">Scan the QR code on the certificate or bag. You will see if it is genuine, and the whole journey of the produce.</p>
          <Link to="/verify" className="mt-3 inline-flex rounded-lg bg-emerald-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-800">Verify a certificate</Link>
        </Card>
        <Card title="2. Record a purchase">
          <PurchaseForm onDone={reload} />
        </Card>
      </div>

      <Card title="My purchases">
        <p className="mb-3 text-sm text-slate-600">
          Every purchase is a lot of your own. Print its QR code on your sacks: whoever buys from you can trace it back to the farm.
        </p>
        <Table
          rows={mine.data}
          empty="You have not bought anything yet."
          columns={[
            { key: 'sold_at', label: 'Bought', render: (s) => fmtDateTime(s.sold_at) },
            { key: 'batch_code', label: 'From batch', render: (s) => <BatchLink id={s.batch_id} code={s.batch_code} /> },
            { key: 'crop_type', label: 'Crop', render: (s) => cap(s.crop_type) },
            { key: 'quantity_kg', label: 'Quantity', render: (s) => fmtKg(s.quantity_kg) },
            { key: 'lot_code', label: 'My lot', render: (s) => (s.lot_batch_id ? <BatchLink id={s.lot_batch_id} code={s.lot_code} /> : '–') },
            { key: 'lot_remaining_kg', label: 'Left in my lot', render: (s) => fmtKg(s.lot_remaining_kg) },
            { key: 'qr', label: '', render: (s) => (s.lot_batch_id ? <LotQr batchId={s.lot_batch_id} /> : null) },
          ]}
        />
      </Card>

      <Card title="At the markets, ready to buy">
        <Table
          rows={delivered.data?.items}
          empty="Nothing delivered right now."
          onRowClick={(b) => navigate(`/batches/${b.id}`)}
          columns={[
            { key: 'batch_code', label: 'Batch or lot', render: (b) => <BatchLink id={b.id} code={b.batch_code} /> },
            { key: 'crop_type', label: 'Crop', render: (b) => cap(b.crop_type) },
            { key: 'farm_name', label: 'Farm' },
            { key: 'measured_kg', label: 'Weighed', render: (b) => fmtKg(b.measured_kg) },
            { key: 'remaining_kg', label: 'Left to buy', render: (b) => fmtKg(b.remaining_kg) },
            { key: 'status', label: 'Status', render: (b) => <StatusBadge value={b.status} /> },
          ]}
        />
      </Card>
    </Page>
  )
}
