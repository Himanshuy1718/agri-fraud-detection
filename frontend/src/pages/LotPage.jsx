// Public lot check: what a lot's QR code opens (a portion bought from a batch, e.g. a
// retailer's sacks). Shows where it came from, step by step back to the farm. No login.
import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth'
import { Brand } from '../components/Layout'
import Timeline from '../components/Timeline'
import { Alert, Badge, Card, Loading, StatusBadge, cap, fmtDate, fmtDateTime, fmtKg } from '../components/ui'

const VERDICT = {
  VALID: { icon: '✓', title: 'Traceable lot', text: 'This lot is genuine and traces back to its harvest without any warnings.', style: 'border-emerald-300 bg-emerald-50 text-emerald-900', ring: 'bg-emerald-600' },
  FLAGGED: { icon: '!', title: 'Warning: fraud alerts in its history', text: 'The lot is genuine, but analysts are investigating something in its chain. Ask the seller before you pay a premium.', style: 'border-amber-300 bg-amber-50 text-amber-900', ring: 'bg-amber-500' },
  INVALID: { icon: '✕', title: 'Do not buy or sell this lot', text: 'The QR code is forged, the produce is recalled, or its certificate was revoked.', style: 'border-red-300 bg-red-50 text-red-900', ring: 'bg-red-600' },
}

export default function LotPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const sig = params.get('sig') ?? ''
  const { user } = useAuth()
  const [state, setState] = useState({ loading: true, data: null, error: null })

  useEffect(() => {
    setState({ loading: true, data: null, error: null })
    api.get(`/verify/lot/${id}?sig=${encodeURIComponent(sig)}`)
      .then((data) => setState({ loading: false, data, error: null }))
      .catch((error) => setState({ loading: false, data: null, error: error.message }))
  }, [id, sig])

  const d = state.data
  const v = d && VERDICT[d.result]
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
        <h1 className="text-2xl font-bold">Lot check</h1>
        {state.loading && <Loading text="Checking the lot…" />}
        <Alert>{state.error}</Alert>
        {d && (
          <>
            <div className={`flex items-start gap-4 rounded-xl border-2 p-5 ${v.style}`}>
              <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-2xl font-bold text-white ${v.ring}`}>{v.icon}</span>
              <div>
                <div className="text-xl font-bold">{d.result}: {v.title}</div>
                <p className="mt-1 text-sm">{v.text}</p>
                {d.reasons.length > 0 && (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm font-medium">{d.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                )}
              </div>
            </div>

            <div className="grid gap-6 md:grid-cols-2">
              <Card title={`Lot ${d.lot.batch_code}`}>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                  <dt className="text-slate-500">Crop</dt><dd>{cap(d.lot.crop_type)}</dd>
                  <dt className="text-slate-500">Quantity</dt><dd>{fmtKg(d.lot.quantity_kg)}</dd>
                  <dt className="text-slate-500">Farm</dt><dd>{d.harvest.farm_name}</dd>
                  <dt className="text-slate-500">Harvested</dt><dd>{fmtDate(d.harvest.harvest_date)}</dd>
                  <dt className="text-slate-500">Certified</dt>
                  <dd>{d.certified ? <Badge color="green">Yes</Badge> : <Badge color="gray">No valid certificate</Badge>}</dd>
                </dl>
                {d.certificates.length > 0 && (
                  <ul className="mt-4 space-y-1 border-t border-slate-100 pt-3 text-sm">
                    {d.certificates.map((c) => (
                      <li key={c.certificate_id} className="flex flex-wrap items-center gap-2">
                        Certificate #{c.certificate_id}, grade {c.grade}, by {c.inspector}, valid until {fmtDate(c.valid_until)}
                        <StatusBadge value={c.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card title="Where this lot came from">
                <ol className="space-y-3 text-sm">
                  {d.chain.map((step, i) => (
                    <li key={step.batch_code} className="flex gap-3">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-xs font-bold text-emerald-800">{i + 1}</span>
                      <span>
                        <span className="font-medium">{step.batch_code}</span>
                        {i === 0
                          ? <> · harvest of {fmtKg(step.initial_weight_kg)} at {d.harvest.farm_name}</>
                          : <> · {fmtKg(step.bought_kg)} bought at {step.bought_at}, {fmtDateTime(step.sold_at)}</>}
                      </span>
                    </li>
                  ))}
                </ol>
              </Card>
            </div>

            <Card title="Journey of the harvest batch">
              <Timeline events={d.timeline} />
            </Card>
          </>
        )}
      </div>
    </div>
  )
}
