import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { HOME_BY_ROLE, useAuth } from '../auth'
import { Brand } from '../components/Layout'
import { Alert, Button, Field, Input } from '../components/ui'

// Demo accounts from backend/scripts/demo_users.md (all use the documented demo password)
const DEMO = [
  ['farmer1', 'Farmer'], ['warehouse1', 'Warehouse'], ['transporter1', 'Transporter'], ['inspector1', 'Inspector'],
  ['buyer1', 'Buyer'], ['analyst1', 'Fraud analyst'], ['admin', 'Admin'],
]
const DEMO_PASSWORD = 'demo1234'

export default function LoginPage() {
  const { user, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  if (user) return <Navigate to={HOME_BY_ROLE[user.role]} replace />

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const u = await login(email, password)
      navigate(location.state?.from ?? HOME_BY_ROLE[u.role], { replace: true })
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-emerald-50 to-slate-100 px-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <Brand />
          <p className="mt-2 text-sm text-slate-600">Agricultural certificate fraud detection &amp; investigation</p>
        </div>
        <form onSubmit={submit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold">Log in</h1>
          <Alert>{error}</Alert>
          <Field label="Email">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
          </Field>
          <Field label="Password">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
          </Field>
          <Button type="submit" busy={busy} className="w-full">Log in</Button>
          <p className="text-center text-sm text-slate-600">
            New farmer or buyer? <Link to="/signup" className="font-medium text-emerald-700 hover:underline">Create an account</Link>
          </p>
        </form>

        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-sm shadow-sm">
          <p className="mb-2 font-medium text-slate-700">Demo accounts <span className="font-normal text-slate-500">(click to fill in)</span></p>
          <div className="flex flex-wrap gap-2">
            {DEMO.map(([name, label]) => (
              <button
                key={name}
                type="button"
                onClick={() => { setEmail(`${name}@agritrust.demo`); setPassword(DEMO_PASSWORD) }}
                className="rounded-full border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:border-emerald-600 hover:text-emerald-800"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-4 text-center text-sm text-slate-600">
          Bought produce? <Link to="/verify" className="font-medium text-emerald-700 hover:underline">Verify a certificate</Link> without logging in.
        </p>
      </div>
    </div>
  )
}
