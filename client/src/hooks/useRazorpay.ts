import { useState } from 'react';
import { api } from '../api/client';
declare global { interface Window { Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (event: string, callback: (data: unknown) => void) => void }; } }
export function useRazorpay() {
  const [pending, setPending] = useState(false); const [message, setMessage] = useState('');
  const pay = async (reservationId: string, seconds: number, onDone: () => void) => {
    setPending(true); setMessage('');
    try {
      const { data: order } = await api.post('/payments/order', { reservationId });
      if (!window.Razorpay) { await new Promise<void>((resolve, reject) => { const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = () => resolve(); s.onerror = () => reject(new Error('Checkout could not load')); document.body.appendChild(s); }); }
      const checkout = new window.Razorpay!({ key: order.keyId, amount: order.amount, currency: order.currency, name: 'AI & Cloud Summit', description: 'Summit seat', order_id: order.orderId, timeout: Math.max(1, seconds), handler: async (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
        try { const { data } = await api.post('/payments/verify', { orderId: response.razorpay_order_id, paymentId: response.razorpay_payment_id, signature: response.razorpay_signature }); if (data.kind === 'REFUND_PENDING' || data.kind === 'REFUNDED') setMessage('The seat was lost after payment; a refund has started.'); else onDone(); }
        catch (error) { const status = (error as { response?: { status?: number } }).response?.status; if (status && status < 500) { setMessage('Payment could not be confirmed. Check your ticket before trying again.'); return; } setMessage('Confirming payment. Please do not pay again.'); const poll = window.setInterval(async () => { try { const { data } = await api.get(`/payments/${order.orderId}`); if (data.ticket || data.status === 'CAPTURED') { clearInterval(poll); onDone(); } else if (data.status === 'REFUND_PENDING' || data.status === 'REFUNDED') { clearInterval(poll); setMessage('The seat was lost after payment; a refund has started.'); } } catch { /* keep checking after a transient network error */ } }, 3000); window.setTimeout(() => clearInterval(poll), 120000); }
      } });
      checkout.on('payment.failed', () => setMessage('Payment did not complete. Your hold remains available; you can pay again.'));
      checkout.open();
    } catch (e) { setMessage((e as Error).message || 'Could not start checkout.'); }
    finally { setPending(false); }
  };
  return { pay, pending, message };
}
