/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        hud: {
          bg: '#05080a',
          panel: '#090e13',
          line: '#16222b',
          cyan: '#00e5ff',
          green: '#39ff88',
          red: '#ff3355',
          amber: '#ffb300',
          dim: '#5b6b76',
        },
      },
      fontFamily: {
        mono: [
          '"JetBrains Mono"',
          '"IBM Plex Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};
