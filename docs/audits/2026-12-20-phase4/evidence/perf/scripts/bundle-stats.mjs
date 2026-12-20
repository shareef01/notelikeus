// Summarise a built web dist: raw/gzip/brotli sizes by category and top chunks.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

const root = process.argv[2];
const label = process.argv[3] ?? root;
const files = [];
(function walk(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p);
    else files.push(p);
  }
})(root);

const rows = files.map((f) => {
  const buf = readFileSync(f);
  const ext = extname(f);
  const gz = gzipSync(buf, { level: 9 }).length;
  // Brotli is only meaningful for text; skip it for already-compressed fonts/images (and it is slow).
  const compressible = ['.js', '.css', '.html', '.json', '.svg', '.txt', '.webmanifest'].includes(ext);
  const br = compressible ? brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length : buf.length;
  return { path: relative(root, f), ext, raw: buf.length, gz, br };
});
const sum = (rs, k) => rs.reduce((a, r) => a + r[k], 0);
const cat = (exts) => rows.filter((r) => exts.includes(r.ext));
const js = cat(['.js']);
const css = cat(['.css']);
const font = cat(['.woff2', '.woff', '.ttf']);
const img = cat(['.png', '.svg', '.ico', '.jpg', '.webp']);
const html = cat(['.html']);
const other = rows.filter((r) => !['.js', '.css', '.woff2', '.woff', '.ttf', '.png', '.svg', '.ico', '.jpg', '.webp', '.html'].includes(r.ext));
const sw = rows.find((r) => r.path === 'sw.js');
const fmt = (n) => (n / 1024).toFixed(2) + ' KiB';
const out = {
  label,
  root,
  fileCount: rows.length,
  total: { raw: sum(rows, 'raw'), gz: sum(rows, 'gz'), br: sum(rows, 'br') },
  js: { count: js.length, raw: sum(js, 'raw'), gz: sum(js, 'gz'), br: sum(js, 'br') },
  css: { count: css.length, raw: sum(css, 'raw'), gz: sum(css, 'gz'), br: sum(css, 'br') },
  fonts: { count: font.length, raw: sum(font, 'raw'), gz: sum(font, 'gz'), br: sum(font, 'br') },
  images: { count: img.length, raw: sum(img, 'raw'), gz: sum(img, 'gz'), br: sum(img, 'br') },
  html: { count: html.length, raw: sum(html, 'raw'), gz: sum(html, 'gz'), br: sum(html, 'br') },
  other: { count: other.length, raw: sum(other, 'raw'), gz: sum(other, 'gz'), br: sum(other, 'br') },
  swJs: sw ? { raw: sw.raw, gz: sw.gz, br: sw.br } : null,
  topJs: [...js].sort((a, b) => b.raw - a.raw).slice(0, 12).map((r) => ({ path: r.path, raw: r.raw, gz: r.gz, br: r.br })),
  topCss: [...css].sort((a, b) => b.raw - a.raw).slice(0, 6).map((r) => ({ path: r.path, raw: r.raw, gz: r.gz, br: r.br })),
  topAll: [...rows].sort((a, b) => b.raw - a.raw).slice(0, 15).map((r) => ({ path: r.path, raw: r.raw, gz: r.gz, br: r.br })),
};
console.log(JSON.stringify(out, null, 2));
console.error(`[${label}] total=${fmt(out.total.raw)} raw / ${fmt(out.total.gz)} gz / ${fmt(out.total.br)} br; js=${fmt(out.js.raw)} raw / ${fmt(out.js.gz)} gz / ${fmt(out.js.br)} br; css=${fmt(out.css.raw)} / ${fmt(out.css.gz)} gz; files=${out.fileCount}`);
