import { api, authStatus, login } from "./api.js";
import { emit, on } from "./bus.js";
import { loadCalendar, openEventForm, renderCalendarView } from "./calendar.js";
import { icon, tagIconName } from "./icons.js";
import { consumeKrogerReturn } from "./kroger.js";
import { loadPeople, openPersonForm, renderPeopleView } from "./people.js";
import { loadPlannerData, plannerWeek, renderPlannerView } from "./planner.js";
import { loadRecipes, openRecipeForm, renderRecipesView } from "./recipes.js";
import { loadSettingsData, renderSettingsView } from "./settings.js";
import {
  localAppearanceOverrides,
  saveHiddenTags,
  savePreference,
  state,
  tagById,
} from "./state.js";
import { setButtonBusy, toast } from "./ui.js";
import {
  addDays,
  addMonths,
  applyAppearance,
  esc,
  formatCalendarTitle,
  formatDateLong,
  formatMonthYear,
  formatWeekRange,
  formatWeekdayShort,
  fromDateKey,
  getCalendarRange,
  isSameDay,
  isToday,
  startOfDay,
  startOfWeek,
  tagDotStyle,
  toDateKey,
} from "./utils.js";

const VIEWS = ["calendar", "planner", "recipes", "people", "settings"];

const $loader = document.getElementById("app-loader");
const $login = document.getElementById("login-screen");
const $loginForm = document.getElementById("login-form");
const $loginPassword = document.getElementById("login-password");
const $loginError = document.getElementById("login-error");
const $loginSubmit = document.getElementById("login-submit");
const $shell = document.getElementById("shell");
const $sidebar = document.getElementById("sidebar");
const $sidebarBackdrop = document.getElementById("sidebar-backdrop");
const $sidebarClose = document.getElementById("sidebar-close");
const $primaryNav = document.getElementById("primary-nav");
const $miniCalendar = document.getElementById("mini-calendar");
const $sidebarTags = document.getElementById("sidebar-tags");
const $sidebarFooter = document.getElementById("sidebar-footer");
const $topbar = document.getElementById("topbar");
const $viewRoot = document.getElementById("view-root");
const $mobileNav = document.getElementById("mobile-nav");
const $modalRoot = document.getElementById("modal-root");

let booted = false;
let reloadSequence = 0;

/* ---------------------------------------------------------------- auth flow */

function setLoginError(message = "") {
  if (!message) {
    $loginError.textContent = "";
    $loginError.classList.add("hidden");
  } else {
    $loginError.textContent = message;
    $loginError.classList.remove("hidden");
  }
}

function showLogin(message = "") {
  $loader.classList.add("hidden");
  $shell.classList.add("hidden");
  $login.classList.remove("hidden");
  setLoginError(message);
  window.setTimeout(() => $loginPassword.focus(), 40);
}

function hideLoader() {
  $loader.classList.add("hidden");
}

function showFatalError(message) {
  $login.classList.add("hidden");
  $shell.classList.add("hidden");
  $loader.classList.remove("hidden");
  $loader.innerHTML = `
    <div class="login-card" style="max-width:440px;text-align:center;align-items:center">
      <span class="empty-icon">${icon("alert", 26)}</span>
      <h1 style="font-size:20px">Couldn’t open GioCalendar</h1>
      <p class="login-subtitle" style="margin:0">${esc(message)}</p>
      <button class="btn btn-primary" type="button" id="fatal-retry" style="margin-top:6px">${icon("refresh", 16)} Try again</button>
    </div>`;
  document.getElementById("fatal-retry")?.addEventListener("click", () => window.location.reload());
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  setLoginError();
  const password = $loginPassword.value;
  if (!password) {
    setLoginError("Enter the workspace password.");
    $loginPassword.focus();
    return;
  }
  setButtonBusy($loginSubmit, true, "Unlocking…");
  try {
    await login(password);
    const status = await authStatus();
    state.auth = { required: Boolean(status.required), authenticated: Boolean(status.authenticated) };
    if (status.required && !status.authenticated) {
      throw new Error("Could not start a session. Please try again.");
    }
    $loginForm.reset();
    await boot();
  } catch (error) {
    setButtonBusy($loginSubmit, false);
    setLoginError(error.message || "Incorrect password.");
    $loginPassword.select();
  }
}

function handleUnauthorized() {
  if (!state.auth.required) return;
  state.auth.authenticated = false;
  state.sidebarOpen = false;
  $modalRoot.innerHTML = "";
  showLogin("Your session expired. Please sign in again.");
}

/* -------------------------------------------------------------- boot & data */

async function boot() {
  try {
    const data = await api("/api/bootstrap");
    state.settings = { ...state.settings, ...(data.settings || {}), ...localAppearanceOverrides() };
    state.tags = Array.isArray(data.tags) ? data.tags : [];
    state.people = Array.isArray(data.people) ? data.people : [];
    state.auth.authenticated = true;
    applyAppearance(state.settings);
    hideLoader();
    $login.classList.add("hidden");
    $shell.classList.remove("hidden");
    booted = true;
    if (consumeKrogerReturn()) state.view = "settings";
    renderAll();
    await reloadCurrentView();
    if (state.openSettingsFocus === "tags") {
      state.openSettingsFocus = null;
      const cards = $viewRoot.querySelectorAll(".settings-card");
      cards[1]?.scrollIntoView({ block: "start" });
    }
  } catch (error) {
    if (error.status === 401) {
      showLogin("Please sign in to continue.");
    } else if (!booted) {
      showFatalError(error.message || "The server did not respond.");
    } else {
      toast(error.message, "error");
    }
  }
}

async function reloadCurrentView(transition = "") {
  const sequence = ++reloadSequence;
  const view = state.view;
  try {
    if (view === "calendar") {
      await loadCalendar();
    } else if (view === "planner") {
      await loadPlannerData();
    } else if (view === "recipes") {
      await loadRecipes();
    } else if (view === "people") {
      await loadPeople();
    } else if (view === "settings") {
      await loadSettingsData();
    }
  } catch (error) {
    if (error.status === 401) return;
    toast(error.message, "error");
    if (view === "calendar") {
      state.calEvents = [];
      state.calReady = true;
      state.calError = error.message;
    }
  }
  if (sequence !== reloadSequence) return;
  renderAll({ transition });
}

/* ---------------------------------------------------------------- navigation */

function toggleSidebar(open = !state.sidebarOpen) {
  state.sidebarOpen = Boolean(open);
  $shell.classList.toggle("sidebar-open", state.sidebarOpen);
}

function navigateTo(view, { keepScroll = false } = {}) {
  if (!VIEWS.includes(view)) return;
  const changed = state.view !== view;
  state.view = view;
  if (view === "planner") state.miniDate = state.plannerDate;
  toggleSidebar(false);
  if (changed && !keepScroll) $viewRoot.scrollTop = 0;
  emit("reload", { transition: changed ? "view" : "" });
}

function navItems() {
  return [
    { view: "calendar", label: "Calendar", iconName: "calendar" },
    { view: "planner", label: "Planner", iconName: "utensils" },
    { view: "recipes", label: "Recipes", iconName: "book" },
    { view: "people", label: "People", iconName: "people" },
    { view: "settings", label: "Settings", iconName: "settings" },
  ];
}

function renderPrimaryNav() {
  $primaryNav.innerHTML = navItems()
    .filter((item) => item.view !== "settings")
    .map(
      (item) => `<button class="nav-item${state.view === item.view ? " active" : ""}" type="button" data-nav="${item.view}"${state.view === item.view ? ' aria-current="page"' : ""}>
        ${icon(item.iconName, 18)}<span>${item.label}</span>
      </button>`,
    )
    .join("");
}

function renderMobileNav() {
  if (!$mobileNav) return;
  $mobileNav.innerHTML = navItems()
    .map(
      (item) => `<button class="mobile-nav-item${state.view === item.view ? " active" : ""}" type="button" data-nav="${item.view}"${state.view === item.view ? ' aria-current="page"' : ""}>
        ${icon(item.iconName, 21)}<span>${item.label}</span>
      </button>`,
    )
    .join("");
}

/* -------------------------------------------------------------- sidebar view */

function renderMiniCalendar() {
  const weekStart = state.settings.weekStart;
  const month = state.miniDate || new Date();
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = startOfWeek(first, weekStart);
  const days = Array.from({ length: 42 }, (_, index) => addDays(start, index));
  const selectedDate = state.view === "planner" ? state.plannerDate : state.cursor;
  const weekdays = Array.from({ length: 7 }, (_, index) => `<span class="mini-weekday">${esc(formatWeekdayShort(addDays(start, index)).slice(0, 2))}</span>`).join("");
  const cells = days
    .map((day) => {
      const other = day.getMonth() !== month.getMonth();
      const classes = ["mini-day"];
      if (other) classes.push("other");
      if (isToday(day)) classes.push("today");
      if (isSameDay(day, selectedDate)) classes.push("selected");
      return `<button class="${classes.join(" ")}" type="button" data-mini-date="${toDateKey(day)}" aria-label="${esc(formatDateLong(day))}"${isSameDay(day, selectedDate) ? ' aria-current="date"' : ""}>${day.getDate()}</button>`;
    })
    .join("");
  $miniCalendar.innerHTML = `
    <div class="mini-head">
      <span class="mini-title">${esc(formatMonthYear(month))}</span>
      <div style="display:flex;gap:0">
        <button class="icon-btn sm" type="button" data-mini-nav="-1" aria-label="Previous month">${icon("chevronLeft", 15)}</button>
        <button class="icon-btn sm" type="button" data-mini-nav="1" aria-label="Next month">${icon("chevronRight", 15)}</button>
      </div>
    </div>
    <div class="mini-grid">${weekdays}${cells}</div>`;
}

function renderSidebarTags() {
  const rows = state.tags
    .map((tag) => {
      const hidden = state.hiddenTags.has(tag.id);
      const glyphName = tagIconName(tag.name);
      return `<button class="sidebar-tag${hidden ? " hidden-tag" : ""}" type="button" data-sidebar-tag="${tag.id}" aria-pressed="${!hidden}" style="${tagDotStyle(tag.color)}" title="${hidden ? "Show" : "Hide"} ${esc(tag.name)} events">
        <span class="sidebar-tag-check">${glyphName ? icon(glyphName, 11) : icon("check", 12)}</span>
        <span class="sidebar-tag-name">${esc(tag.name)}</span>
      </button>`;
    })
    .join("");
  $sidebarTags.innerHTML = `
    <div class="section-head">
      <span class="section-title">Tags</span>
      <button class="icon-btn sm section-action" type="button" data-tags-manage aria-label="Manage tags" title="Manage tags">${icon("settings", 14)}</button>
    </div>
    ${rows || `<div class="form-hint" style="padding:2px 6px">No tags yet.</div>`}`;
}

function renderSidebarFooter() {
  $sidebarFooter.innerHTML = `
    <button class="nav-item${state.view === "settings" ? " active" : ""}" type="button" data-nav="settings">
      ${icon("settings", 18)}<span>Settings</span>
    </button>
    <div class="sidebar-foot-text">
      ${icon("lock", 12)}
      <span>${state.auth.required ? "Password protected · shared" : "Self-hosted · one shared workspace"}</span>
    </div>`;
}

/* -------------------------------------------------------------------- topbar */

function renderTopbar() {
  const menu = `<button class="icon-btn topbar-menu" type="button" data-topbar-menu aria-label="Open calendar tools" title="Open calendar tools">${icon("menu", 20)}</button>`;
  $topbar.classList.toggle("topbar-has-nav", state.view === "calendar" || state.view === "planner");

  if (state.view === "calendar") {
    const range = getCalendarRange(state.calMode, state.cursor, state.settings.weekStart);
    const title = formatCalendarTitle(state.calMode, state.cursor, state.settings.weekStart, range);
    const modes = [
      { id: "month", label: "Month", iconName: "calendarDays" },
      { id: "week", label: "Week", iconName: "calendarWeek" },
      { id: "day", label: "Day", iconName: "calendarDay" },
      { id: "agenda", label: "Agenda", iconName: "agenda" },
    ];
    $topbar.innerHTML = `
      ${menu}
      <div class="topbar-nav">
        <button class="btn btn-secondary btn-sm topbar-today" type="button" data-top-action="today">Today</button>
        <button class="icon-btn" type="button" data-top-action="prev" aria-label="Previous ${state.calMode}">${icon("chevronLeft", 19)}</button>
        <button class="icon-btn" type="button" data-top-action="next" aria-label="Next ${state.calMode}">${icon("chevronRight", 19)}</button>
      </div>
      <h1 class="topbar-title">${esc(title)}</h1>
      <div class="topbar-spacer"></div>
      <div class="segmented" role="group" aria-label="Calendar view">
        ${modes
          .map(
            (mode) => `<button type="button" class="${state.calMode === mode.id ? "active" : ""}" data-top-action="mode" data-mode="${mode.id}" aria-pressed="${state.calMode === mode.id}" title="${mode.label} view" aria-label="${mode.label} view">
              ${icon(mode.iconName, 15)}<span class="seg-label">${mode.label}</span>
            </button>`,
          )
          .join("")}
      </div>
      <button class="btn btn-primary btn-top-add btn-new-event" type="button" data-top-action="new-event" aria-label="New event" title="New event">
        ${icon("plus", 17)}<span class="btn-label">New event</span>
      </button>`;
    return;
  }

  if (state.view === "planner") {
    const week = plannerWeek();
    $topbar.innerHTML = `
      ${menu}
      <div class="topbar-nav">
        <button class="btn btn-secondary btn-sm topbar-today" type="button" data-top-action="planner-today">Today</button>
        <button class="icon-btn" type="button" data-top-action="planner-prev" aria-label="Previous week">${icon("chevronLeft", 19)}</button>
        <button class="icon-btn" type="button" data-top-action="planner-next" aria-label="Next week">${icon("chevronRight", 19)}</button>
      </div>
      <h1 class="topbar-title">${esc(formatWeekRange(week.start))}</h1>
      <div class="topbar-spacer"></div>
      <button class="btn btn-primary btn-top-add" type="button" data-top-action="add-recipe" aria-label="Add recipe" title="Add recipe">${icon("plus", 17)}<span class="btn-label">Add recipe</span></button>`;
    return;
  }

  if (state.view === "recipes") {
    $topbar.innerHTML = `
      ${menu}
      <h1 class="topbar-title" style="margin-left:6px">Recipes</h1>
      <div class="topbar-spacer"></div>
      <button class="btn btn-primary btn-top-add" type="button" data-top-action="add-recipe" aria-label="New recipe" title="New recipe">${icon("plus", 17)}<span class="btn-label">New recipe</span></button>`;
    return;
  }

  if (state.view === "people") {
    $topbar.innerHTML = `
      ${menu}
      <h1 class="topbar-title" style="margin-left:6px">People</h1>
      <div class="topbar-spacer"></div>
      <button class="btn btn-primary btn-top-add" type="button" data-top-action="new-person" aria-label="New person" title="New person">${icon("plus", 17)}<span class="btn-label">New person</span></button>`;
    return;
  }

  $topbar.innerHTML = `
    ${menu}
    <h1 class="topbar-title" style="margin-left:6px">Settings</h1>
    <div class="topbar-spacer"></div>`;
}

/* ------------------------------------------------------------------ rendering */

function renderCurrentView() {
  const isCalendar = state.view === "calendar";
  const isAgenda = isCalendar && state.calMode === "agenda";
  $viewRoot.className = `view-root${isCalendar ? " is-calendar" : ""}${isAgenda ? " is-agenda" : ""}`;
  if (state.view === "calendar") {
    renderCalendarView($viewRoot);
  } else if (state.view === "planner") {
    renderPlannerView($viewRoot);
  } else if (state.view === "recipes") {
    renderRecipesView($viewRoot);
  } else if (state.view === "people") {
    renderPeopleView($viewRoot);
  } else {
    renderSettingsView($viewRoot);
  }
}

let viewTransitionBusy = false;

function renderAll({ transition = "" } = {}) {
  applyAppearance(state.settings);
  if (!booted) return;
  const update = () => {
    renderPrimaryNav();
    renderMobileNav();
    renderMiniCalendar();
    renderSidebarTags();
    renderSidebarFooter();
    renderTopbar();
    renderCurrentView();
    $shell.classList.toggle("sidebar-open", state.sidebarOpen);
  };
  if (!transition || viewTransitionBusy || typeof document.startViewTransition !== "function") {
    update();
    return;
  }
  viewTransitionBusy = true;
  const root = document.documentElement;
  root.dataset.vt = transition;
  let updated = false;
  const safeUpdate = () => {
    updated = true;
    update();
  };
  try {
    const vt = document.startViewTransition(safeUpdate);
    vt.finished.finally(() => {
      viewTransitionBusy = false;
      if (root.dataset.vt === transition) delete root.dataset.vt;
    });
  } catch (error) {
    viewTransitionBusy = false;
    delete root.dataset.vt;
    if (!updated) update();
  }
}

/* -------------------------------------------------------------------- actions */

function shiftCalendar(direction) {
  const delta = direction === "next" ? 1 : -1;
  if (state.calMode === "month") {
    state.cursor = addMonths(state.cursor, delta);
  } else if (state.calMode === "week") {
    state.cursor = addDays(state.cursor, 7 * delta);
  } else if (state.calMode === "day") {
    state.cursor = addDays(state.cursor, delta);
  } else {
    state.cursor = addDays(state.cursor, 30 * delta);
  }
  state.cursor = startOfDay(state.cursor);
  state.miniDate = state.cursor;
  emit("reload", { transition: direction === "next" ? "forward" : "back" });
}

function handleTopAction(action, target) {
  if (action === "today") {
    state.cursor = startOfDay(new Date());
    state.miniDate = state.cursor;
    emit("reload", { transition: "fade" });
  } else if (action === "prev") {
    shiftCalendar("prev");
  } else if (action === "next") {
    shiftCalendar("next");
  } else if (action === "mode") {
    const mode = target.dataset.mode;
    if (mode && mode !== state.calMode) {
      state.calMode = mode;
      savePreference("giocalendar.calMode", mode);
      state.timeScroll = {};
      emit("reload", { transition: "tab" });
    }
  } else if (action === "new-event") {
    openEventForm();
  } else if (action === "planner-today") {
    state.plannerDate = startOfDay(new Date());
    state.miniDate = state.plannerDate;
    emit("reload", { transition: "fade" });
  } else if (action === "planner-prev") {
    state.plannerDate = addDays(state.plannerDate, -7);
    state.miniDate = state.plannerDate;
    emit("reload", { transition: "back" });
  } else if (action === "planner-next") {
    state.plannerDate = addDays(state.plannerDate, 7);
    state.miniDate = state.plannerDate;
    emit("reload", { transition: "forward" });
  } else if (action === "add-recipe") {
    openRecipeForm();
  } else if (action === "new-person") {
    openPersonForm();
  }
}

/* ------------------------------------------------------------------ listeners */

function bindStaticListeners() {
  $loginForm.addEventListener("submit", handleLoginSubmit);
  $loginPassword.addEventListener("input", () => setLoginError());

  $topbar.addEventListener("click", (event) => {
    if (event.target.closest("[data-topbar-menu]")) {
      toggleSidebar(true);
      return;
    }
    const actionButton = event.target.closest("[data-top-action]");
    if (actionButton) {
      handleTopAction(actionButton.dataset.topAction, actionButton);
    }
  });

  $primaryNav.addEventListener("click", (event) => {
    const button = event.target.closest("[data-nav]");
    if (button) navigateTo(button.dataset.nav);
  });

  $sidebarFooter.addEventListener("click", (event) => {
    const button = event.target.closest("[data-nav]");
    if (button) navigateTo(button.dataset.nav);
  });

  $mobileNav?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-nav]");
    if (button) navigateTo(button.dataset.nav);
  });

  $sidebarClose.addEventListener("click", () => toggleSidebar(false));
  $sidebarBackdrop.addEventListener("click", () => toggleSidebar(false));

  $miniCalendar.addEventListener("click", (event) => {
    const nav = event.target.closest("[data-mini-nav]");
    if (nav) {
      const delta = Number(nav.dataset.miniNav);
      const current = state.miniDate || new Date();
      state.miniDate = new Date(current.getFullYear(), current.getMonth() + delta, 1);
      renderMiniCalendar();
      return;
    }
    const dayButton = event.target.closest("[data-mini-date]");
    if (dayButton) {
      const day = fromDateKey(dayButton.dataset.miniDate);
      state.cursor = day;
      state.miniDate = day;
      state.view = "calendar";
      state.calMode = "day";
      savePreference("giocalendar.calMode", "day");
      toggleSidebar(false);
      $viewRoot.scrollTop = 0;
      emit("reload", { transition: "view" });
    }
  });

  $sidebarTags.addEventListener("click", (event) => {
    if (event.target.closest("[data-tags-manage]")) {
      state.openSettingsFocus = "tags";
      navigateTo("settings");
      return;
    }
    const tagButton = event.target.closest("[data-sidebar-tag]");
    if (!tagButton) return;
    const id = Number(tagButton.dataset.sidebarTag);
    if (state.hiddenTags.has(id)) {
      state.hiddenTags.delete(id);
    } else {
      state.hiddenTags.add(id);
    }
    saveHiddenTags();
    emit("render");
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.sidebarOpen) toggleSidebar(false);
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 900 && state.sidebarOpen) toggleSidebar(false);
  });

  const themeQuery = window.matchMedia("(prefers-color-scheme: dark)");
  themeQuery.addEventListener?.("change", () => {
    if (state.settings.theme === "system") {
      applyAppearance(state.settings);
      renderAll();
    }
  });

  on("reload", (detail) => {
    reloadCurrentView(detail?.transition || "");
  });
  on("render", (detail) => {
    renderAll({ transition: detail?.transition || "" });
  });
  on("navigate", (detail) => {
    const view = detail?.view;
    if (!view) return;
    const changed = state.view !== view;
    state.view = view;
    if (view === "planner") state.miniDate = state.plannerDate;
    toggleSidebar(false);
    $viewRoot.scrollTop = 0;
    emit("reload", { transition: changed ? "view" : "" });
  });
  on("unauthorized", handleUnauthorized);
}

/* ----------------------------------------------------------------------- init */

async function init() {
  // Inject the static shell icons before anything is shown.
  $sidebarClose.innerHTML = icon("x", 19);
  bindStaticListeners();
  applyAppearance({ ...state.settings, ...localAppearanceOverrides() });
  try {
    const status = await authStatus();
    state.auth = { required: Boolean(status.required), authenticated: Boolean(status.authenticated) };
    if (status.required && !status.authenticated) {
      showLogin();
      return;
    }
    await boot();
  } catch (error) {
    showFatalError(error.message || "The server did not respond.");
  }
}

init();
