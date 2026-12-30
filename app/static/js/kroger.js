// Optional Kroger integration UI. Everything Kroger-specific for the frontend
// lives in this file and in static/kroger.css so the integration can be removed
// cleanly without touching the core calendar, planner, or settings code.

import { api } from "./api.js";
import { icon } from "./icons.js";
import { closeModal, confirmDialog, openModal, setButtonBusy, toast } from "./ui.js";
import { esc, formatQty, pluralize } from "./utils.js";

function formatMoney(value, fallback = "—") {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return `$${number.toFixed(2)}`;
}

function groceryQtyLabel(item) {
  const parts = [];
  if (item.quantity !== null && item.quantity !== undefined) parts.push(formatQty(item.quantity));
  if (item.unit) parts.push(item.unit);
  return parts.join(" ");
}

function shortDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function defaultRedirectValue() {
  return `${window.location.origin}/api/kroger/callback`;
}

function storesMarkup(local) {
  const results = local.storeResults || [];
  const selected = local.status?.store;
  const searchForm = `
    <form class="kroger-store-search" data-kroger-store-form novalidate>
      <input class="input input-sm" name="zip" type="text" inputmode="numeric" maxlength="10" placeholder="ZIP code" value="${esc(local.storeZip || "")}" aria-label="ZIP code to find Kroger stores" autocomplete="postal-code">
      <button class="btn btn-secondary btn-sm" type="submit" data-kroger-find-stores>${icon("search", 14)} Find stores</button>
    </form>`;
  const resultsList = results.length
    ? `<div class="kroger-store-results">${results
        .map(
          (store) => `<button class="kroger-store-result" type="button" data-kroger-store="${esc(store.locationId)}">
            <span class="kroger-store-result-name">${esc(store.name)}</span>
            <span class="kroger-store-result-address">${esc(store.address || store.locationId)}</span>
          </button>`,
        )
        .join("")}</div>`
    : local.storeSearchDone
      ? `<div class="kroger-inline-note">No stores found near ${esc(local.storeZip)}. Try another ZIP code.</div>`
      : `<div class="form-hint">Search by ZIP code to choose the store used for prices and availability.</div>`;
  return `
    <div class="kroger-block">
      <div class="setting-label">Preferred store</div>
      ${
        selected
          ? `<div class="kroger-store-card">
              <span class="kroger-store-icon">${icon("mapPin", 18)}</span>
              <div class="kroger-store-copy">
                <div class="kroger-store-name">${esc(selected.name)}</div>
                <div class="kroger-store-address">${esc(selected.address || selected.locationId)}</div>
                <div class="kroger-store-id">Location ID ${esc(selected.locationId)}</div>
              </div>
            </div>
            <div class="setting-help kroger-store-change-label">Search again to change your preferred store.</div>`
          : ""
      }
      ${searchForm}
      ${resultsList}
    </div>`;
}

function settingsCardMarkup(local) {
  const status = local.status;
  if (local.loading && !status) {
    return `<section class="settings-card kroger-settings-card">
      <div class="settings-card-head">
        <h2 class="settings-card-title">${icon("cart", 19)} Kroger</h2>
        <p class="settings-card-desc">Optional grocery integration.</p>
      </div>
      <div class="settings-card-body"><div class="form-hint">Loading Kroger settings…</div></div>
    </section>`;
  }
  const defaultRedirect = defaultRedirectValue();
  const redirectValue = status?.redirectUri || defaultRedirect;
  const credentialsSaved = Boolean(status?.credentialsSaved);
  const store = status?.store;
  const cartConnected = Boolean(status?.cartConnected);
  const modality = status?.cartModality === "DELIVERY" ? "DELIVERY" : "PICKUP";

  return `<section class="settings-card kroger-settings-card">
    <div class="settings-card-head">
      <h2 class="settings-card-title">${icon("cart", 19)} Kroger <span class="kroger-optional-badge">Optional</span></h2>
      <p class="settings-card-desc">Match grocery items to real products at your store, estimate prices, and optionally add them to your Kroger cart.</p>
    </div>
    <div class="settings-card-body">
      <div id="kroger-settings-error" class="form-inline-error${local.error ? "" : " hidden"}" role="alert">${esc(local.error || "")}</div>

      <div class="kroger-block">
        <div class="setting-label">API credentials</div>
        <p class="setting-help">Create an app in the <a class="detail-link" href="https://developer.kroger.com/api-products" target="_blank" rel="noopener noreferrer">Kroger developer portal</a> with the Products, Locations, and Cart APIs enabled. Register the redirect URI below, then paste the Client ID and secret here.</p>
        <div class="kroger-form-grid">
          <label class="field">
            <span class="field-label">Client ID</span>
            <input class="input" id="kroger-client-id" type="text" maxlength="200" value="${esc(status?.clientId || "")}" placeholder="Kroger Client ID" autocomplete="off" spellcheck="false">
          </label>
          <label class="field">
            <span class="field-label">Client secret</span>
            <input class="input" id="kroger-client-secret" type="password" maxlength="400" placeholder="${credentialsSaved ? "Saved — enter a new secret to replace" : "Kroger Client secret"}" autocomplete="new-password">
          </label>
          <label class="field kroger-redirect-field">
            <span class="field-label">Redirect URI</span>
            <input class="input" id="kroger-redirect-uri" type="url" maxlength="500" value="${esc(redirectValue)}" placeholder="${esc(defaultRedirect)}" autocomplete="off" spellcheck="false">
          </label>
        </div>
        <div class="kroger-actions">
          <button class="btn btn-secondary btn-sm" type="button" data-kroger-save-creds>Save credentials</button>
          <button class="btn btn-ghost btn-sm" type="button" data-kroger-copy-redirect>Copy redirect URI</button>
          ${credentialsSaved ? `<button class="btn btn-danger-soft btn-sm" type="button" data-kroger-remove>${icon("trash", 14)} Remove integration</button>` : ""}
        </div>
        <div class="form-hint">This must exactly match a redirect URI registered in your Kroger app (including <code>http</code> vs <code>https</code> and <code>localhost</code> vs <code>127.0.0.1</code>), or Kroger will reject account sign-in. Leave the secret blank when saving other changes to keep the saved one.</div>
      </div>

      ${
        credentialsSaved
          ? storesMarkup(local)
          : ""
      }

      ${
        credentialsSaved && store
          ? `<div class="kroger-block">
              <div class="setting-label">Kroger account cart</div>
              <p class="setting-help">Needed only for <strong>Add to cart</strong>. Kroger asks for your permission once; the Cart API and <code>cart.basic:write</code> scope must be enabled on your Kroger app. If Kroger reports a <code>redirect_uri</code> mismatch, register the Redirect URI above in your Kroger app first. Without an account connection you can still match products and see price estimates.</p>
              ${
                cartConnected
                  ? `<div class="kroger-account-row">
                      <span class="badge accent">${icon("check", 13)} Account connected${status?.cartConnectedAt ? ` · ${esc(shortDate(status.cartConnectedAt))}` : ""}</span>
                      <button class="btn btn-secondary btn-sm" type="button" data-kroger-disconnect>Disconnect</button>
                    </div>`
                  : `<div class="kroger-account-row">
                      <span class="badge">${icon("info", 13)} Not connected</span>
                      <button class="btn btn-secondary btn-sm" type="button" data-kroger-connect>${icon("external", 14)} Connect Kroger account</button>
                    </div>`
              }
              <div class="setting-row kroger-modality-row">
                <div>
                  <div class="setting-label">Cart fulfillment</div>
                  <div class="setting-help">Used when adding matched items to your Kroger cart.</div>
                </div>
                <div class="choice-toggle" role="group" aria-label="Kroger cart fulfillment">
                  <button type="button" data-kroger-modality="PICKUP" class="${modality === "PICKUP" ? "active" : ""}">Pickup</button>
                  <button type="button" data-kroger-modality="DELIVERY" class="${modality === "DELIVERY" ? "active" : ""}">Delivery</button>
                </div>
              </div>
            </div>`
          : ""
      }
    </div>
  </section>`;
}

export function consumeKrogerReturn() {
  const params = new URLSearchParams(window.location.search);
  const kroger = params.get("kroger");
  if (!kroger) return false;
  const message = params.get("message");
  params.delete("kroger");
  params.delete("message");
  const search = params.toString();
  window.history.replaceState({}, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
  if (kroger === "connected") toast("Kroger account connected");
  else if (kroger === "error") toast(message || "Kroger connection failed.", "error");
  return true;
}

export async function mountKrogerSettings(root) {
  const holder = root?.querySelector("#kroger-settings-root");
  if (!holder) return;

  const local = {
    loading: true,
    status: null,
    error: "",
    storeResults: [],
    storeSearchDone: false,
    storeZip: "",
  };
  let pending = "";

  const render = () => {
    if (!document.body.contains(holder)) return;
    holder.innerHTML = settingsCardMarkup(local);
  };

  const setError = (message) => {
    local.error = message || "";
    const box = holder.querySelector("#kroger-settings-error");
    if (box) {
      box.textContent = local.error;
      box.classList.toggle("hidden", !local.error);
    }
    if (local.error) toast(local.error, "error");
  };

  const loadStatus = async () => {
    try {
      local.status = await api("/api/kroger/status");
      local.error = "";
    } catch (error) {
      local.error = error.message;
    } finally {
      local.loading = false;
      render();
    }
  };

  holder.addEventListener("click", async (event) => {
    if (pending) return;
    const saveButton = event.target.closest("[data-kroger-save-creds]");
    if (saveButton) {
      const clientId = holder.querySelector("#kroger-client-id")?.value.trim() || "";
      const clientSecret = holder.querySelector("#kroger-client-secret")?.value.trim() || "";
      const redirectUri = holder.querySelector("#kroger-redirect-uri")?.value.trim() || "";
      if (!clientId) {
        setError("Enter your Kroger Client ID.");
        return;
      }
      if (!clientSecret && !local.status?.hasClientSecret) {
        setError("Enter your Kroger Client secret.");
        return;
      }
      pending = "save";
      setButtonBusy(saveButton, true, "Saving…");
      try {
        local.status = await api("/api/kroger/config", {
          method: "PUT",
          body: { clientId, clientSecret, redirectUri },
        });
        local.error = "";
        local.storeResults = [];
        local.storeSearchDone = false;
        toast("Kroger credentials saved");
        pending = "";
        render();
      } catch (error) {
        pending = "";
        setButtonBusy(saveButton, false);
        setError(error.message);
      }
      return;
    }

    if (event.target.closest("[data-kroger-copy-redirect]")) {
      const value = holder.querySelector("#kroger-redirect-uri")?.value.trim() || defaultRedirectValue();
      try {
        await navigator.clipboard.writeText(value);
        toast("Redirect URI copied");
      } catch (error) {
        const input = holder.querySelector("#kroger-redirect-uri");
        input?.focus();
        input?.select();
        toast("Copy the selected redirect URI", "info");
      }
      return;
    }

    if (event.target.closest("[data-kroger-remove]")) {
      const confirmed = await confirmDialog({
        title: "Remove Kroger integration?",
        message: "This clears your Kroger credentials, store, account connection, and matched products from GioCalendar. Your grocery list stays untouched.",
        confirmText: "Remove integration",
        danger: true,
      });
      if (!confirmed) return;
      pending = "remove";
      try {
        local.status = await api("/api/kroger/config", { method: "DELETE" });
        local.storeResults = [];
        local.storeSearchDone = false;
        local.storeZip = "";
        local.error = "";
        toast("Kroger integration removed");
      } catch (error) {
        toast(error.message, "error");
      } finally {
        pending = "";
        render();
      }
      return;
    }

    const storeResult = event.target.closest("[data-kroger-store]");
    if (storeResult) {
      pending = "store";
      setButtonBusy(storeResult, true, "Selecting…");
      try {
        local.status = await api("/api/kroger/store", {
          method: "POST",
          body: { locationId: storeResult.dataset.krogerStore },
        });
        local.storeResults = [];
        local.storeSearchDone = false;
        local.error = "";
        toast("Preferred store saved");
      } catch (error) {
        setError(error.message);
      } finally {
        pending = "";
        render();
      }
      return;
    }

    if (event.target.closest("[data-kroger-connect]")) {
      const button = event.target.closest("[data-kroger-connect]");
      pending = "connect";
      setButtonBusy(button, true, "Opening Kroger…");
      try {
        const data = await api("/api/kroger/auth/url", { method: "POST" });
        if (!data?.url) throw new Error("Kroger authorization URL was missing.");
        window.location.href = data.url;
      } catch (error) {
        pending = "";
        setButtonBusy(button, false);
        setError(error.message);
      }
      return;
    }

    if (event.target.closest("[data-kroger-disconnect]")) {
      const confirmed = await confirmDialog({
        title: "Disconnect Kroger account?",
        message: "You can still match products and see estimates, but Add to cart will be unavailable until you reconnect.",
        confirmText: "Disconnect",
        danger: false,
      });
      if (!confirmed) return;
      pending = "disconnect";
      try {
        local.status = await api("/api/kroger/cart", { method: "DELETE" });
        local.error = "";
        toast("Kroger account disconnected");
      } catch (error) {
        toast(error.message, "error");
      } finally {
        pending = "";
        render();
      }
      return;
    }

    const modalityButton = event.target.closest("[data-kroger-modality]");
    if (modalityButton) {
      const value = modalityButton.dataset.krogerModality;
      if (value === local.status?.cartModality) return;
      pending = "modality";
      try {
        local.status = await api("/api/kroger/config", {
          method: "PUT",
          body: { cartModality: value },
        });
        local.error = "";
        toast(`Cart fulfillment set to ${value === "DELIVERY" ? "delivery" : "pickup"}`);
      } catch (error) {
        toast(error.message, "error");
      } finally {
        pending = "";
        render();
      }
    }
  });

  holder.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-kroger-store-form]");
    if (!form) return;
    event.preventDefault();
    if (pending) return;
    const zip = form.elements.zip.value.trim();
    local.storeZip = zip;
    if (!/^\d{5}(-\d{4})?$/.test(zip)) {
      setError("Enter a 5-digit US ZIP code.");
      return;
    }
    const button = form.querySelector("[data-kroger-find-stores]");
    pending = "find";
    setButtonBusy(button, true, "Searching…");
    try {
      const data = await api("/api/kroger/stores/search", { method: "POST", body: { zip } });
      local.storeResults = Array.isArray(data?.stores) ? data.stores : [];
      local.storeSearchDone = true;
      local.error = "";
    } catch (error) {
      local.storeResults = [];
      local.storeSearchDone = false;
      setError(error.message);
    } finally {
      pending = "";
      render();
    }
  });

  await loadStatus();
}

/* ----------------------------------------------------- grocery price panel */

function matchRowMarkup(row) {
  const { item, match } = row;
  const qty = groceryQtyLabel(item);
  const grocery = `<div class="kroger-row-grocery">
    <span class="kroger-row-name">${esc(item.name)}</span>
    ${qty ? `<span class="kroger-row-qty">${esc(qty)}</span>` : ""}
  </div>`;

  if (!match) {
    return `<div class="kroger-row unmatched" data-kroger-item-id="${item.id}">
      ${grocery}
      <div class="kroger-row-product"><span class="kroger-row-meta">No Kroger match yet</span></div>
      <div class="kroger-row-price"></div>
      <div class="kroger-row-actions">
        <button class="btn btn-ghost btn-sm" type="button" data-kroger-change>${icon("search", 14)} Find product</button>
      </div>
    </div>`;
  }

  const regular = Number(match.regularPrice);
  const promo = Number(match.promoPrice);
  const hasPromo = Number.isFinite(promo) && promo > 0;
  const hasRegular = Number.isFinite(regular) && regular > 0;
  const priceHtml = hasPromo
    ? `<span class="kroger-price kroger-price-sale">${formatMoney(promo)}</span>${hasRegular ? `<span class="kroger-price-regular">${formatMoney(regular)}</span>` : ""}`
    : hasRegular
      ? `<span class="kroger-price">${formatMoney(regular)}</span>`
      : `<span class="kroger-price kroger-price-unknown">Price n/a</span>`;
  const meta = [];
  if (match.size) meta.push(match.size);
  meta.push(`Est. ${pluralize(match.packages || 1, "package")}`);
  if (match.aisle) meta.push(match.aisle);
  if (match.manual) meta.push("Manual pick");
  const outOfStock = match.stockLevel === "TEMPORARILY_OUT_OF_STOCK";
  const title = match.productPageUrl
    ? `<a class="kroger-product-link" href="${esc(match.productPageUrl)}" target="_blank" rel="noopener noreferrer">${esc(match.description)}</a>`
    : `<span class="kroger-product-link">${esc(match.description)}</span>`;
  return `<div class="kroger-row" data-kroger-item-id="${item.id}">
    ${grocery}
    <div class="kroger-row-product">
      ${title}
      <span class="kroger-row-meta">${esc(meta.join(" · "))}${outOfStock ? ` · <span class="kroger-stock-warning">Out of stock</span>` : ""}</span>
    </div>
    <div class="kroger-row-price">
      <div class="kroger-row-price-main">${priceHtml}</div>
      <div class="kroger-row-total">${match.lineTotal !== null && match.lineTotal !== undefined ? `Est. ${formatMoney(match.lineTotal)}` : "No estimate"}</div>
    </div>
    <div class="kroger-row-actions">
      <button class="icon-btn sm" type="button" data-kroger-change aria-label="Change Kroger product for ${esc(item.name)}">${icon("search", 15)}</button>
      <button class="icon-btn sm danger" type="button" data-kroger-unmatch aria-label="Remove Kroger match for ${esc(item.name)}">${icon("x", 15)}</button>
    </div>
  </div>`;
}

function panelMarkup(bundle, pending) {
  if (!bundle?.status?.configured) return "";
  const status = bundle.status;
  const rows = Array.isArray(bundle.rows) ? bundle.rows : [];
  const matched = Number(bundle.matchedCount || 0);
  const unmatched = Number(bundle.unmatchedCount || 0);
  const hasRows = rows.length > 0;
  const busy = Boolean(pending);
  const canAddToCart = matched > 0 && status.cartConnected;
  const syncLabel = !bundle.lastMatchedAt
    ? "Match with Kroger"
    : unmatched > 0
      ? "Match new items"
      : "Refresh prices";
  return `<section class="kroger-panel" aria-label="Kroger prices">
    <div class="kroger-panel-head">
      <div class="kroger-panel-identity">
        <span class="kroger-panel-icon">${icon("cart", 18)}</span>
        <div class="kroger-panel-titles">
          <div class="kroger-panel-title">Kroger prices <span class="kroger-panel-store">${esc(status.store?.name || "Preferred store")}</span></div>
          <div class="kroger-panel-sub">${esc(status.store?.address || status.store?.locationId || "")}</div>
        </div>
      </div>
      <div class="kroger-panel-actions">
        ${
          hasRows
            ? `<button class="btn btn-secondary btn-sm" type="button" data-kroger-sync ${busy ? "disabled" : ""}>${icon("refresh", 14)} ${esc(syncLabel)}</button>`
            : ""
        }
        ${
          canAddToCart
            ? `<button class="btn btn-primary btn-sm" type="button" data-kroger-add-cart ${busy ? "disabled" : ""}>${icon("cart", 14)} Add ${matched} to cart</button>`
            : ""
        }
      </div>
    </div>
    <div class="kroger-panel-summary">
      <span class="kroger-estimate">${matched ? `Est. total <strong>${formatMoney(bundle.estimateTotal)}</strong>` : "No price estimate yet"}</span>
      ${hasRows ? `<span class="kroger-counts">${pluralize(matched, "item")} matched${unmatched ? ` · ${unmatched} unmatched` : ""}</span>` : ""}
      ${
        matched && !status.cartConnected
          ? `<span class="kroger-connect-note">${icon("info", 13)} Connect your Kroger account in Settings to add to cart.</span>`
          : ""
      }
    </div>
    ${
      hasRows
        ? `<div class="kroger-rows">${rows.map(matchRowMarkup).join("")}</div>`
        : `<div class="kroger-empty">Add grocery items to match them with products at your preferred store.</div>`
    }
    <div class="kroger-panel-foot">
      <span>Estimates use prices at your selected store and may differ at checkout.</span>
      ${status.cartConnected ? `<span>Cart fulfillment: ${status.cartModality === "DELIVERY" ? "Delivery" : "Pickup"}</span>` : ""}
    </div>
  </section>`;
}

function openProductPicker(row, onSelected) {
  const item = row.item;
  let products = [];
  let query = item.name || "";
  openModal({
    title: `Match ${item.name}`,
    size: "md",
    content: `
      <form class="kroger-product-search" data-kroger-product-form novalidate>
        <div class="search-box">
          ${icon("search", 16)}
          <input class="input" id="kroger-product-q" type="search" placeholder="Search Kroger products…" value="${esc(query)}" autocomplete="off" aria-label="Search Kroger products">
        </div>
        <button class="btn btn-primary" type="submit" data-kroger-product-go>Search</button>
      </form>
      <div class="form-inline-error hidden" id="kroger-product-error" role="alert"></div>
      <div id="kroger-product-results" class="kroger-product-results"></div>`,
    footer: `<button class="btn btn-ghost" type="button" data-modal-close>Close</button>`,
    onMount(panel) {
      const form = panel.querySelector("[data-kroger-product-form]");
      const input = panel.querySelector("#kroger-product-q");
      const resultsEl = panel.querySelector("#kroger-product-results");
      const errorEl = panel.querySelector("#kroger-product-error");

      const setError = (message) => {
        errorEl.textContent = message || "";
        errorEl.classList.toggle("hidden", !message);
      };

      const renderProducts = () => {
        if (!products.length) {
          resultsEl.innerHTML = `<div class="kroger-inline-note">No products found. Try a shorter or more general search.</div>`;
          return;
        }
        resultsEl.innerHTML = products
          .map((product, index) => {
            const regular = Number(product.regularPrice);
            const promo = Number(product.promoPrice);
            const hasPromo = Number.isFinite(promo) && promo > 0;
            const hasRegular = Number.isFinite(regular) && regular > 0;
            const priceHtml = hasPromo
              ? `<span class="kroger-price kroger-price-sale">${formatMoney(promo)}</span>${hasRegular ? `<span class="kroger-price-regular">${formatMoney(regular)}</span>` : ""}`
              : hasRegular
                ? `<span class="kroger-price">${formatMoney(regular)}</span>`
                : `<span class="kroger-price kroger-price-unknown">Price n/a</span>`;
            const outOfStock = product.stockLevel === "TEMPORARILY_OUT_OF_STOCK";
            return `<button class="kroger-product-result" type="button" data-kroger-product-index="${index}">
              <span class="kroger-product-result-main">
                <span class="kroger-product-result-name">${esc(product.description)}</span>
                <span class="kroger-product-result-meta">${esc([product.size, product.aisle, outOfStock ? "Out of stock" : ""].filter(Boolean).join(" · "))}</span>
              </span>
              <span class="kroger-product-result-price">
                ${priceHtml}
                ${product.lineTotal !== null && product.lineTotal !== undefined ? `<span class="kroger-row-total">Est. ${formatMoney(product.lineTotal)}</span>` : ""}
              </span>
            </button>`;
          })
          .join("");
      };

      const runSearch = async () => {
        query = input.value.trim();
        if (query.length < 3) {
          setError("Enter at least 3 characters.");
          input.focus();
          return;
        }
        setError("");
        const button = form.querySelector("[data-kroger-product-go]");
        setButtonBusy(button, true, "Searching…");
        resultsEl.innerHTML = `<div class="kroger-inline-note">Searching Kroger products…</div>`;
        try {
          const data = await api(
            `/api/kroger/products?q=${encodeURIComponent(query)}&groceryItemId=${encodeURIComponent(item.id)}`,
          );
          products = Array.isArray(data?.products) ? data.products : [];
          renderProducts();
        } catch (error) {
          products = [];
          resultsEl.innerHTML = "";
          setError(error.message);
        } finally {
          setButtonBusy(button, false);
        }
      };

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        runSearch();
      });

      resultsEl.addEventListener("click", async (event) => {
        const button = event.target.closest("[data-kroger-product-index]");
        if (!button) return;
        const product = products[Number(button.dataset.krogerProductIndex)];
        if (!product) return;
        setButtonBusy(button, true, "Saving…");
        try {
          const next = await api(`/api/kroger/matches/${item.id}`, {
            method: "POST",
            body: { upc: product.upc },
          });
          closeModal();
          if (typeof onSelected === "function") onSelected(next);
          toast("Kroger product matched");
        } catch (error) {
          setButtonBusy(button, false);
          setError(error.message);
        }
      });

      runSearch();
    },
  });
}

export async function mountKrogerGrocery(root) {
  const holder = root?.querySelector("#kroger-grocery-root");
  if (!holder) return;

  let bundle = null;
  let loading = true;
  let error = "";
  let pending = "";

  const render = () => {
    if (!document.body.contains(holder)) return;
    if (loading && !bundle) {
      holder.innerHTML = "";
      return;
    }
    if (error && !bundle?.status?.configured) {
      holder.innerHTML = "";
      return;
    }
    holder.innerHTML = panelMarkup(bundle, pending);
  };

  const load = async () => {
    try {
      bundle = await api("/api/kroger/grocery");
      error = "";
    } catch (err) {
      error = err.message;
    } finally {
      loading = false;
      render();
    }
  };

  const showError = (message) => {
    if (message) toast(message, "error");
  };

  holder.addEventListener("click", async (event) => {
    if (pending) return;
    const syncButton = event.target.closest("[data-kroger-sync]");
    if (syncButton) {
      const refresh = Boolean(bundle?.lastMatchedAt);
      pending = "sync";
      setButtonBusy(syncButton, true, "Matching…");
      try {
        bundle = await api("/api/kroger/matches/sync", { method: "POST", body: { refresh } });
        if (bundle?.matchedCount) {
          toast(`Matched ${pluralize(bundle.matchedCount, "item")}${bundle.unmatchedCount ? ` · ${bundle.unmatchedCount} unmatched` : ""}`);
        } else {
          toast("No Kroger matches found", "info");
        }
      } catch (err) {
        pending = "";
        setButtonBusy(syncButton, false);
        showError(err.message);
        return;
      }
      pending = "";
      render();
      return;
    }

    const addButton = event.target.closest("[data-kroger-add-cart]");
    if (addButton) {
      pending = "cart";
      setButtonBusy(addButton, true, "Adding…");
      try {
        const result = await api("/api/kroger/cart/add", { method: "POST", body: {} });
        if (result?.state) bundle = result.state;
        toast(`Added ${pluralize(result?.added || 0, "item")} to your Kroger cart`);
      } catch (err) {
        pending = "";
        setButtonBusy(addButton, false);
        showError(err.message);
        return;
      }
      pending = "";
      render();
      return;
    }

    const rowEl = event.target.closest("[data-kroger-item-id]");
    if (!rowEl) return;
    const itemId = Number(rowEl.dataset.krogerItemId);
    const row = (bundle?.rows || []).find((entry) => Number(entry.item?.id) === itemId);
    if (!row) return;

    if (event.target.closest("[data-kroger-change]")) {
      openProductPicker(row, (next) => {
        bundle = next;
        pending = "";
        render();
      });
      return;
    }

    if (event.target.closest("[data-kroger-unmatch]")) {
      pending = "unmatch";
      try {
        bundle = await api(`/api/kroger/matches/${itemId}`, { method: "DELETE" });
        toast("Kroger match removed");
      } catch (err) {
        showError(err.message);
      } finally {
        pending = "";
        render();
      }
    }
  });

  await load();
}
