import { api } from "./api.js";
import { emit } from "./bus.js";
import { openEventDetail } from "./calendar.js";
import { icon } from "./icons.js";
import { mountKrogerGrocery } from "./kroger.js";
import { openMealDbSearch, openRecipeForm } from "./recipes.js";
import { mealTag, savePreference, state } from "./state.js";
import { closeModal, confirmDialog, emptyState, openModal, setButtonBusy, toast } from "./ui.js";
import {
  GROCERY_CATEGORIES,
  MEAL_TYPES,
  addDays,
  currentTheme,
  esc,
  eventColorStyle,
  formatDateLong,
  formatDateShort,
  formatDayNum,
  formatMonthShort,
  formatQty,
  formatWeekdayShort,
  fromDateKey,
  isToday,
  mealTypeLabel,
  pluralize,
  startOfWeek,
  toDateKey,
} from "./utils.js";

let lastGroceryCategory = "Other";

/* ------------------------------------------------------------------- loading */

export function plannerWeek() {
  const start = startOfWeek(state.plannerDate, state.settings.weekStart);
  return {
    start,
    end: addDays(start, 7),
    days: Array.from({ length: 7 }, (_, index) => addDays(start, index)),
  };
}

export async function loadPlannerData() {
  const week = plannerWeek();
  const startKey = toDateKey(week.start);
  const endKey = toDateKey(week.end);
  const [mealPlans, recipes, grocery] = await Promise.all([
    api(`/api/meal-plans?start=${encodeURIComponent(startKey)}&end=${encodeURIComponent(endKey)}`),
    api("/api/recipes"),
    api("/api/grocery"),
  ]);
  state.mealPlans = Array.isArray(mealPlans) ? mealPlans : [];
  state.recipes = Array.isArray(recipes) ? recipes : [];
  state.grocery = Array.isArray(grocery) ? grocery : [];
}

/* ---------------------------------------------------------------- page view */

function mealColorStyle() {
  const tag = mealTag();
  const color = tag?.color || "#f97316";
  return eventColorStyle(color, currentTheme());
}

function mealAsCalendarEvent(meal) {
  const tag = mealTag();
  const color = tag?.color || "#f97316";
  const nextDay = addDays(new Date(`${meal.date}T00:00:00`), 1);
  return {
    id: `meal-${meal.id}`,
    kind: "meal",
    refId: meal.id,
    title: `${mealTypeLabel(meal.mealType)} · ${meal.recipe.name}`,
    start: `${meal.date}T00:00:00`,
    end: `${toDateKey(nextDay)}T00:00:00`,
    allDay: true,
    tagId: tag?.id ?? null,
    tagName: tag?.name || "Meal",
    tagColor: color,
    description: meal.notes || "",
    editable: false,
    mealId: meal.id,
    mealType: meal.mealType,
    mealDate: meal.date,
    notes: meal.notes,
    recipeId: meal.recipeId,
    recipe: meal.recipe,
  };
}

function renderTabsRow(tab) {
  const unchecked = state.grocery.filter((item) => !item.checked).length;
  return `<div class="planner-tabs-row">
    <div class="planner-tabs" role="tablist" aria-label="Planner sections">
      <button class="planner-tab${tab === "meals" ? " active" : ""}" type="button" role="tab" aria-selected="${tab === "meals"}" data-planner-tab="meals">
        ${icon("utensils", 16)} Meal plan
      </button>
      <button class="planner-tab${tab === "grocery" ? " active" : ""}" type="button" role="tab" aria-selected="${tab === "grocery"}" data-planner-tab="grocery">
        ${icon("basket", 16)} Grocery list <span class="count-badge">${unchecked}</span>
      </button>
    </div>
    <div class="planner-hint">
      ${
        tab === "meals"
          ? `${icon("calendar", 15)} Meals show up on your calendar automatically.`
          : `${icon("sparkles", 15)} Recipe ingredients add here in one click.`
      }
    </div>
  </div>`;
}

function renderMealsTab() {
  const week = plannerWeek();
  const byDate = new Map();
  for (const meal of state.mealPlans) {
    if (!byDate.has(meal.date)) byDate.set(meal.date, []);
    byDate.get(meal.date).push(meal);
  }
  const mealStyle = mealColorStyle();

  const noRecipesCallout = !state.recipes.length
    ? `<div class="callout">
        ${icon("utensils", 17)}
        <div style="flex:1;min-width:180px">
          <strong>Your recipe library is empty.</strong> Add a recipe once, then plan it on any day and add its ingredients to your grocery list in one click.
        </div>
        <button class="btn btn-secondary btn-sm" type="button" data-planner-add-recipe>${icon("plus", 14)} Add a recipe</button>
      </div>`
    : "";

  const cards = week.days
    .map((day) => {
      const key = toDateKey(day);
      const dayMeals = byDate.get(key) || [];
      const slots = MEAL_TYPES.map((type) => {
        const meals = dayMeals.filter((meal) => meal.mealType === type);
        const mealCards = meals
          .map(
            (meal) => `<button class="meal-card" type="button" data-meal-id="${meal.id}" style="${mealStyle}" title="${esc(mealTypeLabel(type))} · ${esc(meal.recipe.name)}">
              <span class="meal-card-name"><span class="meal-card-glyph">${icon("burger", 13)}</span><span>${esc(meal.recipe.name)}</span></span>
              ${meal.notes ? `<span class="meal-card-note">${esc(meal.notes)}</span>` : ""}
            </button>`,
          )
          .join("");
        const addButton =
          meals.length === 0
            ? `<button class="meal-empty" type="button" data-add-meal data-date="${key}" data-meal-type="${type}">${icon("plus", 13)} Add meal</button>`
            : "";
        return `<div class="meal-slot">
          <div class="meal-slot-head">
            <span class="meal-slot-label">${esc(mealTypeLabel(type))}</span>
            <button class="slot-add" type="button" data-add-meal data-date="${key}" data-meal-type="${type}" aria-label="Add ${esc(mealTypeLabel(type).toLowerCase())} on ${esc(formatDateShort(day))}">${icon("plus", 14)}</button>
          </div>
          ${mealCards}${addButton}
        </div>`;
      }).join("");
      return `<article class="day-card${isToday(day) ? " today" : ""}">
        <header class="day-card-head">
          <div class="day-card-title">
            <span class="day-name">${esc(formatWeekdayShort(day))}</span>
            <span class="day-num">${formatDayNum(day)}</span>
            <span class="day-month">${esc(formatMonthShort(day))}</span>
          </div>
        </header>
        <div class="meal-slots">${slots}</div>
      </article>`;
    })
    .join("");

  return `${noRecipesCallout}<div class="meal-week">${cards}</div>`;
}

function groceryAmount(item) {
  const parts = [];
  if (item.quantity !== null && item.quantity !== undefined) parts.push(formatQty(item.quantity));
  if (item.unit) parts.push(item.unit);
  return parts.join(" ");
}

function sortGroceryItems(items) {
  const order = new Map(GROCERY_CATEGORIES.map((category, index) => [category.toLowerCase(), index]));
  return [...items].sort((a, b) => {
    if (a.checked !== b.checked) return a.checked ? 1 : -1;
    const ca = order.has(a.category.toLowerCase()) ? order.get(a.category.toLowerCase()) : 999;
    const cb = order.has(b.category.toLowerCase()) ? order.get(b.category.toLowerCase()) : 999;
    if (ca !== cb) return ca - cb;
    if (a.category.toLowerCase() !== b.category.toLowerCase()) {
      return a.category.localeCompare(b.category);
    }
    return a.name.localeCompare(b.name);
  });
}

function renderGroceryTab() {
  const items = sortGroceryItems(state.grocery);
  const total = items.length;
  const checked = items.filter((item) => item.checked).length;
  const active = total - checked;
  const percent = total ? Math.round((checked / total) * 100) : 0;
  const filter = state.groceryFilter || "all";

  let visible = items;
  if (filter === "active") visible = items.filter((item) => !item.checked);
  if (filter === "checked") visible = items.filter((item) => item.checked);

  const groups = new Map();
  for (const item of visible) {
    const category = item.category || "Other";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(item);
  }
  const categoryOrder = (category) => {
    const index = GROCERY_CATEGORIES.findIndex((c) => c.toLowerCase() === category.toLowerCase());
    return index === -1 ? 999 : index;
  };
  const sortedCategories = [...groups.keys()].sort(
    (a, b) => categoryOrder(a) - categoryOrder(b) || a.localeCompare(b),
  );

  let listHtml = "";
  if (!total) {
    listHtml = `<div class="grocery-group">${emptyState({
      iconName: "basket",
      title: "Your grocery list is empty",
      message: "Add an item above, or add a meal’s ingredients straight from your calendar or recipe library.",
      action: `<button class="btn btn-secondary" type="button" data-focus-add-item>${icon("plus", 15)} Add an item</button>`,
    })}</div>`;
  } else if (!visible.length) {
    listHtml = `<div class="grocery-group">${emptyState({
      iconName: "check",
      title: filter === "checked" ? "Nothing picked up yet" : "Everything is picked up",
      message:
        filter === "checked"
          ? "Items you check off will collect here so you can review or clear them."
          : "You’re all set for this shopping trip. Switch to All to see picked-up items.",
      action: `<button class="btn btn-secondary" type="button" data-grocery-filter-reset>Show all items</button>`,
    })}</div>`;
  } else {
    listHtml = sortedCategories
      .map((category) => {
        const catItems = groups.get(category);
        const rows = catItems
          .map((item) => {
            const amount = groceryAmount(item);
            return `<div class="grocery-item${item.checked ? " checked" : ""}" data-grocery-id="${item.id}">
              <button class="grocery-check" type="button" data-grocery-toggle aria-pressed="${item.checked}" aria-label="${item.checked ? "Mark as not picked up" : "Mark as picked up"}: ${esc(item.name)}">${icon("check", 14)}</button>
              <span class="grocery-name">${esc(item.name)}</span>
              ${amount ? `<span class="grocery-amount">${esc(amount)}</span>` : ""}
              <button class="icon-btn sm danger grocery-delete" type="button" data-grocery-delete aria-label="Remove ${esc(item.name)}">${icon("trash", 15)}</button>
            </div>`;
          })
          .join("");
        return `<section class="grocery-group">
          <div class="grocery-group-head">
            <span class="grocery-group-title">${esc(category)}</span>
            <span class="grocery-group-count">${pluralize(catItems.length, "item")}</span>
          </div>
          ${rows}
        </section>`;
      })
      .join("");
  }

  const progressTitle = total ? `${checked} of ${total} picked up` : "Nothing on the list yet";
  const progressSub = total
    ? active === 0
      ? "All picked up — nice work."
      : `${pluralize(active, "item")} still to buy`
    : "Build your list manually or from recipes.";

  return `<div class="grocery-wrap">
    <div class="grocery-summary">
      <div class="grocery-progress-info">
        <div class="grocery-progress-title"><span>${esc(progressTitle)}</span><span class="muted" style="font-size:12px;font-weight:600">${percent}%</span></div>
        <div class="grocery-progress-sub">${esc(progressSub)}</div>
        <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-label="Grocery list progress"><div class="progress-fill" style="width:${percent}%"></div></div>
      </div>
      <div class="grocery-summary-actions">
        <button class="btn btn-secondary btn-sm" type="button" data-grocery-check-all ${active === 0 ? "disabled" : ""}>${icon("check", 14)} Mark all picked up</button>
        <button class="btn btn-secondary btn-sm" type="button" data-clear-checked ${checked === 0 ? "disabled" : ""}>${icon("trash", 14)} Clear picked up${checked ? ` (${checked})` : ""}</button>
        <button class="btn btn-danger-soft btn-sm" type="button" data-grocery-clear-all ${total === 0 ? "disabled" : ""}>${icon("trash", 14)} Clear all</button>
      </div>
    </div>

    <div class="add-item-card">
      <form class="add-item-form" id="grocery-add-form" novalidate>
        <input class="input add-item-name" id="grocery-item-name" name="name" type="text" maxlength="120" placeholder="Add an item, e.g. oat milk…" autocomplete="off" aria-label="Item name" required>
        <input class="input" name="quantity" type="number" min="0" step="any" inputmode="decimal" placeholder="Qty" aria-label="Quantity">
        <input class="input" name="unit" type="text" maxlength="40" placeholder="Unit" aria-label="Unit">
        <select class="select" name="category" aria-label="Category">
          ${GROCERY_CATEGORIES.map((category) => `<option value="${esc(category)}"${category === "Other" ? " selected" : ""}>${esc(category)}</option>`).join("")}
        </select>
        <button class="btn btn-primary add-item-submit" type="submit">${icon("plus", 15)} Add</button>
      </form>
    </div>

    <div class="grocery-toolbar">
      <div class="grocery-filters" role="group" aria-label="Filter grocery list">
        <button class="filter-chip${filter === "all" ? " active" : ""}" type="button" data-grocery-filter="all">All (${total})</button>
        <button class="filter-chip${filter === "active" ? " active" : ""}" type="button" data-grocery-filter="active">To buy (${active})</button>
        <button class="filter-chip${filter === "checked" ? " active" : ""}" type="button" data-grocery-filter="checked">Picked up (${checked})</button>
      </div>
    </div>

    <div id="kroger-grocery-root" class="kroger-grocery-placeholder"></div>

    <div class="grocery-groups" id="grocery-groups">${listHtml}</div>
  </div>`;
}

export function renderPlannerView(container) {
  const tab = state.plannerTab === "grocery" ? "grocery" : "meals";
  container.innerHTML = `<div class="page planner-page">
    <div class="page-inner">
      ${renderTabsRow(tab)}
      ${tab === "grocery" ? renderGroceryTab() : renderMealsTab()}
    </div>
  </div>`;

  const root = container.querySelector(".planner-page");
  root.addEventListener("click", async (event) => {
    const tabButton = event.target.closest("[data-planner-tab]");
    if (tabButton) {
      const nextTab = tabButton.dataset.plannerTab;
      if (nextTab && nextTab !== state.plannerTab) {
        state.plannerTab = nextTab;
        savePreference("giocalendar.plannerTab", state.plannerTab);
        emit("render", { transition: "tab" });
      }
      return;
    }
    if (event.target.closest("[data-planner-add-recipe]")) {
      openRecipeForm();
      return;
    }

    const addMeal = event.target.closest("[data-add-meal]");
    if (addMeal) {
      openMealPicker({ date: addMeal.dataset.date, mealType: addMeal.dataset.mealType });
      return;
    }
    const mealCard = event.target.closest("[data-meal-id]");
    if (mealCard) {
      const meal = state.mealPlans.find((item) => item.id === Number(mealCard.dataset.mealId));
      if (meal) {
        openEventDetail(mealAsCalendarEvent(meal), {
          onEditMeal: () => {
            closeModal();
            openMealPicker({ date: meal.date, mealType: meal.mealType, meal });
          },
        });
      }
      return;
    }

    if (event.target.closest("[data-focus-add-item]")) {
      root.querySelector("#grocery-item-name")?.focus();
      return;
    }
    if (event.target.closest("[data-grocery-filter-reset]")) {
      state.groceryFilter = "all";
      emit("render");
      return;
    }
    const filterButton = event.target.closest("[data-grocery-filter]");
    if (filterButton) {
      state.groceryFilter = filterButton.dataset.groceryFilter;
      emit("render");
      return;
    }
    if (event.target.closest("[data-clear-checked]")) {
      await clearChecked();
      return;
    }
    if (event.target.closest("[data-grocery-check-all]")) {
      await checkAllGrocery(event.target.closest("[data-grocery-check-all]"));
      return;
    }
    if (event.target.closest("[data-grocery-clear-all]")) {
      await clearAllGrocery();
      return;
    }
    const toggle = event.target.closest("[data-grocery-toggle]");
    if (toggle) {
      const row = toggle.closest("[data-grocery-id]");
      const item = state.grocery.find((entry) => entry.id === Number(row?.dataset.groceryId));
      if (item) await toggleGroceryItem(item);
      return;
    }
    const deleteButton = event.target.closest("[data-grocery-delete]");
    if (deleteButton) {
      const row = deleteButton.closest("[data-grocery-id]");
      const item = state.grocery.find((entry) => entry.id === Number(row?.dataset.groceryId));
      if (item) await deleteGroceryItem(item);
    }
  });

  mountKrogerGrocery(root);

  const addForm = root.querySelector("#grocery-add-form");
  if (addForm) {
    addForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const fields = addForm.elements;
      const name = fields.name.value.trim();
      if (!name) {
        fields.name.focus();
        return;
      }
      let quantity = null;
      if (fields.quantity.value !== "") {
        quantity = Number(fields.quantity.value);
        if (!Number.isFinite(quantity) || quantity <= 0) {
          toast("Quantity must be a number greater than zero.", "error");
          fields.quantity.focus();
          return;
        }
      }
      const category = fields.category.value || "Other";
      const button = addForm.querySelector('button[type="submit"]');
      setButtonBusy(button, true, "Adding…");
      try {
        const created = await api("/api/grocery", {
          method: "POST",
          body: {
            name,
            quantity,
            unit: fields.unit.value.trim(),
            category,
          },
        });
        lastGroceryCategory = category;
        state.grocery = [...state.grocery, created];
        emit("render");
        requestAnimationFrame(() => document.getElementById("grocery-item-name")?.focus());
      } catch (error) {
        setButtonBusy(button, false);
        toast(error.message, "error");
      }
    });
  }
}

/* --------------------------------------------------------------- grocery ops */

async function toggleGroceryItem(item) {
  try {
    const updated = await api(`/api/grocery/${item.id}`, {
      method: "PUT",
      body: { checked: !item.checked },
    });
    state.grocery = state.grocery.map((entry) => (entry.id === item.id ? updated : entry));
    emit("render");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function deleteGroceryItem(item) {
  try {
    await api(`/api/grocery/${item.id}`, { method: "DELETE" });
    state.grocery = state.grocery.filter((entry) => entry.id !== item.id);
    emit("render");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function clearChecked() {
  const checkedCount = state.grocery.filter((item) => item.checked).length;
  if (!checkedCount) return;
  const confirmed = await confirmDialog({
    title: "Clear picked-up items?",
    message: `${pluralize(checkedCount, "item")} will be removed from your grocery list.`,
    confirmText: "Clear list",
  });
  if (!confirmed) return;
  try {
    const items = await api("/api/grocery/clear-checked", { method: "POST" });
    state.grocery = items || [];
    emit("render");
    toast("Cleared picked-up items");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function checkAllGrocery(button) {
  const toBuyCount = state.grocery.filter((item) => !item.checked).length;
  if (!toBuyCount) return;
  setButtonBusy(button, true, "Marking…");
  try {
    const items = await api("/api/grocery/check-all", { method: "POST", body: {} });
    state.grocery = items || [];
    if (state.groceryFilter === "active") state.groceryFilter = "all";
    emit("render");
    toast(`${pluralize(toBuyCount, "item")} marked as picked up`);
  } catch (error) {
    setButtonBusy(button, false);
    toast(error.message, "error");
  }
}

async function clearAllGrocery() {
  const total = state.grocery.length;
  if (!total) return;
  const confirmed = await confirmDialog({
    title: "Clear the entire grocery list?",
    message: `${pluralize(total, "item")} will be removed from your grocery list.`,
    confirmText: "Clear everything",
  });
  if (!confirmed) return;
  try {
    const items = await api("/api/grocery/clear-all", { method: "POST", body: {} });
    state.grocery = items || [];
    state.groceryFilter = "all";
    emit("render");
    toast("Cleared grocery list");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------------------------------------------------------------- meal picker */

export function openMealPicker({ date, mealType = "dinner", meal = null, selectedRecipeId = null } = {}) {
  const editing = Boolean(meal);
  const chosenDate = date || meal?.date || toDateKey(new Date());
  const chosenType = mealType || meal?.mealType || "dinner";

  if (!state.recipes.length) {
    openModal({
      title: editing ? "Edit meal" : "Plan a meal",
      size: "sm",
      content: emptyState({
        iconName: "book",
        title: "No recipes yet",
        message: "Recipes hold the ingredient list that powers meal planning and your grocery list. Add one to get started.",
      }),
      footer: `<button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
        <button class="btn btn-secondary" type="button" data-search-mealdb-first>${icon("search", 15)} Search TheMealDB</button>
        <button class="btn btn-primary" type="button" data-create-first-recipe>${icon("plus", 15)} New recipe</button>`,
      onMount(panel) {
        panel.querySelector("[data-create-first-recipe]")?.addEventListener("click", () => {
          openRecipeForm(null, {
            onSaved: (saved) => openMealPicker({ date: chosenDate, mealType: chosenType, selectedRecipeId: saved.id }),
          });
        });
        panel.querySelector("[data-search-mealdb-first]")?.addEventListener("click", () => {
          closeModal();
          openMealDbSearch({
            onImported: (recipe) => openMealPicker({ date: chosenDate, mealType: chosenType, selectedRecipeId: recipe.id }),
          });
        });
      },
    });
    return;
  }

  const initialRecipeId =
    selectedRecipeId ?? (editing ? meal.recipeId : state.recipes[0]?.id) ?? null;

  const recipePicks = state.recipes
    .map((recipe) => {
      const ingredients = recipe.ingredients || [];
      const meta = [
        pluralize(ingredients.length, "ingredient"),
        recipe.servings ? `${formatQty(recipe.servings)} servings` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      return `<label class="recipe-pick" data-recipe-pick data-search="${esc(
        [recipe.name, recipe.description, ...ingredients.map((ing) => ing.name)].join(" ").toLowerCase(),
      )}">
        <input type="radio" name="recipeId" value="${recipe.id}" ${Number(initialRecipeId) === recipe.id ? "checked" : ""}>
        <span>
          <span class="recipe-pick-name">${esc(recipe.name)}</span>
          <span class="recipe-pick-meta">${esc(meta)}</span>
        </span>
      </label>`;
    })
    .join("");

  const content = `
    <form id="meal-form" class="form-stack" novalidate>
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="meal-date">Date</label>
          <input class="input" id="meal-date" name="date" type="date" value="${chosenDate}" required autofocus>
        </div>
        <div class="field">
          <label class="field-label" for="meal-type">Meal</label>
          <select class="select" id="meal-type" name="mealType">
            ${MEAL_TYPES.map((type) => `<option value="${type}" ${chosenType === type ? "selected" : ""}>${esc(mealTypeLabel(type))}</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="field">
        <div class="detail-section-title recipe-picker-head" style="margin-bottom:0">
          <span>Recipe</span>
          <span class="recipe-picker-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-mealdb-inline>${icon("search", 13)} Search TheMealDB</button>
            <button class="btn btn-ghost btn-sm" type="button" data-new-recipe-inline>${icon("plus", 13)} New recipe</button>
          </span>
        </div>
        <div class="search-box" style="max-width:none">
          ${icon("search", 16)}
          <input class="input input-sm" id="meal-recipe-search" type="search" placeholder="Search recipes or ingredients…" aria-label="Search recipes">
        </div>
        <div class="recipe-pick-list" id="meal-recipe-list" role="radiogroup" aria-label="Choose a recipe">${recipePicks}</div>
        <div class="form-hint hidden" id="meal-recipe-empty">No recipes match that search.</div>
      </div>

      <div class="field">
        <label class="field-label" for="meal-notes">Notes <span class="muted">(optional)</span></label>
        <input class="input" id="meal-notes" name="notes" type="text" maxlength="2000" placeholder="e.g. Double the sauce, use spinach" value="${esc(meal?.notes || "")}">
      </div>

      <div id="meal-error" class="form-inline-error hidden" role="alert"></div>
    </form>`;

  const footer = `
    <button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
    <button class="btn btn-primary" type="submit" form="meal-form" id="meal-submit">${editing ? "Save changes" : "Add to plan"}</button>`;

  openModal({
    title: editing ? "Edit meal" : `Plan ${mealTypeLabel(chosenType).toLowerCase()}`,
    content,
    footer,
    size: "md",
    onMount(panel) {
      const form = panel.querySelector("#meal-form");
      const fields = form.elements;
      const searchInput = panel.querySelector("#meal-recipe-search");
      const emptyHint = panel.querySelector("#meal-recipe-empty");
      const errorBox = panel.querySelector("#meal-error");
      const picks = [...panel.querySelectorAll("[data-recipe-pick]")];

      const filterPicks = () => {
        const query = searchInput.value.trim().toLowerCase();
        let anyVisible = false;
        picks.forEach((pick) => {
          const matches = !query || pick.dataset.search.includes(query);
          pick.classList.toggle("hidden", !matches);
          if (matches) anyVisible = true;
        });
        emptyHint.classList.toggle("hidden", anyVisible);
      };
      searchInput.addEventListener("input", filterPicks);

      const openCreateRecipe = () => {
        const pickedDate = fields.date.value || chosenDate;
        const pickedType = fields.mealType.value || chosenType;
        closeModal();
        openRecipeForm(null, {
          onSaved: (saved) =>
            openMealPicker({ date: pickedDate, mealType: pickedType, selectedRecipeId: saved.id }),
        });
      };
      panel.querySelector("[data-new-recipe-inline]")?.addEventListener("click", openCreateRecipe);
      panel.querySelector("[data-mealdb-inline]")?.addEventListener("click", () => {
        const pickedDate = fields.date.value || chosenDate;
        const pickedType = fields.mealType.value || chosenType;
        closeModal();
        openMealDbSearch({
          onImported: (recipe) =>
            openMealPicker({ date: pickedDate, mealType: pickedType, selectedRecipeId: recipe.id }),
        });
      });

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");
        const mealDate = fields.date.value;
        const type = fields.mealType.value;
        const recipeValue = form.querySelector('input[name="recipeId"]:checked')?.value;
        if (!mealDate) {
          errorBox.textContent = "Please choose a date.";
          errorBox.classList.remove("hidden");
          return;
        }
        if (!recipeValue) {
          errorBox.textContent = "Please choose a recipe.";
          errorBox.classList.remove("hidden");
          return;
        }
        const payload = {
          date: mealDate,
          mealType: type,
          recipeId: Number(recipeValue),
          notes: fields.notes.value.trim(),
        };
        const submitButton = panel.querySelector("#meal-submit");
        setButtonBusy(submitButton, true, editing ? "Saving…" : "Adding…");
        try {
          if (editing) {
            await api(`/api/meal-plans/${meal.id}`, { method: "PUT", body: payload });
            toast("Meal updated");
          } else {
            await api("/api/meal-plans", { method: "POST", body: payload });
          state.plannerDate = fromDateKey(payload.date);
          state.miniDate = state.plannerDate;
            toast("Meal added to your plan");
          }
          closeModal();
          emit("reload");
        } catch (error) {
          setButtonBusy(submitButton, false);
          errorBox.textContent = error.message;
          errorBox.classList.remove("hidden");
        }
      });
    },
  });
}
