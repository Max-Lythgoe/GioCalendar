import { startOfDay } from "./utils.js";

function readStorage(key, fallback = null) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function sanitizeAppearance(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  if (typeof raw.palette === "string" && raw.palette.trim()) {
    out.palette = raw.palette.trim().toLowerCase();
  }
  if (typeof raw.accentColor === "string" && raw.accentColor.trim()) {
    out.accentColor = raw.accentColor.trim().toLowerCase();
  }
  if (["light", "dark", "system"].includes(raw.theme)) {
    out.theme = raw.theme;
  }
  const weekStart = Number(raw.weekStart);
  if (Number.isInteger(weekStart) && [0, 1].includes(weekStart)) {
    out.weekStart = weekStart;
  }
  return out;
}

function readLocalAppearance() {
  try {
    const raw = JSON.parse(readStorage("giocalendar.appearance", "{}"));
    return sanitizeAppearance(raw);
  } catch {
    return {};
  }
}

export function localAppearanceOverrides() {
  return readLocalAppearance();
}

export function saveLocalAppearance(partial) {
  const next = sanitizeAppearance({ ...readLocalAppearance(), ...partial });
  try {
    localStorage.setItem("giocalendar.appearance", JSON.stringify(next));
  } catch {
    /* storage may be unavailable */
  }
  return next;
}

function readHiddenTags() {
  try {
    const raw = JSON.parse(readStorage("giocalendar.hiddenTags", "[]"));
    if (Array.isArray(raw)) return new Set(raw.map(Number).filter(Number.isFinite));
  } catch {
    /* ignore malformed storage */
  }
  return new Set();
}

const today = startOfDay(new Date());
const savedMode = readStorage("giocalendar.calMode", "month");
const savedPlannerTab = readStorage("giocalendar.plannerTab", "meals");
const rawHourHeight = Number(readStorage("giocalendar.hourHeight", "56"));
const savedHourHeight = Number.isFinite(rawHourHeight)
  ? Math.min(160, Math.max(32, rawHourHeight))
  : 56;

export const state = {
  settings: {
    accentColor: "#912d21",
    palette: "brick-blush",
    theme: "light",
    weekStart: 1,
    mealdbApiKey: "1",
    geoapifyApiKey: "",
  },
  tags: [],
  people: [],
  recipes: [],
  subscriptions: [],
  grocery: [],
  mealPlans: [],
  calEvents: [],
  auth: { required: false, authenticated: true },
  view: "calendar",
  calMode: ["month", "week", "day", "agenda"].includes(savedMode) ? savedMode : "month",
  cursor: today,
  miniDate: today,
  plannerDate: today,
  plannerTab: savedPlannerTab === "grocery" ? "grocery" : "meals",
  hourHeight: savedHourHeight,
  groceryFilter: "all",
  recipeSearch: "",
  agendaSearch: "",
  hiddenTags: readHiddenTags(),
  calRange: { start: null, end: null, key: "" },
  calLoading: false,
  lastTrigger: null,
  timeScroll: {},
};

export function saveHiddenTags() {
  try {
    localStorage.setItem("giocalendar.hiddenTags", JSON.stringify([...state.hiddenTags]));
  } catch {
    /* storage may be unavailable */
  }
}

export function savePreference(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* ignore */
  }
}

export function tagById(id) {
  if (id === null || id === undefined) return null;
  return state.tags.find((tag) => tag.id === Number(id)) || null;
}

export function mealTag() {
  return state.tags.find((tag) => tag.system) || null;
}

export function isTagVisible(tagId) {
  return tagId === null || tagId === undefined || !state.hiddenTags.has(Number(tagId));
}
