import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { pinAttachmentsCspPlugin } from './src/lib/hosting/pinAttachmentsCspPlugin.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_');

  return {
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    // happy-dom ships no IndexedDB, which is where the locked-note key lives.
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      // Untested files are reported too, so the numbers reflect the whole app rather than
      // just the files a given run happened to import.
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.ts', 'src/test/**', 'src/main.tsx', 'src/captcha.ts', 'src/sw.ts', 'src/vite-env.d.ts'],
      thresholds: {
        // Security-critical modules only — not a vanity global percentage.
        'src/lib/backup/bundle/zip.ts': {
          lines: 80,
          functions: 80,
          statements: 80,
          branches: 70,
        },
        'src/lib/backup/jsonNesting.ts': {
          lines: 90,
          functions: 90,
          statements: 90,
          branches: 80,
        },
        'src/lib/backup/importBackup.ts': {
          lines: 80,
          functions: 80,
          statements: 80,
          branches: 70,
        },
        'src/lib/auth/authUser.ts': {
          lines: 90,
          functions: 90,
          statements: 90,
          branches: 40,
        },
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    pinAttachmentsCspPlugin(
      env.VITE_ATTACHMENTS_WORKER_URL ?? '',
      env.VITE_SUPABASE_URL ?? '',
    ),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // 'prompt', not 'autoUpdate': with injectManifest, 'autoUpdate' never calls onNeedRefresh and
      // never posts SKIP_WAITING, so a new worker waited until every tab was closed. main.tsx
      // accepts the prompt itself; the user is not asked.
      registerType: 'prompt',
      // main.tsx registers via `virtual:pwa-register`. Pinned to null so the plugin can never
      // fall back to injecting an inline registration script — Pages CSP has no
      // 'unsafe-inline' in script-src, and an injected inline script would be blocked.
      injectRegister: null,
      includeAssets: ['favicon.svg', 'icons/icon-192.png', 'icons/icon-512.png'],
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}', '**/*latin*.woff2'],
      },
      manifest: {
        name: 'Notelikeus',
        short_name: 'Notelikeus',
        description: 'Minimal, premium notes — synced across devices.',
        id: '/',
        // One value only in a manifest: the dark background, as the pre-mount shell uses.
        theme_color: '#101010',
        background_color: '#101010',
        display: 'standalone',
        orientation: 'any',
        scope: '/',
        start_url: '/',
        categories: ['productivity', 'utilities'],
        shortcuts: [
          {
            name: 'New note',
            short_name: 'New',
            url: '/?new=1',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      // captcha.html is the Turnstile page the Android and desktop apps open before a sign-in
      // code is sent (D30). It is its own entry so it gets VITE_TURNSTILE_SITE_KEY too.
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        captcha: fileURLToPath(new URL('./captcha.html', import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('@supabase')) return 'supabase';
          if (/[/\\]node_modules[/\\](?:react|react-dom|scheduler)[/\\]/.test(id)) {
            return 'react-vendor';
          }
          if (id.includes('zustand')) return 'zustand';
        },
      },
    },
  },
  };
});
