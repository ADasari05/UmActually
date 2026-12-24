import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'UmActually',
    description:
      'Client-side fact-checking for English-captioned YouTube videos synced with playback.',
    permissions: ['storage', 'identity', 'sidePanel', 'activeTab', 'scripting'],
    host_permissions: [
      'https://www.youtube.com/*',
      'https://openrouter.ai/*',
      'https://generativelanguage.googleapis.com/*',
      'https://en.wikipedia.org/*',
      'https://www.wikidata.org/*',
      'https://news.google.com/*',
      'https://api.gdeltproject.org/*',
      'https://www.politifact.com/*',
      'https://www.snopes.com/*',
      'https://www.factcheck.org/*',
      'https://fullfact.org/*',
    ],
    action: {
      default_title: 'Open UmActually',
    },
  },
});
