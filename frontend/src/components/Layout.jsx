// Top bar with the links each role needs, and the logged-in user.
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
import { CHANGE_PASSWORD_PATH, useAuth } from '../auth'
import LiveAlerts from './Live'

const LINKS = {
  FARMER: [['/farmer', 'My farm & batches']],
  INSPECTOR: [['/inspector', 'Issue certificates']],
  TRANSPORTER: [['/transporter', 'Shipments']],
  WAREHOUSE: [['/warehouse', 'Storage']],
  BUYER: [['/buyer', 'Purchases']],
  ANALYST: [['/fraud', 'Fraud dashboard'], ['/cases', 'Cases'], ['/recalls', 'Recalls']],
  ADMIN: [['/fraud', 'Fraud dashboard'], ['/cases', 'Cases'], ['/recalls', 'Recalls'], ['/admin/audit', 'Audit log'], ['/admin/rules', 'Rules'], ['/admin/users', 'Users']],
}

export function Brand() {
  return (
    <span className="flex items-center gap-2 text-lg font-bold text-emerald-800">
      <img src="/favicon.svg" alt="" className="h-7 w-7" />
      AgriTrust
    </span>
  )
}

export default function Layout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const links = [...(LINKS[user.role] ?? []), ['/verify', 'Verify a certificate']]

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Brand />
          {/* Small screens: the menu gets its own row and scrolls sideways; wide screens: one row */}
          <nav className="order-last -mx-1 flex w-full gap-1 overflow-x-auto md:order-none md:mx-0 md:w-auto md:flex-1 md:flex-wrap">
            {links.map(([to, label]) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-emerald-50 text-emerald-800' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm md:ml-0">
            <LiveAlerts role={user.role} />
            <span className="text-right leading-tight">
              <span className="block font-medium text-slate-800">{user.name}</span>
              <span className="block text-xs text-slate-500">
                {user.role.toLowerCase()} · <Link to={CHANGE_PASSWORD_PATH} className="text-emerald-700 hover:underline">change password</Link>
              </span>
            </span>
            <button
              onClick={() => { logout(); navigate('/login') }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
            >
              Log out
            </button>
          </div>
        </div>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  )
}
