// A batch's journey, oldest first. Suspicious events (from fraud evidence) are shown in red.
import { fmtDateTime, fmtKg } from './ui'

const ICON = {
  CREATED: '🌱', PICKED_UP: '📦', SHIPPED: '🚚', DELIVERED: '🏪', STORED_IN: '🏬', STORED_OUT: '📤', SOLD: '💰',
}

export default function Timeline({ events }) {
  if (!events?.length) return <p className="text-sm text-slate-500">No events recorded.</p>
  return (
    <ol className="relative space-y-3 border-l-2 border-slate-200 pl-6">
      {events.map((e) => (
        <li key={e.id} className="relative">
          <span className={`absolute -left-[33px] flex h-6 w-6 items-center justify-center rounded-full text-xs ring-4 ring-white ${e.suspicious ? 'bg-red-100' : 'bg-emerald-100'}`}>
            {ICON[e.event_type] ?? '•'}
          </span>
          <div className={`rounded-lg border px-3 py-2 text-sm ${e.suspicious ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className={`font-semibold ${e.suspicious ? 'text-red-800' : 'text-slate-800'}`}>
                {e.event_type.replaceAll('_', ' ')}
                {e.suspicious && <span className="ml-2 text-xs font-bold uppercase">suspicious</span>}
              </span>
              <span className="text-xs text-slate-500">{fmtDateTime(e.event_time)}</span>
            </div>
            <div className="mt-0.5 text-slate-600">
              {e.location}
              {e.weight_kg != null && <> · <span className="font-medium">{fmtKg(e.weight_kg)}</span></>}
              {e.recorded_by && <> · by {e.recorded_by}</>}
              {!e.recorded_by && e.recorded_by_role && <> · {e.recorded_by_role.toLowerCase()}</>}
            </div>
            {e.note && <div className="mt-1 text-xs italic text-slate-500">“{e.note}”</div>}
          </div>
        </li>
      ))}
    </ol>
  )
}
