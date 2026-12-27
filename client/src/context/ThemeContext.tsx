import { createContext, useContext, useEffect, useMemo, useState } from 'react';
type Theme = { dark: boolean; toggle: () => void };
const Context = createContext<Theme | null>(null);
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [dark, setDark] = useState(localStorage.getItem('summit-theme') === 'dark');
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); localStorage.setItem('summit-theme', dark ? 'dark' : 'light'); }, [dark]);
  const value = useMemo(() => ({ dark, toggle: () => setDark(v => !v) }), [dark]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export const useTheme = () => { const v = useContext(Context); if (!v) throw new Error('ThemeProvider is missing'); return v; };
