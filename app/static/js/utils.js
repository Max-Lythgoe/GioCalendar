export const DEFAULT_PALETTE_ID = "brick-blush";

// Four-color palettes: neutral surfaces/borders, primary accent, soft highlights, secondary text tones.
export const COLOR_PALETTES = [
  {
    id: "brick-blush",
    name: "Brick & Blush",
    colors: { neutral: "#D6DCE0", primary: "#912D21", soft: "#F4D1CD", secondary: "#665E52" },
  },
  {
    id: "ocean-sand",
    name: "Ocean & Sand",
    colors: { neutral: "#D9E4EA", primary: "#1F5F8B", soft: "#D8EAF4", secondary: "#5B6670" },
  },
  {
    id: "forest-sage",
    name: "Forest & Sage",
    colors: { neutral: "#DDE4DC", primary: "#2F6B4F", soft: "#D6E7D8", secondary: "#59634F" },
  },
  {
    id: "plum-rose",
    name: "Plum & Rose",
    colors: { neutral: "#E4DEE8", primary: "#7B3F73", soft: "#F0DDE9", secondary: "#60556B" },
  },
  {
    id: "amber-ink",
    name: "Amber & Ink",
    colors: { neutral: "#E8E1D5", primary: "#B45309", soft: "#F6E3C5", secondary: "#5C5142" },
  },
  {
    id: "teal-mist",
    name: "Teal & Mist",
    colors: { neutral: "#D7E2E3", primary: "#0F766E", soft: "#D1ECE7", secondary: "#4D5F60" },
  },
];

export function resolvedPalette(paletteId) {
  return COLOR_PALETTES.find((palette) => palette.id === paletteId) || COLOR_PALETTES[0];
}

export const PRESET_ACCENTS = [
  { name: "Brick", value: "#912D21" },
  { name: "Ocean", value: "#1F5F8B" },
  { name: "Forest", value: "#2F6B4F" },
  { name: "Teal", value: "#0F766E" },
  { name: "Plum", value: "#7B3F73" },
  { name: "Amber", value: "#B45309" },
  { name: "Taupe", value: "#665E52" },
  { name: "Indigo", value: "#4F6EF7" },
];

export const TAG_PALETTE = [
  "#4f6ef7",
  "#0ea5e9",
  "#0d9488",
  "#10b981",
  "#d97706",
  "#f97316",
  "#e85d4a",
  "#ec4899",
  "#e11d48",
  "#8b5cf6",
  "#64748b",
];

export const GROCERY_CATEGORIES = [
  "Produce",
  "Dairy",
  "Meat & Seafood",
  "Bakery",
  "Pantry",
  "Frozen",
  "Drinks",
  "Household",
  "Other",
];

export const RECIPE_CATEGORIES = [
  "Produce",
  "Dairy",
  "Meat & Seafood",
  "Bakery",
  "Pantry",
  "Frozen",
  "Drinks",
  "Household",
  "Spices",
  "Other",
];

export const MEAL_TYPES = ["breakfast", "lunch", "dinner", "snack"];

export const REPEAT_OPTIONS = [
  { value: "", label: "Does not repeat" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/* ------------------------------------------------------------------ dates */

export function parseLocal(value) {
  if (!value) return null;
  if (value instanceof Date) return new Date(value.getTime());
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(value));
  if (match) {
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4] || 0),
      Number(match[5] || 0),
      Number(match[6] || 0),
    );
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function pad2(value) {
  return String(value).padStart(2, "0");
}

export function toDateKey(date) {
  const d = parseLocal(date);
  if (!d) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toDateTimeInput(date) {
  const d = parseLocal(date);
  return `${toDateKey(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fromDateKey(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function startOfDay(date) {
  const d = parseLocal(date) || new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(date, days) {
  const d = parseLocal(date) || new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds());
}

export function addMonths(date, months) {
  const d = parseLocal(date) || new Date();
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1, d.getHours(), d.getMinutes(), d.getSeconds());
  const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), maxDay));
  return target;
}

export function startOfWeek(date, weekStart = 1) {
  const d = startOfDay(date);
  const diff = (d.getDay() - Number(weekStart) + 7) % 7;
  return addDays(d, -diff);
}

export function daysBetween(a, b) {
  const da = parseLocal(a);
  const db = parseLocal(b);
  const utcA = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
  const utcB = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

export function isSameDay(a, b) {
  const da = parseLocal(a);
  const db = parseLocal(b);
  return !!da && !!db && da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate();
}

export function isToday(date) {
  return isSameDay(date, new Date());
}

export function monthDays(cursor, weekStart = 1) {
  const base = parseLocal(cursor) || new Date();
  const first = new Date(base.getFullYear(), base.getMonth(), 1);
  const last = new Date(base.getFullYear(), base.getMonth() + 1, 0);
  const start = startOfWeek(first, weekStart);
  const end = addDays(startOfWeek(last, weekStart), 6);
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    days.push(new Date(d));
  }
  return days;
}

export function getCalendarRange(mode, cursor, weekStart = 1) {
  const base = startOfDay(cursor);
  if (mode === "week") {
    const start = startOfWeek(base, weekStart);
    return { start, end: addDays(start, 7), days: Array.from({ length: 7 }, (_, i) => addDays(start, i)) };
  }
  if (mode === "day") {
    return { start: base, end: addDays(base, 1), days: [base] };
  }
  if (mode === "agenda") {
    return { start: base, end: addDays(base, 30), days: [] };
  }
  const days = monthDays(base, weekStart);
  return { start: days[0], end: addDays(days[days.length - 1], 1), days };
}

/* --------------------------------------------------------------- formatting */

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const monthShortFmt = new Intl.DateTimeFormat(undefined, { month: "short" });
const weekdayShortFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const weekdayLongFmt = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const dayNumFmt = new Intl.DateTimeFormat(undefined, { day: "numeric" });

export function formatTime(value) {
  const d = parseLocal(value);
  return d ? timeFmt.format(d) : "";
}

export function formatHourLabel(hour) {
  const h = Number(hour);
  if (h === 0) return "12 AM";
  if (h < 12) return `${h} AM`;
  if (h === 12) return "12 PM";
  return `${h - 12} PM`;
}

export function formatMonthYear(date) {
  const d = parseLocal(date) || new Date();
  return monthYearFmt.format(d);
}

export function formatMonthShort(date) {
  return monthShortFmt.format(parseLocal(date) || new Date());
}

export function formatWeekdayShort(date) {
  return weekdayShortFmt.format(parseLocal(date) || new Date());
}

export function formatWeekdayLong(date) {
  return weekdayLongFmt.format(parseLocal(date) || new Date());
}

export function formatDayNum(date) {
  return dayNumFmt.format(parseLocal(date) || new Date());
}

export function formatDateRange(start, endInclusive) {
  const s = parseLocal(start);
  const e = parseLocal(endInclusive);
  if (!s) return "";
  if (!e || isSameDay(s, e)) {
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(s);
  }
  const sameYear = s.getFullYear() === e.getFullYear();
  const sameMonth = sameYear && s.getMonth() === e.getMonth();
  if (sameMonth) {
    return `${formatMonthShort(e)} ${s.getDate()} – ${e.getDate()}, ${e.getFullYear()}`;
  }
  if (sameYear) {
    return `${formatMonthShort(s)} ${s.getDate()} – ${formatMonthShort(e)} ${e.getDate()}, ${e.getFullYear()}`;
  }
  return `${formatMonthShort(s)} ${s.getDate()}, ${s.getFullYear()} – ${formatMonthShort(e)} ${e.getDate()}, ${e.getFullYear()}`;
}

export function formatDateLong(date) {
  const d = parseLocal(date) || new Date();
  return weekdayLongFmt.format(d) + ", " + new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(d);
}

export function formatDateShort(date) {
  const d = parseLocal(date) || new Date();
  const now = new Date();
  const opts = { month: "short", day: "numeric" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return new Intl.DateTimeFormat(undefined, opts).format(d);
}

export function formatAgendaDate(date) {
  const d = startOfDay(date);
  const today = startOfDay(new Date());
  const diff = daysBetween(today, d);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return `${formatWeekdayLong(d)}, ${formatDateShort(d)}`;
}

export function formatDateTime(value) {
  const d = parseLocal(value);
  if (!d) return "";
  return `${formatDateShort(d)} · ${formatTime(d)}`;
}

export function formatRelative(value) {
  const d = parseLocal(value);
  if (!d) return "Never";
  const diffSec = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (diffSec < 45) return "just now";
  if (diffSec < 3600) return `${Math.round(diffSec / 60)} min ago`;
  if (diffSec < 86400) return `${Math.round(diffSec / 3600)} hr ago`;
  if (diffSec < 86400 * 7) return `${Math.round(diffSec / 86400)} d ago`;
  return formatDateTime(d);
}

export function formatCalendarTitle(mode, cursor, weekStart, range) {
  if (mode === "month") return formatMonthYear(cursor);
  if (mode === "week") return formatDateRange(range.start, addDays(range.end, -1));
  if (mode === "day") return formatDateLong(cursor);
  return formatDateRange(range.start, addDays(range.end, -1));
}

export function formatWeekRange(start) {
  return formatDateRange(start, addDays(start, 6));
}

/* ------------------------------------------------------------------ colors */

export function hexToRgb(hex) {
  const clean = HEX_RE.test(String(hex)) ? String(hex).slice(1) : "4f6ef7";
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }) {
  const to = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function rgba(hex, alpha = 1) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function mixHex(a, b, weight = 0.5) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const w = Math.max(0, Math.min(1, weight));
  return rgbToHex({
    r: ca.r + (cb.r - ca.r) * w,
    g: ca.g + (cb.g - ca.g) * w,
    b: ca.b + (cb.b - ca.b) * w,
  });
}

export function contrastText(hex) {
  const { r, g, b } = hexToRgb(hex);
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  return luminance > 0.52 ? "#111827" : "#ffffff";
}

export function isHexColor(value) {
  return HEX_RE.test(String(value || ""));
}

export function resolvedTheme(theme) {
  if (theme === "dark") return "dark";
  if (theme === "light") return "light";
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function currentTheme() {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function applyAppearance(settings) {
  const root = document.documentElement;
  const theme = resolvedTheme(settings.theme || "light");
  root.dataset.theme = theme;
  const palette = resolvedPalette(settings.palette);
  const p = palette.colors;
  const accent = isHexColor(settings.accentColor) ? settings.accentColor : p.primary;
  const accentContrast = contrastText(accent);
  const vars = {};

  if (theme === "dark") {
    const base = "#0b0a09";
    Object.assign(vars, {
      "--bg": mixHex(p.secondary, base, 0.86),
      "--surface": mixHex(p.secondary, base, 0.78),
      "--surface-2": mixHex(p.secondary, base, 0.72),
      "--surface-3": mixHex(p.secondary, base, 0.62),
      "--border": mixHex(p.secondary, base, 0.48),
      "--border-strong": mixHex(p.secondary, "#ffffff", 0.16),
      "--text": mixHex(p.neutral, "#ffffff", 0.56),
      "--text-2": mixHex(p.neutral, p.secondary, 0.36),
      "--text-3": mixHex(p.neutral, p.secondary, 0.62),
      "--accent": accent,
      "--accent-hover": mixHex(accent, "#000000", 0.12),
      "--accent-text": mixHex(accent, "#ffffff", 0.42),
      "--accent-contrast": accentContrast,
      "--accent-soft": rgba(accent, 0.26),
      "--accent-softer": rgba(p.soft, 0.1),
      "--accent-ring": rgba(accent, 0.44),
      "--palette-neutral": p.neutral,
      "--palette-primary": p.primary,
      "--palette-soft": p.soft,
      "--palette-secondary": p.secondary,
    });
  } else {
    Object.assign(vars, {
      "--bg": mixHex(p.neutral, "#ffffff", 0.64),
      "--surface": "#ffffff",
      "--surface-2": mixHex(p.neutral, "#ffffff", 0.8),
      "--surface-3": mixHex(p.neutral, "#ffffff", 0.55),
      "--border": mixHex(p.neutral, "#ffffff", 0.36),
      "--border-strong": mixHex(p.neutral, p.secondary, 0.22),
      "--text": mixHex(p.secondary, "#171310", 0.6),
      "--text-2": p.secondary,
      "--text-3": mixHex(p.secondary, "#ffffff", 0.34),
      "--accent": accent,
      "--accent-hover": mixHex(accent, "#000000", 0.14),
      "--accent-text": mixHex(accent, "#000000", 0.05),
      "--accent-contrast": accentContrast,
      "--accent-soft": rgba(accent, 0.11),
      "--accent-softer": rgba(p.soft, 0.55),
      "--accent-ring": rgba(accent, 0.24),
      "--palette-neutral": p.neutral,
      "--palette-primary": p.primary,
      "--palette-soft": p.soft,
      "--palette-secondary": p.secondary,
    });
  }

  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }
  const themeColor = vars["--surface"] || (theme === "dark" ? "#1f1c19" : "#ffffff");
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    meta.setAttribute("content", themeColor);
  });
}

export function eventColorStyle(color, theme = currentTheme()) {
  const c = isHexColor(color) ? color : "#912d21";
  return `--ev-color:${c};--ev-soft:${rgba(c, theme === "dark" ? 0.24 : 0.14)};--ev-softer:${rgba(c, theme === "dark" ? 0.16 : 0.08)};--ev-contrast:${contrastText(c)};`;
}

export function tagDotStyle(color) {
  const c = isHexColor(color) ? color : "#912d21";
  return `--tag-color:${c};--tag-soft:${rgba(c, 0.16)};`;
}

/* ------------------------------------------------------------------- misc */

export function formatQty(value) {
  if (value === null || value === undefined || value === "") return "";
  const num = Number(value);
  if (!Number.isFinite(num)) return "";
  if (Number.isInteger(num)) return String(num);
  return String(Math.round(num * 100) / 100);
}

export function formatIngredient(ing) {
  const parts = [];
  if (ing.quantity !== null && ing.quantity !== undefined) parts.push(formatQty(ing.quantity));
  if (ing.unit) parts.push(ing.unit);
  parts.push(ing.name);
  return parts.join(" ");
}

export function mealTypeLabel(type) {
  const labels = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };
  return labels[type] || "Meal";
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function debounce(fn, wait = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}
