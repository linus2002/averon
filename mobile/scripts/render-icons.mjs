// Renders the Android launcher icons from public/img/brand/icon.svg with headless Chrome (no npm
// image libraries). Run once when the logo changes and commit the PNGs: CI never renders.
//   node scripts/render-icons.mjs [path-to-chrome]
// Writes into android/app/src/main/res:
//   mipmap-<density>/ic_launcher.png            legacy icon, rounded square (48dp)
//   mipmap-<density>/ic_launcher_round.png      legacy round icon (48dp)
//   mipmap-<density>/ic_launcher_foreground.png adaptive-icon foreground (108dp, mark inside the
//                                               66dp safe zone; background colour in values/)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const res = join(here, '..', 'android', 'app', 'src', 'main', 'res');
const svg = readFileSync(join(here, '..', '..', 'public', 'img', 'brand', 'icon.svg'), 'utf8');
const chrome = process.argv[2] || process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// Foreground: no background square, and a wider view box so the mark (about x 110-398,
// y 112-376 in the 512 box) sits centred inside the adaptive icon's safe circle (61% of 108dp).
const fg = svg.replace(/<rect width="512" height="512"[^>]*\/>/, '').replace('viewBox="0 0 512 512"', 'viewBox="-46 -56 600 600"');
if (fg === svg) throw new Error('icon.svg changed shape: update render-icons.mjs');
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const jobs = [];
for (const [d, k] of Object.entries(DENSITIES)) {
  jobs.push({ file: `mipmap-${d}/ic_launcher.png`, size: 48 * k, src: 'full', clip: 'rounded' });
  jobs.push({ file: `mipmap-${d}/ic_launcher_round.png`, size: 48 * k, src: 'full', clip: 'circle' });
  jobs.push({ file: `mipmap-${d}/ic_launcher_foreground.png`, size: 108 * k, src: 'fg', clip: null });
}
const data = s => 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
const html = `<!doctype html><meta charset="utf-8"><pre id="out"></pre><script>
const SRC = ${JSON.stringify({ full: data(svg), fg: data(fg) })}, JOBS = ${JSON.stringify(jobs)};
(async () => {
  const imgs = {};
  for (const [k, u] of Object.entries(SRC)) { const i = new Image(); i.src = u; await i.decode(); imgs[k] = i; }
  const out = {};
  for (const j of JOBS) {
    const c = document.createElement('canvas'); c.width = c.height = j.size;
    const g = c.getContext('2d'); const n = j.size;
    if (j.clip === 'circle') { g.beginPath(); g.arc(n / 2, n / 2, n / 2, 0, Math.PI * 2); g.clip(); }
    if (j.clip === 'rounded') { g.beginPath(); g.roundRect(n * 0.04, n * 0.04, n * 0.92, n * 0.92, n * 0.2); g.clip(); }
    g.drawImage(imgs[j.src], 0, 0, n, n);
    out[j.file] = c.toDataURL('image/png').split(',')[1];
  }
  document.getElementById('out').textContent = JSON.stringify(out);
})().catch(e => { document.getElementById('out').textContent = 'ERROR ' + e; });
</script>`;
const dir = mkdtempSync(join(tmpdir(), 'averon-icons-'));
try {
  const page = join(dir, 'icons.html');
  writeFileSync(page, html);
  const dom = execFileSync(chrome, ['--headless=new', '--disable-gpu', '--virtual-time-budget=10000', `--user-data-dir=${join(dir, 'profile')}`, '--dump-dom', pathToFileURL(page).href], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const m = /<pre id="out">([^<]*)<\/pre>/.exec(dom);
  if (!m || !m[1].startsWith('{')) throw new Error('Chrome did not render the icons: ' + (m ? m[1] : dom.slice(0, 300)));
  for (const [file, b64] of Object.entries(JSON.parse(m[1]))) { writeFileSync(join(res, file), Buffer.from(b64, 'base64')); console.log('wrote', file); }
} finally { rmSync(dir, { recursive: true, force: true }); }
