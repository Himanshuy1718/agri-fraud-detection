// Live alerts: reads the server's event stream (GET /live) and shows what arrives.
//   - analysts / admins: a pop-up for every new HIGH fraud flag; the dashboard refreshes
//   - everyone: a pop-up and the bell's counter for their own notifications (recalls,
//     revoked certificates of produce they bought)
// fetch() is used instead of EventSource so the login token can go in the header.
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { API_URL, api, session } from '../api/client'
import { fmtDateTime } from './ui'

/** Other components (e.g. the fraud dashboard) can listen to this window event. */
export const LIVE_EVENT = 'agritrust:live'

function useLiveStream(onEvent) {
  const handler = useRef(onEvent)
  handler.current = onEvent
  useEffect(() => {
    let stopped = false
    let controller
    let retry = 1000
    async function connect() {
      while (!stopped) {
        controller = new AbortController()
        try {
          const res = await fetch(`${API_URL}/live`, {
            headers: { Authorization: `Bearer ${session.token()}` }, signal: controller.signal,
          })
          if (res.status === 401) return // logged out
          if (!res.ok) throw new Error(`live: ${res.status}`)
          retry = 1000
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let cut
            while ((cut = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, cut)
              buffer = buffer.slice(cut + 2)
              const type = /^event: (.+)$/m.exec(block)?.[1]
              const data = /^data: (.+)$/m.exec(block)?.[1]
              if (type && type !== 'ready' && data) {
                const event = { ...JSON.parse(data), type }
                handler.current(event)
                window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: event }))
              }
            }
          }
        } catch { /* network error or aborted */ }
        if (stopped) return
        // Connection dropped (server restart, sleep...): try again, waiting longer each time
        await new Promise((r) => setTimeout(r, retry))
        retry = Math.min(retry * 2, 30000)
      }
    }
    connect()
    return () => { stopped = true; controller?.abort() }
  }, [])
}

function Toasts({ toasts, dismiss }) {
  return (
    <div className="fixed right-4 bottom-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.key} role="status" className={`rounded-lg border p-3 text-sm shadow-lg ${t.tone === 'red' ? 'border-red-300 bg-red-50 text-red-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">{t.title}</p>
            <button onClick={() => dismiss(t.key)} className="text-xs opacity-70 hover:opacity-100" aria-label="Dismiss">✕</button>
          </div>
          <p className="mt-0.5">{t.body}</p>
          {t.link && <Link to={t.link} onClick={() => dismiss(t.key)} className="mt-1 inline-block text-xs font-semibold underline">Open</Link>}
        </div>
      ))}
    </div>
  )
}

/** Bell with unread count and the latest notifications. */
function Bell({ inbox, reload }) {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const unread = inbox?.unread ?? 0
  const openItem = async (n) => {
    setOpen(false)
    if (!n.read_at) await api.post(`/notifications/${n.id}/read`).catch(() => {})
    reload()
    if (n.batch_id) navigate(`/batches/${n.batch_id}`)
  }
  const readAll = async () => { await api.post('/notifications/read-all').catch(() => {}); reload() }
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="relative rounded-lg border border-slate-300 px-2.5 py-1.5 hover:bg-slate-50" aria-label={`Notifications (${unread} unread)`}>
        <span aria-hidden>🔔</span>
        {unread > 0 && <span className="absolute -top-1.5 -right-1.5 rounded-full bg-red-600 px-1.5 text-xs font-bold text-white">{unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
            <span className="text-sm font-semibold">Notifications</span>
            {unread > 0 && <button onClick={readAll} className="text-xs font-medium text-emerald-700 hover:underline">Mark all read</button>}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {!inbox?.items.length && <li className="px-3 py-4 text-center text-sm text-slate-500">No notifications.</li>}
            {inbox?.items.map((n) => (
              <li key={n.id}>
                <button onClick={() => openItem(n)} className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-slate-50 ${n.read_at ? 'text-slate-500' : ''}`}>
                  <span className={`block ${n.read_at ? '' : 'font-semibold text-slate-900'}`}>{n.title}</span>
                  <span className="block text-xs">{n.body}</span>
                  <span className="block text-xs text-slate-400">{fmtDateTime(n.created_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export default function LiveAlerts({ role }) {
  const [inbox, setInbox] = useState(null)
  const [toasts, setToasts] = useState([])
  const reload = () => api.get('/notifications').then(setInbox).catch(() => {})
  useEffect(() => { reload() }, [])

  const dismiss = (key) => setToasts((all) => all.filter((t) => t.key !== key))
  const toast = (t) => {
    const key = `${Date.now()}-${Math.random()}`
    setToasts((all) => [...all.slice(-3), { ...t, key }]) // at most 4 on screen
    setTimeout(() => dismiss(key), 10000)
  }

  useLiveStream((event) => {
    if (event.type === 'notification') {
      reload()
      toast({ tone: 'red', title: event.title, body: event.body, link: event.batch_id ? `/batches/${event.batch_id}` : null })
    } else if (event.type === 'flag' && ['ANALYST', 'ADMIN'].includes(role)) {
      toast({ tone: 'amber', title: `New HIGH alert: ${event.rule_code.replaceAll('_', ' ')}`, body: event.summary, link: '/fraud' })
    }
  })

  return (
    <>
      <Bell inbox={inbox} reload={reload} />
      <Toasts toasts={toasts} dismiss={dismiss} />
    </>
  )
}
