// Public certificate check: what a buyer sees after scanning the QR code. No login needed.
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth'
import { Brand } from '../components/Layout'
import QrScanner from '../components/QrScanner'
import Timeline from '../components/Timeline'
import { Alert, Button, Card, Field, Input, Loading, cap, fmtDate, fmtKg } from '../components/ui'

const VERDICT = {
  VALID: { icon: '✓', title: 'Genuine certificate', text: 'The certificate is authentic, unaltered and used for this batch only.', style: 'border-emerald-300 bg-emerald-50 text-emerald-900', ring: 'bg-emerald-600' },
  FLAGGED: { icon: '!', title: 'Warning: under suspicion', text: 'The certificate is authentic, but there are fraud warnings. Ask the seller before you pay a premium.', style: 'border-amber-300 bg-amber-50 text-amber-900', ring: 'bg-amber-500' },
  INVALID: { icon: '✕', title: 'Do not trust this certificate', text: 'The certificate is forged, altered, revoked or expired.', style: 'border-red-300 bg-red-50 text-red-900', ring: 'bg-red-600' },
}

/** Accepts a full link from a QR code: a certificate (/verify/1) or a lot (/lot/1). */
function parseLink(text) {
  try {
    const url = new URL(text.trim())
    const m = url.pathname.match(/\/(verify|lot)\/(\d+)/)
    if (m) return { path: m[1], id: m[2], sig: url.searchParams.get('sig') ?? '' }
  } catch { /* not a URL */ }
  return null
}

function Check({ ok, label }) {
  return (
    <li className="flex items-center gap-2">
      <span className={`flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold text-white ${ok ? 'bg-emerald-600' : 'bg-red-600'}`}>{ok ? '✓' : '✕'}</span>
      {label}
    </li>
  )
}

function Result({ data, id, sig }) {
  const [file, setFile] = useState(null)
  const [fileResult, setFileResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const checkFile = async () => {
    setBusy(true)
    setError(null)
    const form = new FormData()
    form.append('file', file)
    try {
      setFileResult(await api.upload(`/verify/${id}/file?sig=${encodeURIComponent(sig)}`, form))
    } catch (err) { setError(err.message) }
    setBusy(false)
  }
  const shown = fileResult ?? data

  return (
    <div className="space-y-6">
      <div className={`flex items-start gap-4 rounded-xl border-2 p-5 ${VERDICT[shown.result].style}`}>
        <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-2xl font-bold text-white ${VERDICT[shown.result].ring}`}>{VERDICT[shown.result].icon}</span>
        <div>
          <div className="text-xl font-bold">{shown.result}: {VERDICT[shown.result].title}</div>
          <p className="mt-1 text-sm">{VERDICT[shown.result].text}</p>
          {shown.reasons.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm font-medium">
              {shown.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          )}
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Certificate">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Number</dt><dd className="font-medium">#{data.certificate.id}</dd>
            <dt className="text-slate-500">Grade</dt><dd className="font-medium">{data.certificate.grade}</dd>
            <dt className="text-slate-500">Inspector</dt><dd>{data.certificate.inspector}</dd>
            <dt className="text-slate-500">Issued</dt><dd>{fmtDate(data.certificate.issued_at)}</dd>
            <dt className="text-slate-500">Valid until</dt><dd>{fmtDate(data.certificate.valid_until)}</dd>
            <dt className="text-slate-500">Fingerprint</dt><dd className="break-all font-mono text-xs">{data.certificate.cert_hash}</dd>
          </dl>
          <ul className="mt-4 space-y-1.5 border-t border-slate-100 pt-3 text-sm">
            <Check ok={shown.checks.qr_token_valid} label="QR code made by AgriTrust" />
            <Check ok={shown.checks.signature_valid} label="Digital signature matches the record" />
            <Check ok={!shown.checks.expired} label="Not expired" />
            <Check ok={shown.checks.status !== 'REVOKED'} label="Not revoked" />
            {shown.checks.file_hash_matches != null && <Check ok={shown.checks.file_hash_matches} label="Your PDF is the original file" />}
          </ul>
        </Card>

        <Card title="Produce">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Batch</dt><dd className="font-medium">{data.batch.batch_code}</dd>
            <dt className="text-slate-500">Crop</dt><dd>{cap(data.batch.crop_type)}</dd>
            <dt className="text-slate-500">Farm</dt><dd>{data.batch.farm_name}</dd>
            <dt className="text-slate-500">Harvested</dt><dd>{fmtDate(data.batch.harvest_date)}</dd>
            <dt className="text-slate-500">Quantity</dt><dd>{fmtKg(data.batch.initial_weight_kg)}</dd>
          </dl>
          <div className="mt-4 border-t border-slate-100 pt-3">
            <p className="mb-2 text-sm font-medium text-slate-700">Got a PDF copy of the certificate? Check it is the original:</p>
            <div className="flex flex-wrap items-center gap-2">
              <input type="file" accept="application/pdf" onChange={(e) => { setFile(e.target.files[0]); setFileResult(null) }} className="text-sm" />
              <Button variant="secondary" onClick={checkFile} disabled={!file} busy={busy}>Check PDF</Button>
            </div>
            {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
          </div>
        </Card>
      </div>

      <Card title="Journey of this batch">
        <Timeline events={data.timeline} />
      </Card>
    </div>
  )
}

export default function VerifyPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const sig = params.get('sig') ?? ''
  const navigate = useNavigate()
  const { user } = useAuth()
  const [link, setLink] = useState('')
  const [state, setState] = useState({ loading: false, data: null, error: null })

  useEffect(() => {
    if (!id) return
    setState({ loading: true, data: null, error: null })
    api.get(`/verify/${id}?sig=${encodeURIComponent(sig)}`)
      .then((data) => setState({ loading: false, data, error: null }))
      .catch((error) => setState({ loading: false, data: null, error: error.message }))
  }, [id, sig])

  const open = useCallback((text) => {
    const parsed = parseLink(text)
    if (parsed) navigate(`/${parsed.path}/${parsed.id}?sig=${encodeURIComponent(parsed.sig)}`)
    else setState({ loading: false, data: null, error: 'That is not an AgriTrust certificate link.' })
  }, [navigate])

  return (
    <div className={user ? '' : 'min-h-screen bg-slate-50'}>
      {!user && (
        <header className="border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
            <Link to="/verify"><Brand /></Link>
            <Link to="/login" className="text-sm font-medium text-emerald-700 hover:underline">Staff login</Link>
          </div>
        </header>
      )}
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-6">
        <div>
          <h1 className="text-2xl font-bold">Verify a certificate</h1>
          <p className="mt-1 text-sm text-slate-600">Scan the QR code printed on the certificate or the produce bag.</p>
        </div>

        <Card>
          <div className="grid gap-6 md:grid-cols-2">
            <QrScanner onResult={open} />
            <form onSubmit={(e) => { e.preventDefault(); open(link) }} className="space-y-2">
              <Field label="…or paste the link from the QR code">
                <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="http://localhost:5173/verify/50?sig=…" />
              </Field>
              <Button type="submit" variant="secondary" disabled={!link}>Check</Button>
            </form>
          </div>
        </Card>

        {state.loading && <Loading text="Checking certificate…" />}
        {state.error && (
          <Alert kind={state.error.includes('No certificate') ? 'error' : 'warning'}>
            <span className="font-semibold">INVALID: </span>{state.error}
          </Alert>
        )}
        {state.data && <Result data={state.data} id={id} sig={sig} />}
      </div>
    </div>
  )
}
