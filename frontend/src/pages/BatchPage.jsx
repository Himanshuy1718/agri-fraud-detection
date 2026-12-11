// One batch or lot: details, stock, journey, shipments, sales, certificates (and fraud flags
// and trace for analysts).
import { Link, useParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth'
import { BatchLink, CertificateFiles, LotQr } from '../components/shared'
import Timeline from '../components/Timeline'
import { Alert, Card, Loading, Page, StatusBadge, Table, cap, fmtDate, fmtDateTime, fmtKg, useLoad } from '../components/ui'

const CAN_OPEN_FILES = ['INSPECTOR', 'FARMER', 'ANALYST', 'ADMIN']
const CAN_SHOW_LOT_QR = ['BUYER', 'FARMER', 'ANALYST', 'ADMIN']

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
    <Page
      title={`${b.parent ? 'Lot' : 'Batch'} ${b.batch_code}`}
      subtitle={`${cap(b.crop_type)} from ${b.farm_name}`}
      actions={(
        <div className="flex items-center gap-2">
          {isAnalyst && <Link to={`/batches/${b.id}/trace`} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">Trace &amp; recall</Link>}
          <StatusBadge value={b.status} />
        </div>
      )}
    >
      {b.recall && (
        <Alert>
          <p className="font-semibold">RECALLED on {fmtDate(b.recall.created_at)}</p>
          <p>{b.recall.reason}. This produce must not be sold.</p>
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Details">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Crop</dt><dd>{cap(b.crop_type)}</dd>
            <dt className="text-slate-500">Farm</dt><dd>{b.farm_name}</dd>
            <dt className="text-slate-500">Harvested</dt><dd>{fmtDate(b.harvest_date)}</dd>
            <dt className="text-slate-500">{b.parent ? 'Quantity bought' : 'Weight at farm'}</dt><dd>{fmtKg(b.initial_weight_kg)}</dd>
            {b.parent && <><dt className="text-slate-500">Bought from</dt><dd><BatchLink id={b.parent.id} code={b.parent.batch_code} /></dd></>}
            <dt className="text-slate-500">Last weighed</dt><dd>{fmtKg(b.measured_kg)}</dd>
            <dt className="text-slate-500">Sold so far</dt><dd>{fmtKg(b.sold_kg)}</dd>
            <dt className="text-slate-500">Left</dt>
            <dd className={Number(b.remaining_kg) < 0 ? 'font-semibold text-red-700' : 'font-medium'}>
              {fmtKg(b.remaining_kg)}{Number(b.remaining_kg) < 0 && ' (oversold)'}
            </dd>
            <dt className="text-slate-500">Recorded</dt><dd>{fmtDateTime(b.created_at)}</dd>
          </dl>
          {CAN_SHOW_LOT_QR.includes(user.role) && <div className="mt-4 border-t border-slate-100 pt-3"><LotQr batchId={b.id} label="QR for this lot" /></div>}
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

      {(b.sales.length > 0 || b.lots.length > 0) && (
        <Card title="Sales and the lots they became">
          <Table
            rows={b.sales}
            empty="You cannot see the buyers of this batch."
            columns={[
              { key: 'sold_at', label: 'Bought', render: (x) => fmtDateTime(x.sold_at) },
              { key: 'buyer', label: 'Buyer' },
              { key: 'quantity_kg', label: 'Quantity', render: (x) => fmtKg(x.quantity_kg) },
              { key: 'location', label: 'Market' },
              { key: 'lot_code', label: 'Lot', render: (x) => (x.lot_batch_id ? <BatchLink id={x.lot_batch_id} code={x.lot_code} /> : '–') },
            ]}
          />
          {b.lots.length > b.sales.length && (
            <p className="mt-3 text-sm text-slate-600">
              {b.lots.length} lots were bought from this batch in total
              {b.sales.length > 0 ? ` (you see the buyers of ${b.sales.length})` : ''}.
            </p>
          )}
        </Card>
      )}

      <Card title="Certificates">
        <Table
          rows={b.certificates}
          empty={b.parent ? 'Lots carry the certificate of the harvest batch they came from.' : 'No certificate issued for this batch.'}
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
