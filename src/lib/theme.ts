import { useEffect, useState } from 'react';

export type ThemeMode = 'dark' | 'light';

export function getStoredTheme(): ThemeMode {
  return 'light';
}

export function applyTheme(_mode: ThemeMode = 'light'): void {
  const root = document.documentElement;
  root.classList.add('light');
  root.classList.remove('dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', '#F4F7FB');
  }
  localStorage.setItem('syncwave:theme', 'light');
}

export function useTheme(): [ThemeMode, () => void] {
  const [theme] = useState<ThemeMode>('light');

  useEffect(() => {
    applyTheme('light');
  }, []);

  const toggleTheme = () => {
    applyTheme('light');
  };

  return [theme, toggleTheme];
}
