// Change your own password. Also shown straight after the first login when the
// admin chose the password (or reset it), until the user picks their own.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { HOME_BY_ROLE, useAuth } from '../auth'
import { Alert, Button, Card, Field, Input, Page } from '../components/ui'

export default function ChangePasswordPage() {
  const { user, replaceSession } = useAuth()
  const navigate = useNavigate()
  const forced = user.must_change_password
  const [f, setF] = useState({ current: '', next: '', confirm: '' })
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })

  const submit = async (e) => {
    e.preventDefault()
    setError(null)
    if (f.next !== f.confirm) return setError('The two new passwords do not match')
    setBusy(true)
    try {
      const res = await api.post('/auth/change-password', { current_password: f.current, new_password: f.next })
      replaceSession(res.access_token, res.user)
      if (forced) navigate(HOME_BY_ROLE[res.user.role], { replace: true })
      else { setDone(res.message); setF({ current: '', next: '', confirm: '' }) }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Page title="Change password" subtitle={forced ? undefined : 'Changing your password logs you out on every other device.'}>
      <div className="max-w-md">
        {forced && (
          <div className="mb-4">
            <Alert kind="warning">
              Welcome, {user.name}. Your password was set by the administrator. Choose your own password to continue, so that only you know it.
            </Alert>
          </div>
        )}
        <Card>
          <form onSubmit={submit} className="space-y-4">
            <Alert>{error}</Alert>
            <Alert kind="success">{done}</Alert>
            <Field label={forced ? 'Password from the administrator' : 'Current password'}>
              <Input type="password" value={f.current} onChange={set('current')} required autoComplete="current-password" />
            </Field>
            <Field label="New password" hint="At least 8 characters">
              <Input type="password" value={f.next} onChange={set('next')} required minLength={8} autoComplete="new-password" />
            </Field>
            <Field label="Repeat new password">
              <Input type="password" value={f.confirm} onChange={set('confirm')} required minLength={8} autoComplete="new-password" />
            </Field>
            <Button type="submit" busy={busy}>{forced ? 'Save and continue' : 'Change password'}</Button>
          </form>
        </Card>
      </div>
    </Page>
  )
}
