import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
export type Seat = { id: number; row: string; number: number; status: 'AVAILABLE' | 'RESERVED' | 'BOOKED'; mine: boolean; priceInPaise: number };
export function useSeats() {
  const [seats, setSeats] = useState<Seat[]>([]); const [serverTime, setServerTime] = useState(''); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const refresh = useCallback(async () => { try { const { data } = await api.get('/seats'); setSeats(data.seats); setServerTime(data.serverTime); setError(''); } catch { setError('Could not load seats. Please try again.'); } finally { setLoading(false); } }, []);
  useEffect(() => { void refresh(); const id = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 5000); return () => clearInterval(id); }, [refresh]);
  return { seats, serverTime, loading, error, refresh };
}
