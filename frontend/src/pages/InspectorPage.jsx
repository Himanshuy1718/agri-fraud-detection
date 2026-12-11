// Inspector: issue a certificate for a batch (the system generates the PDF, or upload one).
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import { BatchLink, BatchPicker, CertificateFiles, FraudAlerts } from '../components/shared'
import { Alert, Button, Card, Field, Input, Page, Select, StatusBadge, Table, cap, fmtDate, useAction, useLoad } from '../components/ui'

const GRADES = [
  { value: 'A', label: 'A: premium (uniform, no defects)' },
  { value: 'B', label: 'B: good (minor defects)' },
  { value: 'C', label: 'C: fair (visible defects)' },
]

function IssueForm({ onIssued }) {
  const [batch, setBatch] = useState(null)
  const [grade, setGrade] = useState('A')
  const [validDays, setValidDays] = useState(180)
  const [mode, setMode] = useState('generate')
  const [file, setFile] = useState(null)
  const [issued, setIssued] = useState(null)
  const act = useAction()

  const submit = async (e) => {
    e.preventDefault()
    const cert = await act.run(() => {
      if (mode === 'generate') return api.post('/certificates/generate', { batch_id: batch.id, grade, valid_days: Number(validDays) })
      const form = new FormData()
      form.append('batch_id', batch.id)
      form.append('grade', grade)
      form.append('valid_days', validDays)
      form.append('file', file)
      return api.upload('/certificates', form)
    })
    if (cert) { setIssued(cert); onIssued() }
  }
  const verifyPath = issued && new URL(issued.verify_url).pathname + new URL(issued.verify_url).search

  return (
    <Card title="Issue a certificate">
      <form onSubmit={submit} className="space-y-4">
        <Alert>{act.error}</Alert>
        <BatchPicker value={batch} onChange={setBatch} />
        <p className="-mt-2 text-xs text-slate-500">Crop, quantity, farm and harvest date come from the recorded batch; you only judge the grade.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Grade"><Select value={grade} onChange={(e) => setGrade(e.target.value)} options={GRADES} /></Field>
          <Field label="Valid for (days)"><Input type="number" min="1" max="730" value={validDays} onChange={(e) => setValidDays(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" checked={mode === 'generate'} onChange={() => setMode('generate')} /> Generate the PDF (with QR code)</label>
          <label className="flex items-center gap-2"><input type="radio" checked={mode === 'upload'} onChange={() => setMode('upload')} /> Upload a PDF from a certification body</label>
        </div>
        {mode === 'upload' && <input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files[0])} className="text-sm" required />}
        <Button type="submit" busy={act.busy} disabled={!batch}>Issue certificate</Button>
      </form>

      {issued && (
        <div className="mt-5 space-y-3 border-t border-slate-100 pt-4">
          <Alert kind={issued.reuse_detected ? 'warning' : 'success'}>
            {issued.reuse_detected
              ? <>Certificate {issued.certificate_number} saved, but <b>this exact file is already attached to {issued.reused_from.map((r) => r.batch_code).join(', ')}</b>. It has been recorded as evidence.</>
              : <>Certificate <b>{issued.certificate_number}</b> issued for {issued.batch_code}.</>}
          </Alert>
          <FraudAlerts flags={issued.fraud_flags} />
          <CertificateFiles certId={issued.id} />
          <p className="text-sm">QR link: <Link to={verifyPath} className="break-all font-medium text-emerald-700 hover:underline">{issued.verify_url}</Link></p>
        </div>
      )}
    </Card>
  )
}

export default function InspectorPage() {
  const certs = useLoad(() => api.get('/certificates?mine=true'))
  return (
    <Page title="Issue certificates" subtitle="Inspect the batch, pick the grade, and the system produces a signed certificate with a QR code.">
      <IssueForm onIssued={certs.reload} />
      <Card title="Certificates I issued">
        <Table
          rows={certs.data}
          empty="You have not issued any certificates yet."
          columns={[
            { key: 'certificate_number', label: 'Certificate' },
            { key: 'batch_code', label: 'Batch', render: (c) => <BatchLink id={c.batch_id} code={c.batch_code} /> },
            { key: 'crop_type', label: 'Crop', render: (c) => cap(c.crop_type) },
            { key: 'grade', label: 'Grade' },
            { key: 'issued_at', label: 'Issued', render: (c) => fmtDate(c.issued_at) },
            { key: 'status', label: 'Status', render: (c) => <StatusBadge value={c.status} /> },
            { key: 'files', label: '', render: (c) => <CertificateFiles certId={c.id} /> },
          ]}
        />
      </Card>
    </Page>
  )
}
