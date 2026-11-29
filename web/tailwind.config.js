/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        hud: {
          bg: '#04070a',
          panel: '#081014',
          deep: '#050a0d',
          line: '#15272e',
          cyan: '#37d8ff',
          green: '#33f0a3',
          red: '#ff4d63',
          orange: '#ff7a59',
          amber: '#ffc24d',
          text: '#a8c2b9',
          bright: '#eafff6',
          dim: '#5c7771',
        },
      },
      fontFamily: {
        display: [
          '"Chakra Petch"',
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Consolas',
          'monospace',
        ],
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
