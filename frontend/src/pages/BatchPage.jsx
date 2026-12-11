// One batch: details, journey, shipments, certificates (and fraud flags for analysts).
import { useParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth'
import { CertificateFiles } from '../components/shared'
import Timeline from '../components/Timeline'
import { Alert, Card, Loading, Page, StatusBadge, Table, cap, fmtDate, fmtDateTime, fmtKg, useLoad } from '../components/ui'

const CAN_OPEN_FILES = ['INSPECTOR', 'FARMER', 'ANALYST', 'ADMIN']

export default function BatchPage() {
  const { id } = useParams()
  const { user } = useAuth()
  const isAnalyst = ['ANALYST', 'ADMIN'].includes(user.role)
  const batch = useLoad(() => api.get(`/batches/${id}`), [id])
  const flags = useLoad(() => (isAnalyst ? api.get(`/fraud/flags?batch_id=${id}`) : Promise.resolve(null)), [id])

  if (batch.loading) return <Loading />
  if (batch.error) return <Page title="Batch"><Alert>{batch.error.message}</Alert></Page>
  const b = batch.data

  return (
    <Page title={`Batch ${b.batch_code}`} subtitle={`${cap(b.crop_type)} from ${b.farm_name}`} actions={<StatusBadge value={b.status} />}>
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Details">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Crop</dt><dd>{cap(b.crop_type)}</dd>
            <dt className="text-slate-500">Farm</dt><dd>{b.farm_name}</dd>
            <dt className="text-slate-500">Harvested</dt><dd>{fmtDate(b.harvest_date)}</dd>
            <dt className="text-slate-500">Weight at farm</dt><dd>{fmtKg(b.initial_weight_kg)}</dd>
            <dt className="text-slate-500">Recorded</dt><dd>{fmtDateTime(b.created_at)}</dd>
          </dl>
        </Card>
        <Card title="Journey" className="lg:col-span-2">
          <Timeline events={b.timeline} />
        </Card>
      </div>

      {isAnalyst && flags.data && (
        <Card title={`Fraud flags (${flags.data.total})`}>
          <Table
            rows={flags.data.items}
            empty="No fraud flags for this batch."
            columns={[
              { key: 'severity', label: 'Severity', render: (f) => <StatusBadge value={f.severity} /> },
              { key: 'rule_name', label: 'Rule' },
              { key: 'summary', label: 'What was found' },
              { key: 'status', label: 'Status', render: (f) => <StatusBadge value={f.status} /> },
            ]}
          />
        </Card>
      )}

      <Card title="Shipments">
        <Table
          rows={b.shipments}
          empty="Not shipped yet."
          columns={[
            { key: 'route', label: 'Route', render: (s) => `${s.from_location} → ${s.to_location}` },
            { key: 'distance_km', label: 'Distance', render: (s) => `${s.distance_km} km` },
            { key: 'shipped_at', label: 'Shipped', render: (s) => fmtDateTime(s.shipped_at) },
            { key: 'delivered_at', label: 'Delivered', render: (s) => fmtDateTime(s.delivered_at) },
            {
              key: 'avg_speed_kmph', label: 'Avg speed',
              render: (s) => (s.avg_speed_kmph == null ? 'on the road'
                : <span className={s.avg_speed_kmph > 80 ? 'font-semibold text-red-700' : ''}>{s.avg_speed_kmph} km/h</span>),
            },
            { key: 'transporter', label: 'Transporter' },
          ]}
        />
      </Card>

      <Card title="Certificates">
        <Table
          rows={b.certificates}
          empty="No certificate issued for this batch."
          columns={[
            { key: 'id', label: 'No.', render: (c) => `#${c.id}` },
            { key: 'grade', label: 'Grade' },
            { key: 'inspector', label: 'Inspector' },
            { key: 'issued_at', label: 'Issued', render: (c) => fmtDate(c.issued_at) },
            { key: 'valid_until', label: 'Valid until', render: (c) => fmtDate(c.valid_until) },
            { key: 'status', label: 'Status', render: (c) => <StatusBadge value={c.status} /> },
            ...(CAN_OPEN_FILES.includes(user.role) ? [{ key: 'files', label: '', render: (c) => <CertificateFiles certId={c.id} /> }] : []),
          ]}
        />
      </Card>
    </Page>
  )
}
