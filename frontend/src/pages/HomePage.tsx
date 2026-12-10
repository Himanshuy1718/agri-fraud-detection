import { useEffect, useState } from 'react'
import { apiGet, type Health } from '../api/client'

export default function HomePage() {
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    apiGet<Health>('/health')
      .then(setHealth)
      .catch((e: Error) => setError(e.message))
  }, [])

  return (
    <main className="mx-auto max-w-3xl px-4 py-12">
      <h1 className="text-3xl font-bold text-emerald-700">AgriTrust</h1>
      <p className="mt-2 text-slate-600">
        Certificate fraud detection &amp; investigation platform
      </p>

      <section className="mt-8 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold">System status</h2>
        {error && <p className="mt-3 text-red-600">API unreachable: {error}</p>}
        {!error && !health && <p className="mt-3 text-slate-500">Checking…</p>}
        {health && (
          <ul className="mt-3 space-y-1">
            <li>
              API: <span className="font-medium text-emerald-700">{health.status}</span>
            </li>
            <li>
              Database:{' '}
              <span
                className={
                  health.database === 'up'
                    ? 'font-medium text-emerald-700'
                    : 'font-medium text-red-600'
                }
              >
                {health.database}
              </span>
            </li>
          </ul>
        )}
      </section>
    </main>
  )
}
