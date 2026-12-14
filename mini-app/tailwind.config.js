/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#17243a',
        muted: '#66758b',
        brand: '#315efb',
      },
    },
  },
  plugins: [],
}
