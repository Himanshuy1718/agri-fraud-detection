// Admin: create accounts and deactivate them (accounts are never deleted: the audit log refers to them).
import { useState } from 'react'
import { api, qs } from '../api/client'
import { Alert, Badge, Button, Card, Field, Input, Page, Select, Table, fmtDate, fmtDateTime, useAction, useLoad } from '../components/ui'

const ROLES = ['FARMER', 'WAREHOUSE', 'TRANSPORTER', 'INSPECTOR', 'BUYER', 'ANALYST', 'ADMIN']

function NewUser({ onDone }) {
  const empty = { name: '', email: '', password: '', role: 'FARMER' }
  const [f, setF] = useState(empty)
  const act = useAction()
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const submit = async (e) => {
    e.preventDefault()
    if (await act.run(() => api.post('/admin/users', f), (u) => `Account created for ${u.email}.`)) { setF(empty); onDone() }
  }
  return (
    <Card title="New account">
      <form onSubmit={submit} className="space-y-3">
        <Alert>{act.error}</Alert>
        <Alert kind="success">{act.message}</Alert>
        <Field label="Name"><Input value={f.name} onChange={set('name')} required /></Field>
        <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} required /></Field>
        <Field label="Temporary password" hint="At least 8 characters. Give it to the person privately; they must choose their own password when they first log in."><Input type="password" value={f.password} onChange={set('password')} minLength={8} required autoComplete="new-password" /></Field>
        <Field label="Role"><Select value={f.role} onChange={set('role')} options={ROLES.map((r) => ({ value: r, label: r.toLowerCase() }))} /></Field>
        <Button type="submit" busy={act.busy}>Create account</Button>
      </form>
    </Card>
  )
}

// Forgotten password: set a temporary one; the person must replace it at their next login
function ResetPassword({ u, onClose, onDone }) {
  const [temp, setTemp] = useState('')
  const act = useAction()
  const submit = async (e) => {
    e.preventDefault()
    if (await act.run(() => api.post(`/admin/users/${u.id}/reset-password`, { temporary_password: temp }), (r) => r.message)) {
      setTemp('')
      onDone()
    }
  }
  return (
    <Card title={`Reset password: ${u.name}`} actions={<button onClick={onClose} className="text-sm text-slate-500 hover:text-slate-800">Close ✕</button>}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-slate-600">
          You never see their old password. The temporary one you set here logs them out everywhere, and they must choose their own when they next log in.
        </p>
        <Alert>{act.error}</Alert>
        <Alert kind="success">{act.message}</Alert>
        <Field label="Temporary password" hint="At least 8 characters. Give it to the person privately.">
          <Input type="password" value={temp} onChange={(e) => setTemp(e.target.value)} minLength={8} required autoComplete="new-password" />
        </Field>
        <Button type="submit" busy={act.busy}>Set temporary password</Button>
      </form>
    </Card>
  )
}

// One sign-up request: approve, or reject with a reason the person will see
function Request({ u, onDone }) {
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const act = useAction()
  const review = async (decision) => {
    if (await act.run(() => api.post(`/admin/users/${u.id}/review`, { decision, note: note || undefined }))) onDone()
  }
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">{u.name} <Badge color="amber">{u.role.toLowerCase()}</Badge></p>
          <p className="text-sm text-slate-600">{u.email} · {u.phone}</p>
          <p className="text-xs text-slate-500">Requested {fmtDateTime(u.created_at)}</p>
        </div>
        {!rejecting && (
          <div className="flex gap-2">
            <Button onClick={() => review('APPROVE')} busy={act.busy}>Approve</Button>
            <Button variant="secondary" onClick={() => setRejecting(true)}>Reject</Button>
          </div>
        )}
      </div>
      {u.signup_note && <p className="mt-2 rounded bg-white px-3 py-2 text-sm text-slate-700">“{u.signup_note}”</p>}
      {rejecting && (
        <div className="mt-3 space-y-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (the person sees this when they try to log in)" autoFocus />
          <div className="flex gap-2">
            <Button variant="danger" onClick={() => review('REJECT')} busy={act.busy} disabled={note.trim().length < 5}>Reject request</Button>
            <Button variant="secondary" onClick={() => { setRejecting(false); act.clear() }}>Cancel</Button>
          </div>
        </div>
      )}
      <div className="mt-2"><Alert>{act.error}</Alert></div>
    </div>
  )
}

function PendingRequests({ onChange }) {
  const pending = useLoad(() => api.get('/admin/users?status=PENDING'))
  if (!pending.data?.length) return null
  const done = () => { pending.reload(); onChange() }
  return (
    <Card title={`Waiting for approval (${pending.data.length})`} className="mb-6">
      <p className="mb-3 text-sm text-slate-600">
        Farmers and buyers who signed up themselves. Check their details (land record, trade licence, phone) before approving: fake farmer accounts could be used to hide over-production from the mass-balance check.
      </p>
      <div className="space-y-3">{pending.data.map((u) => <Request key={u.id} u={u} onDone={done} />)}</div>
    </Card>
  )
}

const STATUS = { ACTIVE: ['green', 'active'], PENDING: ['amber', 'pending'], REJECTED: ['red', 'rejected'] }

export default function UsersPage() {
  const [role, setRole] = useState('')
  const users = useLoad(() => api.get(`/admin/users${qs({ role })}`), [role])
  const act = useAction()
  const [resetting, setResetting] = useState(null)
  const toggle = async (u) => { if (await act.run(() => api.patch(`/admin/users/${u.id}/active`, { active: !u.is_active }))) users.reload() }

  return (
    <Page title="Users" subtitle="Deactivated users can no longer log in; their history stays in the audit log.">
      <PendingRequests onChange={users.reload} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`Accounts${users.data ? ` (${users.data.length})` : ''}`} className="lg:col-span-2"
          actions={<div className="w-40"><Select value={role} onChange={(e) => setRole(e.target.value)} placeholder="All roles" options={ROLES.map((r) => ({ value: r, label: r.toLowerCase() }))} /></div>}>
          <Alert>{act.error}</Alert>
          <Table
            rows={users.data}
            columns={[
              { key: 'id', label: '#' },
              { key: 'name', label: 'Name' },
              { key: 'email', label: 'Email' },
              { key: 'role', label: 'Role', render: (u) => u.role.toLowerCase() },
              { key: 'created_at', label: 'Since', render: (u) => fmtDate(u.created_at) },
              {
                key: 'status', label: 'Status',
                render: (u) => (!u.is_active
                  ? <Badge color="gray">deactivated</Badge>
                  : <span title={u.review_note ? `${u.review_note} (${u.reviewed_by_name})` : undefined}><Badge color={STATUS[u.status][0]}>{STATUS[u.status][1]}</Badge>{u.must_change_password && u.status === 'ACTIVE' && <span className="ml-1 text-[11px] text-amber-700" title="Still using the password the admin set">temp. password</span>}</span>),
              },
              {
                key: 'action', label: '',
                render: (u) => u.status === 'ACTIVE' && (
                  <span className="flex gap-3 whitespace-nowrap">
                    <button onClick={() => setResetting(u)} className="text-xs font-medium text-emerald-700 hover:underline">Reset password</button>
                    <button onClick={() => toggle(u)} className="text-xs font-medium text-emerald-700 hover:underline">{u.is_active ? 'Deactivate' : 'Reactivate'}</button>
                  </span>
                ),
              },
            ]}
          />
        </Card>
        <div className="min-w-0 space-y-6">
          {resetting && <ResetPassword key={resetting.id} u={resetting} onClose={() => setResetting(null)} onDone={users.reload} />}
          <NewUser onDone={users.reload} />
        </div>
      </div>
    </Page>
  )
}
