// Analyst home: how much suspicious activity there is, and the list of flags to investigate.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, qs } from '../api/client'
import { HBars, VBars } from '../components/Bars'
import { LIVE_EVENT } from '../components/Live'
import { Alert, Button, Card, Field, Page, Select, Stat, StatusBadge, Table, fmtDateTime, useAction, useLoad } from '../components/ui'

const SEVERITY_COLOR = { HIGH: 'bg-red-600', MED: 'bg-amber-500', LOW: 'bg-sky-500' }
const RULES = ['CERT_REUSE', 'DOUBLE_DELIVERY', 'IMPOSSIBLE_TRAVEL', 'WEIGHT_ANOMALY', 'INSPECTOR_BIAS', 'MASS_BALANCE', 'ML_ANOMALY']
const PAGE = 25

function FlagDetail({ flag, onClose, onOpened }) {
  const act = useAction()
  const navigate = useNavigate()
  const openCase = async () => {
    const c = await act.run(() => api.post('/cases', { flag_id: flag.id }))
    if (c) { onOpened(); navigate(`/cases/${c.id}`) }
  }
  const { summary, fingerprint: _f, ...facts } = flag.evidence
  return (
    <Card
      title={<span className="flex items-center gap-2"><StatusBadge value={flag.severity} /> Flag #{flag.id}: {flag.rule_name}</span>}
      actions={<button onClick={onClose} className="text-sm text-slate-500 hover:text-slate-800">Close ✕</button>}
    >
      <p className="text-sm font-medium text-slate-800">{summary}</p>
      <div className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        {Object.entries(facts).map(([k, v]) => (
          <div key={k} className="flex gap-2"><span className="w-40 shrink-0 text-slate-500">{k.replaceAll('_', ' ')}</span><span className="break-all font-mono">{Array.isArray(v) ? v.join(', ') : String(v)}</span></div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {flag.status === 'NEW' && <Button onClick={openCase} busy={act.busy}>Open investigation case</Button>}
        {flag.status !== 'NEW' && <span className="text-sm text-slate-600">Status: <StatusBadge value={flag.status} /></span>}
        {flag.evidence.batch_ids?.slice(0, 4).map((id, i) => (
          <Button key={id} variant="secondary" onClick={() => navigate(`/batches/${id}`)}>Batch {flag.evidence.batch_codes?.[i] ?? id}</Button>
        ))}
      </div>
      <Alert>{act.error}</Alert>
    </Card>
  )
}

export default function FraudDashboard() {
  const [filters, setFilters] = useState({ status: 'OPEN', severity: '', rule: '' })
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState(null)
  const stats = useLoad(() => api.get('/fraud/stats'))
  const report = useLoad(() => api.get('/fraud/report').catch(() => null))
  const flags = useLoad(() => api.get(`/fraud/flags${qs({ ...filters, limit: PAGE, offset })}`), [filters, offset])
  const scan = useAction()
  // A new HIGH flag arrived on the live stream: refresh the counters and the list
  useEffect(() => {
    const onLive = (e) => { if (e.detail.type === 'flag') { stats.reload(); flags.reload() } }
    window.addEventListener(LIVE_EVENT, onLive)
    return () => window.removeEventListener(LIVE_EVENT, onLive)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setFilter = (k) => (e) => { setFilters({ ...filters, [k]: e.target.value }); setOffset(0) }
  const runScan = async () => {
    await scan.run(() => api.post('/fraud/scan'), (r) => `Scan finished in ${r.ms} ms: ${r.created} new flag(s), ${r.updated} updated.`)
    stats.reload(); flags.reload()
  }
  const bySeverity = Object.fromEntries((stats.data?.open_by_severity ?? []).map((s) => [s.severity, s.count]))
  const openTotal = Object.values(bySeverity).reduce((a, b) => a + b, 0)

  return (
    <Page
      title="Fraud dashboard"
      subtitle="Flags raised by the fraud rules, in real time and by the daily scan."
      actions={<Button variant="secondary" onClick={runScan} busy={scan.busy}>Run scan now</Button>}
    >
      <Alert kind="success">{scan.message}</Alert>
      <Alert>{scan.error || stats.error?.message}</Alert>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <Stat label="Open flags" value={openTotal} />
        <Stat label="High" value={bySeverity.HIGH ?? 0} color="text-red-600" />
        <Stat label="Medium" value={bySeverity.MED ?? 0} color="text-amber-600" />
        <Stat label="Low (statistical)" value={bySeverity.LOW ?? 0} color="text-sky-600" />
        <Stat label="Detection recall" value={report.data ? `${Math.round(report.data.overall.recall * 100)}%` : '–'} color="text-emerald-700" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Open flags by rule">
          <HBars
            rows={(stats.data?.open_by_rule ?? []).map((r) => ({ label: r.name, value: r.count, code: r.rule_code }))}
            onClick={(r) => { setFilters({ ...filters, rule: r.code }); setOffset(0) }}
          />
        </Card>
        <Card title="Flags per day (last 30 days)">
          <VBars points={(stats.data?.daily ?? []).map((d) => ({ label: d.day.slice(5, 10), value: d.flags }))} />
        </Card>
      </div>

      {selected && <FlagDetail flag={selected} onClose={() => setSelected(null)} onOpened={() => { flags.reload(); stats.reload() }} />}

      <Card title={`Flags${flags.data ? ` (${flags.data.total})` : ''}`}>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Field label="Status"><Select value={filters.status} onChange={setFilter('status')} placeholder="All"
            options={[['OPEN', 'Open (new or in a case)'], ['NEW', 'New'], ['IN_CASE', 'In a case'], ['CONFIRMED', 'Confirmed fraud'], ['DISMISSED', 'Dismissed']].map(([value, label]) => ({ value, label }))} /></Field>
          <Field label="Severity"><Select value={filters.severity} onChange={setFilter('severity')} placeholder="All" options={['HIGH', 'MED', 'LOW'].map((v) => ({ value: v, label: v }))} /></Field>
          <Field label="Rule"><Select value={filters.rule} onChange={setFilter('rule')} placeholder="All" options={RULES.map((v) => ({ value: v, label: v.replaceAll('_', ' ') }))} /></Field>
        </div>
        <Table
          rows={flags.data?.items}
          empty="No flags match these filters."
          onRowClick={setSelected}
          rowClass={(f) => (selected?.id === f.id ? 'bg-emerald-50' : '')}
          columns={[
            { key: 'severity', label: 'Severity', render: (f) => <StatusBadge value={f.severity} /> },
            { key: 'score', label: 'Score', render: (f) => <span className={`font-semibold ${SEVERITY_COLOR[f.severity].replace('bg-', 'text-')}`}>{f.score}</span> },
            { key: 'rule_name', label: 'Rule' },
            { key: 'summary', label: 'What was found', render: (f) => <span className="line-clamp-2">{f.summary}</span> },
            { key: 'detected_by', label: 'Found by', render: (f) => f.detected_by.replace('_', ' ').toLowerCase() },
            { key: 'created_at', label: 'When', render: (f) => fmtDateTime(f.created_at) },
            { key: 'status', label: 'Status', render: (f) => <StatusBadge value={f.status} /> },
          ]}
        />
        {flags.data && flags.data.total > PAGE && (
          <div className="mt-4 flex items-center justify-between text-sm">
            <span className="text-slate-500">{offset + 1}–{Math.min(offset + PAGE, flags.data.total)} of {flags.data.total}</span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Previous</Button>
              <Button variant="secondary" disabled={offset + PAGE >= flags.data.total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
            </div>
          </div>
        )}
      </Card>
    </Page>
  )
}
