/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: { navy: '#173b72', teal: '#16827a', ink: '#172033' },
    },
  },
  plugins: [],
}
