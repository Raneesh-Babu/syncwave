import { useEffect, useState } from 'react';

export type ThemeMode = 'dark' | 'light';

export function getStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  return localStorage.getItem('syncwave:theme') === 'dark' ? 'dark' : 'light';
}

export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  root.style.colorScheme = mode;
  if (mode === 'light') {
    root.classList.add('light');
    root.classList.remove('dark');
  } else {
    root.classList.add('dark');
    root.classList.remove('light');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', mode === 'light' ? '#F4F7FB' : '#080C16');
  }
  localStorage.setItem('syncwave:theme', mode);
}

export function useTheme(): [ThemeMode, () => void] {
  const [theme, setTheme] = useState<ThemeMode>(getStoredTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  return [theme, toggleTheme];
}
