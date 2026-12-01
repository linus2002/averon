// Extracts the LUX UI kit's binding assets VERBATIM from design/mobile-bank-ui-kit.html.
// Nothing is retyped or edited: the <style> block, the <svg id="sprite"> block and every
// illustration <svg class="il"> are sliced out byte-for-byte and written to public/kit/.
// Run: node scripts/extract-kit.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'design/mobile-bank-ui-kit.html'), 'utf8');
const out = join(root, 'public/kit');
mkdirSync(out, { recursive: true });

const slice = (startTok, endTok, from = 0) => {
  const a = src.indexOf(startTok, from);
  if (a < 0) throw new Error('not found: ' + startTok);
  const b = src.indexOf(endTok, a);
  return { text: src.slice(a, b + endTok.length), end: b + endTok.length };
};

// 1. stylesheet (content between <style> and </style>)
// Anchor on the real tag at the start of a line: the kit's header comment also mentions "<style>".
const style = slice('\n<style>\n', '</style>').text.slice('\n<style>'.length, -'</style>'.length);
writeFileSync(join(out, 'lux.css'), '/* Extracted verbatim from design/mobile-bank-ui-kit.html by scripts/extract-kit.mjs. Do not edit. */\n' + style);

// 2. icon sprite + gradients
const sprite = slice('<svg id="sprite" width="0"', '</svg>\n\n').text.trimEnd();
writeFileSync(join(out, 'sprite.svg.html'), sprite + '\n');

// 3. illustrations: every <svg class="il" ...> inside #ilGrid, keyed by its <code> name
const grid = slice('<div class="grid grid-5" id="ilGrid">', '</section>').text;
const ils = {};
const re = /(<svg class="il"[\s\S]*?<\/svg>)<div class="nm">[^<]*<\/div><code>([^<]+)<\/code>/g;
let m;
while ((m = re.exec(grid))) ils[m[2]] = m[1];
writeFileSync(join(out, 'illustrations.json'), JSON.stringify(ils, null, 1));

// 4. design-system manifest (for docs / tooling)
const manifest = slice('<script type="application/json" id="design-system-manifest">', '</script>').text
  .replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
writeFileSync(join(out, 'manifest.json'), manifest.trim() + '\n');

const h = s => createHash('sha256').update(s).digest('hex').slice(0, 12);
console.log(`lux.css ${style.length} bytes (sha ${h(style)})`);
console.log(`sprite ${(sprite.match(/<symbol/g) || []).length} icons`);
console.log(`illustrations: ${Object.keys(ils).join(', ')}`);
