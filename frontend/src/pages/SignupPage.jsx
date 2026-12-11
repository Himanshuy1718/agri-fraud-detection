// Farmers and buyers request an account. It stays "pending" until an admin checks
// the details and approves it; other roles are created by the admin only.
import { useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { api } from '../api/client'
import { HOME_BY_ROLE, useAuth } from '../auth'
import { Brand } from '../components/Layout'
import { Alert, Button, Field, Input, Textarea } from '../components/ui'

const ROLES = [
  ['FARMER', 'Farmer', 'I grow produce and record my harvests'],
  ['BUYER', 'Buyer', 'I buy produce and check its certificates'],
]

export default function SignupPage() {
  const { user } = useAuth()
  const [f, setF] = useState({ name: '', email: '', phone: '', password: '', confirm: '', role: 'FARMER', note: '' })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)

  if (user) return <Navigate to={HOME_BY_ROLE[user.role]} replace />
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })

  const submit = async (e) => {
    e.preventDefault()
    if (f.password !== f.confirm) return setError('The two passwords do not match')
    setBusy(true)
    setError(null)
    try {
      const { confirm: _confirm, ...body } = f
      setDone(await api.post('/auth/signup', { ...body, note: body.note || undefined }))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-emerald-50 to-slate-100 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <Brand />
          <p className="mt-2 text-sm text-slate-600">Create an account</p>
        </div>

        {done ? (
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 text-2xl">⏳</div>
            <h1 className="text-lg font-semibold">Request sent</h1>
            <p className="text-sm text-slate-600">
              Thanks, {done.name}. An administrator will check your details. You can log in as <b>{done.email}</b> once your account is approved.
            </p>
            <Link to="/login" className="inline-block text-sm font-medium text-emerald-700 hover:underline">Back to log in</Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h1 className="text-lg font-semibold">Sign up</h1>
            <Alert>{error}</Alert>

            <fieldset>
              <legend className="mb-1 text-sm font-medium text-slate-700">I am a</legend>
              <div className="grid grid-cols-2 gap-2">
                {ROLES.map(([value, label, hint]) => (
                  <label key={value} className={`cursor-pointer rounded-lg border-2 p-3 text-sm ${f.role === value ? 'border-emerald-600 bg-emerald-50' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="radio" name="role" value={value} checked={f.role === value} onChange={set('role')} className="sr-only" />
                    <span className="block font-semibold">{label}</span>
                    <span className="text-xs text-slate-500">{hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <Field label={f.role === 'BUYER' ? 'Name or business name' : 'Full name'}>
              <Input value={f.name} onChange={set('name')} required minLength={2} autoComplete="name" />
            </Field>
            <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} required autoComplete="email" /></Field>
            <Field label="Phone"><Input type="tel" value={f.phone} onChange={set('phone')} required placeholder="+91 98765 43210" autoComplete="tel" /></Field>
            <Field
              label={f.role === 'FARMER' ? 'Village, land size and land record number' : 'Market and trade licence number'}
              hint="Helps the administrator verify you faster"
            >
              <Textarea rows={2} value={f.note} onChange={set('note')} maxLength={500}
                placeholder={f.role === 'FARMER' ? 'e.g. Lasalgaon, 3 ha, 7/12 record no. 418/2' : 'e.g. Vashi APMC, licence MUM-APMC-22871'} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Password"><Input type="password" value={f.password} onChange={set('password')} required minLength={8} autoComplete="new-password" /></Field>
              <Field label="Confirm password"><Input type="password" value={f.confirm} onChange={set('confirm')} required minLength={8} autoComplete="new-password" /></Field>
            </div>
            <Button type="submit" busy={busy} className="w-full">Request account</Button>
            <p className="text-xs text-slate-500">
              Inspectors, transporters, warehouse staff and analysts get their accounts from the administrator.
            </p>
          </form>
        )}

        <p className="mt-4 text-center text-sm text-slate-600">
          Already have an account? <Link to="/login" className="font-medium text-emerald-700 hover:underline">Log in</Link>
        </p>
      </div>
    </div>
  )
}
