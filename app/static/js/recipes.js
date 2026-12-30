import { api } from "./api.js";
import { emit } from "./bus.js";
import { icon } from "./icons.js";
import { state } from "./state.js";
import { closeModal, confirmDialog, openModal, setButtonBusy, toast } from "./ui.js";
import {
  RECIPE_CATEGORIES,
  esc,
  formatIngredient,
  formatQty,
  pluralize,
} from "./utils.js";

/* ------------------------------------------------------------------- loading */

export async function loadRecipes() {
  state.recipes = await api("/api/recipes");
}

/* ---------------------------------------------------------------- page view */

function filteredRecipes() {
  const query = state.recipeSearch.trim().toLowerCase();
  if (!query) return state.recipes;
  return state.recipes.filter((recipe) => {
    const haystack = [
      recipe.name,
      recipe.description,
      ...(recipe.ingredients || []).map((ing) => `${ing.name} ${ing.category} ${ing.unit}`),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

function recipeCardMarkup(recipe) {
  const ingredients = recipe.ingredients || [];
  const preview = ingredients.slice(0, 4);
  const extra = ingredients.length - preview.length;
  const meta = [
    recipe.servings ? `${formatQty(recipe.servings)} servings` : null,
    pluralize(ingredients.length, "ingredient"),
  ]
    .filter(Boolean)
    .join(" · ");
  const visual = recipe.imageUrl
    ? `<img class="recipe-thumb" src="${esc(recipe.imageUrl)}" alt="" loading="lazy">`
    : `<span class="recipe-icon">${icon("utensils", 20)}</span>`;
  return `<article class="recipe-card" data-recipe-id="${recipe.id}" tabindex="0" role="button" aria-label="Open recipe ${esc(recipe.name)}">
    <div class="recipe-card-head">
      ${visual}
      <div style="min-width:0">
        <div class="recipe-card-title">${esc(recipe.name)}</div>
        <div class="recipe-card-meta">${esc(meta)}</div>
      </div>
    </div>
    <p class="recipe-card-desc">${esc(recipe.description || "No description yet.")}</p>
    <div class="recipe-preview">
      ${
        preview.length
          ? preview.map((ing) => `<span class="preview-chip">${esc(formatIngredient(ing))}</span>`).join("")
          : `<span class="preview-chip">No ingredients yet</span>`
      }
      ${extra > 0 ? `<span class="preview-chip">+${extra} more</span>` : ""}
    </div>
    <div class="recipe-card-foot">
      <button class="btn btn-secondary btn-sm" type="button" data-recipe-grocery>${icon("basket", 14)} Add to grocery</button>
      <div class="recipe-card-actions">
        <button class="icon-btn sm" type="button" data-recipe-edit aria-label="Edit ${esc(recipe.name)}">${icon("edit", 16)}</button>
        <button class="icon-btn sm danger" type="button" data-recipe-delete aria-label="Delete ${esc(recipe.name)}">${icon("trash", 16)}</button>
      </div>
    </div>
  </article>`;
}

function gridMarkup(root) {
  const recipes = filteredRecipes();
  const grid = root.querySelector("#recipe-grid");
  const count = root.querySelector("#recipe-count");
  if (count) {
    if (!state.recipes.length) {
      count.textContent = "Save recipes to plan meals and build grocery lists.";
    } else if (state.recipeSearch.trim()) {
      count.textContent = `${recipes.length} of ${pluralize(state.recipes.length, "recipe")} match “${state.recipeSearch.trim()}”.`;
    } else {
      count.textContent = `${pluralize(state.recipes.length, "recipe")} ready to plan.`;
    }
  }
  if (!grid) return;
  if (!recipes.length) {
    if (!state.recipes.length) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
        <span class="empty-icon">${icon("book", 26)}</span>
        <h3>No recipes yet</h3>
        <p>Add a recipe with its ingredients, then plan it on your calendar or add everything to your grocery list in one click.</p>
        <button class="btn btn-primary" type="button" data-empty-add-recipe>${icon("plus", 16)} Create your first recipe</button>
      </div>`;
    } else {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1">
        <span class="empty-icon">${icon("search", 26)}</span>
        <h3>No recipes found</h3>
        <p>Try a different name or ingredient, or clear your search.</p>
        <button class="btn btn-secondary" type="button" data-clear-recipe-search>Clear search</button>
      </div>`;
    }
    return;
  }
  grid.innerHTML = recipes.map(recipeCardMarkup).join("");
}

export function renderRecipesView(container) {
  container.innerHTML = `
    <div class="page recipes-page">
      <div class="page-inner">
        <div class="recipes-toolbar">
          <div>
            <div class="page-heading">Recipe library</div>
            <div class="page-subheading" id="recipe-count"></div>
          </div>
          <div class="recipes-actions">
            <div class="search-box">
              ${icon("search", 17)}
              <input class="input" id="recipe-search" type="search" placeholder="Search recipes or ingredients…" value="${esc(state.recipeSearch)}" aria-label="Search recipes">
            </div>
            <button class="btn btn-secondary" type="button" data-mealdb-search>${icon("search", 16)} Search TheMealDB</button>
          </div>
        </div>
        <div class="recipe-grid" id="recipe-grid"></div>
      </div>
    </div>`;

  const root = container.querySelector(".recipes-page");
  gridMarkup(root);

  root.addEventListener("input", (event) => {
    if (event.target.id === "recipe-search") {
      state.recipeSearch = event.target.value;
      gridMarkup(root);
    }
  });

  root.addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-recipe-edit]");
    const deleteButton = event.target.closest("[data-recipe-delete]");
    const groceryButton = event.target.closest("[data-recipe-grocery]");
    const card = event.target.closest(".recipe-card");

    if (event.target.closest("[data-empty-add-recipe]")) {
      openRecipeForm();
      return;
    }
    if (event.target.closest("[data-mealdb-search]")) {
      openMealDbSearch({ onImported: () => emit("reload") });
      return;
    }
    if (event.target.closest("[data-clear-recipe-search]")) {
      state.recipeSearch = "";
      const search = root.querySelector("#recipe-search");
      if (search) search.value = "";
      gridMarkup(root);
      return;
    }
    if (!card) return;
    const recipe = state.recipes.find((item) => item.id === Number(card.dataset.recipeId));
    if (!recipe) return;

    if (editButton) {
      openRecipeForm(recipe);
      return;
    }
    if (deleteButton) {
      await deleteRecipe(recipe);
      return;
    }
    if (groceryButton) {
      await addRecipeToGrocery(recipe.id, groceryButton);
      return;
    }
    openRecipeDetail(recipe);
  });

  root.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.classList.contains("recipe-card")) {
      event.preventDefault();
      const recipe = state.recipes.find((item) => item.id === Number(event.target.dataset.recipeId));
      if (recipe) openRecipeDetail(recipe);
    }
  });
}

/* ------------------------------------------------------------------ actions */

async function addRecipeToGrocery(recipeId, button = null) {
  if (button) setButtonBusy(button, true, "Adding…");
  try {
    const result = await api("/api/grocery/from-recipe", {
      method: "POST",
      body: { recipeId, multiplier: 1 },
    });
    state.grocery = result.items || state.grocery;
    const parts = [];
    if (result.added) parts.push(`${result.added} added`);
    if (result.merged) parts.push(`${result.merged} merged`);
    toast(`Grocery list updated${parts.length ? ` · ${parts.join(", ")}` : ""}`);
    if (button) setButtonBusy(button, false);
    return true;
  } catch (error) {
    if (button) setButtonBusy(button, false);
    toast(error.message, "error");
    return false;
  }
}

async function deleteRecipe(recipe, fromDetail = false) {
  const confirmed = await confirmDialog({
    title: "Delete recipe?",
    message: `“${recipe.name}” will be removed from your library. Any meal plan entries using it will also be removed from the calendar.`,
    confirmText: "Delete recipe",
  });
  if (!confirmed) {
    if (fromDetail) openRecipeDetail(recipe);
    return;
  }
  try {
    await api(`/api/recipes/${recipe.id}`, { method: "DELETE" });
    closeModal();
    toast("Recipe deleted");
    emit("reload");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ------------------------------------------------------------- detail modal */

function recipeIngredientsMarkup(ingredients) {
  if (!ingredients.length) {
    return `<div class="meal-ingredients"><div class="form-hint">No ingredients listed yet.</div></div>`;
  }
  return `<div class="meal-ingredients">
    ${ingredients
      .map((ing) => {
        const qty = [];
        if (ing.quantity !== null && ing.quantity !== undefined) qty.push(formatQty(ing.quantity));
        if (ing.unit) qty.push(ing.unit);
        return `<div class="ingredient-row">
          <span class="ingredient-qty">${esc(qty.join(" ") || "—")}</span>
          <span class="ingredient-name">${esc(ing.name)}</span>
          ${ing.category ? `<span class="ingredient-cat">${esc(ing.category)}</span>` : ""}
        </div>`;
      })
      .join("")}
  </div>`;
}

export function openRecipeDetail(recipe) {
  const ingredients = recipe.ingredients || [];
  const meta = [
    recipe.servings ? `${formatQty(recipe.servings)} servings` : null,
    pluralize(ingredients.length, "ingredient"),
  ]
    .filter(Boolean)
    .join(" · ");
  openModal({
    title: "Recipe",
    size: "md",
    content: `
      ${recipe.imageUrl ? `<img class="recipe-photo" src="${esc(recipe.imageUrl)}" alt="${esc(recipe.name)}" loading="lazy">` : ""}
      <div class="detail-top">
        <h3 class="detail-title">${esc(recipe.name)}</h3>
        <span class="muted" style="font-size:12.5px">${esc(meta)}</span>
      </div>
      ${recipe.description ? `<p class="detail-description">${esc(recipe.description)}</p>` : ""}
      <div class="detail-section">
        <div class="detail-section-title"><span>Ingredients</span><span>${pluralize(ingredients.length, "item")}</span></div>
        ${recipeIngredientsMarkup(ingredients)}
      </div>
      ${
        recipe.sourceUrl
          ? `<div class="recipe-source-credit">${icon("external", 14)}<a class="detail-link" href="${esc(recipe.sourceUrl)}" target="_blank" rel="noopener noreferrer">View original recipe</a>${recipe.sourceUrl.includes("themealdb.com") ? `<span>· Recipe data and imagery: <a class="detail-link" href="https://www.themealdb.com/" target="_blank" rel="noopener noreferrer">TheMealDB</a></span>` : ""}</div>`
          : ""
      }`,
    footer: `<div class="modal-foot split">
      <div class="foot-group">
        <button class="btn btn-danger-soft" type="button" data-recipe-detail-delete>${icon("trash", 15)} Delete</button>
      </div>
      <div class="foot-group">
        <button class="btn btn-secondary" type="button" data-recipe-detail-edit>${icon("edit", 15)} Edit recipe</button>
        <button class="btn btn-primary" type="button" data-recipe-detail-grocery>${icon("basket", 15)} Add to grocery</button>
      </div>
    </div>`,
    onMount(panel) {
      panel.querySelector("[data-recipe-detail-edit]")?.addEventListener("click", () => openRecipeForm(recipe));
      panel.querySelector("[data-recipe-detail-grocery]")?.addEventListener("click", (event) => {
        addRecipeToGrocery(recipe.id, event.currentTarget);
      });
      panel.querySelector("[data-recipe-detail-delete]")?.addEventListener("click", () => {
        deleteRecipe(recipe, true);
      });
    },
  });
}

/* ---------------------------------------------------------- TheMealDB lookup */

export function openMealDbSearch({ onImported = null } = {}) {
  let query = "";
  let results = [];
  let currentMeal = null;

  openModal({
    title: "Search TheMealDB",
    size: "lg",
    content: `<div id="mealdb-body"></div>`,
    footer: `<div id="mealdb-footer" class="mealdb-footer"></div>`,
    onMount(panel) {
      const body = panel.querySelector("#mealdb-body");
      const footer = panel.querySelector("#mealdb-footer");

      const setFooter = (html) => {
        footer.innerHTML = html;
      };

      const renderResults = () => {
        const resultsEl = body.querySelector("#mealdb-results");
        if (!resultsEl) return;
        if (!results.length) {
          resultsEl.innerHTML = `<div class="mealdb-hint">Search for a meal by name, or let TheMealDB pick one at random. Importing adds it straight to your recipe library.</div>`;
          return;
        }
        resultsEl.innerHTML = results
          .map(
            (meal, index) => `<button class="mealdb-result" type="button" data-mealdb-result="${index}">
              ${meal.thumb ? `<img class="mealdb-thumb" src="${esc(meal.thumb)}" alt="" loading="lazy">` : `<span class="mealdb-thumb mealdb-thumb-placeholder">${icon("utensils", 20)}</span>`}
              <span class="mealdb-result-info">
                <span class="mealdb-result-name">${esc(meal.name)}</span>
                <span class="mealdb-result-meta">${esc([meal.category, meal.area].filter(Boolean).join(" · ") || "Meal")}</span>
              </span>
              <span class="mealdb-result-arrow">${icon("chevronRight", 16)}</span>
            </button>`,
          )
          .join("");
      };

      const renderSearch = ({ focus = true } = {}) => {
        currentMeal = null;
        body.innerHTML = `
          <div class="mealdb-search-row">
            <input class="input" id="mealdb-q" type="search" placeholder="Search by dish name, e.g. arrabiata, curry, pancakes…" value="${esc(query)}" autocomplete="off" aria-label="Search TheMealDB">
            <button class="btn btn-primary" type="button" data-mealdb-go>${icon("search", 15)} Search</button>
            <button class="btn btn-secondary" type="button" data-mealdb-random>Surprise me</button>
          </div>
          <div id="mealdb-results" class="mealdb-results"></div>
          <p class="mealdb-credit">Recipe data and imagery: <a class="detail-link" href="https://www.themealdb.com/" target="_blank" rel="noopener noreferrer">TheMealDB</a></p>`;
        setFooter(`<button class="btn btn-ghost" type="button" data-mealdb-close>Close</button>`);
        renderResults();
        if (focus) body.querySelector("#mealdb-q")?.focus();
      };

      const setResultsMessage = (message, isError = false) => {
        const resultsEl = body.querySelector("#mealdb-results");
        if (resultsEl) {
          resultsEl.innerHTML = `<div class="mealdb-hint${isError ? " error" : ""}">${message}</div>`;
        }
      };

      const runSearch = async () => {
        const input = body.querySelector("#mealdb-q");
        const q = input ? input.value.trim() : "";
        if (!q) {
          input?.focus();
          return;
        }
        query = q;
        const button = body.querySelector("[data-mealdb-go]");
        setButtonBusy(button, true, "Searching…");
        setResultsMessage(`<span class="btn-spinner"></span> Searching TheMealDB…`);
        try {
          const data = await api(`/api/mealdb/search?q=${encodeURIComponent(q)}`);
          results = Array.isArray(data.meals) ? data.meals : [];
          renderResults();
        } catch (error) {
          results = [];
          setResultsMessage(esc(error.message), true);
        } finally {
          setButtonBusy(button, false);
        }
      };

      const renderDetail = () => {
        const meal = currentMeal;
        if (!meal) return;
        const ingredients = Array.isArray(meal.ingredients) ? meal.ingredients : [];
        body.innerHTML = `
          <button class="btn btn-ghost btn-sm mealdb-back" type="button" data-mealdb-back>${icon("chevronLeft", 14)} Back to search</button>
          <div class="mealdb-detail-head">
            ${meal.thumb ? `<img class="mealdb-thumb-lg" src="${esc(meal.thumb)}" alt="${esc(meal.name)}" loading="lazy">` : ""}
            <div class="mealdb-detail-info">
              <h3 class="mealdb-detail-title">${esc(meal.name)}</h3>
              <div class="mealdb-result-meta">${esc([meal.category, meal.area].filter(Boolean).join(" · ") || "Meal")}</div>
              ${meal.sourceUrl ? `<a class="detail-link mealdb-source-link" href="${esc(meal.sourceUrl)}" target="_blank" rel="noopener noreferrer">View on TheMealDB ${icon("external", 12)}</a>` : ""}
            </div>
          </div>
          <div class="detail-section">
            <div class="detail-section-title"><span>Ingredients</span><span>${esc(pluralize(ingredients.length, "ingredient"))}</span></div>
            <div class="meal-ingredients">
              ${
                ingredients
                  .map((ing) => {
                    const amount = [
                      ing.quantity !== null && ing.quantity !== undefined ? formatQty(ing.quantity) : "",
                      ing.unit,
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return `<div class="ingredient-row"><span class="ingredient-qty">${esc(amount || "—")}</span><span class="ingredient-name">${esc(ing.name)}</span>${ing.category ? `<span class="ingredient-cat">${esc(ing.category)}</span>` : ""}</div>`;
                  })
                  .join("") || `<div class="form-hint">No ingredients provided.</div>`
              }
            </div>
          </div>
          <div class="detail-section">
            <div class="detail-section-title"><span>Instructions</span></div>
            <p class="detail-description mealdb-instructions">${esc(meal.instructions || "No instructions provided.")}</p>
          </div>
          <div id="mealdb-detail-error" class="form-inline-error hidden" role="alert"></div>
          <p class="mealdb-credit">Recipe data and imagery: <a class="detail-link" href="https://www.themealdb.com/" target="_blank" rel="noopener noreferrer">TheMealDB</a></p>`;
        setFooter(`<button class="btn btn-secondary" type="button" data-mealdb-back>Back</button><button class="btn btn-primary" type="button" data-mealdb-import>${icon("plus", 15)} Add to recipes</button>`);
        body.scrollTop = 0;
      };

      const loadDetail = async (mealOrId) => {
        setResultsMessage(`<span class="btn-spinner"></span> Loading recipe…`);
        try {
          const meal =
            typeof mealOrId === "object" && mealOrId !== null
              ? mealOrId
              : await api(`/api/mealdb/lookup?id=${encodeURIComponent(mealOrId)}`);
          currentMeal = meal;
          renderDetail();
        } catch (error) {
          setResultsMessage(esc(error.message), true);
        }
      };

      const loadRandom = async () => {
        const button = body.querySelector("[data-mealdb-random]");
        setButtonBusy(button, true, "Picking…");
        setResultsMessage(`<span class="btn-spinner"></span> Picking a meal…`);
        try {
          const meal = await api("/api/mealdb/random");
          currentMeal = meal;
          renderDetail();
        } catch (error) {
          setButtonBusy(button, false);
          setResultsMessage(esc(error.message), true);
        }
      };

      const importMeal = async (button) => {
        if (!currentMeal) return;
        setButtonBusy(button, true, "Adding…");
        const errorBox = body.querySelector("#mealdb-detail-error");
        errorBox?.classList.add("hidden");
        try {
          const result = await api("/api/mealdb/import", {
            method: "POST",
            body: { id: currentMeal.id },
          });
          const recipe = result.recipe;
          if (result.existing) {
            state.recipes = state.recipes.map((item) => (item.id === recipe.id ? recipe : item));
          } else if (!state.recipes.some((item) => item.id === recipe.id)) {
            state.recipes = [...state.recipes, recipe];
          }
          toast(result.existing ? "Already in your recipes — selected it" : "Recipe added to your library");
          closeModal();
          if (typeof onImported === "function") onImported(recipe, Boolean(result.existing));
          else emit("reload");
        } catch (error) {
          setButtonBusy(button, false);
          if (errorBox) {
            errorBox.textContent = error.message;
            errorBox.classList.remove("hidden");
          } else {
            toast(error.message, "error");
          }
        }
      };

      panel.addEventListener("click", (event) => {
        if (event.target.closest("[data-mealdb-close]")) {
          closeModal();
          return;
        }
        if (event.target.closest("[data-mealdb-go]")) {
          runSearch();
          return;
        }
        if (event.target.closest("[data-mealdb-random]")) {
          loadRandom();
          return;
        }
        const resultButton = event.target.closest("[data-mealdb-result]");
        if (resultButton) {
          const meal = results[Number(resultButton.dataset.mealdbResult)];
          if (meal) loadDetail(meal.id);
          return;
        }
        if (event.target.closest("[data-mealdb-back]")) {
          renderSearch();
          return;
        }
        const importButton = event.target.closest("[data-mealdb-import]");
        if (importButton) {
          importMeal(importButton);
        }
      });
      panel.addEventListener("keydown", (event) => {
        if (event.target.id === "mealdb-q" && event.key === "Enter") {
          event.preventDefault();
          runSearch();
        }
      });

      renderSearch();
    },
  });
}

/* --------------------------------------------------------------- recipe form */

function ingredientCategoryOptions(selected = "Other") {
  const value = String(selected || "Other").trim() || "Other";
  const categories = RECIPE_CATEGORIES.includes(value) ? RECIPE_CATEGORIES : [...RECIPE_CATEGORIES, value];
  return categories
    .map((category) => `<option value="${esc(category)}"${category === value ? " selected" : ""}>${esc(category)}</option>`)
    .join("");
}

function ingredientRowMarkup(ing = {}) {
  return `<div class="ingredient-editor-row" data-ing-row>
    <input class="input ing-qty" type="number" min="0" step="any" inputmode="decimal" placeholder="Qty" value="${ing.quantity ?? ""}" aria-label="Quantity">
    <input class="input ing-unit" type="text" maxlength="40" placeholder="Unit" value="${esc(ing.unit || "")}" aria-label="Unit">
    <input class="input ing-name" type="text" maxlength="120" placeholder="Ingredient name" value="${esc(ing.name || "")}" aria-label="Ingredient name">
    <select class="select ing-cat" aria-label="Grocery category">${ingredientCategoryOptions(ing.category)}</select>
    <button class="icon-btn sm danger ing-del" type="button" data-remove-ingredient aria-label="Remove ingredient">${icon("x", 15)}</button>
  </div>`;
}

export function openRecipeForm(recipe = null, { onSaved = null } = {}) {
  const editing = Boolean(recipe);
  const initialIngredients =
    editing && recipe.ingredients && recipe.ingredients.length ? recipe.ingredients : [{}];
  const content = `
    <form id="recipe-form" class="form-stack" novalidate>
      <div class="form-grid">
        <div class="field span-2">
          <label class="field-label" for="recipe-name">Recipe name</label>
          <input class="input" id="recipe-name" name="name" type="text" maxlength="160" placeholder="e.g. Lemon garlic pasta" value="${esc(recipe?.name || "")}" autocomplete="off" required autofocus>
        </div>
        <div class="field span-2">
          <label class="field-label" for="recipe-description">Notes or instructions <span class="muted">(optional)</span></label>
          <textarea class="textarea" id="recipe-description" name="description" maxlength="20000" placeholder="Notes about the dish, swaps, or cooking steps…">${esc(recipe?.description || "")}</textarea>
        </div>
        <div class="field">
          <label class="field-label" for="recipe-servings">Servings <span class="muted">(optional)</span></label>
          <input class="input" id="recipe-servings" name="servings" type="number" min="0" step="any" inputmode="decimal" placeholder="e.g. 4" value="${recipe?.servings ?? ""}">
        </div>
      </div>

      <div class="form-section-title">
        <span>Ingredients</span>
        <button class="btn btn-secondary btn-sm" type="button" data-add-ingredient>${icon("plus", 14)} Add ingredient</button>
      </div>
      <div class="ingredient-editor" id="ingredient-editor">
        <div class="ingredient-editor-head">
          <span>Qty</span><span>Unit</span><span>Ingredient</span><span>Category</span><span></span>
        </div>
        <div id="ingredient-rows" class="form-stack" style="gap:7px">
          ${initialIngredients.map((ing) => ingredientRowMarkup(ing)).join("")}
        </div>
        <div id="ingredient-empty" class="ingredient-editor-empty hidden">No ingredient rows yet. Use “Add ingredient” to start.</div>
      </div>

      <div id="recipe-error" class="form-inline-error hidden" role="alert"></div>
    </form>`;

  const footer = `
    <button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
    <button class="btn btn-primary" type="submit" form="recipe-form" id="recipe-submit">${editing ? "Save recipe" : "Create recipe"}</button>`;

  openModal({
    title: editing ? "Edit recipe" : "New recipe",
    size: "lg",
    content,
    footer,
    onMount(panel) {
      const form = panel.querySelector("#recipe-form");
      const rowsContainer = panel.querySelector("#ingredient-rows");
      const emptyHint = panel.querySelector("#ingredient-empty");
      const errorBox = panel.querySelector("#recipe-error");
      const fields = form.elements;

      const showError = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
        errorBox.scrollIntoView({ block: "nearest", behavior: "smooth" });
      };
      const clearError = () => errorBox.classList.add("hidden");
      const refreshEmpty = () => {
        const hasRows = rowsContainer.querySelectorAll("[data-ing-row]").length > 0;
        emptyHint.classList.toggle("hidden", hasRows);
      };
      refreshEmpty();

      panel.querySelector("[data-add-ingredient]").addEventListener("click", () => {
        rowsContainer.insertAdjacentHTML("beforeend", ingredientRowMarkup({}));
        refreshEmpty();
        const rows = rowsContainer.querySelectorAll("[data-ing-row]");
        rows[rows.length - 1]?.querySelector(".ing-name")?.focus();
      });

      rowsContainer.addEventListener("click", (event) => {
        const remove = event.target.closest("[data-remove-ingredient]");
        if (!remove) return;
        remove.closest("[data-ing-row]")?.remove();
        refreshEmpty();
      });

      form.addEventListener("input", () => clearError());

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        clearError();
        const name = fields.name.value.trim();
        if (!name) {
          showError("Please give this recipe a name.");
          fields.name.focus();
          return;
        }
        let servings = null;
        if (fields.servings.value !== "") {
          servings = Number(fields.servings.value);
          if (!Number.isFinite(servings) || servings <= 0) {
            showError("Servings must be a number greater than zero.");
            fields.servings.focus();
            return;
          }
        }
        const ingredients = [];
        let ingredientError = "";
        rowsContainer.querySelectorAll("[data-ing-row]").forEach((row) => {
          const qtyRaw = row.querySelector(".ing-qty").value.trim();
          const unit = row.querySelector(".ing-unit").value.trim();
          const ingName = row.querySelector(".ing-name").value.trim();
          const category = row.querySelector(".ing-cat").value.trim() || "Other";
          if (!ingName) {
            if (qtyRaw || unit) ingredientError = "Every ingredient row with an amount or unit needs a name.";
            return;
          }
          let quantity = null;
          if (qtyRaw !== "") {
            quantity = Number(qtyRaw);
            if (!Number.isFinite(quantity) || quantity <= 0) {
              ingredientError = `Quantity for “${ingName}” must be a number greater than zero.`;
              return;
            }
          }
          ingredients.push({ name: ingName, quantity, unit, category });
        });
        if (ingredientError) {
          showError(ingredientError);
          return;
        }
        if (!ingredients.length) {
          showError("Add at least one ingredient so it can flow into your grocery list.");
          return;
        }
        const payload = {
          name,
          description: fields.description.value.trim(),
          servings,
          ingredients,
        };
        const submitButton = panel.querySelector("#recipe-submit");
        setButtonBusy(submitButton, true, editing ? "Saving…" : "Creating…");
        try {
          let saved;
          if (editing) {
            saved = await api(`/api/recipes/${recipe.id}`, { method: "PUT", body: payload });
            toast("Recipe updated");
          } else {
            saved = await api("/api/recipes", { method: "POST", body: payload });
            toast("Recipe created");
          }
          if (editing) {
            state.recipes = state.recipes.map((item) => (item.id === saved.id ? saved : item));
          } else {
            state.recipes = [...state.recipes, saved];
          }
          closeModal();
          if (typeof onSaved === "function") onSaved(saved);
          emit("reload");
        } catch (error) {
          setButtonBusy(submitButton, false);
          showError(error.message);
        }
      });
    },
  });
}
