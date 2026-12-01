import { Navigate, Route, Routes } from 'react-router'
import { GuestRoute } from './auth/GuestRoute.tsx'
import { ProtectedRoute } from './auth/ProtectedRoute.tsx'
import { HOME_PATH, LOGIN_PATH, SIGNUP_PATH } from './auth/redirect.ts'
import { HomePage } from './pages/HomePage.tsx'
import { LoginPage } from './pages/LoginPage.tsx'
import { SignupPage } from './pages/SignupPage.tsx'
import './App.css'

/** Route table. Expects a router and an `AuthProvider` above it (see `main.tsx`). */
function App() {
  return (
    <Routes>
      <Route element={<ProtectedRoute />}>
        <Route path={HOME_PATH} element={<HomePage />} />
      </Route>
      <Route element={<GuestRoute />}>
        <Route path={LOGIN_PATH} element={<LoginPage />} />
        <Route path={SIGNUP_PATH} element={<SignupPage />} />
      </Route>
      <Route path="*" element={<Navigate to={HOME_PATH} replace />} />
    </Routes>
  )
}

export default App
