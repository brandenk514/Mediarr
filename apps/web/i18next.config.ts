import { defineConfig } from 'i18next-cli';

// Compares the keys used in the code with en.json: `npm run check:translations`.
export default defineConfig({
  locales: ['en'],
  extract: {
    input: ['src/**/*.{ts,tsx}'],
    ignore: ['src/**/*.test.{ts,tsx}', 'src/test/**'],
    output: 'src/locales/{{language}}.json',
    defaultNS: false,
  },
});
