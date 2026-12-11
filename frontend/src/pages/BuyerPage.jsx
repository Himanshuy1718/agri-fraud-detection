// Buyer (trader / wholesaler): check the certificate, then record the purchase.
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import EventForm from '../components/EventForm'
import { BatchLink } from '../components/shared'
import { Card, Page, StatusBadge, Table, cap, fmtKg, useLoad } from '../components/ui'

export default function BuyerPage() {
  const delivered = useLoad(() => api.get('/batches?status=DELIVERED&limit=100'))
  const navigate = useNavigate()
  return (
    <Page title="Purchases" subtitle="Before paying a premium, scan the certificate QR code. Then record the purchase.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="1. Check the certificate">
          <p className="text-sm text-slate-600">Scan the QR code on the certificate or bag. You will see if it is genuine, and the whole journey of the produce.</p>
          <Link to="/verify" className="mt-3 inline-flex rounded-lg bg-emerald-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-800">Verify a certificate</Link>
        </Card>
        <Card title="2. Record the purchase">
          <EventForm
            eventTypes={[{ value: 'SOLD', label: 'Bought' }]}
            batchStatus={{ SOLD: 'DELIVERED' }}
            locationType="MARKET"
            needsWeight={false}
            submitLabel="Mark as bought"
            onDone={delivered.reload}
          />
        </Card>
      </div>
      <Card title="Delivered to markets, ready to buy">
        <Table
          rows={delivered.data?.items}
          empty="No delivered batches."
          onRowClick={(b) => navigate(`/batches/${b.id}`)}
          columns={[
            { key: 'batch_code', label: 'Batch', render: (b) => <BatchLink id={b.id} code={b.batch_code} /> },
            { key: 'crop_type', label: 'Crop', render: (b) => cap(b.crop_type) },
            { key: 'farm_name', label: 'Farm' },
            { key: 'initial_weight_kg', label: 'Weight at farm', render: (b) => fmtKg(b.initial_weight_kg) },
            { key: 'status', label: 'Status', render: (b) => <StatusBadge value={b.status} /> },
          ]}
        />
      </Card>
    </Page>
  )
}
