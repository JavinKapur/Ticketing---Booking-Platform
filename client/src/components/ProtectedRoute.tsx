import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
export function ProtectedRoute({ role }: { role: 'ATTENDEE' | 'ORGANIZER' }) { const { user, ready } = useAuth(); if (!ready) return <div className="p-10 text-center">Loading your session…</div>; return user?.role === role ? <Outlet /> : <Navigate to="/login" replace />; }
