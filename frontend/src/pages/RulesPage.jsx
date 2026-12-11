// Admin: switch fraud rules on/off and tune their thresholds.
import { useState } from 'react'
import { api } from '../api/client'
import { Alert, Badge, Button, Card, Input, Page, StatusBadge, useAction, useLoad } from '../components/ui'

function Rule({ rule, onSaved }) {
  const [values, setValues] = useState(rule.threshold)
  const act = useAction()
  const save = (body, msg) => act.run(() => api.patch(`/fraud/rules/${rule.code}`, body), msg).then((r) => r && onSaved())
  const changed = JSON.stringify(values) !== JSON.stringify(rule.threshold)

  return (
    <Card
      title={<span className="flex items-center gap-2">{rule.name} <StatusBadge value={rule.severity} /></span>}
      actions={<Badge color={rule.enabled ? 'green' : 'gray'}>{rule.enabled ? 'on' : 'off'}</Badge>}
    >
      <p className="text-sm text-slate-600">{rule.description}</p>
      <p className="mt-1 text-xs text-slate-500">{rule.code} · {rule.open_flags} open flag(s)</p>
      {Object.keys(values).length > 0 && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {Object.entries(values).map(([k, v]) => (
            <label key={k} className="text-xs">
              <span className="mb-1 block font-medium text-slate-600">{k.replaceAll('_', ' ')}</span>
              <Input type="number" step="any" value={v} onChange={(e) => setValues({ ...values, [k]: Number(e.target.value) })} />
            </label>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {changed && <Button onClick={() => save({ threshold: values }, 'Thresholds saved. They apply from the next check.')} busy={act.busy}>Save thresholds</Button>}
        <Button variant="secondary" onClick={() => save({ enabled: !rule.enabled })} busy={act.busy}>{rule.enabled ? 'Turn off' : 'Turn on'}</Button>
      </div>
      <div className="mt-2"><Alert>{act.error}</Alert><Alert kind="success">{act.message}</Alert></div>
    </Card>
  )
}

export default function RulesPage() {
  const rules = useLoad(() => api.get('/fraud/rules'))
  return (
    <Page title="Fraud rules" subtitle="Thresholds are stored in the database, so they can be tuned without changing code. Every change is audited.">
      <Alert>{rules.error?.message}</Alert>
      <div className="grid gap-6 md:grid-cols-2">
        {rules.data?.map((r) => <Rule key={`${r.code}-${JSON.stringify(r.threshold)}-${r.enabled}`} rule={r} onSaved={rules.reload} />)}
      </div>
    </Page>
  )
}
