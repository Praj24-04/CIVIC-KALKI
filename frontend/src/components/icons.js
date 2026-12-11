// ── Icons (Lucide, ISC licence: https://lucide.dev) ─────────────────────────
// The app builds its screens from HTML strings, so icons are rendered to an
// inline SVG string. Only the icons imported here go into the build.
// Icons are decorative (aria-hidden); the text next to them carries the meaning.

import {
  Trash2, Lightbulb, Construction, Droplets, Sprout, HandHeart, BookOpen,
  ClipboardList, MapPin, LoaderCircle, Camera, FileText, Languages,
  Upload, Zap, TriangleAlert, CircleCheck, Timer, Check, X, Star, Minus, CircleAlert, CircleQuestionMark, Circle,
} from 'lucide';

export const ICONS = {
  garbage: Trash2,
  streetlight: Lightbulb,
  pothole: Construction,
  water: Droplets,
  initiative: Sprout,
  volunteer: HandHeart,
  learn: BookOpen,
  status: ClipboardList,
  location: MapPin,
  loading: LoaderCircle,
  photo: Camera,
  file: FileText,
  languages: Languages,
  upload: Upload,
  zap: Zap,
  alert: TriangleAlert,
  checkCircle: CircleCheck,
  timer: Timer,
  check: Check,
  close: X,
  star: Star,
  minus: Minus,
  alertCircle: CircleAlert,
  help: CircleQuestionMark,
  dot: Circle,
};

const escapeAttr = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * @param {keyof ICONS} name
 * @param {{ size?: number, strokeWidth?: number, className?: string, spin?: boolean }} [opts]
 * @returns {string} an inline <svg>, sized to sit inside a line of text
 */
export function icon(name, { size = 16, strokeWidth = 2, className = '', spin = false } = {}) {
  const node = ICONS[name];
  if (!node) return '';
  const children = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ')}/>`)
    .join('');
  const classes = ['ck-icon', spin ? 'ck-icon-spin' : '', className].filter(Boolean).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" class="${classes}" aria-hidden="true" focusable="false">${children}</svg>`;
}

// Chips the assistant's server sends carry an internal value; the icon follows the value.
const CHIP_ICONS = { __share_location: 'location', __attach_photo: 'photo' };
export function chipIcon(value, opts) {
  return CHIP_ICONS[value] ? icon(CHIP_ICONS[value], opts) : '';
}
