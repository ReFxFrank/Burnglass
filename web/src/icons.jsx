// =============================================================================
// icons.jsx — the ONE icon set. 16×16 grid, 1.5 px line, round caps/joins,
// drawn in currentColor so an icon always takes its text colour. Inline SVG,
// no dependency, no sprite fetch.
//
//   <Icon name="overview" size={20} />  20 px (class "ic-lg" — the icon rail)
//   <Icon name="download" />            16 px (class "ic")
//   <Icon name="info" size={14} />      14 px (class "ic-sm")
//   <Icon name="bolt" size={12} />      12 px (class "ic-xs")
//   <Icon name="check" title="Official" />  → role="img" + <title> instead of aria-hidden
//
// Replaces the old Unicode glyphs: ◧ → mini · ⏻ → power · ⇩ → download ·
// ▾ → down · ⚠ → alert · ★ → star · ↓ → arrowdown · ⓘ → info · ▲▼ → caretup/caretdown.
//
// Brand (bottom of this file): <BrandMark> is the Nightglass mark (inline SVG,
// themed by the --brand-* paints) and <Wordmark> the outlined lowercase
// "nightglass" in --text. <Icon name="brand"> is the one-colour silhouette
// for tight spots.
// =============================================================================
import { BRAND } from './lib.js';
import markMaster from './brand/app-icon.svg';
import mark24 from './brand/mark-small-24.svg';

const F = { fill: 'currentColor', stroke: 'none' }; // for the few solid glyphs

const PATHS = {
  // brand + navigation. `brand` = the one-colour Nightglass mark (ring bitten at
  // 4 o'clock + the point). `pulse` is the pre-2.0 name, kept as an alias so a
  // stray <Icon name="pulse"> draws the mark, not the old heartbeat.
  brand: <g {...F}><path d="M11.921 13.799A7 7 0 1 1 14.962 8.73A3 3 0 0 0 13 8A5 5 0 1 0 10.353 12.412A3 3 0 0 0 11.921 13.799Z" /><circle cx="13" cy="11" r="2" /></g>,
  overview: <><rect x="2" y="2" width="5" height="5" rx="1.2" /><rect x="9" y="2" width="5" height="5" rx="1.2" /><rect x="2" y="9" width="5" height="5" rx="1.2" /><rect x="9" y="9" width="5" height="5" rx="1.2" /></>,
  gauge: <><path d="M2.3 12.2a6 6 0 1 1 11.4 0" /><path d="M8 10.5l2.8-3.3" /></>,
  chart: <><path d="M2 13.5h12" /><path d="M4 11V7.5M7 11V4M10 11V8M13 11V5.5" /></>,
  layers: <><path d="M8 2l6 3.2-6 3.2-6-3.2z" /><path d="M2 8.4l6 3.2 6-3.2" /><path d="M2 11.4l6 3.2 6-3.2" opacity=".6" /></>,
  clock: <><circle cx="8" cy="8" r="6" /><path d="M8 4.6V8l2.4 1.5" /></>,
  list: <path d="M5.5 4h8.5M5.5 8h8.5M5.5 12h8.5M2.2 4h.3M2.2 8h.3M2.2 12h.3" />,
  cube: <><path d="M8 1.8l5.5 3.1v6.2L8 14.2l-5.5-3.1V4.9z" /><path d="M2.5 4.9L8 8l5.5-3.1M8 8v6.2" /></>,
  server: <><rect x="2" y="2.5" width="12" height="4.5" rx="1.2" /><rect x="2" y="9" width="12" height="4.5" rx="1.2" /><circle cx="4.8" cy="4.75" r=".9" {...F} /><circle cx="4.8" cy="11.25" r=".9" {...F} /></>,
  menu: <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,

  // actions
  download: <path d="M8 2v8M4.6 6.8L8 10.2l3.4-3.4M2.5 13.5h11" />,
  mini: <><rect x="2" y="2.5" width="12" height="11" rx="1.6" /><path d="M9.5 2.5v11" /></>,
  power: <><path d="M8 2v5.5" /><path d="M4.7 4.3a5 5 0 1 0 6.6 0" /></>,
  ext: <><path d="M6.5 3H3v10h10V9.5" /><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5" /></>,
  key: <><circle cx="5.5" cy="10.5" r="3" /><path d="M7.6 8.4l5.9-5.9M11.2 4.8l1.8 1.8" /></>,
  edit: <path d="M10.8 2.7l2.5 2.5-7.8 7.8H3v-2.5z" />,
  copy: <><rect x="5.5" y="5.5" width="8" height="8" rx="1.4" /><path d="M10.5 3.5v-.4A1.1 1.1 0 0 0 9.4 2H3.1A1.1 1.1 0 0 0 2 3.1v6.3a1.1 1.1 0 0 0 1.1 1.1h.4" /></>,
  refresh: <><path d="M13.3 8a5.3 5.3 0 1 1-1.6-3.8" /><path d="M13.3 2.6v3h-3" /></>,
  terminal: <><rect x="1.8" y="2.5" width="12.4" height="11" rx="1.6" /><path d="M4.5 6.5L6.5 8.3 4.5 10M8 10.5h3.5" /></>,

  // status + meaning
  info: <><circle cx="8" cy="8" r="6" strokeWidth="1.4" /><path d="M8 7.3v3.9" strokeWidth="1.4" /><circle cx="8" cy="5" r=".9" {...F} /></>,
  alert: <><path d="M8 2.2l6.3 11.1H1.7z" /><path d="M8 6.6v3.1" /><circle cx="8" cy="11.5" r=".9" {...F} /></>,
  check: <path d="M3.5 8.5l2.8 2.8 6.2-6.4" strokeWidth="2" />,
  bolt: <path d="M9.2 1.5L3.6 9h4l-.9 5.5L12.4 7h-4z" {...F} />,
  spark: <path d="M8 1.5c.5 3.2 2 4.9 5.5 5.5-3.5.6-5 2.3-5.5 5.5-.5-3.2-2-4.9-5.5-5.5C6 6.4 7.5 4.7 8 1.5z" {...F} />,
  star: <path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" {...F} />,

  // theme
  moon: <path d="M13.3 9.6A5.6 5.6 0 0 1 6.4 2.7a5.6 5.6 0 1 0 6.9 6.9z" />,
  sun: <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" /></>,
  monitor: <><rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.4" /><path d="M5.5 14h5M8 11v3" /></>,

  // direction
  down: <path d="M4 6l4 4 4-4" strokeWidth="1.6" />,
  up: <path d="M4 10l4-4 4 4" strokeWidth="1.6" />,
  right: <path d="M6 4l4 4-4 4" strokeWidth="1.6" />,
  arrowdown: <path d="M8 2.5v10M4 9l4 4 4-4" strokeWidth="1.6" />,
  arrowup: <path d="M8 13.5v-10M4 7l4-4 4 4" strokeWidth="1.6" />,
  caretup: <path d="M8 4.5l4.2 6.5H3.8z" {...F} />,
  caretdown: <path d="M8 11.5l4.2-6.5H3.8z" {...F} />,
};

PATHS.pulse = PATHS.brand;

const SIZE_CLASS = { 20: 'ic-lg', 16: 'ic', 14: 'ic-sm', 12: 'ic-xs' };

export function Icon({ name, size = 16, className, title, style, ...rest }) {
  const body = PATHS[name];
  if (!body) return null;
  const cls = (SIZE_CLASS[size] || 'ic') + (className ? ' ' + className : '');
  // A size without its own class sets its box inline (the 16 px class's
  // width/height would otherwise win over the attributes).
  const box = SIZE_CLASS[size] ? style : { width: size, height: size, ...(style || null) };
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true, focusable: 'false' };
  return (
    <svg
      className={cls}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...a11y}
      {...rest}
      style={box}
    >
      {title ? <title>{title}</title> : null}
      {body}
    </svg>
  );
}

export default Icon;

// =============================================================================
// Brand — the Nightglass mark and wordmark (redesign-wip/brand-final).
// =============================================================================

// A lens seen head-on: a violet ring around a graphite lens, a lens-shaped facet of light at
// 10 o'clock and the mint live point ON the rim at 4 o'clock, in a round bite cut out of ring
// + lens. Drawn INLINE (no <img>, no mask, no ids) so it follows the theme through the brand
// paint tokens (styles.css: --brand-ring / --brand-lens / --brand-point, dark + light values
// in brand-final/tokens.md). Size rule: every size picks the frame that is pixel-fitted
// nearest to it, never a scaled master:
//   < 18 px → 16 grid (no facet; 4 px point on whole pixels)
//   18–21   → 20 grid (no facet; 5 px point)
//   22–27   → 24 grid (ring on whole pixels, 5 px point)
//   28–39   → 32 grid (the 32 px favicon drawing: 3 px ring, 6 px point)
//   ≥ 40    → the master (24-unit grid)
// `tile` draws the app icon instead (graphite tile, always dark) — the old <img> behaviour,
// for a spot that wants the icon look (e.g. the rail, if the owner keeps a tiled mark there).
// Callers today: App rail 34, mobile header 30, footer 18, boot page 40, mini 24.

const BM16 = { box: 16, lens: 'M10.973 13.212A6 6 0 1 1 13.998 8.171A3 3 0 0 0 10.973 13.212Z', ring: 'M11.921 13.799A7 7 0 1 1 14.962 8.73A3 3 0 0 0 13 8A5 5 0 1 0 10.353 12.412A3 3 0 0 0 11.921 13.799Z', facet: null, point: [13, 11, 2] };
const BM20 = { box: 20, lens: 'M13.883 15.824A7 7 0 1 1 17 10.036A3.5 3.5 0 0 0 13.883 15.824Z', ring: 'M14.679 16.489A8 8 0 1 1 17.993 10.334A3.5 3.5 0 0 0 16 10.036A6 6 0 1 0 13.333 14.989A3.5 3.5 0 0 0 14.679 16.489Z', facet: null, point: [16.5, 13.5, 2.5] };
const BM24 = { box: 24, lens: 'M18.648 19.47A10 10 0 1 1 21.915 13.299A3.5 3.5 0 0 0 18.648 19.47Z', ring: 'M19.657 19.897A11 11 0 1 1 22.836 13.893A3.5 3.5 0 0 0 20.941 13.028A9 9 0 1 0 17.876 18.817A3.5 3.5 0 0 0 19.657 19.897Z', facet: 'M4.794 11.881A6.118 6.118 0 0 1 8.294 5.819A6.118 6.118 0 0 1 4.794 11.881Z', point: [20.5, 16.5, 2.5] };
const BM32 = { box: 32, lens: 'M25.41 25.68A13.5 13.5 0 1 1 29.39 17.72A4.5 4.5 0 0 0 25.41 25.68Z', ring: 'M26.855 26.352A15 15 0 1 1 30.795 18.473A4.5 4.5 0 0 0 27.906 17.501A12 12 0 1 0 24.344 24.624A4.5 4.5 0 0 0 26.855 26.352Z', facet: 'M6.177 15.814A8.271 8.271 0 0 1 10.927 7.586A8.271 8.271 0 0 1 6.177 15.814Z', point: [28, 22, 3] };
const BMM = { box: 24, lens: 'M18.713 19.412A10 10 0 1 1 21.775 14.108A3.1 3.1 0 0 0 18.713 19.412Z', ring: 'M19.63 19.924A11 11 0 1 1 22.677 14.646A3.1 3.1 0 0 0 20.797 13.903A9 9 0 1 0 18.046 18.667A3.1 3.1 0 0 0 19.63 19.924Z', facet: 'M4.284 12.164A8.896 8.896 0 0 1 8.284 5.236A8.896 8.896 0 0 1 4.284 12.164Z', point: [20.66, 17, 2.2] };
const bmFrame = (s) => (s < 18 ? BM16 : s < 22 ? BM20 : s < 28 ? BM24 : s < 40 ? BM32 : BMM);

export function BrandMark({ size = 30, className, tile = false }) {
  const cls = 'bmark' + (className ? ' ' + className : '');
  if (tile) {
    return <img className={cls} src={size >= 28 ? markMaster : mark24} width={size} height={size} alt="" aria-hidden="true" draggable="false" />;
  }
  const f = bmFrame(size);
  return (
    <svg className={cls} viewBox={`0 0 ${f.box} ${f.box}`} width={size} height={size} aria-hidden="true" focusable="false">
      <path className="bm-lens" d={f.lens} />
      <path className="bm-ring" d={f.ring} />
      {f.facet ? <path className="bm-ring" d={f.facet} /> : null}
      <circle className="bm-point" cx={f.point[0]} cy={f.point[1]} r={f.point[2]} />
    </svg>
  );
}

// Space Grotesk 600, font kerning on, tracking -0.01em baked in; font units (1000 upm), ink
// from x = 0, baseline y = 0. ONE colour: the whole word is ink (.wm-i → --text); the
// two-tone "Burn"/"glass" split is gone, so the .wm .wm-g rule in styles.css is unused.
// `cap` keeps its job and its callers: it is the px height of the tallest letters above the
// baseline — here the ascender of h / l (700 units; the i dot overshoots to 707). The box
// runs from the ink top (707) to the g's descender (200). `centered` puts the x-height
// midline (243 units up) on the box's vertical centre — where the lockup centres the mark —
// for a one-line lockup (#mini); it adds 21 units below the descender.
// Sizes at today's callers: topbar cap 10.5 → 73 × 13.6 px; mobile header 12.1875 → 85 × 15.8;
// mini 9.75 centered → 68 × 12.9. Full logo lockup ratio (brand-final/wordmark.json):
// cap = 0.64 × BrandMark size, CSS gap = 0.22 × BrandMark size, mark centre on the x-height midline.
const WM_D = 'M0 0L0-494L113-494L113-425L130-425Q143-453 177-478Q211-503 280-503Q337-503 381-477Q425-451 449.5-405Q474-359 474-296L474 0L359 0L359-287Q359-347 329.5-376.5Q300-406 246-406Q185-406 150-365.5Q115-325 115-250L115 0ZM605 0L605-494L720-494L720 0ZM662-557Q631-557 608.5-577.5Q586-598 586-632Q586-666 608.5-686.5Q631-707 662-707Q695-707 716.5-686.5Q738-666 738-632Q738-598 716.5-577.5Q695-557 662-557ZM832-245L832-260Q832-338 863-393.5Q894-449 946-478.5Q998-508 1060-508Q1130-508 1166.5-483Q1203-458 1220-429L1237-429L1237-494L1349-494L1349 94Q1349 143 1321 171.5Q1293 200 1245 200L913 200L913 100L1206 100Q1235 100 1235 70L1235-73L1218-73Q1207-56 1188-38.5Q1169-21 1138-9Q1107 3 1060 3Q998 3 946-26.5Q894-56 863-111.5Q832-167 832-245ZM1092-98Q1154-98 1195-137.5Q1236-177 1236-248L1236-258Q1236-330 1195.5-369Q1155-408 1092-408Q1030-408 988.5-369Q947-330 947-258L947-248Q947-177 988.5-137.5Q1030-98 1092-98ZM1485 0L1485-700L1600-700L1600-429L1617-429Q1625-446 1643-463Q1661-480 1690.5-491Q1720-502 1765-502Q1822-502 1866-476.5Q1910-451 1934.5-405Q1959-359 1959-296L1959 0L1844 0L1844-287Q1844-347 1814.5-376.5Q1785-406 1731-406Q1670-406 1635-365.5Q1600-325 1600-250L1600 0ZM2264 0Q2216 0 2187.5-28.5Q2159-57 2159-106L2159-399L2030-399L2030-494L2159-494L2159-653L2274-653L2274-494L2416-494L2416-399L2274-399L2274-125Q2274-95 2302-95L2401-95L2401 0ZM2481-245L2481-260Q2481-338 2512-393.5Q2543-449 2595-478.5Q2647-508 2709-508Q2779-508 2815.5-483Q2852-458 2869-429L2886-429L2886-494L2998-494L2998 94Q2998 143 2970 171.5Q2942 200 2894 200L2562 200L2562 100L2855 100Q2884 100 2884 70L2884-73L2867-73Q2856-56 2837-38.5Q2818-21 2787-9Q2756 3 2709 3Q2647 3 2595-26.5Q2543-56 2512-111.5Q2481-167 2481-245ZM2741-98Q2803-98 2844-137.5Q2885-177 2885-248L2885-258Q2885-330 2844.5-369Q2804-408 2741-408Q2679-408 2637.5-369Q2596-330 2596-258L2596-248Q2596-177 2637.5-137.5Q2679-98 2741-98ZM3134 0L3134-700L3249-700L3249 0ZM3538 14Q3486 14 3444-4.5Q3402-23 3377.5-58Q3353-93 3353-144Q3353-194 3377.5-228Q3402-262 3445-279.5Q3488-297 3543-297L3686-297L3686-327Q3686-366 3662-390.5Q3638-415 3587-415Q3537-415 3511.5-391.5Q3486-368 3478-331L3372-366Q3384-405 3410.5-437Q3437-469 3481-488.5Q3525-508 3589-508Q3686-508 3741.5-459.5Q3797-411 3797-319L3797-125Q3797-95 3825-95L3867-95L3867 0L3786 0Q3750 0 3727-18Q3704-36 3704-67L3704-69L3687-69Q3681-55 3666-35Q3651-15 3620.5-0.5Q3590 14 3538 14ZM3557-80Q3614-80 3650-112.5Q3686-145 3686-200L3686-210L3550-210Q3513-210 3490-194Q3467-178 3467-147Q3467-117 3491-98.5Q3515-80 3557-80ZM4152 14Q4056 14 3994-28Q3932-70 3919-151L4025-178Q4032-140 4050-118Q4068-96 4094.5-87Q4121-78 4152-78Q4199-78 4222.5-95Q4246-112 4246-138Q4246-165 4223.5-178Q4201-191 4155-200L4124-205Q4073-215 4031-232.5Q3989-250 3963.5-280.5Q3938-311 3938-358Q3938-430 3991.5-469Q4045-508 4132-508Q4215-508 4269-471Q4323-434 4339-372L4233-340Q4225-382 4198-399.5Q4171-417 4132-417Q4092-417 4070.5-403Q4049-389 4049-363Q4049-337 4071-324Q4093-311 4130-305L4161-299Q4216-289 4260.5-273Q4305-257 4331-227Q4357-197 4357-146Q4357-69 4301.5-27.5Q4246 14 4152 14ZM4667 14Q4571 14 4509-28Q4447-70 4434-151L4540-178Q4547-140 4565-118Q4583-96 4609.5-87Q4636-78 4667-78Q4714-78 4737.5-95Q4761-112 4761-138Q4761-165 4738.5-178Q4716-191 4670-200L4639-205Q4588-215 4546-232.5Q4504-250 4478.5-280.5Q4453-311 4453-358Q4453-430 4506.5-469Q4560-508 4647-508Q4730-508 4784-471Q4838-434 4854-372L4748-340Q4740-382 4713-399.5Q4686-417 4647-417Q4607-417 4585.5-403Q4564-389 4564-363Q4564-337 4586-324Q4608-311 4645-305L4676-299Q4731-289 4775.5-273Q4820-257 4846-227Q4872-197 4872-146Q4872-69 4816.5-27.5Q4761 14 4667 14Z';
const WM_W = 4872, WM_TOP = 707, WM_ASC = 700, WM_DESC = 200, WM_XMID = 243;

export function Wordmark({ cap = 12.1875, centered = false, label = BRAND, className }) {
  const half = Math.max(WM_TOP - WM_XMID, WM_DESC + WM_XMID);
  const top = -WM_TOP;
  const bottom = centered ? half - WM_XMID : WM_DESC;
  const vh = bottom - top;
  const k = cap / WM_ASC;
  return (
    <svg
      className={'wm' + (className ? ' ' + className : '')}
      viewBox={`0 ${top} ${WM_W} ${vh}`}
      width={+(WM_W * k).toFixed(2)}
      height={+(vh * k).toFixed(2)}
      role="img"
      aria-label={label}
    >
      <path className="wm-i" d={WM_D} />
    </svg>
  );
}
