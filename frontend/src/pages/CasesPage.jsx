// Analyst: all investigation cases, active ones first.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, qs } from '../api/client'
import { Card, Page, StatusBadge, Table, fmtDateTime, useLoad } from '../components/ui'

const TABS = [['ACTIVE', 'Active'], ['mine', 'Assigned to me'], ['CLOSED', 'Closed'], ['', 'All']]

export default function CasesPage() {
  const [tab, setTab] = useState('ACTIVE')
  const navigate = useNavigate()
  const query = tab === 'mine' ? { status: 'ACTIVE', mine: true } : { status: tab }
  const cases = useLoad(() => api.get(`/cases${qs({ ...query, limit: 100 })}`), [tab])

  return (
    <Page title="Cases" subtitle="Open a case from a flag on the fraud dashboard, investigate, and record a decision.">
      <div className="flex flex-wrap gap-2">
        {TABS.map(([value, label]) => (
          <button
            key={value}
            onClick={() => setTab(value)}
            className={`rounded-full px-3 py-1 text-sm font-medium ${tab === value ? 'bg-emerald-700 text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <Card>
        <Table
          rows={cases.data?.items}
          empty="No cases here."
          onRowClick={(c) => navigate(`/cases/${c.id}`)}
          columns={[
            { key: 'id', label: 'Case', render: (c) => <span className="font-semibold">#{c.id}</span> },
            { key: 'severity', label: 'Severity', render: (c) => <StatusBadge value={c.severity} /> },
            { key: 'rule_name', label: 'Rule' },
            { key: 'summary', label: 'Flag', render: (c) => <span className="line-clamp-2">{c.summary}</span> },
            { key: 'assigned_to_name', label: 'Assigned to', render: (c) => c.assigned_to_name ?? <span className="text-slate-400">nobody</span> },
            { key: 'status', label: 'Status', render: (c) => <StatusBadge value={c.status} /> },
            { key: 'decision', label: 'Decision', render: (c) => (c.decision ? <StatusBadge value={c.decision} /> : '–') },
            { key: 'opened_at', label: 'Opened', render: (c) => fmtDateTime(c.opened_at) },
          ]}
        />
      </Card>
    </Page>
  )
}
