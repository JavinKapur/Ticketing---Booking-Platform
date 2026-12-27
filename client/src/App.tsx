import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { useTheme } from './context/ThemeContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { ColdStartBanner } from './components/ColdStartBanner';
import { useColdStart } from './hooks/useColdStart';
import { AuthPage } from './pages/Auth';
import { Home } from './pages/Home';
import { MyTickets } from './pages/MyTickets';
const Organizer = lazy(() => import('./pages/Organizer').then(module => ({ default: module.Organizer })));

function Shell() {
  const { user, logout } = useAuth(); const { dark, toggle } = useTheme(); const cold = useColdStart();
  return <div className={dark ? 'min-h-screen bg-ink text-white dark' : 'min-h-screen bg-paper text-ink'}><header className="border-b border-black/10 px-5 py-4 dark:border-white/10"><nav className="mx-auto flex max-w-6xl items-center justify-between gap-3"><Link to="/" className="font-bold">SUMMIT<span className="text-lime-600">/</span>26</Link><div className="flex items-center gap-3 text-sm"><button onClick={toggle} aria-label="Toggle theme" className="rounded-lg border px-3 py-2">{dark ? 'Light' : 'Dark'}</button>{user ? <><span className="hidden sm:inline">{user.name}</span>{user.role === 'ORGANIZER' ? <Link to="/organizer" className="underline">Organizer</Link> : <Link to="/tickets" className="underline">My tickets</Link>}<button onClick={logout} className="underline">Sign out</button></> : <><Link to="/login" className="underline">Sign in</Link><Link to="/signup" className="rounded-lg bg-ink px-3 py-2 text-white dark:bg-lime dark:text-ink">Join</Link></>}</div></nav></header><Suspense fallback={<div className="p-10 text-center">Loading…</div>}><Routes><Route path="/" element={<Home />} /><Route path="/login" element={<AuthPage mode="login" />} /><Route path="/signup" element={<AuthPage mode="signup" />} /><Route element={<ProtectedRoute role="ATTENDEE" />}><Route path="/tickets" element={<MyTickets />} /></Route><Route element={<ProtectedRoute role="ORGANIZER" />}><Route path="/organizer" element={<Organizer />} /></Route><Route path="*" element={<Navigate to="/" replace />} /></Routes></Suspense><footer className="mx-auto max-w-6xl px-5 py-9 text-xs text-slate-500">AI & Cloud Summit · College workshop ticketing</footer><ColdStartBanner visible={cold.visible} dismiss={cold.dismiss} /></div>;
}
export default function App() { return <BrowserRouter><Shell /></BrowserRouter>; }
