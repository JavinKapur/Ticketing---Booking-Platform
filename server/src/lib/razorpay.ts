import Razorpay from 'razorpay';
import { env } from '../config/env.js';

export const razorpay = new Razorpay({ key_id: env.RAZORPAY_KEY_ID, key_secret: env.RAZORPAY_KEY_SECRET });
export const createRazorpayOrder = (amount: number, receipt: string) => razorpay.orders.create({ amount, currency: 'INR', receipt, payment_capture: true });
export const fetchRazorpayPayment = (id: string) => razorpay.payments.fetch(id);
export const fetchRazorpayOrderPayments = (id: string) => razorpay.orders.fetchPayments(id);
export const fetchRazorpayRefunds = (paymentId: string) => razorpay.payments.fetchMultipleRefund(paymentId);
export const createRazorpayRefund = (paymentId: string, amount: number) => razorpay.payments.refund(paymentId, { amount, speed: 'normal' });
