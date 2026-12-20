// OBS-1 Phase 4 two-build config: wraps ../vite.config.ts and adds a build marker meta tag, so the
// two e2e bundles differ only in the marker (and the precache manifest that hashes index.html).
import { defineConfig } from 'vite';
import baseConfig from '../vite.config';

export default defineConfig(async (env) => {
  const base = typeof baseConfig === 'function' ? await baseConfig(env) : baseConfig;
  const build = process.env.QA_BUILD ?? 'a';
  return {
    ...base,
    plugins: [
      ...(base.plugins ?? []),
      {
        name: 'qa-build-meta',
        transformIndexHtml(html: string) {
          return html.replace('<head>', `<head>\n    <meta name="qa3-build" content="${build}" />`);
        },
      },
    ],
  };
});
