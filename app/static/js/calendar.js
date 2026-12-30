import { api } from "./api.js";
import { emit } from "./bus.js";
import { icon, tagGlyph } from "./icons.js";
import { personAvatarHtml } from "./people.js";
import { isTagVisible, savePreference, state } from "./state.js";
import { closeModal, confirmDialog, openModal, setButtonBusy, toast } from "./ui.js";
import {
  REPEAT_OPTIONS,
  addDays,
  currentTheme,
  esc,
  eventColorStyle,
  formatAgendaDate,
  formatDateLong,
  formatDateRange,
  formatDateShort,
  formatDayNum,
  formatHourLabel,
  formatMonthShort,
  formatQty,
  formatTime,
  formatWeekdayLong,
  formatWeekdayShort,
  fromDateKey,
  getCalendarRange,
  isSameDay,
  isToday,
  mealTypeLabel,
  pad2,
  parseLocal,
  pluralize,
  startOfDay,
  tagDotStyle,
  toDateKey,
} from "./utils.js";

const DEFAULT_HOUR_PX = 56;
const MIN_HOUR_PX = 32;
const MAX_HOUR_PX = 160;
const MAX_MONTH_EVENTS = 3;

/* ------------------------------------------------------------------ helpers */

function eventColor(ev) {
  return ev.tagColor || state.settings.accentColor || "#4f6ef7";
}

function visibleEvents() {
  return state.calEvents.filter((ev) => isTagVisible(ev.tagId));
}

function isAllDayLike(ev) {
  if (ev.allDay) return true;
  const start = parseLocal(ev.start);
  const end = parseLocal(ev.end);
  if (!start || !end) return false;
  const lastMoment = new Date(Math.max(start.getTime(), end.getTime() - 1));
  return toDateKey(start) !== toDateKey(lastMoment);
}

function eventsOverlapRange(ev, rangeStart, rangeEnd) {
  const start = parseLocal(ev.start);
  const end = parseLocal(ev.end);
  return !!start && !!end && start < rangeEnd && end > rangeStart;
}

function eventCoversDay(ev, day) {
  const start = parseLocal(ev.start);
  const end = parseLocal(ev.end);
  if (!start || !end) return false;
  const dayStart = startOfDay(day);
  const dayEnd = addDays(dayStart, 1);
  return start < dayEnd && end > dayStart;
}

function compareEvents(a, b) {
  const aAll = isAllDayLike(a) ? 0 : 1;
  const bAll = isAllDayLike(b) ? 0 : 1;
  if (aAll !== bAll) return aAll - bAll;
  const diff = parseLocal(a.start) - parseLocal(b.start);
  if (diff !== 0) return diff;
  return a.title.localeCompare(b.title);
}

function findEvent(id) {
  return state.calEvents.find((ev) => ev.id === id) || null;
}

function goToDay(dateKey) {
  state.cursor = fromDateKey(dateKey);
  state.miniDate = state.cursor;
  state.calMode = "day";
  savePreference("giocalendar.calMode", "day");
  emit("reload");
}

function eventChipMarkup(ev, { day = null, showTime = false, solid = false, extraStyle = "", extraClass = "" } = {}) {
  const color = eventColor(ev);
  const start = parseLocal(ev.start);
  const time =
    showTime && !solid && day && start && isSameDay(start, day) ? formatTime(start) : "";
  return `<button class="event-chip ${solid ? "solid" : "soft"}${extraClass ? " " + extraClass : ""}" type="button" data-event-id="${esc(ev.id)}" style="${eventColorStyle(color, currentTheme())}${extraStyle}" title="${esc(ev.title)}">
    <span class="event-chip-glyph">${tagGlyph(ev.tagName, 11, "event-chip-dot")}</span>${time ? `<span class="event-chip-time">${esc(time)}</span>` : ""}<span class="event-chip-title">${esc(ev.title)}</span>
  </button>`;
}

/* ------------------------------------------------------------ calendar load */

export async function loadCalendar() {
  const range = getCalendarRange(state.calMode, state.cursor, state.settings.weekStart);
  const key = `${state.calMode}|${toDateKey(range.start)}|${toDateKey(range.end)}`;
  state.calRange = { start: range.start, end: range.end, key };
  state.calLoading = true;
  try {
    const events = await api(
      `/api/calendar?start=${encodeURIComponent(toDateKey(range.start))}&end=${encodeURIComponent(toDateKey(range.end))}`,
    );
    state.calEvents = Array.isArray(events) ? events : [];
    state.calReady = true;
    state.calError = null;
  } catch (error) {
    state.calEvents = [];
    state.calReady = true;
    state.calError = error.message;
    toast(error.message, "error");
  } finally {
    state.calLoading = false;
  }
}

export function renderCalendarView(container) {
  if (state.calError) {
    container.innerHTML = `
      <div class="page">
        <div class="empty-state">
          <span class="empty-icon">${icon("alert", 26)}</span>
          <h3>Couldn’t load your calendar</h3>
          <p>${esc(state.calError)}</p>
          <button class="btn btn-primary" type="button" data-cal-retry>${icon("refresh", 16)} Try again</button>
        </div>
      </div>`;
    container.querySelector("[data-cal-retry]")?.addEventListener("click", () => emit("reload"));
    return;
  }
  if (!state.calReady) {
    container.innerHTML = `<div class="view-loading"><div class="loading-card"><div class="spinner"></div><span>Loading calendar…</span></div></div>`;
    return;
  }
  if (state.calMode === "month") {
    renderMonth(container);
  } else if (state.calMode === "agenda") {
    renderAgenda(container);
  } else {
    renderTimeView(container, state.calMode);
  }
}

/* ---------------------------------------------------------------- month view */

function renderMonth(container) {
  const weekStart = state.settings.weekStart;
  const cursor = state.cursor;
  const range = getCalendarRange("month", cursor, weekStart);
  const days = range.days;
  const weeks = days.length / 7;
  const visible = visibleEvents();

  const weekdays = Array.from({ length: 7 }, (_, index) => {
    const d = addDays(range.start, index);
    return `<div>${esc(formatWeekdayShort(d))}</div>`;
  }).join("");

  const cells = days
    .map((day) => {
      const key = toDateKey(day);
      const inMonth = day.getMonth() === cursor.getMonth() && day.getFullYear() === cursor.getFullYear();
      const dayEvents = visible.filter((ev) => eventCoversDay(ev, day)).sort(compareEvents);
      const shown = dayEvents.slice(0, MAX_MONTH_EVENTS);
      const hiddenCount = dayEvents.length - shown.length;
      const monthTag =
        day.getDate() === 1 && !inMonth
          ? `<span class="month-day-month">${esc(formatMonthShort(day))}</span>`
          : "";
      return `<div class="month-cell${inMonth ? "" : " other-month"}${isToday(day) ? " today" : ""}" data-date="${key}" tabindex="0" aria-label="${esc(formatDateLong(day))}${dayEvents.length ? `, ${dayEvents.length} event${dayEvents.length === 1 ? "" : "s"}` : ""}">
        <div class="month-cell-head">
          ${monthTag}
          <button class="month-daynum" type="button" data-open-day="${key}" aria-label="Open ${esc(formatDateLong(day))} in day view">${day.getDate()}</button>
        </div>
        <div class="month-events">
          ${shown.map((ev) => eventChipMarkup(ev, { day, showTime: true, solid: isAllDayLike(ev) })).join("")}
          ${hiddenCount > 0 ? `<button class="more-link" type="button" data-open-day="${key}">+${hiddenCount} more</button>` : ""}
        </div>
      </div>`;
    })
    .join("");

  container.innerHTML = `
    <div class="calendar-page">
      <div class="month-view">
        <div class="month-weekdays">${weekdays}</div>
        <div class="month-grid" style="grid-template-rows: repeat(${weeks}, minmax(0, 1fr))">${cells}</div>
      </div>
    </div>`;

  const root = container.querySelector(".month-view");
  root.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-event-id]");
    if (chip) {
      const ev = findEvent(chip.dataset.eventId);
      if (ev) openEventDetail(ev);
      return;
    }
    const dayButton = event.target.closest("[data-open-day]");
    if (dayButton) {
      goToDay(dayButton.dataset.openDay);
      return;
    }
    const cell = event.target.closest(".month-cell");
    if (cell) openEventForm(null, { allDay: true, startDate: cell.dataset.date });
  });
  root.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.classList.contains("month-cell")) {
      event.preventDefault();
      openEventForm(null, { allDay: true, startDate: event.target.dataset.date });
    }
  });
}

/* ---------------------------------------------------------- week / day view */

function layoutSpans(events, rangeStart, daysCount) {
  const items = [];
  for (const ev of events) {
    const start = parseLocal(ev.start);
    const end = parseLocal(ev.end);
    if (!start || !end) continue;
    const startDay = startOfDay(start);
    const endExclusive = addDays(startOfDay(new Date(Math.max(start.getTime(), end.getTime() - 1))), 1);
    // Calendar-day math keeps spans accurate across DST changes.
    const startIdx = Math.max(0, dayIndex(rangeStart, startDay));
    const endIdx = Math.min(daysCount, dayIndex(rangeStart, endExclusive));
    if (endIdx <= startIdx) continue;
    items.push({ ev, startIdx, endIdx });
  }
  items.sort((a, b) => a.startIdx - b.startIdx || b.endIdx - b.startIdx - (a.endIdx - a.startIdx) || a.ev.title.localeCompare(b.ev.title));
  const laneEnds = [];
  for (const item of items) {
    let lane = laneEnds.findIndex((end) => end <= item.startIdx);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(item.endIdx);
    } else {
      laneEnds[lane] = item.endIdx;
    }
    item.lane = lane;
  }
  return { items, lanes: Math.max(1, laneEnds.length) };
}

function dayIndex(rangeStart, day) {
  const a = startOfDay(rangeStart);
  const b = startOfDay(day);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

function layoutTimed(items) {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.ev.title.localeCompare(b.ev.title));
  const clusters = [];
  let current = [];
  let clusterEnd = -1;
  for (const item of sorted) {
    if (current.length && item.startMin >= clusterEnd) {
      clusters.push(current);
      current = [];
      clusterEnd = -1;
    }
    current.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMin);
  }
  if (current.length) clusters.push(current);

  for (const cluster of clusters) {
    const laneEnds = [];
    for (const item of cluster) {
      let lane = laneEnds.findIndex((end) => end <= item.startMin);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(item.endMin);
      } else {
        laneEnds[lane] = item.endMin;
      }
      item.lane = lane;
    }
    const cols = Math.max(1, laneEnds.length);
    for (const item of cluster) item.cols = cols;
  }
  return sorted;
}

function renderTimeView(container, mode) {
  const weekStart = state.settings.weekStart;
  const range = getCalendarRange(mode, state.cursor, weekStart);
  const days = range.days;
  const n = days.length;
  const visible = visibleEvents();
  const hourHeight = Math.min(MAX_HOUR_PX, Math.max(MIN_HOUR_PX, Number(state.hourHeight) || DEFAULT_HOUR_PX));

  const alldayEvents = visible.filter(
    (ev) => isAllDayLike(ev) && eventsOverlapRange(ev, range.start, range.end),
  );
  const spanLayout = layoutSpans(alldayEvents, range.start, n);

  const dayHeads = days
    .map((day) => {
      const dow = mode === "day" ? formatWeekdayLong(day) : formatWeekdayShort(day);
      return `<div class="time-day-head${isToday(day) ? " today" : ""}">
        <span class="dow">${esc(dow)}</span>
        <span class="dom">${formatDayNum(day)}</span>
      </div>`;
    })
    .join("");

  const alldayBg = days
    .map(
      (day) =>
        `<button type="button" class="allday-bg-cell" data-new-allday="${toDateKey(day)}" aria-label="Add all-day event on ${esc(formatDateLong(day))}"></button>`,
    )
    .join("");

  const alldayItems = spanLayout.items
    .map(
      ({ ev, startIdx, endIdx, lane }) =>
        `${eventChipMarkup(ev, {
          solid: true,
          extraClass: "allday-chip",
          extraStyle: `grid-column:${startIdx + 1} / ${endIdx + 1};grid-row:${lane + 1};`,
        })}`,
    )
    .join("");

  const labels = Array.from({ length: 24 }, (_, hour) => {
    return `<div class="time-label" style="top:calc(var(--hour-px) * ${hour} + 4px)">${esc(formatHourLabel(hour))}</div>`;
  }).join("");

  const colsBg = days
    .map((day) => {
      const key = toDateKey(day);
      const slots = Array.from({ length: 24 }, (_, hour) => {
        return `<button type="button" class="time-slot" data-slot-date="${key}" data-slot-hour="${hour}" style="top:calc(var(--hour-px) * ${hour})" aria-label="Add event on ${esc(formatDateShort(day))} at ${esc(formatHourLabel(hour))}"></button>`;
      }).join("");
      return `<div class="time-col" data-date="${key}">${slots}</div>`;
    })
    .join("");

  // Timed events that live inside a single day.
  const dayKeys = days.map((day) => toDateKey(day));
  const timedByDay = new Map(dayKeys.map((key) => [key, []]));
  for (const ev of visible) {
    if (isAllDayLike(ev)) continue;
    const start = parseLocal(ev.start);
    const end = parseLocal(ev.end);
    if (!start || !end) continue;
    const key = toDateKey(start);
    if (!timedByDay.has(key)) continue;
    let startMin = start.getHours() * 60 + start.getMinutes() + start.getSeconds() / 60;
    let endMin;
    if (toDateKey(end) === key) {
      endMin = end.getHours() * 60 + end.getMinutes() + end.getSeconds() / 60;
      if (endMin <= startMin) endMin = Math.min(1440, startMin + 30);
    } else {
      endMin = 1440;
    }
    startMin = Math.max(0, Math.min(1439, startMin));
    endMin = Math.max(startMin + 10, Math.min(1440, endMin));
    timedByDay.get(key).push({ ev, startMin, endMin });
  }

  const eventsCols = days
    .map((day) => {
      const key = toDateKey(day);
      const items = layoutTimed(timedByDay.get(key) || []);
      const blocks = items
        .map((item) => {
          const { ev, startMin, endMin, lane, cols } = item;
          const durationHours = (endMin - startMin) / 60;
          const height = Math.max(22, durationHours * hourHeight - 3);
          const compact = height < 42;
          const left = (lane / cols) * 100;
          const width = 100 / cols;
          const start = parseLocal(ev.start);
          const end = parseLocal(ev.end);
          const timeText =
            height >= 54 || cols === 1
              ? `${formatTime(start)} – ${formatTime(end)}`
              : formatTime(start);
          const style = `top:calc(var(--hour-px) * ${startMin / 60} + 0.5px);height:max(22px, calc(var(--hour-px) * ${durationHours} - 3px));left:calc(${left}% + 2px);width:calc(${width}% - 4px);${eventColorStyle(eventColor(ev), currentTheme())}`;
          return `<button type="button" class="time-event${compact ? " compact" : ""}" data-event-id="${esc(ev.id)}" style="${style}" title="${esc(ev.title)} · ${esc(timeText)}">
            <div class="time-event-title"><span class="time-event-glyph">${tagGlyph(ev.tagName, 11, "time-event-dot")}</span>${esc(ev.title)}</div>
            <div class="time-event-time">${esc(timeText)}</div>
          </button>`;
        })
        .join("");
      return `<div class="time-events-col">${blocks}</div>`;
    })
    .join("");

  let nowLine = "";
  const todayIndex = days.findIndex((day) => isToday(day));
  if (todayIndex !== -1) {
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    nowLine = `<div class="now-line" style="top:calc(var(--hour-px) * ${minutes / 60});left:${(todayIndex / n) * 100}%;width:${100 / n}%" aria-hidden="true"></div>`;
  }

  container.innerHTML = `
    <div class="calendar-page">
      <div class="time-view">
        <div class="time-head">
          <div></div>
          <div class="time-day-heads" style="--days:${n}">${dayHeads}</div>
        </div>
        <div class="time-allday">
          <div class="allday-label">All day</div>
          <div class="allday-body" style="--days:${n}">
            <div class="allday-bg">${alldayBg}</div>
            <div class="allday-items" style="--days:${n}">${alldayItems}</div>
          </div>
        </div>
        <div class="time-scroll">
          <div class="time-canvas" style="--hour-px:${hourHeight}px">
            <div class="time-axis">${labels}</div>
            <div class="time-days" style="--days:${n}">
              <div class="time-cols-bg">${colsBg}</div>
              <div class="time-events">${eventsCols}</div>
              ${nowLine}
            </div>
          </div>
        </div>
      </div>
    </div>`;

  const root = container.querySelector(".time-view");
  root.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-event-id]");
    if (chip) {
      const ev = findEvent(chip.dataset.eventId);
      if (ev) openEventDetail(ev);
      return;
    }
    const alldayCell = event.target.closest("[data-new-allday]");
    if (alldayCell) {
      openEventForm(null, { allDay: true, startDate: alldayCell.dataset.newAllday });
      return;
    }
    const slot = event.target.closest(".time-slot");
    if (slot) {
      const hour = Number(slot.dataset.slotHour);
      const date = slot.dataset.slotDate;
      const startTime = `${pad2(hour)}:00`;
      const endTime = hour === 23 ? "23:59" : `${pad2(hour + 1)}:00`;
      openEventForm(null, { allDay: false, startDate: date, startTime, endDate: date, endTime });
    }
  });

  const scrollEl = container.querySelector(".time-scroll");
  if (scrollEl) {
    const scrollKey = state.calRange.key || `${mode}:${toDateKey(range.start)}:${toDateKey(range.end)}`;
    const saved = state.timeScroll[scrollKey];
    scrollEl.scrollTop = typeof saved === "number" ? saved : Math.round(7.5 * hourHeight);
    scrollEl.addEventListener(
      "scroll",
      () => {
        state.timeScroll[scrollKey] = scrollEl.scrollTop;
      },
      { passive: true },
    );

    const canvas = container.querySelector(".time-canvas");
    let liveHourHeight = hourHeight;
    let ctrlWheelTimer = null;
    const pointers = new Map();
    let pinch = null;

    const applyHourHeight = (nextHeight) => {
      liveHourHeight = Math.min(MAX_HOUR_PX, Math.max(MIN_HOUR_PX, nextHeight));
      canvas?.style.setProperty("--hour-px", `${liveHourHeight}px`);
    };

    const zoomAroundPoint = (nextHeight, clientY) => {
      const startHour = liveHourHeight;
      const rect = scrollEl.getBoundingClientRect();
      const focusOffset = clientY - rect.top;
      const focusHour = (scrollEl.scrollTop + focusOffset) / startHour;
      applyHourHeight(nextHeight);
      const nextScroll = focusHour * liveHourHeight - focusOffset;
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      scrollEl.scrollTop = Math.min(maxScroll, Math.max(0, nextScroll));
    };

    const commitZoom = () => {
      if (Math.abs(liveHourHeight - hourHeight) < 0.5) return;
      state.hourHeight = Math.round(liveHourHeight);
      state.timeScroll[scrollKey] = scrollEl.scrollTop;
      savePreference("giocalendar.hourHeight", state.hourHeight);
      renderTimeView(container, mode);
    };

    scrollEl.addEventListener(
      "wheel",
      (event) => {
        if (!(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        const startHour = liveHourHeight;
        const nextHeight = startHour * Math.exp(-event.deltaY * 0.0015);
        zoomAroundPoint(nextHeight, event.clientY);
        window.clearTimeout(ctrlWheelTimer);
        ctrlWheelTimer = window.setTimeout(commitZoom, 140);
      },
      { passive: false },
    );

    const pinchDistance = () => {
      const [a, b] = [...pointers.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };

    scrollEl.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse") return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = {
          startDistance: Math.max(1, pinchDistance()),
          startHour: liveHourHeight,
          startScroll: scrollEl.scrollTop,
          startMidpoint: (a.y + b.y) / 2,
        };
        scrollEl.classList.add("is-pinching");
        for (const pointerId of pointers.keys()) {
          try {
            scrollEl.setPointerCapture(pointerId);
          } catch {
            /* pointer capture may be unavailable */
          }
        }
      }
    });

    scrollEl.addEventListener("pointermove", (event) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size !== 2 || !pinch) return;
      event.preventDefault();
      const rect = scrollEl.getBoundingClientRect();
      const focusOffset = pinch.startMidpoint - rect.top;
      const focusHour = (pinch.startScroll + focusOffset) / pinch.startHour;
      const nextHeight = pinch.startHour * (pinchDistance() / pinch.startDistance);
      applyHourHeight(nextHeight);
      const nextScroll = focusHour * liveHourHeight - focusOffset;
      const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      scrollEl.scrollTop = Math.min(maxScroll, Math.max(0, nextScroll));
    });

    const endPointer = (event) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);
      try {
        scrollEl.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      if (pinch && pointers.size < 2) {
        pinch = null;
        scrollEl.classList.remove("is-pinching");
        commitZoom();
      }
    };
    scrollEl.addEventListener("pointerup", endPointer);
    scrollEl.addEventListener("pointercancel", endPointer);
  }
}

/* ---------------------------------------------------------------- agenda view */

function agendaSearchHaystack(ev) {
  const people = Array.isArray(ev.people)
    ? ev.people.map((person) => (typeof person === "string" ? person : person?.name || "")).join(" ")
    : "";
  return [ev.title, ev.location, ev.tagName, ev.description, ev.website, people]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function filterAgendaEvents(events, query) {
  const tokens = String(query || "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return events;
  return events.filter((ev) => {
    const haystack = agendaSearchHaystack(ev);
    return tokens.every((token) => haystack.includes(token));
  });
}

function agendaGroupsFor(events, range) {
  const groups = new Map();
  for (const ev of events) {
    const start = parseLocal(ev.start);
    if (!start) continue;
    let key = toDateKey(startOfDay(start));
    if (start < range.start) key = toDateKey(range.start);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ev);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({ key, day: fromDateKey(key), events: items.sort(compareEvents) }));
}

function agendaItemMarkup(ev) {
  const allDay = isAllDayLike(ev);
  const start = parseLocal(ev.start);
  const end = parseLocal(ev.end);
  const timeLabel = allDay
    ? "All day"
    : isSameDay(start, end)
      ? `${formatTime(start)} – ${formatTime(end)}`
      : formatTime(start);
  const metaParts = [];
  if (ev.tagName) metaParts.push(`<span class="tag-pill" style="${tagDotStyle(eventColor(ev))}">${tagGlyph(ev.tagName, 12)}${esc(ev.tagName)}</span>`);
  if (ev.location) metaParts.push(`<span class="agenda-location">${icon("mapPin", 13)} ${esc(ev.location)}</span>`);
  if (ev.kind === "synced" && ev.subscriptionName) metaParts.push(`<span>${icon("refresh", 13)} ${esc(ev.subscriptionName)}</span>`);
  return `<button class="agenda-item" type="button" data-event-id="${esc(ev.id)}" style="${eventColorStyle(eventColor(ev), currentTheme())}">
    <span class="agenda-time">${esc(timeLabel)}</span>
    <span class="agenda-bar"></span>
    <span class="agenda-content">
      <span class="agenda-title">${esc(ev.title)}</span>
      ${metaParts.length ? `<span class="agenda-meta">${metaParts.join("")}</span>` : ""}
    </span>
  </button>`;
}

function agendaBodyMarkup(events, { range, query = "", totalVisible = events.length } = {}) {
  if (!totalVisible) {
    return `<div class="agenda-day">
      <div class="empty-state">
        <span class="empty-icon">${icon("calendar", 26)}</span>
        <h3>Nothing scheduled</h3>
        <p>Your next 30 days are clear. Add an event or plan a meal to see it here.</p>
        <button class="btn btn-primary" type="button" data-new-agenda-date="${toDateKey(range.start)}">${icon("plus", 16)} New event</button>
      </div>
    </div>`;
  }
  if (!events.length) {
    const trimmed = String(query || "").trim();
    return `<div class="agenda-day agenda-search-empty">
      <div class="empty-state">
        <span class="empty-icon">${icon("search", 26)}</span>
        <h3>No matching events</h3>
        <p>Nothing in the next 30 days matches “${esc(trimmed)}”. Try a different title, tag, person, or place.</p>
        <button class="btn btn-secondary" type="button" data-agenda-search-clear>${icon("x", 16)} Clear search</button>
      </div>
    </div>`;
  }
  return agendaGroupsFor(events, range)
    .map(({ key, day, events: dayEvents }) => {
      const rows = dayEvents.map(agendaItemMarkup).join("");
      return `<section class="agenda-day">
        <div class="agenda-day-head">
          <div>
            <div class="agenda-day-title${isToday(day) ? " today" : ""}">${esc(formatAgendaDate(day))}</div>
          </div>
          <div class="agenda-head-right">
            <span class="agenda-day-date">${esc(formatDateShort(day))}</span>
            <button class="icon-btn sm" type="button" data-new-agenda-date="${key}" aria-label="Add event on ${esc(formatDateLong(day))}">${icon("plus", 16)}</button>
          </div>
        </div>
        ${rows}
      </section>`;
    })
    .join("");
}

function renderAgenda(container) {
  const range = getCalendarRange("agenda", state.cursor, state.settings.weekStart);
  const visible = visibleEvents().filter((ev) => eventsOverlapRange(ev, range.start, range.end));
  const initialQuery = state.agendaSearch || "";
  const filtered = filterAgendaEvents(visible, initialQuery);
  const initialHasQuery = Boolean(initialQuery.trim());
  const initialSummary = initialHasQuery
    ? filtered.length
      ? `${pluralize(filtered.length, "event")} found`
      : "No matching events"
    : "";

  container.innerHTML = `<div class="agenda-page">
    <div class="agenda-inner">
      <div class="agenda-search-wrap">
        <div class="agenda-search" role="search">
          <span class="agenda-search-icon">${icon("search", 18)}</span>
          <input class="input" id="agenda-search" type="search" inputmode="search" enterkeyhint="search" placeholder="Search events, tags, places…" value="${esc(initialQuery)}" autocomplete="off" aria-label="Search agenda events" aria-controls="agenda-list">
          <button class="icon-btn sm agenda-search-clear${initialQuery ? "" : " hidden"}" type="button" data-agenda-search-clear aria-label="Clear agenda search" title="Clear search">${icon("x", 15)}</button>
        </div>
        <div class="agenda-search-status${initialSummary ? "" : " hidden"}" id="agenda-search-status" role="status" aria-live="polite">${esc(initialSummary)}</div>
      </div>
      <div class="agenda-list" id="agenda-list">${agendaBodyMarkup(filtered, { range, query: initialQuery, totalVisible: visible.length })}</div>
    </div>
  </div>`;

  const root = container.querySelector(".agenda-page");
  const searchInput = root.querySelector("#agenda-search");
  const listEl = root.querySelector("#agenda-list");
  const clearButton = root.querySelector(".agenda-search-clear");
  const statusEl = root.querySelector("#agenda-search-status");

  const syncSearch = () => {
    const query = state.agendaSearch || "";
    const matches = filterAgendaEvents(visible, query);
    const hasQuery = Boolean(query.trim());
    if (listEl) listEl.innerHTML = agendaBodyMarkup(matches, { range, query, totalVisible: visible.length });
    if (clearButton) clearButton.classList.toggle("hidden", !query);
    if (statusEl) {
      statusEl.textContent = hasQuery ? (matches.length ? `${pluralize(matches.length, "event")} found` : "No matching events") : "";
      statusEl.classList.toggle("hidden", !hasQuery);
    }
  };

  searchInput?.addEventListener("input", () => {
    state.agendaSearch = searchInput.value;
    syncSearch();
  });

  root.addEventListener("click", (event) => {
    const clear = event.target.closest("[data-agenda-search-clear]");
    if (clear) {
      state.agendaSearch = "";
      if (searchInput) {
        searchInput.value = "";
        searchInput.focus();
      }
      syncSearch();
      return;
    }
    const chip = event.target.closest("[data-event-id]");
    if (chip) {
      const ev = findEvent(chip.dataset.eventId);
      if (ev) openEventDetail(ev);
      return;
    }
    const add = event.target.closest("[data-new-agenda-date]");
    if (add) {
      openEventForm(null, {
        allDay: false,
        startDate: add.dataset.newAgendaDate,
        startTime: "09:00",
        endDate: add.dataset.newAgendaDate,
        endTime: "10:00",
      });
    }
  });
}

/* ------------------------------------------------------------ event details */

function recurrenceLabel(value) {
  if (!value) return "";
  const labels = {
    daily: "Repeats daily",
    weekly: "Repeats weekly",
    biweekly: "Repeats every 2 weeks",
    monthly: "Repeats monthly",
    yearly: "Repeats yearly",
  };
  if (labels[value]) return labels[value];
  if (String(value).toUpperCase().startsWith("FREQ=")) return "Repeating event";
  return "";
}

function detailDateFact(ev) {
  const start = parseLocal(ev.start);
  const end = parseLocal(ev.end);
  if (!start || !end) return "";
  if (ev.allDay || ev.kind === "meal") {
    const endInclusive = startOfDay(new Date(Math.max(start.getTime(), end.getTime() - 1)));
    const multi = !isSameDay(start, endInclusive);
    const dateText = multi
      ? `${formatDateLong(start)} – ${formatDateLong(endInclusive)}`
      : formatDateLong(start);
    return `<div class="detail-fact">${icon("clock", 18)}<div class="detail-fact-text">${esc(dateText)}<small>All day</small></div></div>`;
  }
  const sameDay = isSameDay(start, end);
  const endText = sameDay ? formatTime(end) : `${formatDateShort(end)} · ${formatTime(end)}`;
  return `<div class="detail-fact">${icon("clock", 18)}<div class="detail-fact-text">${esc(formatTime(start))} – ${esc(endText)}<small>${esc(formatDateLong(start))}</small></div></div>`;
}

function ingredientsMarkup(ingredients) {
  if (!ingredients || !ingredients.length) {
    return `<div class="meal-ingredients"><div class="form-hint">No ingredients listed for this recipe yet.</div></div>`;
  }
  return `<div class="meal-ingredients">
    ${ingredients
      .map((ing) => {
        const qtyParts = [];
        if (ing.quantity !== null && ing.quantity !== undefined) qtyParts.push(formatQty(ing.quantity));
        if (ing.unit) qtyParts.push(ing.unit);
        return `<div class="ingredient-row">
          <span class="ingredient-qty">${esc(qtyParts.join(" ") || "—")}</span>
          <span class="ingredient-name">${esc(ing.name)}</span>
          ${ing.category ? `<span class="ingredient-cat">${esc(ing.category)}</span>` : ""}
        </div>`;
      })
      .join("")}
  </div>`;
}

function shortUrl(url) {
  return String(url || "").replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function mapLinkFor(ev) {
  const hasCoords =
    ev.latitude !== null && ev.latitude !== undefined && ev.longitude !== null && ev.longitude !== undefined;
  const label = ev.location || ev.title || "Location";
  if (hasCoords) {
    const ll = `${ev.latitude},${ev.longitude}`;
    return `https://maps.apple.com/?ll=${encodeURIComponent(ll)}&q=${encodeURIComponent(label)}`;
  }
  if (ev.location) {
    return `https://maps.apple.com/?q=${encodeURIComponent(ev.location)}`;
  }
  return "";
}

export function openEventDetail(ev, options = {}) {
  const color = eventColor(ev);
  const style = tagDotStyle(color);
  const isMeal = ev.kind === "meal";
  const isSynced = ev.kind === "synced";
  const people = Array.isArray(ev.people) ? ev.people : [];

  let top = "";
  let bodyHtml = "";
  let footer = "";

  if (isMeal) {
    const recipe = ev.recipe || { name: "Recipe", ingredients: [], description: "" };
    const ingredients = recipe.ingredients || [];
    top = `
      <div class="detail-top">
        <span class="tag-pill" style="${style}">${tagGlyph(ev.tagName || "Meal", 12)}${esc(ev.tagName || "Meal")}</span>
        <h3 class="detail-title">${esc(mealTypeLabel(ev.mealType))} · ${esc(recipe.name)}</h3>
      </div>`;
    bodyHtml = `
      <div class="detail-facts">${detailDateFact(ev)}</div>
      <div class="meal-recipe-head">
        <span class="recipe-icon">${icon("burger", 20)}</span>
        <div>
          <div class="meal-recipe-name">${esc(recipe.name)}</div>
          <div class="meal-recipe-meta">${esc(mealTypeLabel(ev.mealType))}${recipe.servings ? ` · ${esc(formatQty(recipe.servings))} servings` : ""} · ${esc(pluralize(ingredients.length, "ingredient"))}</div>
        </div>
      </div>
      ${recipe.description ? `<p class="detail-description">${esc(recipe.description)}</p>` : ""}
      <div class="detail-section">
        <div class="detail-section-title"><span>Ingredients</span><span>All in one place</span></div>
        ${ingredientsMarkup(ingredients)}
      </div>
      ${
        ev.notes
          ? `<div class="detail-section">
              <div class="detail-section-title"><span>Notes</span></div>
              <p class="detail-description">${esc(ev.notes)}</p>
            </div>`
          : ""
      }`;
    footer = `<div class="modal-foot split">
      <div class="foot-group">
        <button class="btn btn-danger-soft" type="button" data-meal-remove>${icon("trash", 15)} Remove meal</button>
      </div>
      <div class="foot-group">
        ${typeof options.onEditMeal === "function" ? `<button class="btn btn-secondary" type="button" data-meal-edit>${icon("edit", 15)} Edit meal</button>` : ""}
        <button class="btn btn-secondary" type="button" data-meal-planner>${icon("utensils", 15)} Open in planner</button>
        <button class="btn btn-primary" type="button" data-meal-grocery>${icon("basket", 15)} Add ingredients to list</button>
      </div>
    </div>`;
  } else {
    const tagHtml = ev.tagName
      ? `<span class="tag-pill" style="${style}">${tagGlyph(ev.tagName, 12)}${esc(ev.tagName)}</span>`
      : `<span class="tag-pill" style="${style}"><span class="dot"></span>No tag</span>`;
    top = `
      <div class="detail-top">
        ${tagHtml}
        <h3 class="detail-title">${esc(ev.title)}</h3>
      </div>`;
    const facts = [detailDateFact(ev)];
    if (ev.location) {
      const mapUrl = mapLinkFor(ev);
      const pinned = ev.latitude !== null && ev.latitude !== undefined && ev.longitude !== null && ev.longitude !== undefined;
      facts.push(`<div class="detail-fact">${icon("mapPin", 18)}<div class="detail-fact-text"><a class="detail-link" href="${esc(mapUrl)}" target="_blank" rel="noopener noreferrer">${esc(ev.location)}</a><small>${pinned ? "Pinned in Apple Maps" : "Open in Apple Maps"}</small></div></div>`);
    }
    if (ev.website) {
      facts.push(`<div class="detail-fact">${icon("globe", 18)}<div class="detail-fact-text"><a class="detail-link" href="${esc(ev.website)}" target="_blank" rel="noopener noreferrer">${esc(shortUrl(ev.website))}</a></div></div>`);
    }
    const repeat = recurrenceLabel(ev.recurrence);
    if (repeat) {
      facts.push(`<div class="detail-fact">${icon("repeat", 18)}<div class="detail-fact-text">${esc(repeat)}</div></div>`);
    }
    if (isSynced && ev.subscriptionName) {
      facts.push(`<div class="detail-fact">${icon("refresh", 18)}<div class="detail-fact-text">${esc(ev.subscriptionName)}<small>Synced calendar</small></div></div>`);
    }
    bodyHtml = `
      <div class="detail-facts">${facts.join("")}</div>
      ${
        ev.description
          ? `<div class="detail-section">
              <div class="detail-section-title"><span>Description</span></div>
              <p class="detail-description">${esc(ev.description)}</p>
            </div>`
          : ""
      }
      ${
        people.length
          ? `<div class="detail-section">
              <div class="detail-section-title"><span>People</span><span>${esc(pluralize(people.length, "person", "people"))}</span></div>
              <div class="detail-people">${people.map((person) => `<span class="detail-person">${personAvatarHtml(person, 20)}${esc(person.name)}</span>`).join("")}</div>
            </div>`
          : ""
      }
      ${
        isSynced
          ? `<div class="readonly-note">${icon("lock", 14)} <span>This event comes from a synced calendar and is read-only. Changes are picked up automatically on the next refresh.</span></div>`
          : ""
      }`;
    if (isSynced) {
      footer = `<div class="modal-foot"><button class="btn btn-secondary" type="button" data-modal-close>Close</button></div>`;
    } else {
      footer = `<div class="modal-foot split">
        <div class="foot-group">
          <button class="btn btn-danger-soft" type="button" data-detail-delete>${icon("trash", 15)} Delete</button>
        </div>
        <div class="foot-group">
          <button class="btn btn-secondary" type="button" data-modal-close>Close</button>
          <button class="btn btn-primary" type="button" data-detail-edit>${icon("edit", 15)} Edit event</button>
        </div>
      </div>`;
    }
  }

  openModal({
    title: isMeal ? "Meal details" : isSynced ? "Synced event" : "Event details",
    content: `${top}${bodyHtml}`,
    footer,
    size: isMeal ? "lg" : "md",
    onMount(panel) {
      if (isMeal) {
        const groceryButton = panel.querySelector("[data-meal-grocery]");
        groceryButton?.addEventListener("click", async () => {
          setButtonBusy(groceryButton, true, "Adding…");
          try {
            const result = await api("/api/grocery/from-recipe", {
              method: "POST",
              body: { recipeId: ev.recipeId, multiplier: 1 },
            });
            state.grocery = result.items || state.grocery;
            const parts = [];
            if (result.added) parts.push(`${result.added} added`);
            if (result.merged) parts.push(`${result.merged} merged`);
            toast(`Grocery list updated${parts.length ? ` · ${parts.join(", ")}` : ""}`);
            setButtonBusy(groceryButton, false);
            groceryButton.innerHTML = `${icon("check", 15)} Added to list`;
            groceryButton.disabled = true;
            groceryButton.classList.remove("btn-primary");
          } catch (error) {
            setButtonBusy(groceryButton, false);
            toast(error.message, "error");
          }
        });
        panel.querySelector("[data-meal-edit]")?.addEventListener("click", () => {
          if (typeof options.onEditMeal === "function") options.onEditMeal(ev);
        });
        panel.querySelector("[data-meal-planner]")?.addEventListener("click", () => {
          state.plannerDate = fromDateKey(ev.mealDate || toDateKey(parseLocal(ev.start)));
          state.plannerTab = "meals";
          state.view = "planner";
          closeModal();
          emit("navigate", { view: "planner" });
        });
        panel.querySelector("[data-meal-remove]")?.addEventListener("click", async () => {
          const confirmed = await confirmDialog({
            title: "Remove meal from planner?",
            message: "This removes the meal from your calendar. The recipe stays in your recipe library.",
            confirmText: "Remove meal",
          });
          if (!confirmed) {
            openEventDetail(ev);
            return;
          }
          try {
            await api(`/api/meal-plans/${ev.refId}`, { method: "DELETE" });
            closeModal();
            toast("Meal removed from planner");
            emit("reload");
          } catch (error) {
            toast(error.message, "error");
          }
        });
      } else if (!isSynced) {
        panel.querySelector("[data-detail-edit]")?.addEventListener("click", () => openEventForm(ev));
        panel.querySelector("[data-detail-delete]")?.addEventListener("click", async () => {
          if (ev.recurrence) {
            openModal({
              title: "Delete recurring event?",
              size: "sm",
              content: `<div class="confirm-body"><span class="confirm-icon danger">${icon("alert", 22)}</span><p>This event repeats. Remove just this occurrence, or delete every event in the series?</p></div>`,
              footer: `<button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
                <button class="btn btn-secondary" type="button" data-delete-occurrence>This occurrence</button>
                <button class="btn btn-danger" type="button" data-delete-series>All events</button>`,
              onMount(dialogPanel) {
                dialogPanel.querySelector("[data-delete-occurrence]")?.addEventListener("click", async (event) => {
                  const button = event.currentTarget;
                  setButtonBusy(button, true, "Removing…");
                  try {
                    await api(
                      `/api/events/${ev.refId}?occurrenceStart=${encodeURIComponent(ev.occurrenceStart || ev.start)}`,
                      { method: "DELETE" },
                    );
                    closeModal();
                    toast("Occurrence removed");
                    emit("reload");
                  } catch (error) {
                    setButtonBusy(button, false);
                    toast(error.message, "error");
                  }
                });
                dialogPanel.querySelector("[data-delete-series]")?.addEventListener("click", async (event) => {
                  const button = event.currentTarget;
                  setButtonBusy(button, true, "Deleting…");
                  try {
                    await api(`/api/events/${ev.refId}`, { method: "DELETE" });
                    closeModal();
                    toast("Event series deleted");
                    emit("reload");
                  } catch (error) {
                    setButtonBusy(button, false);
                    toast(error.message, "error");
                  }
                });
              },
            });
            return;
          }
          const confirmed = await confirmDialog({
            title: "Delete event?",
            message: "This event will be permanently removed from your calendar.",
            confirmText: "Delete event",
          });
          if (!confirmed) {
            openEventDetail(ev);
            return;
          }
          try {
            await api(`/api/events/${ev.refId}`, { method: "DELETE" });
            closeModal();
            toast("Event deleted");
            emit("reload");
          } catch (error) {
            toast(error.message, "error");
          }
        });
      }
    },
  });
}

/* --------------------------------------------------------------- event form */

function defaultTimedRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1, 0, 0);
  let end;
  if (start.getHours() === 23) {
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 0);
  } else {
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate(), start.getHours() + 1, 0, 0);
  }
  return {
    startDate: toDateKey(start),
    startTime: `${pad2(start.getHours())}:${pad2(start.getMinutes())}`,
    endDate: toDateKey(end),
    endTime: `${pad2(end.getHours())}:${pad2(end.getMinutes())}`,
  };
}

export function openEventForm(ev = null, defaults = {}) {
  const editing = Boolean(ev);
  const allDay = editing ? Boolean(ev.allDay) : Boolean(defaults.allDay);
  let startDate;
  let endDate;
  let startTime = "09:00";
  let endTime = "10:00";

  if (editing) {
    const start = parseLocal(ev.start);
    const end = parseLocal(ev.end);
    if (ev.allDay) {
      startDate = toDateKey(start);
      endDate = toDateKey(startOfDay(new Date(Math.max(start.getTime(), end.getTime() - 1))));
    } else {
      startDate = toDateKey(start);
      endDate = toDateKey(end);
      startTime = `${pad2(start.getHours())}:${pad2(start.getMinutes())}`;
      endTime = `${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
    }
  } else if (defaults.startDate) {
    startDate = defaults.startDate;
    endDate = defaults.endDate || defaults.startDate;
    if (defaults.startTime) startTime = defaults.startTime;
    if (defaults.endTime) endTime = defaults.endTime;
    else if (defaults.startTime) {
      const [h, m] = defaults.startTime.split(":").map(Number);
      endTime = h >= 23 ? "23:59" : `${pad2(h + 1)}:${pad2(m || 0)}`;
    }
  } else {
    const fallback = defaultTimedRange();
    startDate = fallback.startDate;
    endDate = fallback.endDate;
    startTime = fallback.startTime;
    endTime = fallback.endTime;
  }

  const selectedTag = editing ? (ev.tagId ?? "") : (defaults.tagId ?? "");
  const title = editing ? ev.title : "";
  const description = editing ? ev.description || "" : "";
  const location = editing ? ev.location || "" : "";
  const website = editing ? ev.website || "" : "";
  const recurrence = editing ? ev.recurrence || "" : "";

  const selectedPeople = new Set(
    editing && Array.isArray(ev.people) ? ev.people.map((person) => Number(person.id)) : [],
  );
  let selectedCoords =
    editing &&
    ev.latitude !== null &&
    ev.latitude !== undefined &&
    ev.longitude !== null &&
    ev.longitude !== undefined
      ? { lat: Number(ev.latitude), lon: Number(ev.longitude), label: location }
      : null;

  let currentStep = 1;
  let locationResultsData = [];

  const selectedTagValue =
    selectedTag === "" || selectedTag === null || selectedTag === undefined ? "" : String(selectedTag);
  const tagOptionContent = (name, color) => {
    const style = color ? tagDotStyle(color) : "--tag-color:var(--text-3);--tag-soft:var(--surface-2)";
    return `<span class="tag-option" style="${style}">${tagGlyph(name, 14, "tag-option-dot")}<span class="tag-option-label">${esc(name)}</span></span>`;
  };
  const tagOptions = [
    `<option value="" style="--tag-color:var(--text-3);--tag-soft:var(--surface-2)" ${selectedTagValue === "" ? "selected" : ""}>${tagOptionContent("No tag", null)}</option>`,
    ...state.tags.map(
      (tag) =>
        `<option value="${tag.id}" style="${tagDotStyle(tag.color)}" ${selectedTagValue === String(tag.id) ? "selected" : ""}>${tagOptionContent(tag.name, tag.color)}</option>`,
    ),
  ].join("");

  const content = `
    <form id="event-form" class="form-stack" novalidate>
      <ol class="wizard-steps" aria-label="Event steps">
        <li class="wizard-step active" data-step-indicator="1">
          <span class="wizard-step-num">1</span><span class="wizard-step-label">Event</span>
        </li>
        <li class="wizard-step" data-step-indicator="2">
          <span class="wizard-step-num">2</span><span class="wizard-step-label">Place &amp; people</span>
        </li>
        <li class="wizard-step" data-step-indicator="3">
          <span class="wizard-step-num">3</span><span class="wizard-step-label">Details</span>
        </li>
      </ol>

      <div class="event-step" data-step="1">
        <div class="field">
          <label class="field-label" for="ev-title">Title</label>
          <input class="input" id="ev-title" name="title" type="text" maxlength="200" placeholder="What’s happening?" value="${esc(title)}" autocomplete="off" required autofocus>
        </div>

        ${
          editing && recurrence
            ? `<div class="field" id="ev-scope-field">
                <span class="field-label">Apply changes to</span>
                <div class="segmented event-scope" role="group" aria-label="Apply changes to">
                  <button type="button" data-edit-scope="occurrence" class="active">This occurrence</button>
                  <button type="button" data-edit-scope="series">All events</button>
                </div>
                <span class="form-hint" id="ev-scope-hint">Only this occurrence changes; the rest of the series stays as-is.</span>
              </div>`
            : ""
        }

        <div class="field">
          <label class="field-label" for="ev-tag">Tag</label>
          <select class="select tag-select" id="ev-tag" name="tagId">
            <button type="button"><selectedcontent></selectedcontent></button>
            ${tagOptions}
          </select>
        </div>

        <label class="switch-row" for="ev-allday">
          <span class="switch-row-text">
            <span class="switch-row-title">All-day event</span>
            <span class="switch-row-help">No specific start time.</span>
          </span>
          <span class="switch">
            <input type="checkbox" id="ev-allday" name="allDay" ${allDay ? "checked" : ""}>
            <span class="switch-track"></span>
          </span>
        </label>

        <div class="form-grid">
          <div class="field">
            <label class="field-label" for="ev-start-date">Start date</label>
            <input class="input" id="ev-start-date" name="startDate" type="date" value="${startDate}" required>
          </div>
          <div class="field ev-time-field${allDay ? " hidden" : ""}">
            <label class="field-label" for="ev-start-time">Start time</label>
            <input class="input" id="ev-start-time" name="startTime" type="time" value="${startTime}">
          </div>
          <div class="field">
            <label class="field-label" for="ev-end-date">End date</label>
            <input class="input" id="ev-end-date" name="endDate" type="date" value="${endDate}" required>
          </div>
          <div class="field ev-time-field${allDay ? " hidden" : ""}">
            <label class="field-label" for="ev-end-time">End time</label>
            <input class="input" id="ev-end-time" name="endTime" type="time" value="${endTime}">
          </div>
        </div>

        <div class="field${editing && recurrence ? " hidden" : ""}" id="ev-repeat-field">
          <label class="field-label" for="ev-repeat">Repeat</label>
          <select class="select" id="ev-repeat" name="repeat">
            ${REPEAT_OPTIONS.map((option) => `<option value="${option.value}" ${recurrence === option.value ? "selected" : ""}>${esc(option.label)}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="event-step hidden" data-step="2">
        <div class="field">
          <label class="field-label" for="ev-location">Location <span class="muted">(optional)</span></label>
          <div class="input-with-button">
            <input class="input" id="ev-location" name="location" type="text" maxlength="300" placeholder="Search a place or type an address" value="${esc(location)}" autocomplete="off">
            <button class="btn btn-secondary btn-sm" type="button" data-location-search>${icon("search", 15)} Search</button>
          </div>
          <div id="ev-location-results" class="location-results hidden"></div>
          <div id="ev-location-selected" class="location-selected hidden"></div>
        </div>

        <div class="field">
          <label class="field-label" for="ev-website">Website <span class="muted">(optional)</span></label>
          <input class="input" id="ev-website" name="website" type="url" maxlength="1000" placeholder="https://example.com" value="${esc(website)}" spellcheck="false" autocomplete="off">
        </div>

        <div class="field">
          <span class="field-label">People <span class="muted">(optional)</span></span>
          <div class="people-picker" id="ev-people-picker"></div>
          <div class="people-quick-add">
            <input class="input input-sm" id="ev-new-person" type="text" maxlength="120" placeholder="Quick add a person by name…" autocomplete="off" aria-label="Add a new person by name">
            <button class="btn btn-secondary btn-sm" type="button" data-person-quick-add>${icon("plus", 14)} Add</button>
          </div>
          <span class="form-hint">Just for your reference — no invites or notifications are sent.</span>
        </div>
      </div>

      <div class="event-step hidden" data-step="3">
        <div class="wizard-summary" id="ev-summary"></div>
        <div class="field">
          <label class="field-label" for="ev-desc">Description <span class="muted">(optional)</span></label>
          <textarea class="textarea" id="ev-desc" name="description" maxlength="10000" placeholder="Notes, links, or anything else…">${esc(description)}</textarea>
        </div>
      </div>

      <div id="ev-error" class="form-inline-error hidden" role="alert"></div>
    </form>`;

  const footer = `
    <button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
    <button class="btn btn-secondary hidden" type="button" id="ev-back">Back</button>
    <button class="btn btn-primary" type="button" id="ev-next">Next</button>
    <button class="btn btn-primary hidden" type="submit" form="event-form" id="ev-submit">${editing ? "Save changes" : "Create event"}</button>`;

  openModal({
    title: editing ? "Edit event" : "New event",
    content,
    footer,
    size: "md",
    onMount(panel) {
      const form = panel.querySelector("#event-form");
      const fields = form.elements;
      const allDayInput = panel.querySelector("#ev-allday");
      const timeFields = [...panel.querySelectorAll(".ev-time-field")];
      const errorBox = panel.querySelector("#ev-error");
      const startDateInput = panel.querySelector("#ev-start-date");
      const endDateInput = panel.querySelector("#ev-end-date");
      const startTimeInput = panel.querySelector("#ev-start-time");
      const endTimeInput = panel.querySelector("#ev-end-time");
      const locationInput = panel.querySelector("#ev-location");
      const locationResults = panel.querySelector("#ev-location-results");
      const locationSelected = panel.querySelector("#ev-location-selected");
      const websiteInput = panel.querySelector("#ev-website");
      const peoplePicker = panel.querySelector("#ev-people-picker");
      const newPersonInput = panel.querySelector("#ev-new-person");
      const summaryBox = panel.querySelector("#ev-summary");
      const backButton = panel.querySelector("#ev-back");
      const nextButton = panel.querySelector("#ev-next");
      const submitButton = panel.querySelector("#ev-submit");
      const stepPanels = [...panel.querySelectorAll(".event-step")];
      const stepIndicators = [...panel.querySelectorAll("[data-step-indicator]")];
      const modalBody = panel.querySelector(".modal-body");

      const showError = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
      };
      const clearError = () => errorBox.classList.add("hidden");

      let editScope = editing && recurrence ? "occurrence" : "series";
      const setEditScope = (scope) => {
        if (!editing || !recurrence) return;
        editScope = scope === "series" ? "series" : "occurrence";
        panel.querySelectorAll("[data-edit-scope]").forEach((button) => {
          button.classList.toggle("active", button.dataset.editScope === editScope);
        });
        const repeatField = panel.querySelector("#ev-repeat-field");
        if (repeatField) repeatField.classList.toggle("hidden", editScope === "occurrence");
        const hint = panel.querySelector("#ev-scope-hint");
        if (hint) {
          hint.textContent =
            editScope === "occurrence"
              ? "Only this occurrence changes; the rest of the series stays as-is."
              : "Changes apply to every occurrence in this series. Moved or skipped occurrences reset if the schedule changes.";
        }
        submitButton.textContent = editScope === "occurrence" ? "Save occurrence" : "Save changes";
        clearError();
      };
      panel.addEventListener("click", (event) => {
        const scopeButton = event.target.closest("[data-edit-scope]");
        if (scopeButton) setEditScope(scopeButton.dataset.editScope);
      });

      /* ------------------------------------------------ step 1: timing */
      const validateStepOne = () => {
        const titleValue = fields.title.value.trim();
        if (!titleValue) {
          showError("Please add a title for this event.");
          fields.title.focus();
          return false;
        }
        const sd = fields.startDate.value;
        const ed = fields.endDate.value;
        if (!sd || !ed) {
          showError("Please choose a start and end date.");
          return false;
        }
        if (allDayInput.checked) {
          if (ed < sd) {
            showError("The end date must be on or after the start date.");
            return false;
          }
          return true;
        }
        const st = fields.startTime.value;
        const et = fields.endTime.value;
        if (!st || !et) {
          showError("Please choose a start time and an end time.");
          return false;
        }
        const startDt = parseLocal(`${sd}T${st}:00`);
        const endDt = parseLocal(`${ed}T${et}:00`);
        if (!startDt || !endDt || endDt <= startDt) {
          showError("The end must be after the start.");
          return false;
        }
        return true;
      };

      let endDateTouched = editing;

      const oneHourLater = (timeValue) => {
        const [hours, minutes] = String(timeValue || "")
          .split(":")
          .map(Number);
        if (!Number.isFinite(hours)) return "10:00";
        if (hours >= 23) return "23:59";
        return `${pad2(hours + 1)}:${pad2(Number.isFinite(minutes) ? minutes : 0)}`;
      };

      const syncEndFromStart = ({ force = false } = {}) => {
        const sd = startDateInput.value;
        if (!sd) return;
        if (allDayInput.checked) {
          if (force || !endDateTouched || !endDateInput.value || endDateInput.value < sd) {
            endDateInput.value = sd;
          }
          return;
        }
        const st = startTimeInput?.value || "";
        if (!st) return;
        const nextEndTime = st >= "23:00" ? "23:59" : oneHourLater(st);
        if (force || !endDateTouched) {
          endDateInput.value = sd;
          if (endTimeInput) endTimeInput.value = nextEndTime;
          return;
        }
        const startDt = parseLocal(`${sd}T${st}:00`);
        const endDt =
          endDateInput.value && endTimeInput?.value
            ? parseLocal(`${endDateInput.value}T${endTimeInput.value}:00`)
            : null;
        if (!startDt || !endDt || endDt <= startDt) {
          endDateInput.value = sd;
          if (endTimeInput) endTimeInput.value = nextEndTime;
        }
      };

      const handleStartChange = () => {
        syncEndFromStart();
        clearError();
      };

      allDayInput.addEventListener("change", () => {
        const checked = allDayInput.checked;
        timeFields.forEach((field) => field.classList.toggle("hidden", checked));
        if (checked) {
          if (!endDateTouched || !endDateInput.value || endDateInput.value < startDateInput.value) {
            endDateInput.value = startDateInput.value;
          }
        } else {
          syncEndFromStart();
        }
        clearError();
      });
      startDateInput.addEventListener("input", handleStartChange);
      startDateInput.addEventListener("change", handleStartChange);
      startTimeInput?.addEventListener("input", handleStartChange);
      startTimeInput?.addEventListener("change", handleStartChange);
      endDateInput.addEventListener("input", () => {
        endDateTouched = true;
        clearError();
      });
      endDateInput.addEventListener("change", () => {
        endDateTouched = true;
        clearError();
      });
      endTimeInput?.addEventListener("input", () => {
        endDateTouched = true;
        clearError();
      });
      endTimeInput?.addEventListener("change", () => {
        endDateTouched = true;
        clearError();
      });
      form.addEventListener("input", (event) => {
        if (event.target !== newPersonInput) clearError();
      });

      /* ------------------------------------------------ step 2: people */
      const renderPeoplePicker = () => {
        const people = [...state.people].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
        );
        if (!people.length) {
          peoplePicker.innerHTML = `<span class="form-hint">No contacts yet — add someone below.</span>`;
          return;
        }
        peoplePicker.innerHTML = people
          .map(
            (person) => `<label class="person-choice">
              <input type="checkbox" value="${person.id}" ${selectedPeople.has(Number(person.id)) ? "checked" : ""}>
              <span class="person-choice-body">${personAvatarHtml(person, 20)}<span>${esc(person.name)}</span></span>
            </label>`,
          )
          .join("");
      };
      peoplePicker.addEventListener("change", (event) => {
        const checkbox = event.target.closest('input[type="checkbox"]');
        if (!checkbox) return;
        const id = Number(checkbox.value);
        if (checkbox.checked) selectedPeople.add(id);
        else selectedPeople.delete(id);
      });

      const quickAddButton = panel.querySelector("[data-person-quick-add]");
      const quickAddPerson = async () => {
        const name = newPersonInput.value.trim();
        if (!name) {
          newPersonInput.focus();
          return;
        }
        setButtonBusy(quickAddButton, true, "Adding…");
        try {
          const saved = await api("/api/people", { method: "POST", body: { name } });
          state.people = [...state.people, saved];
          selectedPeople.add(Number(saved.id));
          newPersonInput.value = "";
          renderPeoplePicker();
          setButtonBusy(quickAddButton, false);
          newPersonInput.focus();
        } catch (error) {
          setButtonBusy(quickAddButton, false);
          toast(error.message, "error");
        }
      };
      quickAddButton.addEventListener("click", quickAddPerson);
      newPersonInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          quickAddPerson();
        }
      });

      /* ------------------------------------------------ step 2: location */
      const renderSelectedCoords = () => {
        if (!selectedCoords) {
          locationSelected.classList.add("hidden");
          locationSelected.innerHTML = "";
          return;
        }
        locationSelected.classList.remove("hidden");
        locationSelected.innerHTML = `<span class="location-pinned">${icon("mapPin", 14)}<span>Pinned on the map</span></span><button class="link-btn" type="button" data-location-clear>Remove pin</button>`;
      };
      locationSelected.addEventListener("click", (event) => {
        if (event.target.closest("[data-location-clear]")) {
          selectedCoords = null;
          renderSelectedCoords();
        }
      });

      const renderLocationResults = (data) => {
        const results = Array.isArray(data.results) ? data.results : [];
        locationResultsData = results;
        const attributionLink =
          data.provider === "geoapify"
            ? `<a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">Powered by Geoapify</a>`
            : `<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>`;
        if (!results.length) {
          locationResults.innerHTML = `<div class="location-message">No places found. You can still keep the location as typed.</div>`;
          return;
        }
        locationResults.innerHTML =
          results
            .map(
              (result, index) => `<button class="location-result" type="button" data-location-index="${index}">
                ${icon("mapPin", 15)}<span class="location-result-name">${esc(result.name)}</span>
              </button>`,
            )
            .join("") + `<div class="location-attribution">${attributionLink}</div>`;
      };

      const searchLocations = async () => {
        const query = locationInput.value.trim();
        locationResults.classList.remove("hidden");
        if (query.length < 2) {
          locationResults.innerHTML = `<div class="location-message">Type at least 2 characters to search.</div>`;
          return;
        }
        const searchButton = panel.querySelector("[data-location-search]");
        setButtonBusy(searchButton, true, "Searching…");
        locationResults.innerHTML = `<div class="location-message">Searching…</div>`;
        try {
          const data = await api(`/api/geo/search?q=${encodeURIComponent(query)}`);
          renderLocationResults(data);
        } catch (error) {
          locationResults.innerHTML = `<div class="location-message error">${esc(error.message)}</div>`;
        } finally {
          setButtonBusy(searchButton, false);
        }
      };
      panel.querySelector("[data-location-search]")?.addEventListener("click", searchLocations);
      locationInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          searchLocations();
        }
      });
      locationInput.addEventListener("input", () => {
        if (selectedCoords && locationInput.value.trim() !== selectedCoords.label) {
          selectedCoords = null;
          renderSelectedCoords();
        }
        locationResults.classList.add("hidden");
        clearError();
      });
      locationResults.addEventListener("click", (event) => {
        const button = event.target.closest("[data-location-index]");
        if (!button) return;
        const result = locationResultsData[Number(button.dataset.locationIndex)];
        if (!result) return;
        locationInput.value = result.name;
        selectedCoords = { lat: result.lat, lon: result.lon, label: result.name };
        locationResults.classList.add("hidden");
        renderSelectedCoords();
        clearError();
      });

      /* ------------------------------------------------ steps & summary */
      const updateSummary = () => {
        const titleValue = fields.title.value.trim() || "Untitled event";
        const sd = fields.startDate.value;
        const ed = fields.endDate.value || sd;
        const titleTag = fields.tagId?.value || "";
        const tag = state.tags.find((item) => item.id === Number(titleTag));
        let when = "";
        if (sd) {
          if (allDayInput.checked) {
            when = `${formatDateRange(fromDateKey(sd), fromDateKey(ed))} · All day`;
          } else {
            const startTime = fields.startTime.value || "00:00";
            const endTime = fields.endTime.value || "00:00";
            const startLabel = formatTime(`${sd}T${startTime}:00`);
            const endLabel = formatTime(`${ed}T${endTime}:00`);
            when = ed !== sd
              ? `${formatDateShort(fromDateKey(sd))} ${startLabel} – ${formatDateShort(fromDateKey(ed))} ${endLabel}`
              : `${formatDateLong(fromDateKey(sd))} · ${startLabel} – ${endLabel}`;
          }
        }
        const meta = [];
        if (tag) {
          meta.push(`<span class="tag-pill" style="${tagDotStyle(tag.color)}">${tagGlyph(tag.name, 12)}${esc(tag.name)}</span>`);
        }
        if (locationInput.value.trim()) {
          meta.push(`<span class="wizard-summary-item">${icon("mapPin", 13)} ${esc(locationInput.value.trim())}</span>`);
        }
        if (selectedPeople.size) {
          meta.push(`<span class="wizard-summary-item">${icon("people", 13)} ${selectedPeople.size} ${selectedPeople.size === 1 ? "person" : "people"}</span>`);
        }
        summaryBox.innerHTML = `<div class="wizard-summary-title">${esc(titleValue)}</div><div class="wizard-summary-when">${esc(when || "No date set")}</div>${meta.length ? `<div class="wizard-summary-meta">${meta.join("")}</div>` : ""}`;
      };

      const showStep = (step, { keepError = false } = {}) => {
        currentStep = Math.max(1, Math.min(3, step));
        stepPanels.forEach((section) => {
          section.classList.toggle("hidden", Number(section.dataset.step) !== currentStep);
        });
        stepIndicators.forEach((indicator) => {
          const index = Number(indicator.dataset.stepIndicator);
          indicator.classList.toggle("active", index === currentStep);
          indicator.classList.toggle("done", index < currentStep);
          const number = indicator.querySelector(".wizard-step-num");
          number.innerHTML = index < currentStep ? icon("check", 12) : String(index);
        });
        backButton.classList.toggle("hidden", currentStep === 1);
        nextButton.classList.toggle("hidden", currentStep === 3);
        submitButton.classList.toggle("hidden", currentStep !== 3);
        if (!keepError) clearError();
        if (modalBody) modalBody.scrollTop = 0;
        if (currentStep === 3) updateSummary();
        if (currentStep === 1) fields.title.focus();
        else if (currentStep === 2) locationInput.focus();
        else fields.description.focus();
      };

      nextButton.addEventListener("click", () => {
        if (currentStep === 1 && !validateStepOne()) return;
        showStep(currentStep + 1);
      });
      backButton.addEventListener("click", () => showStep(currentStep - 1));

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (currentStep < 3) {
          if (currentStep === 1 && !validateStepOne()) return;
          showStep(currentStep + 1);
          return;
        }
        if (!validateStepOne()) {
          showStep(1, { keepError: true });
          return;
        }
        const isAllDay = allDayInput.checked;
        const sd = fields.startDate.value;
        const ed = fields.endDate.value;
        let startIso;
        let endIso;
        if (isAllDay) {
          startIso = `${sd}T00:00:00`;
          endIso = `${toDateKey(addDays(fromDateKey(ed), 1))}T00:00:00`;
        } else {
          startIso = `${sd}T${fields.startTime.value}:00`;
          endIso = `${ed}T${fields.endTime.value}:00`;
        }
        const tagValue = fields.tagId?.value || "";
        const occurrenceEdit = editing && recurrence && editScope === "occurrence";
        const payload = {
          title: fields.title.value.trim(),
          description: fields.description.value.trim(),
          location: locationInput.value.trim(),
          website: websiteInput.value.trim(),
          latitude: selectedCoords ? selectedCoords.lat : null,
          longitude: selectedCoords ? selectedCoords.lon : null,
          peopleIds: [...selectedPeople],
          start: startIso,
          end: endIso,
          allDay: isAllDay,
          tagId: tagValue ? Number(tagValue) : null,
          recurrence: fields.repeat.value,
          ...(editing && recurrence
            ? occurrenceEdit
              ? { scope: "occurrence", occurrenceStart: ev.occurrenceStart || ev.start }
              : { scope: "series" }
            : {}),
        };
        setButtonBusy(submitButton, true, editing ? "Saving…" : "Creating…");
        try {
          if (editing) {
            await api(`/api/events/${ev.refId}`, { method: "PUT", body: payload });
            toast(occurrenceEdit ? "Occurrence updated" : "Event updated");
          } else {
            await api("/api/events", { method: "POST", body: payload });
            toast("Event created");
          }
          closeModal();
          emit("reload");
        } catch (error) {
          setButtonBusy(submitButton, false);
          showError(error.message);
        }
      });

      renderPeoplePicker();
      renderSelectedCoords();
      setEditScope(editScope);
      showStep(1);
    },
  });
}
