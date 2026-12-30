import { api, logout } from "./api.js";
import { emit } from "./bus.js";
import { icon, tagGlyph } from "./icons.js";
import { mountKrogerSettings } from "./kroger.js";
import { saveHiddenTags, saveLocalAppearance, state } from "./state.js";
import { closeModal, confirmDialog, emptyState, openModal, setButtonBusy, toast } from "./ui.js";
import {
  COLOR_PALETTES,
  DEFAULT_PALETTE_ID,
  PRESET_ACCENTS,
  TAG_PALETTE,
  applyAppearance,
  esc,
  formatRelative,
  isHexColor,
  pluralize,
  resolvedPalette,
  tagDotStyle,
} from "./utils.js";

/* ------------------------------------------------------------------- loading */

export async function loadSettingsData() {
  const [subscriptions, tags] = await Promise.all([
    api("/api/subscriptions"),
    api("/api/tags"),
  ]);
  state.subscriptions = Array.isArray(subscriptions) ? subscriptions : [];
  state.tags = Array.isArray(tags) ? tags : [];
}

/* ------------------------------------------------------------------ settings */

function persistAppearance(partial) {
  Object.assign(state.settings, partial);
  saveLocalAppearance(partial);
  applyAppearance(state.settings);
  emit("render");
}

/* ---------------------------------------------------------------- tags forms */

export function openTagForm(tag = null) {
  const editing = Boolean(tag);
  const palette = TAG_PALETTE;
  const initialColor = tag?.color || palette[state.tags.length % palette.length];
  const content = `
    <form id="tag-form" class="form-stack" novalidate>
      <div class="field">
        <label class="field-label" for="tag-name">Tag name</label>
        <input class="input" id="tag-name" name="name" type="text" maxlength="40" placeholder="e.g. Travel" value="${esc(tag?.name || "")}" autocomplete="off" required autofocus>
      </div>
      <div class="field">
        <span class="field-label">Color</span>
        <div class="accent-row">
          <div class="accent-presets" id="tag-swatches">
            ${palette
              .map(
                (color) => `<button class="accent-swatch" type="button" data-tag-swatch="${color}" style="--color:${color}" aria-label="Choose color ${color}">${icon("check", 14)}</button>`,
              )
              .join("")}
          </div>
          <input type="color" class="input-color" id="tag-color" name="color" value="${initialColor}" aria-label="Custom tag color">
        </div>
      </div>
      ${tag?.system ? `<div class="callout">${icon("info", 16)}<span>The Meal tag is linked to planner entries. You can rename or recolor it, but it can’t be deleted.</span></div>` : ""}
      <div id="tag-error" class="form-inline-error hidden" role="alert"></div>
    </form>`;
  openModal({
    title: editing ? "Edit tag" : "New tag",
    size: "sm",
    content,
    footer: `<button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-primary" type="submit" form="tag-form" id="tag-submit">${editing ? "Save tag" : "Create tag"}</button>`,
    onMount(panel) {
      const form = panel.querySelector("#tag-form");
      const colorInput = panel.querySelector("#tag-color");
      const errorBox = panel.querySelector("#tag-error");
      const swatches = [...panel.querySelectorAll("[data-tag-swatch]")];
      const syncSwatches = () => {
        swatches.forEach((swatch) => {
          swatch.classList.toggle(
            "active",
            swatch.dataset.tagSwatch.toLowerCase() === colorInput.value.toLowerCase(),
          );
        });
      };
      syncSwatches();
      swatches.forEach((swatch) => {
        swatch.addEventListener("click", () => {
          colorInput.value = swatch.dataset.tagSwatch;
          syncSwatches();
        });
      });
      colorInput.addEventListener("input", syncSwatches);

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");
        const name = form.elements.name.value.trim();
        if (!name) {
          errorBox.textContent = "Please enter a tag name.";
          errorBox.classList.remove("hidden");
          form.elements.name.focus();
          return;
        }
        const payload = { name, color: colorInput.value };
        const button = panel.querySelector("#tag-submit");
        setButtonBusy(button, true, "Saving…");
        try {
          let saved;
          if (editing) {
            saved = await api(`/api/tags/${tag.id}`, { method: "PUT", body: payload });
            state.tags = state.tags.map((item) => (item.id === saved.id ? saved : item));
            toast("Tag updated");
          } else {
            saved = await api("/api/tags", { method: "POST", body: payload });
            state.tags = [...state.tags, saved];
            toast("Tag created");
          }
          closeModal();
          emit("reload");
        } catch (error) {
          setButtonBusy(button, false);
          errorBox.textContent = error.message;
          errorBox.classList.remove("hidden");
        }
      });
    },
  });
}

async function deleteTag(tag) {
  const confirmed = await confirmDialog({
    title: "Delete tag?",
    message: `“${tag.name}” will be removed. Events using it become untagged, and synced calendars assigned to it will keep syncing without a tag.`,
    confirmText: "Delete tag",
  });
  if (!confirmed) return;
  try {
    await api(`/api/tags/${tag.id}`, { method: "DELETE" });
    state.tags = state.tags.filter((item) => item.id !== tag.id);
    state.hiddenTags.delete(tag.id);
    saveHiddenTags();
    toast("Tag deleted");
    emit("reload");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ---------------------------------------------------------- subscription form */

export function openSubscriptionForm(sub = null) {
  const editing = Boolean(sub);
  const selectedTagValue =
    sub?.tagId === null || sub?.tagId === undefined || sub?.tagId === "" ? "" : String(sub.tagId);
  const tagOptionContent = (name, color) => {
    const style = color ? tagDotStyle(color) : "--tag-color:var(--text-3);--tag-soft:var(--surface-2)";
    return `<span class="tag-option" style="${style}">${tagGlyph(name, 14, "tag-option-dot")}<span class="tag-option-label">${esc(name)}</span></span>`;
  };
  const tagOptions = [
    `<option value="" style="--tag-color:var(--text-3);--tag-soft:var(--surface-2)" ${selectedTagValue === "" ? "selected" : ""}>${tagOptionContent("No tag (use calendar name)", null)}</option>`,
    ...state.tags.map(
      (tag) =>
        `<option value="${tag.id}" style="${tagDotStyle(tag.color)}" ${selectedTagValue === String(tag.id) ? "selected" : ""}>${tagOptionContent(tag.name, tag.color)}</option>`,
    ),
  ].join("");
  const hasCustomColor = Boolean(sub?.color);
  const initialColor = sub?.color || state.settings.accentColor || "#912d21";
  const content = `
    <form id="sub-form" class="form-stack" novalidate>
      <div class="field">
        <label class="field-label" for="sub-name">Calendar name</label>
        <input class="input" id="sub-name" name="name" type="text" maxlength="120" placeholder="e.g. US Holidays, Work, Family" value="${esc(sub?.name || "")}" autocomplete="off" required autofocus>
      </div>
      <div class="field">
        <label class="field-label" for="sub-url">ICS / iCal URL</label>
        <input class="input" id="sub-url" name="url" type="url" maxlength="2000" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" value="${esc(sub?.url || "")}" spellcheck="false" autocomplete="off" required>
        <span class="form-hint">Paste a secret iCal address from Google Calendar, Apple Calendar, or any calendar that offers an ICS link. <code>webcal://</code> links work too.</span>
      </div>
      <div class="form-grid">
        <div class="field">
          <label class="field-label" for="sub-tag">Show under tag</label>
          <select class="select tag-select" id="sub-tag" name="tagId">
            <button type="button"><selectedcontent></selectedcontent></button>
            ${tagOptions}
          </select>
        </div>
        <div class="field">
          <span class="field-label">Display</span>
          <label class="switch-row" for="sub-enabled" style="padding:7px 10px">
            <span class="switch-row-text"><span class="switch-row-title" style="font-size:12.5px">Auto-sync enabled</span></span>
            <span class="switch">
              <input type="checkbox" id="sub-enabled" name="enabled" ${!editing || sub.enabled ? "checked" : ""}>
              <span class="switch-track"></span>
            </span>
          </label>
        </div>
      </div>
      <div class="field">
        <label class="switch-row" for="sub-custom-color">
          <span class="switch-row-text">
            <span class="switch-row-title">Use a custom color</span>
            <span class="switch-row-help">Otherwise the color comes from the selected tag.</span>
          </span>
          <span class="switch">
            <input type="checkbox" id="sub-custom-color" ${hasCustomColor ? "checked" : ""}>
            <span class="switch-track"></span>
          </span>
        </label>
      </div>
      <div class="field${hasCustomColor ? "" : " hidden"}" id="sub-color-field">
        <label class="field-label" for="sub-color">Event color</label>
        <input type="color" class="input-color" id="sub-color" value="${initialColor}">
      </div>
      <div class="callout">${icon("info", 16)}<span>Events from this feed are read-only here and appear on your calendar automatically. You can sync manually anytime from Settings.</span></div>
      <div id="sub-error" class="form-inline-error hidden" role="alert"></div>
    </form>`;

  const footer = `<button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
    <button class="btn btn-primary" type="submit" form="sub-form" id="sub-submit">${editing ? "Save calendar" : "Add & sync calendar"}</button>`;

  openModal({
    title: editing ? "Edit synced calendar" : "Add synced calendar",
    size: "md",
    content,
    footer,
    onMount(panel) {
      const form = panel.querySelector("#sub-form");
      const fields = form.elements;
      const errorBox = panel.querySelector("#sub-error");
      const customColor = panel.querySelector("#sub-custom-color");
      const colorField = panel.querySelector("#sub-color-field");
      const colorInput = panel.querySelector("#sub-color");
      customColor.addEventListener("change", () => {
        colorField.classList.toggle("hidden", !customColor.checked);
      });
      form.addEventListener("input", () => errorBox.classList.add("hidden"));

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");
        const name = fields.name.value.trim();
        const url = fields.url.value.trim();
        if (!name) {
          errorBox.textContent = "Please give this calendar a name.";
          errorBox.classList.remove("hidden");
          fields.name.focus();
          return;
        }
        if (!url) {
          errorBox.textContent = "Please paste the calendar’s ICS URL.";
          errorBox.classList.remove("hidden");
          fields.url.focus();
          return;
        }
        const payload = {
          name,
          url,
          tagId: fields.tagId.value ? Number(fields.tagId.value) : null,
          color: customColor.checked ? colorInput.value : null,
          enabled: fields.enabled.checked,
        };
        const button = panel.querySelector("#sub-submit");
        setButtonBusy(button, true, editing ? "Saving & syncing…" : "Fetching calendar…");
        try {
          let saved;
          if (editing) {
            saved = await api(`/api/subscriptions/${sub.id}`, { method: "PUT", body: payload });
            if (payload.enabled) {
              saved = await api(`/api/subscriptions/${sub.id}/sync`, { method: "POST" });
            }
            if (saved) {
              state.subscriptions = state.subscriptions.map((item) =>
                item.id === saved.id ? saved : item,
              );
            }
            toast(
              saved?.lastError ? `Saved, but sync failed: ${saved.lastError}` : "Synced calendar updated",
              saved?.lastError ? "error" : "success",
            );
          } else {
            saved = await api("/api/subscriptions", { method: "POST", body: payload });
            state.subscriptions = [...state.subscriptions, saved];
            toast(
              saved.lastError
                ? `Calendar added, but sync failed: ${saved.lastError}`
                : `Calendar added · ${saved.lastStatus}`,
              saved.lastError ? "error" : "success",
            );
          }
          closeModal();
          emit("reload");
        } catch (error) {
          setButtonBusy(button, false);
          errorBox.textContent = error.message;
          errorBox.classList.remove("hidden");
        }
      });
    },
  });
}

/* -------------------------------------------------------------- sync actions */

async function syncSubscription(sub, button) {
  if (button) {
    button.disabled = true;
    button.classList.add("is-spinning");
  }
  try {
    const updated = await api(`/api/subscriptions/${sub.id}/sync`, { method: "POST" });
    state.subscriptions = state.subscriptions.map((item) =>
      item.id === updated.id ? updated : item,
    );
    emit("render");
    if (updated.lastError) {
      toast(`Sync failed: ${updated.lastError}`, "error");
    } else {
      toast(`Synced ${updated.name} · ${updated.lastStatus}`);
    }
  } catch (error) {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-spinning");
    }
    toast(error.message, "error");
  }
}

async function syncAllSubscriptions(button) {
  if (button) setButtonBusy(button, true, "Syncing…");
  try {
    const results = await api("/api/subscriptions/sync-all", { method: "POST" });
    state.subscriptions = results;
    emit("render");
    const failures = results.filter((item) => item.lastError).length;
    if (failures) {
      toast(
        `Synced ${results.length - failures} of ${results.length} calendars. ${failures} failed.`,
        "error",
      );
    } else {
      toast(`Synced ${pluralize(results.length, "calendar")}`);
    }
  } catch (error) {
    if (button) setButtonBusy(button, false);
    toast(error.message, "error");
  }
}

async function deleteSubscription(sub) {
  const confirmed = await confirmDialog({
    title: "Remove synced calendar?",
    message: `“${sub.name}” and its synced events will be removed from GioCalendar. Your external calendar is not changed.`,
    confirmText: "Remove calendar",
  });
  if (!confirmed) return;
  try {
    await api(`/api/subscriptions/${sub.id}`, { method: "DELETE" });
    state.subscriptions = state.subscriptions.filter((item) => item.id !== sub.id);
    toast("Synced calendar removed");
    emit("reload");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ----------------------------------------------------------------- page view */

function subscriptionCard(sub) {
  const status = sub.lastError
    ? `<span class="sub-status-error">${icon("alert", 13)} Sync error</span>`
    : sub.lastStatus
      ? `<span class="sub-status-ok">${icon("check", 13)} ${esc(sub.lastStatus)}</span>`
      : `<span class="muted">Not synced yet</span>`;
  return `<div class="sub-card" data-sub-id="${sub.id}">
    <div class="sub-top">
      <div style="min-width:0">
        <div class="sub-name">
          ${esc(sub.name)}
          ${
            sub.tagName
              ? `<span class="tag-pill" style="${tagDotStyle(sub.tagColor || sub.color || "#64748b")}">${tagGlyph(sub.tagName, 12)}${esc(sub.tagName)}</span>`
              : ""
          }
          ${sub.enabled ? "" : `<span class="tag-system-badge">Paused</span>`}
        </div>
        <div class="sub-url">${esc(sub.url)}</div>
      </div>
      <div class="sub-actions">
        <button class="btn btn-secondary btn-sm" type="button" data-sub-sync ${sub.enabled ? "" : "disabled"}>${icon("refresh", 13)} Sync now</button>
        <button class="icon-btn sm" type="button" data-sub-edit aria-label="Edit ${esc(sub.name)}">${icon("edit", 15)}</button>
        <button class="icon-btn sm danger" type="button" data-sub-delete aria-label="Remove ${esc(sub.name)}">${icon("trash", 15)}</button>
      </div>
    </div>
    <div class="sub-meta">
      ${status}
      <span class="dot-sep"></span>
      <span>${sub.lastSyncedAt ? `Synced ${esc(formatRelative(sub.lastSyncedAt))}` : "Never synced"}</span>
      ${
        sub.color
          ? `<span class="dot-sep"></span><span style="display:inline-flex;align-items:center;gap:5px"><span class="tag-chip-dot" style="${tagDotStyle(sub.color)}"></span>Custom color</span>`
          : ""
      }
    </div>
    ${
      sub.lastError
        ? `<div class="sub-error">${icon("alert", 15)}<span>${esc(sub.lastError)}</span></div>`
        : ""
    }
  </div>`;
}

export function renderSettingsView(container) {
  const settings = state.settings;
  const activePalette = resolvedPalette(settings.palette);
  const activePaletteId = activePalette.id;
  const accent = isHexColor(settings.accentColor)
    ? settings.accentColor.toLowerCase()
    : activePalette.colors.primary.toLowerCase();
  const defaultTagColor = TAG_PALETTE[state.tags.length % TAG_PALETTE.length];

  const roleLabels = {
    neutral: "Neutral · surfaces & borders",
    primary: "Primary · accent & actions",
    soft: "Soft · highlights",
    secondary: "Secondary · deep tones",
  };
  const paletteCards = COLOR_PALETTES.map((palette) => {
    const swatches = Object.entries(palette.colors)
      .map(
        ([role, color]) =>
          `<span class="palette-swatch" style="background:${color}" title="${esc(roleLabels[role])} · ${color}"></span>`,
      )
      .join("");
    const isActive = palette.id === activePaletteId;
    return `<button class="palette-card${isActive ? " active" : ""}" type="button" data-palette="${palette.id}" aria-pressed="${isActive}">
      <span class="palette-swatches">${swatches}</span>
      <span class="palette-meta">
        <span class="palette-name">${esc(palette.name)}</span>
        <span class="palette-card-right">
          ${palette.id === DEFAULT_PALETTE_ID ? `<span class="palette-badge">Default</span>` : ""}
          <span class="palette-check">${icon("check", 12)}</span>
        </span>
      </span>
    </button>`;
  }).join("");

  const accentSwatches = PRESET_ACCENTS.map(
    (preset) =>
      `<button class="accent-swatch${accent === preset.value.toLowerCase() ? " active" : ""}" type="button" data-accent="${preset.value}" style="--color:${preset.value}" title="${esc(preset.name)}" aria-label="Use ${esc(preset.name)} accent">${icon("check", 14)}</button>`,
  ).join("");

  const tagRows = state.tags.length
    ? state.tags
        .map(
          (tag) => `<div class="tag-manage-row" data-tag-id="${tag.id}">
            <span class="tag-pill" style="${tagDotStyle(tag.color)}">${tagGlyph(tag.name, 12)}${esc(tag.name)}</span>
            ${tag.system ? `<span class="tag-system-badge">Meals · built-in</span>` : ""}
            <span style="flex:1"></span>
            <button class="icon-btn sm" type="button" data-tag-edit aria-label="Edit ${esc(tag.name)}">${icon("edit", 15)}</button>
            ${
              tag.system
                ? ""
                : `<button class="icon-btn sm danger" type="button" data-tag-delete aria-label="Delete ${esc(tag.name)}">${icon("trash", 15)}</button>`
            }
          </div>`,
        )
        .join("")
    : `<div class="form-hint">No tags yet — add one below to start color-coding events.</div>`;

  const subCards = state.subscriptions.map(subscriptionCard).join("");
  const hasSubs = state.subscriptions.length > 0;

  container.innerHTML = `
    <div class="page settings-page">
      <div class="page-inner">

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 class="settings-card-title">${icon("palette", 19)} Appearance</h2>
            <p class="settings-card-desc">Pick a palette, accent, theme, and week start. These choices are saved in this browser only, so everyone in the shared workspace can keep their own look.</p>
          </div>
          <div class="settings-card-body">
            <div>
              <div class="setting-label">Color palette</div>
              <div class="setting-help" style="margin-bottom:10px">Swatches run left to right: neutral, accent, soft highlight, deep tone.</div>
              <div class="palette-grid" role="group" aria-label="Color palette">${paletteCards}</div>
            </div>

            <div>
              <div class="setting-label">Accent color</div>
              <div class="setting-help" style="margin-bottom:10px">Pick a preset or custom hex. Choosing a palette resets the accent to its primary color.</div>
              <div class="accent-row">
                <div class="accent-presets">${accentSwatches}</div>
                <div class="accent-custom">
                  <input class="input-color" id="accent-custom-picker" type="color" value="${accent}" aria-label="Choose custom accent color">
                  <input class="input input-sm accent-hex" id="accent-custom-hex" type="text" value="${accent.toUpperCase()}" maxlength="7" spellcheck="false" aria-label="Accent color hex value">
                  <span class="accent-custom-label">Custom</span>
                </div>
              </div>
            </div>

            <div class="setting-row">
              <div>
                <div class="setting-label">Theme</div>
                <div class="setting-help">Choose light, dark, or follow your device.</div>
              </div>
              <div class="choice-toggle" role="group" aria-label="Theme">
                <button type="button" data-theme-value="light" class="${settings.theme === "light" ? "active" : ""}">${icon("sun", 15)} Light</button>
                <button type="button" data-theme-value="dark" class="${settings.theme === "dark" ? "active" : ""}">${icon("moon", 15)} Dark</button>
                <button type="button" data-theme-value="system" class="${settings.theme === "system" ? "active" : ""}">${icon("monitor", 15)} System</button>
              </div>
            </div>

            <div class="setting-row">
              <div>
                <div class="setting-label">Week starts on</div>
                <div class="setting-help">Used by the calendar, mini calendar, and meal planner.</div>
              </div>
              <div class="choice-toggle" role="group" aria-label="Week starts on">
                <button type="button" data-week-start="0" class="${Number(settings.weekStart) === 0 ? "active" : ""}">Sunday</button>
                <button type="button" data-week-start="1" class="${Number(settings.weekStart) === 1 ? "active" : ""}">Monday</button>
              </div>
            </div>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 class="settings-card-title">${icon("tag", 19)} Tags</h2>
            <p class="settings-card-desc">Color-code and filter events from the sidebar. Synced calendars can share a tag.</p>
          </div>
          <div class="settings-card-body">
            <div class="tag-manage-list">${tagRows}</div>
            <form class="tag-add-row" id="tag-add-form" novalidate>
              <input class="input-color" id="tag-add-color" name="color" type="color" value="${defaultTagColor}" aria-label="New tag color">
              <input class="input input-sm" name="name" type="text" maxlength="40" placeholder="New tag name, e.g. Travel" aria-label="New tag name" autocomplete="off">
              <button class="btn btn-secondary btn-sm" type="submit">${icon("plus", 14)} Add tag</button>
            </form>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 class="settings-card-title">${icon("globe", 19)} Integrations</h2>
            <p class="settings-card-desc">Optional keys for recipe lookup and location search.</p>
          </div>
          <div class="settings-card-body">
            <div class="setting-row integration-row">
              <div class="integration-copy">
                <div class="setting-label">TheMealDB API key</div>
                <div class="setting-help">Lets you search TheMealDB from Recipes and the meal planner. The development key <code>1</code> works for trying it out; use your own key for a public app. <a class="detail-link" href="https://www.themealdb.com/documentation" target="_blank" rel="noopener noreferrer">Docs</a></div>
              </div>
              <div class="key-row">
                <input class="input" id="setting-mealdb-key" type="text" maxlength="120" value="${esc(settings.mealdbApiKey ?? "")}" placeholder="1" spellcheck="false" autocomplete="off" aria-label="TheMealDB API key">
                <button class="btn btn-secondary btn-sm" type="button" data-save-mealdb-key>Save</button>
              </div>
            </div>
            <div class="setting-row integration-row">
              <div class="integration-copy">
                <div class="setting-label">Geoapify API key <span class="muted">(optional)</span></div>
                <div class="setting-help">Event location search uses Geoapify when a key is saved, otherwise OpenStreetMap’s Nominatim service. <a class="detail-link" href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">Get a key</a></div>
              </div>
              <div class="key-row">
                <input class="input" id="setting-geoapify-key" type="text" maxlength="200" value="${esc(settings.geoapifyApiKey ?? "")}" placeholder="Optional — uses OpenStreetMap" spellcheck="false" autocomplete="off" aria-label="Geoapify API key">
                <button class="btn btn-secondary btn-sm" type="button" data-save-geoapify-key>Save</button>
              </div>
            </div>
          </div>
        </section>

        <div id="kroger-settings-root" class="kroger-settings-placeholder"></div>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 class="settings-card-title">${icon("refresh", 19)} Synced calendars</h2>
            <p class="settings-card-desc">Subscribe to any ICS feed. They refresh in the background and appear under the tag you choose.</p>
          </div>
          <div class="settings-card-body">
            <div class="setting-row" style="justify-content:flex-end">
              ${hasSubs ? `<button class="btn btn-secondary btn-sm" type="button" data-sync-all>${icon("refresh", 14)} Sync all</button>` : ""}
              <button class="btn btn-primary btn-sm" type="button" data-add-subscription>${icon("plus", 15)} Add calendar</button>
            </div>
            ${
              hasSubs
                ? `<div class="sub-list">${subCards}</div>`
                : emptyState({
                    iconName: "refresh",
                    title: "No synced calendars yet",
                    message: "Add a Google Calendar secret iCal link, a holiday feed, or any other ICS subscription. Events show up automatically once added.",
                    action: `<button class="btn btn-secondary" type="button" data-add-subscription-empty>${icon("plus", 15)} Add your first calendar</button>`,
                  })
            }
            <div class="callout">
              ${icon("info", 16)}
              <span><strong>Google Calendar:</strong> open Settings → Integrate calendar → <em>Secret address in iCal format</em>, then paste that URL here. Holiday feeds and shared ICS links work the same way.</span>
            </div>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-card-head">
            <h2 class="settings-card-title">${icon("lock", 19)} Workspace &amp; data</h2>
            <p class="settings-card-desc">One shared calendar, meal plan, and grocery list for everyone who uses this server.</p>
          </div>
          <div class="settings-card-body">
            <div class="setting-row">
              <div>
                <div class="setting-label">Single shared workspace</div>
                <div class="setting-help">No separate accounts or per-person calendars. Everything you add is shared with whoever has access to this app.</div>
              </div>
              <span class="badge accent">${icon("people", 13)} Shared</span>
            </div>

            ${
              state.auth.required
                ? `<div class="setting-row">
                    <div>
                      <div class="setting-label">Password protection is on</div>
                      <div class="setting-help">The password is configured with <code>APP_PASSWORD</code>. Share it only with people who should open this workspace.</div>
                    </div>
                    <button class="btn btn-secondary btn-sm" type="button" data-logout>${icon("logout", 15)} Sign out</button>
                  </div>`
                : `<div class="callout warning">
                    ${icon("alert", 16)}
                    <span><strong>No workspace password is set.</strong> When hosting publicly, set <code>APP_PASSWORD</code> (and optionally <code>APP_SECRET</code>) in your environment and restart the container to lock this app.</span>
                  </div>`
            }

            <div class="setting-row">
              <div>
                <div class="setting-label">Export calendar</div>
                <div class="setting-help">Download local events and planned meals as an <code>.ics</code> file to import into another calendar app.</div>
              </div>
              <a class="btn btn-secondary btn-sm" href="/api/export.ics" download="giocalendar.ics">${icon("download", 15)} Download .ics</a>
            </div>

            <div class="setting-row">
              <div>
                <div class="setting-label">Your data</div>
                <div class="setting-help">Everything lives in a single SQLite file on your server (<code>DATA_DIR/giocalendar.db</code>). Back up that file or Docker volume to keep your calendar and recipes safe.</div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>`;

  const root = container.querySelector(".settings-page");
  if (!root) return;

  /* appearance listeners */
  root.querySelectorAll("[data-palette]").forEach((button) => {
    button.addEventListener("click", () => {
      const palette = COLOR_PALETTES.find((item) => item.id === button.dataset.palette);
      if (!palette) return;
      if (activePaletteId === palette.id && accent === palette.colors.primary.toLowerCase()) {
        return;
      }
      persistAppearance({ palette: palette.id, accentColor: palette.colors.primary });
    });
  });
  root.querySelectorAll("[data-accent]").forEach((button) => {
    button.addEventListener("click", () => persistAppearance({ accentColor: button.dataset.accent }));
  });
  const picker = root.querySelector("#accent-custom-picker");
  const hexInput = root.querySelector("#accent-custom-hex");
  if (picker) {
    picker.addEventListener("input", () => {
      const color = picker.value;
      hexInput.value = color.toUpperCase();
      applyAppearance({ ...state.settings, accentColor: color });
    });
    picker.addEventListener("change", () => persistAppearance({ accentColor: picker.value }));
  }
  if (hexInput) {
    const commitHex = () => {
      const value = hexInput.value.trim();
      if (!isHexColor(value)) {
        hexInput.value = (state.settings.accentColor || "#912d21").toUpperCase();
        toast("Enter a hex color like #912d21.", "error");
        return;
      }
      persistAppearance({ accentColor: value.toLowerCase() });
    };
    hexInput.addEventListener("change", commitHex);
    hexInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        hexInput.blur();
      }
    });
  }
  root.querySelectorAll("[data-theme-value]").forEach((button) => {
    button.addEventListener("click", () => {
      if (state.settings.theme !== button.dataset.themeValue) {
        persistAppearance({ theme: button.dataset.themeValue });
      }
    });
  });
  root.querySelectorAll("[data-week-start]").forEach((button) => {
    button.addEventListener("click", () => {
      const value = Number(button.dataset.weekStart);
      if (Number(state.settings.weekStart) !== value) {
        persistAppearance({ weekStart: value });
      }
    });
  });

  /* integration key listeners */
  const bindKeySave = (button, input, key, successMessage) => {
    if (!button || !input) return;
    button.addEventListener("click", async () => {
      setButtonBusy(button, true, "Saving…");
      try {
        const saved = await api("/api/settings", {
          method: "PUT",
          body: { [key]: input.value.trim() },
        });
        state.settings = { ...state.settings, ...saved };
        toast(successMessage);
        setButtonBusy(button, false);
      } catch (error) {
        setButtonBusy(button, false);
        toast(error.message, "error");
      }
    });
  };
  bindKeySave(
    root.querySelector("[data-save-mealdb-key]"),
    root.querySelector("#setting-mealdb-key"),
    "mealdbApiKey",
    "TheMealDB key saved",
  );
  bindKeySave(
    root.querySelector("[data-save-geoapify-key]"),
    root.querySelector("#setting-geoapify-key"),
    "geoapifyApiKey",
    "Geoapify key saved",
  );

  /* tag listeners */
  const tagAddForm = root.querySelector("#tag-add-form");
  tagAddForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = tagAddForm.elements.name.value.trim();
    if (!name) {
      tagAddForm.elements.name.focus();
      return;
    }
    const button = tagAddForm.querySelector('button[type="submit"]');
    setButtonBusy(button, true, "Adding…");
    try {
      const color = tagAddForm.elements.color.value;
      const saved = await api("/api/tags", { method: "POST", body: { name, color } });
      state.tags = [...state.tags, saved];
      toast("Tag created");
      emit("render");
    } catch (error) {
      setButtonBusy(button, false);
      toast(error.message, "error");
    }
  });

  /* delegation for tags, subscriptions, logout */
  root.addEventListener("click", async (event) => {
    const addSub = event.target.closest("[data-add-subscription], [data-add-subscription-empty]");
    if (addSub) {
      openSubscriptionForm();
      return;
    }
    if (event.target.closest("[data-sync-all]")) {
      await syncAllSubscriptions(event.target.closest("[data-sync-all]"));
      return;
    }
    const tagRow = event.target.closest("[data-tag-id]");
    if (tagRow) {
      const tag = state.tags.find((item) => item.id === Number(tagRow.dataset.tagId));
      if (!tag) return;
      if (event.target.closest("[data-tag-edit]")) {
        openTagForm(tag);
        return;
      }
      if (event.target.closest("[data-tag-delete]")) {
        await deleteTag(tag);
        return;
      }
    }
    const subCard = event.target.closest("[data-sub-id]");
    if (subCard) {
      const sub = state.subscriptions.find((item) => item.id === Number(subCard.dataset.subId));
      if (!sub) return;
      if (event.target.closest("[data-sub-sync]")) {
        await syncSubscription(sub, event.target.closest("[data-sub-sync]"));
        return;
      }
      if (event.target.closest("[data-sub-edit]")) {
        openSubscriptionForm(sub);
        return;
      }
      if (event.target.closest("[data-sub-delete]")) {
        await deleteSubscription(sub);
        return;
      }
    }
    if (event.target.closest("[data-logout]")) {
      const confirmed = await confirmDialog({
        title: "Sign out?",
        message: "You’ll need the workspace password to get back in.",
        confirmText: "Sign out",
        danger: false,
      });
      if (!confirmed) return;
      try {
        await logout();
        window.location.reload();
      } catch (error) {
        toast(error.message, "error");
      }
    }
  });

  mountKrogerSettings(root);
}
