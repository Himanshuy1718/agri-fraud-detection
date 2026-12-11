// Warehouse manager: weigh batches in and out of storage.
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import EventForm from '../components/EventForm'
import { BatchLink } from '../components/shared'
import { Card, Page, StatusBadge, Table, cap, fmtKg, useLoad } from '../components/ui'

export default function WarehousePage() {
  const stored = useLoad(() => api.get('/batches?status=IN_STORAGE&limit=100'))
  const navigate = useNavigate()
  return (
    <Page title="Storage" subtitle="Weigh every batch when it comes in and when it leaves. Weight changes beyond the crop's limits are flagged.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Record stored in / out">
          <EventForm
            eventTypes={[{ value: 'STORED_IN', label: 'Stored in' }, { value: 'STORED_OUT', label: 'Stored out (leaving)' }]}
            batchStatus={{ STORED_OUT: 'IN_STORAGE' }}
            locationType="WAREHOUSE"
            onDone={stored.reload}
          />
        </Card>
        <Card title={`In storage now${stored.data ? ` (${stored.data.total})` : ''}`}>
          <Table
            rows={stored.data?.items}
            empty="No batches in storage."
            onRowClick={(b) => navigate(`/batches/${b.id}`)}
            columns={[
              { key: 'batch_code', label: 'Batch', render: (b) => <BatchLink id={b.id} code={b.batch_code} /> },
              { key: 'crop_type', label: 'Crop', render: (b) => cap(b.crop_type) },
              { key: 'initial_weight_kg', label: 'Weight at farm', render: (b) => fmtKg(b.initial_weight_kg) },
              { key: 'status', label: 'Status', render: (b) => <StatusBadge value={b.status} /> },
            ]}
          />
        </Card>
      </div>
    </Page>
  )
}
