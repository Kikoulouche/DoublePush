import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Draws the icons of the notification area, from the monochrome symbol of the brand. Their
 * result is kept in charte/tray: this only has to run again when the drawing changes.
 */
const folder = fileURLToPath(new URL('../charte/tray/', import.meta.url));
const SIZES = [16, 20, 24, 32, 48, 64];
/** The ink for a dark bar, then for a light one. */
const INKS = { dark: '#EAF1EF', light: '#12212B' };
/** Each state has its own shape: the colour alone would not be enough. */
const BADGES = {
  ok: '',
  'to-send': '<path d="M392 278L474 430H310Z" fill="#3CC4B0"/>',
  blocked: '<rect x="320" y="290" width="140" height="140" rx="14" fill="#F2543F"/>',
  offline: '<circle cx="392" cy="362" r="56" fill="none" stroke="#9AA9AD" stroke-width="36"/>',
};
const SYMBOL =
  '<path d="M256 112L384 216V272L256 168L128 272V216Z"/>' +
  '<path d="M256 216L384 320V376L256 272L128 376V320Z"/>' +
  '<circle cx="256" cy="360" r="34"/>';

mkdirSync(folder, { recursive: true });
for (const [mode, ink] of Object.entries(INKS))
  for (const [state, badge] of Object.entries(BADGES)) {
    // A gap around the badge keeps it apart from the symbol.
    const hole = badge === '' ? '' : '<circle cx="392" cy="362" r="112" fill="black"/>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="66 70 420 372">
<mask id="gap"><rect width="512" height="512" fill="white"/>${hole}</mask>
<g fill="${ink}" mask="url(#gap)">${SYMBOL}</g>${badge}</svg>`;
    for (const size of SIZES) {
      const png = execFileSync(
        'rsvg-convert',
        ['--width', String(size), '--height', String(size), '--keep-aspect-ratio'],
        { input: svg.replace('viewBox="66 70 420 372"', 'viewBox="66 46 420 420"') },
      );
      writeFileSync(`${folder}${mode}-${state}-${size}.png`, png);
    }
  }
