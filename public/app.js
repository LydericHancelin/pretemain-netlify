/** Démarrage, connexion et pages. L'adresse après « # » désigne la page affichée. */
import { api } from "./api.js";
import { editItem, showItems } from "./items.js";
import { $, closeDialog, html, mount, onSubmit, toast } from "./ui.js";

const root = $("#app");
let me = null;

const icon = (path) => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const PAGES = [
  { path: "", label: "Explorer", show: explore, icon: icon(html`<circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/>`) },
  { path: "ma-garde-robe", label: "Ma garde-robe", show: myWardrobe, icon: icon(html`<path d="M12 8a2.5 2.5 0 1 0-2.5-2.5M12 8v2l8.5 6a1.5 1.5 0 0 1-.9 2.7H4.4a1.5 1.5 0 0 1-.9-2.7L12 10"/>`) },
  { path: "garde-robes", label: "Garde-robes", show: wardrobes, icon: icon(html`<rect x="4" y="3" width="16" height="16" rx="2"/><path d="M12 3v16M9 10v2M15 10v2M7 19v2M17 19v2"/>`) },
  { path: "mes-prets", label: "Mes prêts", show: myLoans, icon: icon(html`<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>`) },
  { path: "compte", label: "Mon compte", show: account, icon: icon(html`<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.5-6.5 8-6.5s8 2.5 8 6.5"/>`) },
];
const brand = (tagline) => html`<a class="brand" href="#/"><img src="/icon.svg" alt=""><span><b>Prêtemain</b><small>${tagline}</small></span></a>`;

function show() {
  closeDialog();
  if (!me) return showAuth();
  const [path, id] = location.hash.replace(/^#\//, "").split("/");
  const page = PAGES.find((candidate) => candidate.path === path) ?? PAGES[0];
  document.title = `${page.label} · Prêtemain`;
  mount(root, html`<div class="shell">
    <header class="sidebar">${brand("Les objets circulent")}
      <nav class="nav" aria-label="Navigation principale">${PAGES.map((p) => html`<a href="#/${p.path}" ${p === page && html`aria-current="page"`}>${p.icon}${p.label}</a>`)}</nav>
    </header>
    <main class="content"></main>
  </div>`);
  scrollTo(0, 0);
  page.show($("main", root), id);
}

const pageHead = (title, subtitle, action) => html`<div class="pagehead"><div><h1>${title}</h1><p>${subtitle}</p></div>${action}</div>`;
const addButton = html`<button type="button" class="btn primary" data-add>+ Ajouter un objet</button>`;

/** Page composée d'un titre et d'une liste d'objets. */
function itemsPage(main, head, { ownerId, empty, canAdd }) {
  mount(main, html`${head}<div></div>`);
  let refresh = () => {};
  if (canAdd) main.addEventListener("click", (event) => event.target.closest("[data-add]") && editItem(null, () => refresh()));
  const list = main.lastElementChild;
  // La liste peut être rafraîchie même si un objet est ajouté avant la fin du premier chargement.
  const ready = showItems(list, { me, ownerId, empty });
  refresh = () => ready.then((reload) => reload());
}

function explore(main) {
  itemsPage(main, pageHead("Explorer", "Tous les objets de toutes les garde-robes.", addButton), {
    canAdd: true,
    empty: html`<div class="empty"><h2>Rien à explorer pour l'instant</h2><p>Ajoutez le premier objet : il sera visible par toutes les personnes inscrites.</p></div>`,
  });
}

function myWardrobe(main) {
  itemsPage(main, pageHead("Ma garde-robe", "Les autres membres peuvent voir ces objets, mais pas les modifier.", addButton), {
    ownerId: me.id,
    canAdd: true,
    empty: html`<div class="empty"><h2>Votre garde-robe est vide</h2><p>Une photo, une taille, et votre premier objet est en place.</p></div>`,
  });
}

async function wardrobes(main, id) {
  mount(main, html`<p class="loading" role="status">Chargement…</p>`);
  let list;
  try {
    ({ wardrobes: list } = await api("GET", "wardrobes"));
  } catch (error) {
    return mount(main, html`<p class="error" role="alert">${error.message}</p>`);
  }
  if (id) {
    const owner = list.find((wardrobe) => wardrobe.id === id);
    const back = html`<a class="back" href="#/garde-robes">← Toutes les garde-robes</a>`;
    if (!owner) return mount(main, html`${back}<div class="empty"><h2>Garde-robe introuvable</h2><p>Ce compte a peut-être été supprimé.</p></div>`);
    return itemsPage(main, html`${back}${pageHead(`Garde-robe de ${owner.username}`, "Vous pouvez consulter ces objets.")}`, {
      ownerId: id,
      empty: html`<div class="empty"><h2>Cette garde-robe est vide</h2><p>${owner.username} n'a pas encore ajouté d'objet.</p></div>`,
    });
  }
  const person = (w) => html`<li><a class="person" href="#/${w.id === me.id ? "ma-garde-robe" : `garde-robes/${w.id}`}">
    <span class="avatar" aria-hidden="true">${[...w.username][0].toUpperCase()}</span>
    <span><b>${w.username}${w.id === me.id && " (vous)"}</b><span class="small muted">${w.itemCount ? `${w.itemCount} objet${w.itemCount > 1 ? "s" : ""}, dont ${w.availableCount} disponible${w.availableCount > 1 ? "s" : ""}` : "Aucun objet"}</span></span></a></li>`;
  mount(main, html`${pageHead("Garde-robes", "Choisissez une personne pour voir ses objets.")}<ul class="people">${list.map(person)}</ul>`);
}


async function myLoans(main) {
  mount(main, html`<p class="loading" role="status">Chargement…</p>`);
  let exchanges;
  try {
    ({ exchanges } = await api("GET", "exchanges"));
  } catch (error) {
    return mount(main, html`<p class="error" role="alert">${error.message}</p>`);
  }
  const labels = { pending: "En attente", active: "En cours", declined: "Refusé / retiré", completed: "Terminé" };
  const render = () => mount(main, html`${pageHead("Mes prêts", "Demandes reçues, prêts en cours et historique.")}${exchanges.length ? html`<ul class="loan-list">${exchanges.map((exchange) => {
    const owner = exchange.ownerId === me.id;
    const other = owner ? exchange.recipientUsername : exchange.ownerUsername;
    const pending = exchange.status === "pending";
    const active = exchange.status === "active";
    return html`<li class="panel">
      <div class="loan-top"><h2>${exchange.itemName}</h2><span class="pill ${active ? "off" : ""}">${labels[exchange.status]}</span></div>
      <p>${owner ? "Destinataire" : "Propriétaire"} : <b>${other || "Compte supprimé"}</b></p>
      <p class="muted">Proposé le ${new Date(exchange.proposedAt).toLocaleDateString("fr-FR")}${exchange.dueDate ? " · Retour prévu le " + new Date(exchange.dueDate + "T12:00:00").toLocaleDateString("fr-FR") : ""}</p>
      ${exchange.note ? html`<p>${exchange.note}</p>` : ""}
      <div class="actions">
        ${pending && !owner && exchange.initiatorId !== me.id ? html`<button class="btn primary" data-action="accept" data-id="${exchange.id}">Accepter</button><button class="btn" data-action="decline" data-id="${exchange.id}">Refuser</button>` : ""}
        ${pending && exchange.initiatorId === me.id ? html`<button class="btn" data-action="decline" data-id="${exchange.id}">Retirer ma demande</button>` : ""}
        ${active && owner ? html`<button class="btn primary" data-action="return" data-id="${exchange.id}">Confirmer le retour</button>` : ""}
      </div>
    </li>`;
  })}</ul>` : html`<div class="empty"><h2>Aucun prêt pour le moment</h2><p>Vous retrouverez ici vos demandes et vos prêts en cours.</p></div>`}`);
  };
  render();
  main.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    button.disabled = true;
    try {
      await api("PATCH", `exchanges/${button.dataset.id}`, { action: button.dataset.action });
      toast(button.dataset.action === "accept" ? "Prêt accepté." : button.dataset.action === "return" ? "Retour confirmé." : "Demande refusée ou retirée.");
      ({ exchanges } = await api("GET", "exchanges"));
      render();
    } catch (error) { button.disabled = false; toast(error.message); }
  });
}

function account(main) {
  mount(main, html`${pageHead("Mon compte", `Votre pseudonyme : ${me.username}`)}
    <section class="panel"><h2>Vos données</h2>
      <p>Prêtemain conserve votre pseudonyme, une empreinte de votre mot de passe et vos objets. Aucun e-mail ni nom réel.</p>
      <button type="button" class="btn" data-logout>Se déconnecter</button></section>
    <section class="panel"><h2>Supprimer mon compte</h2>
      <p>Votre compte, vos objets et vos photos seront effacés définitivement.</p>
      <form><label class="field"><span>Confirmez avec votre mot de passe</span><input type="password" name="password" required autocomplete="current-password"></label>
        <p class="error" role="alert"></p>
        <div><button type="submit" class="btn danger">Supprimer définitivement mon compte</button></div></form></section>`);
  $("[data-logout]", main).addEventListener("click", async () => {
    try {
      await api("POST", "auth/logout");
      signOut();
    } catch (error) {
      toast(error.message);
    }
  });
  onSubmit($("form", main), async (data) => {
    await api("DELETE", "me", { password: data.get("password") });
    signOut();
    toast("Votre compte a été supprimé.");
  });
}

function signOut() {
  me = null;
  history.replaceState(null, "", "#/");
  show();
}

function showAuth(registering = false) {
  document.title = registering ? "Créer un compte · Prêtemain" : "Connexion · Prêtemain";
  mount(root, html`<main class="auth">
    <section class="auth-intro">${brand("Les objets circulent")}
      <div><h1>Votre garde‑robe, ouverte aux autres.</h1><p>Rangez vos vêtements et vos objets en photo, et voyez ce que les autres membres ont chez eux.</p></div></section>
    <form class="auth-form"><h2>${registering ? "Créer un compte" : "Se connecter"}</h2>
      <label class="field"><span>Pseudonyme</span><input name="username" required autocomplete="username" autocapitalize="none" spellcheck="false" ${registering && html`minlength="3" maxlength="40"`}>
        ${registering && html`<small>Visible par les autres membres. Évitez votre nom réel.</small>`}</label>
      <label class="field"><span>Mot de passe</span><input type="password" name="password" required maxlength="128" ${registering ? html`minlength="10" autocomplete="new-password"` : html`autocomplete="current-password"`}>
        ${registering && html`<small>10 caractères au minimum. Notez-le : sans e-mail, il ne peut pas être récupéré.</small>`}</label>
      <p class="error" role="alert"></p>
      <button type="submit" class="btn primary">${registering ? "Créer mon compte" : "Se connecter"}</button>
      <p class="muted">${registering ? "Déjà un compte ?" : "Pas encore de compte ?"} <button type="button" class="link" data-switch>${registering ? "Se connecter" : "Créer un compte"}</button></p>
    </form></main>`);
  $("[data-switch]", root).addEventListener("click", () => {
    showAuth(!registering);
    $("input[name=username]", root).focus();
  });
  onSubmit($("form", root), async (data) => {
    ({ user: me } = await api("POST", registering ? "auth/register" : "auth/login", Object.fromEntries(data)));
    show();
  });
}

document.addEventListener("session-expired", () => {
  if (!me) return;
  me = null;
  show();
  toast("Votre session a expiré. Reconnectez-vous.");
});
// Photo absente ou illisible : le fond neutre suffit, sans icône d'image cassée.
document.addEventListener("error", (event) => {
  if (!event.target.matches?.("img.photo")) return;
  const blank = document.createElement("span");
  blank.className = "photo";
  event.target.replaceWith(blank);
}, true);
addEventListener("hashchange", show);

try {
  ({ user: me } = await api("GET", "me"));
  show();
} catch (error) {
  mount(root, html`<p class="loading" role="alert">${error.message}</p>`);
}
