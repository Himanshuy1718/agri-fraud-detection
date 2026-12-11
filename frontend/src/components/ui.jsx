// Small reusable building blocks, so every page looks the same.
import { useEffect, useState } from 'react'

export function Page({ title, subtitle, actions, children }) {
  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
        </div>
        {actions}
      </div>
      <div className="space-y-6">{children}</div>
    </div>
  )
}

export function Card({ title, actions, children, className = '' }) {
  return (
    <section className={`min-w-0 rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3">
          <h2 className="font-semibold text-slate-800">{title}</h2>
          {actions}
        </div>
      )}
      <div className="p-5">{children}</div>
    </section>
  )
}

const BUTTON = {
  primary: 'bg-emerald-700 text-white hover:bg-emerald-800',
  secondary: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
  danger: 'bg-red-600 text-white hover:bg-red-700',
}
export function Button({ variant = 'primary', className = '', busy, children, ...props }) {
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${BUTTON[variant]} ${className}`}
      disabled={busy || props.disabled}
      {...props}
    >
      {busy ? 'Working…' : children}
    </button>
  )
}

const INPUT = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20'
export function Field({ label, hint, children }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  )
}
export const Input = (props) => <input className={INPUT} {...props} />
export const Textarea = (props) => <textarea className={INPUT} rows={3} {...props} />
export function Select({ options, placeholder, ...props }) {
  return (
    <select className={INPUT} {...props}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  )
}

export function Alert({ kind = 'error', children }) {
  if (!children) return null
  const style = {
    error: 'border-red-200 bg-red-50 text-red-800',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    info: 'border-sky-200 bg-sky-50 text-sky-900',
  }[kind]
  return <div className={`rounded-lg border px-4 py-3 text-sm ${style}`}>{children}</div>
}

const BADGE = {
  green: 'bg-emerald-100 text-emerald-800',
  red: 'bg-red-100 text-red-800',
  amber: 'bg-amber-100 text-amber-900',
  blue: 'bg-sky-100 text-sky-800',
  gray: 'bg-slate-100 text-slate-700',
  purple: 'bg-violet-100 text-violet-800',
}
export function Badge({ color = 'gray', children }) {
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[color]}`}>{children}</span>
}

// One color per known value, so a status looks the same on every page
const STATUS_COLOR = {
  HIGH: 'red', MED: 'amber', LOW: 'blue',
  VALID: 'green', FLAGGED: 'amber', INVALID: 'red', REVOKED: 'red',
  NEW: 'blue', IN_CASE: 'purple', CONFIRMED: 'red', DISMISSED: 'gray',
  OPEN: 'blue', ASSIGNED: 'purple', INVESTIGATING: 'amber', CLOSED: 'gray',
  FRAUD: 'red', NOT_FRAUD: 'green',
  CREATED: 'gray', IN_STORAGE: 'blue', IN_TRANSIT: 'amber', DELIVERED: 'green', SOLD: 'green',
}
export const StatusBadge = ({ value }) => <Badge color={STATUS_COLOR[value] ?? 'gray'}>{value?.replaceAll('_', ' ')}</Badge>

export function Table({ columns, rows, empty = 'Nothing here yet.', onRowClick, rowClass }) {
  if (!rows?.length) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
            {columns.map((c) => <th key={c.key} className="px-5 py-2 font-medium">{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={r.id ?? i}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={`border-b border-slate-100 last:border-0 ${onRowClick ? 'cursor-pointer hover:bg-slate-50' : ''} ${rowClass?.(r) ?? ''}`}
            >
              {columns.map((c) => (
                <td key={c.key} className="px-5 py-2.5 align-top">{c.render ? c.render(r) : r[c.key]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Stat({ label, value, color = 'text-slate-900' }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-3xl font-bold ${color}`}>{value ?? '–'}</div>
    </div>
  )
}

export const Loading = ({ text = 'Loading…' }) => <p className="py-6 text-center text-sm text-slate-500">{text}</p>

/** Load data when the page opens (and when deps change). Returns { data, error, loading, reload }. */
export function useLoad(load, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    setState((s) => ({ ...s, loading: true }))
    load()
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((error) => !cancelled && setState({ data: null, error, loading: false }))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  return { ...state, reload: () => setTick((t) => t + 1) }
}

/** Run an action (form submit): tracks busy state, error and a success message. */
export function useAction() {
  const [state, setState] = useState({ busy: false, error: null, message: null })
  const run = async (fn, successMessage) => {
    setState({ busy: true, error: null, message: null })
    try {
      const result = await fn()
      setState({ busy: false, error: null, message: typeof successMessage === 'function' ? successMessage(result) : successMessage })
      return result
    } catch (error) {
      setState({ busy: false, error: error.message, message: null })
      return undefined
    }
  }
  return { ...state, run, clear: () => setState({ busy: false, error: null, message: null }) }
}

export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '–')
export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–')
export const fmtKg = (n) => (n == null ? '–' : `${Number(n).toLocaleString('en-IN')} kg`)
export const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
