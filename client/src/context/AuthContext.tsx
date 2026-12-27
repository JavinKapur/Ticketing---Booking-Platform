import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
export type User = { id: string; name: string; email: string; role: 'ATTENDEE' | 'ORGANIZER' };
type Auth = { user: User | null; ready: boolean; login: (email: string, password: string) => Promise<void>; signup: (name: string, email: string, password: string) => Promise<void>; logout: () => void };
const Context = createContext<Auth | null>(null);
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null); const [ready, setReady] = useState(false);
  useEffect(() => { api.get('/auth/me').then(r => setUser(r.data.user)).catch(() => setUser(null)).finally(() => setReady(true)); const logout = () => setUser(null); window.addEventListener('summit:logout', logout); return () => window.removeEventListener('summit:logout', logout); }, []);
  const auth = useMemo<Auth>(() => ({ user, ready, login: async (email, password) => { const { data } = await api.post('/auth/login', { email, password }); localStorage.setItem('summit-token', data.token); setUser(data.user); }, signup: async (name, email, password) => { const { data } = await api.post('/auth/signup', { name, email, password }); localStorage.setItem('summit-token', data.token); setUser(data.user); }, logout: () => { localStorage.removeItem('summit-token'); setUser(null); } }), [user, ready]);
  return <Context.Provider value={auth}>{children}</Context.Provider>;
}
export const useAuth = () => { const value = useContext(Context); if (!value) throw new Error('AuthProvider is missing'); return value; };
