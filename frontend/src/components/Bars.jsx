// Simple bar charts drawn with plain HTML (no chart library needed).

/** Horizontal bars: rows of { label, value, color? }. */
export function HBars({ rows, onClick }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (!rows.length) return <p className="text-sm text-slate-500">No data.</p>
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <button
          type="button"
          key={r.label}
          onClick={onClick ? () => onClick(r) : undefined}
          className={`grid w-full grid-cols-[10rem_1fr_2.5rem] items-center gap-3 text-left text-sm ${onClick ? 'hover:opacity-80' : 'cursor-default'}`}
        >
          <span className="truncate text-slate-700" title={r.label}>{r.label}</span>
          <span className="h-5 rounded bg-slate-100">
            <span className={`block h-5 rounded ${r.color ?? 'bg-emerald-600'}`} style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-right font-semibold tabular-nums">{r.value}</span>
        </button>
      ))}
    </div>
  )
}

/** Vertical bars over time: points of { label, value }. */
export function VBars({ points }) {
  const max = Math.max(1, ...points.map((p) => p.value))
  if (!points.length) return <p className="text-sm text-slate-500">No flags in the last 30 days.</p>
  return (
    <div className="flex h-40 items-end gap-1">
      {points.map((p) => (
        <div key={p.label} className="group relative flex max-w-16 flex-1 flex-col items-center justify-end">
          <span className="absolute -top-5 hidden text-xs font-semibold group-hover:block">{p.value}</span>
          <span className="w-full rounded-t bg-emerald-600" style={{ height: `${Math.max(4, (p.value / max) * 140)}px` }} />
          <span className="mt-1 text-[10px] text-slate-500">{p.label}</span>
        </div>
      ))}
    </div>
  )
}
