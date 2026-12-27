import { useCountdown } from '../hooks/useCountdown';
export function CountdownTimer({ expiresAt, serverTime }: { expiresAt: string; serverTime?: string }) { const { label, expired } = useCountdown(expiresAt, serverTime); return <span aria-live="polite" className={expired ? 'font-bold text-red-600' : 'font-bold'}>{expired ? 'Hold expired' : `Hold expires in ${label}`}</span>; }
