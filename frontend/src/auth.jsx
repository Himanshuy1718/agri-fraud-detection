// Who is logged in. The token and user are kept in localStorage so a page refresh keeps you logged in.
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { api, session } from './api/client'

const AuthContext = createContext(null)

// Each role's start page after login
export const HOME_BY_ROLE = {
  FARMER: '/farmer',
  INSPECTOR: '/inspector',
  TRANSPORTER: '/transporter',
  WAREHOUSE: '/warehouse',
  BUYER: '/buyer',
  ANALYST: '/fraud',
  ADMIN: '/fraud',
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(session.user)

  const login = useCallback(async (email, password) => {
    const res = await api.post('/auth/login', { email, password })
    session.save(res.access_token, res.user)
    setUser(res.user)
    return res.user
  }, [])

  const logout = useCallback(() => {
    session.clear()
    setUser(null)
  }, [])

  // The API client fires this when the token has expired
  useEffect(() => {
    const onLogout = () => setUser(null)
    window.addEventListener('agritrust:logout', onLogout)
    return () => window.removeEventListener('agritrust:logout', onLogout)
  }, [])

  return <AuthContext.Provider value={{ user, login, logout }}>{children}</AuthContext.Provider>
}

export const useAuth = () => useContext(AuthContext)

/** Shows the page only to logged-in users with one of the given roles (admins see everything). */
export function RequireAuth({ roles, children }) {
  const { user } = useAuth()
  const location = useLocation()
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (roles && user.role !== 'ADMIN' && !roles.includes(user.role)) {
    return <Navigate to={HOME_BY_ROLE[user.role] ?? '/'} replace />
  }
  return children
}
