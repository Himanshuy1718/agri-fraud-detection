// Pieces used by several role pages.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, qs } from '../api/client'
import { Alert, Button, Field, Input, StatusBadge, cap, fmtKg, useLoad } from './ui'

/** Search a batch by code and pick it. Optional status filter (e.g. only DELIVERED batches);
 *  includeLots also lists lots bought from batches (they can be sold on). */
export function BatchPicker({ value, onChange, status, includeLots = false, label = 'Batch' }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  useEffect(() => {
    const t = setTimeout(() => {
      api.get(`/batches${qs({ q, status, include_lots: includeLots || undefined, limit: 8 })}`)
        .then((r) => setResults(r.items)).catch(() => setResults([]))
    }, 250) // wait until the user stops typing
    return () => clearTimeout(t)
  }, [q, status, includeLots])

  if (value) {
    return (
      <Field label={label}>
        <div className="flex items-center justify-between rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm">
          <span>
            <span className="font-semibold">{value.batch_code}</span> · {cap(value.crop_type)} · {fmtKg(value.initial_weight_kg)} · {value.farm_name}
          </span>
          <button type="button" onClick={() => onChange(null)} className="text-xs font-medium text-emerald-800 hover:underline">change</button>
        </div>
      </Field>
    )
  }
  return (
    <Field label={label} hint={status ? `Showing batches with status ${status.replaceAll('_', ' ')}` : undefined}>
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a batch code, e.g. 00100" />
      <div className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200">
        {results.length === 0 && <p className="px-3 py-2 text-xs text-slate-500">No matching batches.</p>}
        {results.map((b) => (
          <button
            type="button"
            key={b.id}
            onClick={() => onChange(b)}
            className="flex w-full items-center justify-between gap-2 border-b border-slate-100 px-3 py-1.5 text-left text-sm last:border-0 hover:bg-slate-50"
          >
            <span>
              <span className="font-medium">{b.batch_code}</span> · {cap(b.crop_type)} · {fmtKg(b.initial_weight_kg)}
              {includeLots && b.remaining_kg != null && <span className="text-slate-500"> · {fmtKg(b.remaining_kg)} left</span>}
            </span>
            <StatusBadge value={b.status} />
          </button>
        ))}
      </div>
    </Field>
  )
}

/** Buttons to open the certificate PDF or its QR code (both need the login token). */
export function CertificateFiles({ certId, hasPdf = true }) {
  const [qr, setQr] = useState(null)
  const [error, setError] = useState(null)
  const open = async (path) => {
    setError(null)
    try { window.open(await api.fileUrl(path), '_blank') } catch (err) { setError(err.message) }
  }
  const toggleQr = async () => {
    if (qr) { setQr(null); return }
    try { setQr(await api.fileUrl(`/certificates/${certId}/qr`)) } catch (err) { setError(err.message) }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {hasPdf && <Button variant="secondary" onClick={() => open(`/certificates/${certId}/file`)}>Open PDF</Button>}
        <Button variant="secondary" onClick={toggleQr}>{qr ? 'Hide QR' : 'Show QR'}</Button>
      </div>
      {qr && <img src={qr} alt="Certificate QR code" className="h-40 w-40 rounded border border-slate-200" />}
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  )
}

/** QR code for a lot (or batch): opens the public lot page that shows where it came from. */
export function LotQr({ batchId, label = 'Lot QR' }) {
  const [qr, setQr] = useState(null)
  const [error, setError] = useState(null)
  const toggle = async () => {
    if (qr) { setQr(null); return }
    try { setQr(await api.fileUrl(`/batches/${batchId}/qr`)) } catch (err) { setError(err.message) }
  }
  return (
    <div className="space-y-2">
      <Button variant="secondary" onClick={toggle}>{qr ? 'Hide QR' : label}</Button>
      {qr && <img src={qr} alt="Lot QR code" className="h-40 w-40 rounded border border-slate-200" />}
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  )
}

/** Shown after an action when the fraud engine raised (or updated) a flag in real time. */
export function FraudAlerts({ flags }) {
  if (!flags?.length) return null
  return (
    <Alert kind="warning">
      <p className="font-semibold">Fraud check: {flags.length} alert{flags.length > 1 ? 's' : ''} raised for analysts</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {flags.map((f) => <li key={`${f.rule}-${f.flag_id}`}><StatusBadge value={f.severity} /> {f.summary}</li>)}
      </ul>
    </Alert>
  )
}

/** Places for dropdowns, e.g. all warehouses. */
export function useLocations(type) {
  return useLoad(() => api.get(`/locations${qs({ type })}`), [type])
}

export const BatchLink = ({ id, code }) => (
  <Link to={`/batches/${id}`} className="font-medium text-emerald-700 hover:underline">{code}</Link>
)

/** datetime-local input value -> ISO string the API expects (empty = now, decided by the API). */
export const toIso = (local) => (local ? new Date(local).toISOString() : undefined)
