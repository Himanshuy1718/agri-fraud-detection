// Admin: create accounts and deactivate them (accounts are never deleted: the audit log refers to them).
import { useState } from 'react'
import { api, qs } from '../api/client'
import { Alert, Badge, Button, Card, Field, Input, Page, Select, Table, fmtDate, useAction, useLoad } from '../components/ui'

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
        <Field label="Temporary password" hint="At least 8 characters. Give it to the person privately."><Input type="password" value={f.password} onChange={set('password')} minLength={8} required autoComplete="new-password" /></Field>
        <Field label="Role"><Select value={f.role} onChange={set('role')} options={ROLES.map((r) => ({ value: r, label: r.toLowerCase() }))} /></Field>
        <Button type="submit" busy={act.busy}>Create account</Button>
      </form>
    </Card>
  )
}

export default function UsersPage() {
  const [role, setRole] = useState('')
  const users = useLoad(() => api.get(`/admin/users${qs({ role })}`), [role])
  const act = useAction()
  const toggle = async (u) => { if (await act.run(() => api.patch(`/admin/users/${u.id}/active`, { active: !u.is_active }))) users.reload() }

  return (
    <Page title="Users" subtitle="Deactivated users can no longer log in; their history stays in the audit log.">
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
              { key: 'is_active', label: 'Status', render: (u) => <Badge color={u.is_active ? 'green' : 'gray'}>{u.is_active ? 'active' : 'deactivated'}</Badge> },
              { key: 'action', label: '', render: (u) => <button onClick={() => toggle(u)} className="text-xs font-medium text-emerald-700 hover:underline">{u.is_active ? 'Deactivate' : 'Reactivate'}</button> },
            ]}
          />
        </Card>
        <NewUser onDone={users.reload} />
      </div>
    </Page>
  )
}
