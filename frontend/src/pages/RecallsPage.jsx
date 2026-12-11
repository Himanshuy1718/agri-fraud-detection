// All recalls (analysts). A recall is issued from a batch's trace page.
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { BatchLink } from '../components/shared'
import { Page, Card, Table, cap, fmtDateTime, useLoad } from '../components/ui'

export default function RecallsPage() {
  const recalls = useLoad(() => api.get('/recalls'))
  const navigate = useNavigate()
  return (
    <Page title="Recalls" subtitle="Produce that must not be sold. Each recall covers the batch or lot and every lot made from it; the buyers holding them were notified.">
      <Card>
        <Table
          rows={recalls.data}
          empty="No recalls. To recall produce, open a batch and choose Trace & recall."
          onRowClick={(r) => navigate(`/batches/${r.batch_id}/trace`)}
          columns={[
            { key: 'created_at', label: 'When', render: (r) => fmtDateTime(r.created_at) },
            { key: 'batch_code', label: 'Batch or lot', render: (r) => <BatchLink id={r.batch_id} code={r.batch_code} /> },
            { key: 'crop_type', label: 'Crop', render: (r) => cap(r.crop_type) },
            { key: 'reason', label: 'Reason' },
            { key: 'lots_covered', label: 'Lots below it' },
            { key: 'initiated_by', label: 'By' },
          ]}
        />
      </Card>
    </Page>
  )
}
