// SVG icons supplied in the project's /icons folder. They are rendered as CSS masks
// so they inherit text color and stay crisp in both themes.
const ASSET_ICONS = {
  calendar: "calendar",
  utensils: "utensils",
  book: "notebook",
  notebook: "notebook",
  settings: "gear",
  gear: "gear",
  plus: "plus-solid-full",
  squarePlus: "plus-solid-full",
  edit: "pencil",
  pencil: "pencil",
  trash: "trash",
  basket: "cart-shopping",
  cart: "cart-shopping",
  cartShopping: "cart-shopping",
  star: "star",
  building: "building",
  burger: "burger-fries",
  burgerFries: "burger-fries",
  cake: "cake-candles",
  cakeCandles: "cake-candles",
  movie: "camera-movie",
  cameraMovie: "camera-movie",
  party: "party-horn",
  partyHorn: "party-horn",
  agenda: "agenda",
  calendarDay: "calendar-day-solid-full",
  calendarDays: "calendar-days-solid-full",
  calendarWeek: "calendar-week-solid-full",
  circleExclamation: "circle-exclamation-solid-full",
  people: "people",
  reload: "reload",
  payday: "circle-dollar-sharp-solid-full",
  search: "magnifying-glass-solid-full",
  // Existing semantic names now use the newly supplied icons.
  users: "people",
  refresh: "reload",
  alert: "circle-exclamation-solid-full",
};

const TAG_ICONS = {
  work: "building",
  meal: "burger",
  birthday: "cake",
  movie: "movie",
  holidays: "party",
  events: "star",
  payday: "payday",
};

const PATHS = {
  calendarPlus: `<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18M12 13v5M9.5 15.5h5"/>`,
  minus: `<path d="M5 12h14"/>`,
  x: `<path d="M6 6l12 12M18 6 6 18"/>`,
  chevronLeft: `<path d="m14.5 6-6 6 6 6"/>`,
  chevronRight: `<path d="m9.5 6 6 6-6 6"/>`,
  chevronDown: `<path d="m6 9.5 6 6 6-6"/>`,
  menu: `<path d="M4 6h16M4 12h16M4 18h16"/>`,
  check: `<path d="m5 12.5 4.2 4.2L19 7"/>`,
  mapPin: `<path d="M20 10c0 5.5-8 11-8 11S4 15.5 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/>`,
  clock: `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>`,
  repeat: `<path d="m17 2 4 4-4 4M3 11V8a2 2 0 0 1 2-2h16M7 22l-4-4 4-4M21 13v3a2 2 0 0 1-2 2H3"/>`,
  tag: `<path d="M20.6 13.4 12.4 21.6a2 2 0 0 1-2.8 0L3 15V3h12l5.6 5.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.4" fill="currentColor" stroke="none"/>`,
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.7v.2"/>`,
  lock: `<rect x="4.5" y="10" width="15" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>`,
  globe: `<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14.5 14.5 0 0 1 0 18 14.5 14.5 0 0 1 0-18Z"/>`,
  download: `<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5M4 19v1.5h16V19"/>`,
  logout: `<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M15 8l4 4-4 4M19 12H9"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>`,
  moon: `<path d="M20.2 14.3A8.5 8.5 0 0 1 9.7 3.8a8.5 8.5 0 1 0 10.5 10.5Z"/>`,
  monitor: `<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>`,
  palette: `<path d="M12 3a9 9 0 0 0 0 18h1.5a2 2 0 0 0 1.6-3.2 1.8 1.8 0 0 1 1.4-2.9H18a3 3 0 0 0 3-3A8.9 8.9 0 0 0 12 3Z"/><circle cx="7.8" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="10.3" cy="7.8" r="1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="7.6" r="1" fill="currentColor" stroke="none"/>`,
  sparkles: `<path d="m12 3 1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3ZM19 14l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14ZM5 14l.6 1.6L7 16.2l-1.4.6L5 18.4l-.6-1.6L3 16.2l1.4-.6L5 14Z"/>`,
  arrowRight: `<path d="M4 12h16M14 6l6 6-6 6"/>`,
  external: `<path d="M14 4h6v6M20 4l-9 9M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/>`,
  image: `<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 17 4.5-4.5 3.5 3.5 3-3L20 18"/>`,
  inbox: `<path d="M4 4h16v16H4Z"/><path d="M4 13h4l2 3h4l2-3h4"/>`,
};

export function icon(name, size = 18, extraClass = "") {
  const selector = name.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
  const extra = extraClass ? " " + extraClass : "";
  const asset = ASSET_ICONS[name];
  if (asset) {
    return `<span class="icon icon-${selector} icon-asset${extra}" style="width:${size}px;height:${size}px;--icon:url('/icons/${asset}.svg')" aria-hidden="true"></span>`;
  }
  const body = PATHS[name] || "";
  return `<svg class="icon icon-${selector}${extra}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function tagIconName(tagName) {
  return TAG_ICONS[String(tagName || "").trim().toLowerCase()] || null;
}

export function tagGlyph(tagName, size = 12, fallbackClass = "dot") {
  const iconName = tagIconName(tagName);
  if (iconName) return icon(iconName, size, "tag-glyph");
  return `<span class="${fallbackClass}"></span>`;
}
