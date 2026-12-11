// Farmer: register a farm, declare land per crop, record each harvest as a batch.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { BatchLink, FraudAlerts } from '../components/shared'
import { Alert, Button, Card, Field, Input, Loading, Page, Select, StatusBadge, Table, cap, fmtDate, fmtKg, useAction, useLoad } from '../components/ui'

const today = () => new Date().toISOString().slice(0, 10)

function NewFarm({ onDone }) {
  const [f, setF] = useState({ name: '', lat: '', lon: '', acreage_ha: '' })
  const act = useAction()
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const submit = async (e) => {
    e.preventDefault()
    const ok = await act.run(() => api.post('/farms', { name: f.name, lat: Number(f.lat), lon: Number(f.lon), acreage_ha: Number(f.acreage_ha) }), 'Farm registered.')
    if (ok) { setF({ name: '', lat: '', lon: '', acreage_ha: '' }); onDone() }
  }
  const useMyLocation = () => navigator.geolocation?.getCurrentPosition((p) =>
    setF((cur) => ({ ...cur, lat: p.coords.latitude.toFixed(5), lon: p.coords.longitude.toFixed(5) })))
  return (
    <Card title="Register a farm">
      <form onSubmit={submit} className="space-y-3">
        <Alert>{act.error}</Alert>
        <Alert kind="success">{act.message}</Alert>
        <Field label="Farm name"><Input value={f.name} onChange={set('name')} required /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Latitude"><Input type="number" step="any" value={f.lat} onChange={set('lat')} required /></Field>
          <Field label="Longitude"><Input type="number" step="any" value={f.lon} onChange={set('lon')} required /></Field>
        </div>
        <button type="button" onClick={useMyLocation} className="text-xs font-medium text-emerald-700 hover:underline">Use my current location</button>
        <Field label="Total land (hectares)"><Input type="number" step="0.01" min="0.01" value={f.acreage_ha} onChange={set('acreage_ha')} required /></Field>
        <Button type="submit" busy={act.busy}>Register farm</Button>
      </form>
    </Card>
  )
}

function DeclareCrop({ farms, crops, onDone }) {
  const [f, setF] = useState({ farm_id: '', crop_type: '', area_ha: '' })
  const act = useAction()
  const submit = async (e) => {
    e.preventDefault()
    const ok = await act.run(() => api.put(`/farms/${f.farm_id}/crops`, { crop_type: f.crop_type, area_ha: Number(f.area_ha) }), 'Land saved.')
    if (ok) onDone()
  }
  return (
    <Card title="Land used per crop">
      <form onSubmit={submit} className="space-y-3">
        <p className="text-xs text-slate-500">Needed before creating batches: it is how the system checks that a farm does not sell more than its land can grow.</p>
        <Alert>{act.error}</Alert>
        <Alert kind="success">{act.message}</Alert>
        <Field label="Farm"><Select value={f.farm_id} onChange={(e) => setF({ ...f, farm_id: e.target.value })} placeholder="Choose…" options={farms.map((x) => ({ value: x.id, label: x.name }))} required /></Field>
        <Field label="Crop"><Select value={f.crop_type} onChange={(e) => setF({ ...f, crop_type: e.target.value })} placeholder="Choose…" options={crops.map((c) => ({ value: c.crop_type, label: cap(c.crop_type) }))} required /></Field>
        <Field label="Area (hectares)"><Input type="number" step="0.01" min="0.01" value={f.area_ha} onChange={(e) => setF({ ...f, area_ha: e.target.value })} required /></Field>
        <Button type="submit" busy={act.busy}>Save</Button>
      </form>
    </Card>
  )
}

function NewBatch({ farms, onDone }) {
  const [f, setF] = useState({ farm_id: '', crop_type: '', initial_weight_kg: '', harvest_date: today() })
  const [created, setCreated] = useState(null)
  const act = useAction()
  const navigate = useNavigate()
  const farm = farms.find((x) => String(x.id) === f.farm_id)
  const submit = async (e) => {
    e.preventDefault()
    const batch = await act.run(() => api.post('/batches', { ...f, farm_id: Number(f.farm_id), initial_weight_kg: Number(f.initial_weight_kg) }))
    if (batch) { setCreated(batch); onDone() }
  }
  return (
    <Card title="Record a harvest (new batch)">
      <form onSubmit={submit} className="space-y-3">
        <Alert>{act.error}</Alert>
        {created && (
          <Alert kind="success">
            Batch <button type="button" className="font-semibold underline" onClick={() => navigate(`/batches/${created.id}`)}>{created.batch_code}</button> created.
          </Alert>
        )}
        <FraudAlerts flags={created?.fraud_flags} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Farm"><Select value={f.farm_id} onChange={(e) => setF({ ...f, farm_id: e.target.value, crop_type: '' })} placeholder="Choose…" options={farms.map((x) => ({ value: x.id, label: x.name }))} required /></Field>
          <Field label="Crop" hint={farm && !farm.crops.length ? 'Declare the land used per crop first.' : undefined}>
            <Select value={f.crop_type} onChange={(e) => setF({ ...f, crop_type: e.target.value })} placeholder="Choose…" options={(farm?.crops ?? []).map((c) => ({ value: c.crop_type, label: cap(c.crop_type) }))} required />
          </Field>
          <Field label="Weight (kg)"><Input type="number" step="0.01" min="0.01" value={f.initial_weight_kg} onChange={(e) => setF({ ...f, initial_weight_kg: e.target.value })} required /></Field>
          <Field label="Harvest date"><Input type="date" max={today()} value={f.harvest_date} onChange={(e) => setF({ ...f, harvest_date: e.target.value })} required /></Field>
        </div>
        <Button type="submit" busy={act.busy}>Create batch</Button>
      </form>
    </Card>
  )
}

export default function FarmerPage() {
  const farms = useLoad(() => api.get('/farms'))
  const crops = useLoad(() => api.get('/crops'))
  const batches = useLoad(() => api.get('/batches?limit=100'))
  const navigate = useNavigate()
  if (farms.loading || crops.loading) return <Loading />

  return (
    <Page title="My farm & batches" subtitle="Register your farm, then record every harvest as a batch. Buyers trace it from here.">
      <Alert>{farms.error?.message}</Alert>
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <NewBatch farms={farms.data ?? []} onDone={batches.reload} />
          <Card title="My farms">
            <Table
              rows={farms.data}
              empty="No farm yet: register one."
              columns={[
                { key: 'name', label: 'Farm' },
                { key: 'acreage_ha', label: 'Land', render: (x) => `${x.acreage_ha} ha` },
                { key: 'crops', label: 'Crops', render: (x) => x.crops.map((c) => `${cap(c.crop_type)} ${c.area_ha} ha`).join(', ') || '–' },
                { key: 'loc', label: 'Location', render: (x) => `${Number(x.lat).toFixed(3)}, ${Number(x.lon).toFixed(3)}` },
              ]}
            />
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          <NewFarm onDone={farms.reload} />
          {farms.data?.length > 0 && <DeclareCrop farms={farms.data} crops={crops.data ?? []} onDone={farms.reload} />}
        </div>
      </div>
      <Card title={`My batches${batches.data ? ` (${batches.data.total})` : ''}`}>
        <Table
          rows={batches.data?.items}
          onRowClick={(b) => navigate(`/batches/${b.id}`)}
          columns={[
            { key: 'batch_code', label: 'Batch', render: (b) => <BatchLink id={b.id} code={b.batch_code} /> },
            { key: 'crop_type', label: 'Crop', render: (b) => cap(b.crop_type) },
            { key: 'initial_weight_kg', label: 'Weight', render: (b) => fmtKg(b.initial_weight_kg) },
            { key: 'harvest_date', label: 'Harvested', render: (b) => fmtDate(b.harvest_date) },
            { key: 'farm_name', label: 'Farm' },
            { key: 'status', label: 'Status', render: (b) => <StatusBadge value={b.status} /> },
          ]}
        />
      </Card>
    </Page>
  )
}
