// =============================================================================
// effort.js — reasoning-effort levels: their order, the ordinal colour ramp,
// display names and the 5-bar signal count. React-free and re-exported by
// lib.js, so a Node test can import it without the web toolchain
// (test/refresh-openai.test.sh).
// =============================================================================

// Effort levels, lowest → highest, as an ordinal one-hue ramp (--ef1…--ef5).
// Never the only cue: pair it with <Signal>/<EffortLabel> (ui.jsx) or text.
// "ultra" is Codex's level ABOVE max ("Maximum reasoning with automatic task
// delegation" in its model catalog: GPT-6.x, GPT-5.6 Sol/Terra, the Daybreak
// aliases). It is a recorded LEVEL, unlike Claude Code's ultracode, which is a
// separate flag drawn hatched with a spark — so it keeps its own name and
// never reads as "Ultracode".
export const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const EFFORT_RAMP = {
  minimal: 'var(--ef1)',
  low: 'var(--ef1)',
  medium: 'var(--ef2)',
  high: 'var(--ef3)',
  xhigh: 'var(--ef4)',
  max: 'var(--ef5)',
  ultra: 'var(--ef5)', // the ramp tops out at max; the label tells them apart
  ultracode: 'var(--ef5)', // draw hatched (class "hatch") so it differs from max
  default: 'var(--ef-def)', // no level recorded
};
const EFFORT_NAMES = {
  minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high',
  max: 'Max', ultra: 'Ultra', ultracode: 'Ultracode', default: 'Default',
};
// "xhigh" → "Extra high"; unknown levels are capitalised.
export function effortLabel(level) {
  if (!level) return '';
  return EFFORT_NAMES[level] || String(level).charAt(0).toUpperCase() + String(level).slice(1);
}
// Number of lit bars (0–5) in the 5-bar signal glyph for a level.
export function effortBars(level) {
  switch (level) {
    case 'minimal': case 'low': return 1;
    case 'medium': return 2;
    case 'high': return 3;
    case 'xhigh': return 4;
    case 'max': case 'ultra': case 'ultracode': return 5;
    default: return 0;
  }
}
// Ordinal rank for sorting (higher = more effort); an unknown level ranks
// below every known one (-1), so a future level is listed last, never lost.
export function effortRank(level) {
  return EFFORT_LEVELS.indexOf(level);
}
