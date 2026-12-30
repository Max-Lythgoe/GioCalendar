import { api } from "./api.js";
import { emit } from "./bus.js";
import { icon } from "./icons.js";
import { state } from "./state.js";
import { closeModal, confirmDialog, emptyState, openModal, setButtonBusy, toast } from "./ui.js";
import { esc, pluralize } from "./utils.js";

/* ------------------------------------------------------------------- loading */

export async function loadPeople() {
  state.people = await api("/api/people");
}

/* ------------------------------------------------------------------- helpers */

export function initials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

export function personAvatarHtml(person, size = 24) {
  const color = /^#[0-9a-fA-F]{6}$/.test(person.color || "") ? person.color : "#665e52";
  const fontSize = Math.max(9, Math.round(size * 0.38));
  return `<span class="person-avatar" style="--person-color:${color};width:${size}px;height:${size}px;font-size:${fontSize}px" aria-hidden="true">${esc(initials(person.name))}</span>`;
}

/* -------------------------------------------------------------------- people */

export function renderPeopleView(container) {
  const people = [...state.people].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  let content = "";
  if (!people.length) {
    content = emptyState({
      iconName: "people",
      title: "No people yet",
      message: "Add friends, family, or anyone you want to remember alongside an event.",
      action: `<button class="btn btn-primary" type="button" data-add-person>${icon("plus", 15)} Add a person</button>`,
    });
  } else {
    content = `<div class="people-grid">${people
      .map(
        (person) => `<article class="person-card" data-person-id="${person.id}">
          ${personAvatarHtml(person, 42)}
          <div class="person-card-info">
            <div class="person-card-name">${esc(person.name)}</div>
            ${person.note ? `<div class="person-card-note">${esc(person.note)}</div>` : ""}
            <div class="person-card-meta">${
              person.eventCount ? esc(pluralize(person.eventCount, "event")) : "Not on any events yet"
            }</div>
          </div>
          <div class="person-card-actions">
            <button class="icon-btn sm" type="button" data-person-edit aria-label="Edit ${esc(person.name)}">${icon("edit", 15)}</button>
            <button class="icon-btn sm danger" type="button" data-person-delete aria-label="Remove ${esc(person.name)}">${icon("trash", 15)}</button>
          </div>
        </article>`,
      )
      .join("")}</div>`;
  }

  container.innerHTML = `
    <div class="page people-page">
      <div class="page-inner">
        <div class="page-intro">
          <div>
            <div class="page-heading">Contacts</div>
            <div class="page-subheading">Attach people to events for your own reference. No invites or notifications are sent.</div>
          </div>
          ${people.length ? `<button class="btn btn-secondary btn-sm" type="button" data-add-person>${icon("plus", 14)} Add person</button>` : ""}
        </div>
        ${content}
      </div>
    </div>`;

  const root = container.querySelector(".people-page");
  root.addEventListener("click", async (event) => {
    if (event.target.closest("[data-add-person]")) {
      openPersonForm();
      return;
    }
    const card = event.target.closest("[data-person-id]");
    if (!card) return;
    const person = state.people.find((item) => item.id === Number(card.dataset.personId));
    if (!person) return;
    if (event.target.closest("[data-person-edit]")) {
      openPersonForm(person);
    } else if (event.target.closest("[data-person-delete]")) {
      await deletePerson(person);
    }
  });
}

/* --------------------------------------------------------------- person form */

export function openPersonForm(person = null, { onSaved = null } = {}) {
  const editing = Boolean(person);
  openModal({
    title: editing ? "Edit person" : "Add a person",
    size: "sm",
    content: `
      <form id="person-form" class="form-stack" novalidate>
        <div class="field">
          <label class="field-label" for="person-name">Name</label>
          <input class="input" id="person-name" name="name" type="text" maxlength="120" placeholder="e.g. Alex" value="${esc(person?.name || "")}" autocomplete="off" required autofocus>
        </div>
        <div class="field">
          <label class="field-label" for="person-note">Note <span class="muted">(optional)</span></label>
          <input class="input" id="person-note" name="note" type="text" maxlength="500" placeholder="e.g. Movie buddy, neighbor, cousin…" value="${esc(person?.note || "")}" autocomplete="off">
        </div>
        <div id="person-error" class="form-inline-error hidden" role="alert"></div>
      </form>`,
    footer: `<button class="btn btn-ghost" type="button" data-modal-close>Cancel</button>
      <button class="btn btn-primary" type="submit" form="person-form" id="person-submit">${editing ? "Save changes" : "Add person"}</button>`,
    onMount(panel) {
      const form = panel.querySelector("#person-form");
      const errorBox = panel.querySelector("#person-error");
      form.addEventListener("input", () => errorBox.classList.add("hidden"));
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        errorBox.classList.add("hidden");
        const name = form.elements.name.value.trim();
        if (!name) {
          errorBox.textContent = "Please enter a name.";
          errorBox.classList.remove("hidden");
          form.elements.name.focus();
          return;
        }
        const payload = { name, note: form.elements.note.value.trim() };
        const button = panel.querySelector("#person-submit");
        setButtonBusy(button, true, editing ? "Saving…" : "Adding…");
        try {
          let saved;
          if (editing) {
            saved = await api(`/api/people/${person.id}`, { method: "PUT", body: payload });
            state.people = state.people.map((item) => (item.id === saved.id ? saved : item));
            toast("Person updated");
          } else {
            saved = await api("/api/people", { method: "POST", body: payload });
            state.people = [...state.people, saved];
            toast("Person added");
          }
          closeModal();
          if (typeof onSaved === "function") onSaved(saved);
          emit("render");
        } catch (error) {
          setButtonBusy(button, false);
          errorBox.textContent = error.message;
          errorBox.classList.remove("hidden");
        }
      });
    },
  });
}

async function deletePerson(person) {
  const confirmed = await confirmDialog({
    title: "Remove person?",
    message: `${person.name} will be removed from your contacts and detached from any events. The events themselves stay on your calendar.`,
    confirmText: "Remove person",
  });
  if (!confirmed) return;
  try {
    await api(`/api/people/${person.id}`, { method: "DELETE" });
    state.people = state.people.filter((item) => item.id !== person.id);
    toast("Person removed");
    emit("render");
  } catch (error) {
    toast(error.message, "error");
  }
}
