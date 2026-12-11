// All pages and who may open them.
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { AuthProvider, HOME_BY_ROLE, RequireAuth, useAuth } from './auth'
import Layout from './components/Layout'
import AuditPage from './pages/AuditPage'
import BatchPage from './pages/BatchPage'
import BuyerPage from './pages/BuyerPage'
import CasePage from './pages/CasePage'
import CasesPage from './pages/CasesPage'
import ChangePasswordPage from './pages/ChangePasswordPage'
import FarmerPage from './pages/FarmerPage'
import FraudDashboard from './pages/FraudDashboard'
import InspectorPage from './pages/InspectorPage'
import LoginPage from './pages/LoginPage'
import LotPage from './pages/LotPage'
import RecallsPage from './pages/RecallsPage'
import RulesPage from './pages/RulesPage'
import SignupPage from './pages/SignupPage'
import TracePage from './pages/TracePage'
import TransporterPage from './pages/TransporterPage'
import UsersPage from './pages/UsersPage'
import VerifyPage from './pages/VerifyPage'
import WarehousePage from './pages/WarehousePage'

function Home() {
  const { user } = useAuth()
  return <Navigate to={user ? HOME_BY_ROLE[user.role] : '/login'} replace />
}

// The verify page is public, but shows the normal top bar when someone is logged in
function VerifyRoute() {
  const { user } = useAuth()
  return user ? <Layout /> : <Outlet />
}

const only = (roles, page) => <RequireAuth roles={roles}>{page}</RequireAuth>

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />

          {/* Public: what the QR code opens */}
          <Route path="/verify" element={<VerifyRoute />}>
            <Route index element={<VerifyPage />} />
            <Route path=":id" element={<VerifyPage />} />
          </Route>
          {/* Public: what a lot's QR code opens */}
          <Route path="/lot" element={<VerifyRoute />}>
            <Route path=":id" element={<LotPage />} />
          </Route>

          <Route element={<RequireAuth><Layout /></RequireAuth>}>
            <Route path="/account/password" element={<ChangePasswordPage />} />
            <Route path="/batches/:id" element={<BatchPage />} />
            <Route path="/batches/:id/trace" element={only(['ANALYST'], <TracePage />)} />
            <Route path="/recalls" element={only(['ANALYST'], <RecallsPage />)} />
            <Route path="/farmer" element={only(['FARMER'], <FarmerPage />)} />
            <Route path="/inspector" element={only(['INSPECTOR'], <InspectorPage />)} />
            <Route path="/transporter" element={only(['TRANSPORTER'], <TransporterPage />)} />
            <Route path="/warehouse" element={only(['WAREHOUSE'], <WarehousePage />)} />
            <Route path="/buyer" element={only(['BUYER'], <BuyerPage />)} />
            <Route path="/fraud" element={only(['ANALYST'], <FraudDashboard />)} />
            <Route path="/cases" element={only(['ANALYST'], <CasesPage />)} />
            <Route path="/cases/:id" element={only(['ANALYST'], <CasePage />)} />
            <Route path="/admin/audit" element={only([], <AuditPage />)} />
            <Route path="/admin/rules" element={only([], <RulesPage />)} />
            <Route path="/admin/users" element={only([], <UsersPage />)} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
