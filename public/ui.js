/** Petits outils d'affichage partagés. */
export const $ = (selector, root = document) => root.querySelector(selector);

class Html {
  constructor(text) {
    this.text = text;
  }
}
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function render(value) {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(render).join("");
  if (value === null || value === undefined || value === false) return "";
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** Gabarit HTML : toute valeur insérée est échappée, sauf si elle vient elle-même de `html`. */
export const html = (strings, ...values) =>
  new Html(strings.reduce((out, part, i) => out + render(values[i - 1]) + part));

export function mount(element, content) {
  element.innerHTML = render(content);
}

let toastTimer;
export function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 4000);
}

const dialog = $("#dialog");
let onClose;
export function openDialog(content, { closeOnBackdrop = true, onClose: callback } = {}) {
  closeDialog();
  mount(dialog, content);
  dialog.dataset.backdrop = closeOnBackdrop;
  onClose = callback;
  dialog.showModal();
  dialog.scrollTop = 0;
  return dialog;
}
export function closeDialog() {
  if (dialog.open) dialog.close();
  onClose?.();
  onClose = undefined;
}
// Cet événement arrive en différé : si une autre fenêtre s'est ouverte entre-temps, il ne la concerne pas.
dialog.addEventListener("close", () => dialog.open || closeDialog());
dialog.addEventListener("click", (event) => {
  if (event.target.closest("[data-close]") || (event.target === dialog && dialog.dataset.backdrop === "true")) closeDialog();
});

export const dialogHead = (title) => html`<div class="dialog-head">
  <h2 id="dialog-title">${title}</h2>
  <button type="button" class="close" data-close aria-label="Fermer">×</button>
</div>`;

/** Branche l'envoi d'un formulaire : bouton bloqué pendant l'envoi, erreur affichée dans `.error`. */
export function onSubmit(form, send) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", form);
    const error = $(".error", form);
    if (button.disabled) return;
    error.textContent = "";
    button.disabled = true;
    try {
      await send(new FormData(form));
    } catch (e) {
      error.textContent = e.message;
      error.scrollIntoView({ block: "nearest" });
    } finally {
      button.disabled = false;
    }
  });
}
