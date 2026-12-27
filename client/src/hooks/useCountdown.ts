import { useEffect, useState } from 'react';
export function useCountdown(expiresAt?: string, serverTime?: string) {
  const [now, setNow] = useState(Date.now());
  const offset = serverTime ? new Date(serverTime).getTime() - Date.now() : 0;
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(id); }, []);
  const seconds = expiresAt ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - (now + offset)) / 1000)) : 0;
  return { seconds, label: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`, expired: seconds === 0 };
}
