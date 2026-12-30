import { icon } from "./icons.js";
import { esc } from "./utils.js";

let activeModal = null;

function focusableElements(container) {
  return [...container.querySelectorAll(
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((el) => el.offsetParent !== null);
}

function attachSheetDrag(panel, backdrop) {
  let drag = null;

  const onPointerDown = (event) => {
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target.closest("button, a, input, select, textarea, [data-modal-close]")) return;
    const rect = panel.getBoundingClientRect();
    if (event.clientY - rect.top > 78) return;
    drag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      lastTime: performance.now(),
      dy: 0,
      velocity: 0,
    };
    panel.classList.add("is-dragging");
    panel.style.transition = "none";
    try {
      panel.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture may be unavailable */
    }
    event.preventDefault();
  };

  const onPointerMove = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const now = performance.now();
    const rawDy = event.clientY - drag.startY;
    const dy = rawDy > 0 ? rawDy : rawDy * 0.08;
    drag.velocity = ((event.clientY - drag.lastY) / Math.max(now - drag.lastTime, 8)) * 1000;
    drag.lastY = event.clientY;
    drag.lastTime = now;
    drag.dy = dy;
    panel.style.transform = `translate3d(0, ${dy}px, 0)`;
    const progress = Math.min(1, Math.max(0, dy / Math.max(panel.offsetHeight, 1)));
    backdrop.style.opacity = String(1 - progress * 0.75);
    panel.style.opacity = String(1 - progress * 0.12);
  };

  const finishDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { dy, velocity, pointerId } = drag;
    const cancelled = event.type === "pointercancel";
    const rested = performance.now() - drag.lastTime > 60;
    const releaseVelocity = cancelled || rested ? 0 : velocity;
    drag = null;
    panel.classList.remove("is-dragging");
    try {
      panel.releasePointerCapture(pointerId);
    } catch {
      /* ignore */
    }
    backdrop.style.opacity = "";
    panel.style.opacity = "";
    const height = panel.offsetHeight || window.innerHeight;
    const threshold = Math.min(140, Math.max(72, height * 0.28));
    const shouldClose = !cancelled && (dy > threshold || (releaseVelocity > 650 && dy > 28));
    if (shouldClose) {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reducedMotion) {
        panel.style.transition = "";
        panel.style.transform = "";
        closeModal();
        return;
      }
      panel.style.transition = "transform 0.22s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.22s ease";
      requestAnimationFrame(() => {
        panel.style.transform = "translate3d(0, 100%, 0)";
        panel.style.opacity = "0";
        backdrop.style.opacity = "0";
      });
      window.setTimeout(() => {
        panel.style.transition = "";
        panel.style.transform = "";
        panel.style.opacity = "";
        backdrop.style.opacity = "";
        closeModal();
      }, 210);
      return;
    }
    panel.style.transition = "";
    requestAnimationFrame(() => {
      panel.style.transform = "";
    });
  };

  panel.addEventListener("pointerdown", onPointerDown);
  panel.addEventListener("pointermove", onPointerMove);
  panel.addEventListener("pointerup", finishDrag);
  panel.addEventListener("pointercancel", finishDrag);
}

document.addEventListener("keydown", (event) => {
  if (!activeModal) return;
  if (event.key === "Escape" && activeModal.dismissible) {
    try {
      if (document.querySelector("select:open")) return;
    } catch {
      /* :open is not supported in this browser */
    }
    event.preventDefault();
    closeModal();
    return;
  }
  if (event.key === "Tab") {
    const items = focusableElements(activeModal.panel);
    if (!items.length) {
      event.preventDefault();
      activeModal.panel.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === activeModal.panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

export function openModal({
  title = "",
  content = "",
  footer = "",
  size = "md",
  onMount = null,
  onClose = null,
  dismissible = true,
  className = "",
}) {
  if (activeModal) closeModal();
  const root = document.getElementById("modal-root");
  const previousFocus = document.activeElement;
  const footerMarkup = footer
    ? /^\s*<div class="modal-foot\b/.test(footer)
      ? footer
      : `<div class="modal-foot">${footer}</div>`
    : "";
  root.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop>
      <div class="modal-panel modal-${size} ${className}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
        <div class="modal-head">
          <h2 class="modal-title" id="modal-title">${esc(title)}</h2>
          ${
            dismissible
              ? `<button class="icon-btn modal-close" type="button" data-modal-close aria-label="Close dialog">${icon("x", 19)}</button>`
              : ""
          }
        </div>
        <div class="modal-body">${content}</div>
        ${footerMarkup}
      </div>
    </div>`;

  const backdrop = root.querySelector("[data-modal-backdrop]");
  const panel = root.querySelector(".modal-panel");
  const modal = { root, panel, onClose, dismissible, previousFocus };
  activeModal = modal;

  backdrop.addEventListener("mousedown", (event) => {
    if (event.target === backdrop && dismissible) closeModal();
  });
  root.querySelectorAll("[data-modal-close]").forEach((button) => {
    button.addEventListener("click", () => closeModal());
  });
  attachSheetDrag(panel, backdrop);

  if (onMount) onMount(panel, modal);

  requestAnimationFrame(() => {
    backdrop.classList.add("is-open");
  });
  window.setTimeout(() => {
    if (activeModal !== modal) return;
    const target =
      panel.querySelector("[autofocus]") ||
      panel.querySelector(".modal-body input:not([type=hidden]), .modal-body select, .modal-body textarea") ||
      panel;
    if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
  }, 40);
}

export function closeModal() {
  if (!activeModal) return;
  const modal = activeModal;
  activeModal = null;
  const backdrop = modal.root.querySelector("[data-modal-backdrop]");
  try {
    if (modal.onClose) modal.onClose();
  } catch (error) {
    console.error(error);
  }
  const clear = () => {
    if (backdrop && modal.root.querySelector("[data-modal-backdrop]") === backdrop) {
      modal.root.innerHTML = "";
    }
  };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (backdrop && !reducedMotion) {
    backdrop.classList.remove("is-open");
    backdrop.classList.add("is-closing");
    window.setTimeout(clear, 160);
  } else {
    clear();
  }
  if (!activeModal && modal.previousFocus && document.contains(modal.previousFocus)) {
    try {
      modal.previousFocus.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
}

export function confirmDialog({
  title = "Are you sure?",
  message = "",
  confirmText = "Confirm",
  cancelText = "Cancel",
  danger = true,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title,
      size: "sm",
      content: `
        <div class="confirm-body">
          <span class="confirm-icon ${danger ? "danger" : "info"}">${icon(danger ? "alert" : "info", 22)}</span>
          <p>${esc(message)}</p>
        </div>`,
      footer: `
        <button class="btn btn-ghost" type="button" data-confirm-cancel>${esc(cancelText)}</button>
        <button class="btn ${danger ? "btn-danger" : "btn-primary"}" type="button" data-confirm-ok>${esc(confirmText)}</button>`,
      onMount(panel) {
        panel.querySelector("[data-confirm-cancel]").addEventListener("click", () => {
          finish(false);
          closeModal();
        });
        panel.querySelector("[data-confirm-ok]").addEventListener("click", () => {
          finish(true);
          closeModal();
        });
      },
      onClose() {
        finish(false);
      },
    });
  });
}

export function toast(message, type = "success") {
  const root = document.getElementById("toast-root");
  if (!root) return;
  while (root.children.length >= 4) root.firstElementChild.remove();
  const iconName = type === "error" ? "alert" : type === "info" ? "info" : "check";
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  el.innerHTML = `<span class="toast-icon">${icon(iconName, 17)}</span><span class="toast-message"></span>`;
  el.querySelector(".toast-message").textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add("is-visible"));
  const timeout = type === "error" ? 5200 : 3400;
  window.setTimeout(() => {
    el.classList.remove("is-visible");
    el.classList.add("is-leaving");
    window.setTimeout(() => el.remove(), 260);
  }, timeout);
}

export function setButtonBusy(button, busy, label = "Working…") {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add("is-busy");
    button.innerHTML = `<span class="btn-spinner" aria-hidden="true"></span><span>${esc(label)}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove("is-busy");
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

export function spinnerHtml(label = "") {
  return `<span class="btn-spinner" aria-hidden="true"></span>${label ? `<span>${esc(label)}</span>` : ""}`;
}

export function emptyState({ iconName = "inbox", title, message = "", action = "" }) {
  return `
    <div class="empty-state">
      <span class="empty-icon">${icon(iconName, 26)}</span>
      <h3>${esc(title)}</h3>
      ${message ? `<p>${esc(message)}</p>` : ""}
      ${action}
    </div>`;
}
