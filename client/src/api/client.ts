import axios from 'axios';

export const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || 'http://localhost:4000/api', timeout: 20_000 });
let wakeTimer: number | undefined;
api.interceptors.request.use(config => {
  const token = localStorage.getItem('summit-token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  const started = Date.now();
  const original = config;
  wakeTimer = window.setTimeout(() => { if (Date.now() - started >= 3000) window.dispatchEvent(new Event('summit:cold-start')); }, 3000);
  (original as typeof original & { wakeTimer?: number }).wakeTimer = wakeTimer;
  return config;
});
api.interceptors.response.use(response => { window.clearTimeout((response.config as typeof response.config & { wakeTimer?: number }).wakeTimer); window.dispatchEvent(new Event('summit:cold-start-resolved')); return response; }, error => {
  window.clearTimeout((error.config as { wakeTimer?: number } | undefined)?.wakeTimer);
  if (error.response?.status === 401) { localStorage.removeItem('summit-token'); window.dispatchEvent(new Event('summit:logout')); }
  return Promise.reject(error);
});
