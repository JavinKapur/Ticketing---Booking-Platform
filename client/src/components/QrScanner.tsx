import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
export function QrScanner({ onScan, active }: { onScan: (value: string) => void; active: boolean }) {
  const scanner = useRef<Html5Qrcode | null>(null); const scanLock = useRef(false); const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    if (!active) return;
    const instance = new Html5Qrcode('summit-qr-reader'); scanner.current = instance; scanLock.current = false;
    void instance.start({ facingMode: 'environment' }, { fps: 8, qrbox: { width: 230, height: 230 } }, value => { if (alive && !scanLock.current) { scanLock.current = true; onScan(value); } }, () => {}).then(() => { if (!alive) return instance.stop().catch(() => {}).then(() => instance.clear()); }).catch(() => { if (alive) setError('Camera unavailable. Use manual ticket entry below.'); });
    return () => { alive = false; if (instance.isScanning) void instance.stop().catch(() => {}).finally(() => instance.clear()); scanner.current = null; };
  }, [active, onScan]);
  return <div><div id="summit-qr-reader" className="max-w-sm overflow-hidden rounded-xl" />{error && <p className="mt-2 text-sm text-amber-700">{error}</p>}</div>;
}
