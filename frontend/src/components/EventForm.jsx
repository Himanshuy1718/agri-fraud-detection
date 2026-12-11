// Record a manual journey event (warehouse in/out, buyer purchase) for a batch.
import { useState } from 'react'
import { api } from '../api/client'
import { BatchPicker, FraudAlerts, toIso, useLocations } from './shared'
import { Alert, Button, Field, Input, Select, Textarea, useAction } from './ui'

export default function EventForm({ eventTypes, locationType, batchStatus, needsWeight = true, onDone, submitLabel = 'Record' }) {
  const [batch, setBatch] = useState(null)
  const [type, setType] = useState(eventTypes[0].value)
  const [location, setLocation] = useState('')
  const [weight, setWeight] = useState('')
  const [when, setWhen] = useState('')
  const [note, setNote] = useState('')
  const [result, setResult] = useState(null)
  const places = useLocations(locationType)
  const act = useAction()

  const submit = async (e) => {
    e.preventDefault()
    setResult(null)
    const r = await act.run(() => api.post(`/batches/${batch.id}/events`, {
      event_type: type, location_id: Number(location), weight_kg: weight ? Number(weight) : null,
      event_time: toIso(when), note: note || null,
    }), `${type.replaceAll('_', ' ')} recorded for ${batch.batch_code}.`)
    if (r) { setResult(r); setBatch(null); setWeight(''); setNote(''); setWhen(''); onDone?.() }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Alert>{act.error}</Alert>
      <Alert kind="success">{act.message}</Alert>
      <FraudAlerts flags={result?.fraud_flags} />
      <BatchPicker value={batch} onChange={setBatch} status={batchStatus?.[type]} />
      <div className="grid gap-3 sm:grid-cols-2">
        {eventTypes.length > 1 && (
          <Field label="Event"><Select value={type} onChange={(e) => { setType(e.target.value); setBatch(null) }} options={eventTypes} /></Field>
        )}
        <Field label="Place">
          <Select value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Choose…" required
            options={(places.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />
        </Field>
        {needsWeight && <Field label="Weight (kg)"><Input type="number" step="0.01" min="0.01" value={weight} onChange={(e) => setWeight(e.target.value)} required /></Field>}
        <Field label="Time" hint="Leave empty for now"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
      </div>
      <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      <Button type="submit" busy={act.busy} disabled={!batch}>{submitLabel}</Button>
    </form>
  )
}
