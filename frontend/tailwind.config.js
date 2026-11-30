/** @type {import('tailwindcss').Config} */
// GasGuard light glass design tokens (light theme only — there is no dark mode).
// `forest` is kept as the token name used throughout the codebase, but it now
// carries the blue primary accent; `teal` carries the cyan secondary accent.
const blue = {
  50: '#eff5ff',
  100: '#dbe8fe',
  200: '#bfd5fe',
  300: '#93b8fd',
  400: '#6095fa',
  500: '#3b74f6',
  600: '#2459e8',
  700: '#1d47d1',
  800: '#1e3ba8',
  900: '#1e3584',
}
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        forest: blue,
        brand: blue,
        teal: { 50: '#ecfbfd', 100: '#d4f4f8', 300: '#67d4e4', 500: '#0891b2', 600: '#0e7490', 700: '#155e75' },
        ink: '#14213a',
        muted: '#5b6880',
        line: '#e2e8f1',
        paper: '#f7f9fc',
        mist: '#eef2f7',
        amber: { 50: '#fff8eb', 500: '#b45309', 700: '#8a3f07' },
        critical: '#b42318',
      },
      fontFamily: {
        display: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Helvetica', 'Arial', 'sans-serif'],
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Helvetica', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(20,33,58,0.04), 0 1px 1px rgba(20,33,58,0.02)',
        glass: '0 8px 32px rgba(20,33,58,0.08), 0 1px 2px rgba(20,33,58,0.05)',
        float: '0 16px 48px rgba(20,33,58,0.14), 0 2px 6px rgba(20,33,58,0.06)',
      },
      borderRadius: { '2xl': '1rem', '3xl': '1.25rem' },
    },
  },
  plugins: [],
}
