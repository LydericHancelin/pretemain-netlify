/** Rubrique « Mes prêts », demande et proposition de prêt. */
import { api } from "./api.js";
import { $, closeDialog, dialogHead, html, mount, onSubmit, openDialog, toast } from "./ui.js";

const person = (name) => name ?? "Compte supprimé";
const day = (date) => new Date(date).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
const awaitsMe = (loan, me) => loan.status === "pending" && loan.initiatorId !== me.id;

/** Nombre de demandes attendant une réponse, affiché dans le menu. */
function drawBadge(loans, me) {
  const badge = $("#loans-badge");
  if (!badge) return;
  const waiting = loans.filter((loan) => awaitsMe(loan, me)).length;
  badge.hidden = !waiting;
  mount(badge, html`${waiting}<span class="sr-only"> en attente de votre réponse</span>`);
}
export const refreshBadge = (me) =>
  api("GET", "loans").then(({ loans }) => drawBadge(loans, me), () => {});

const DONE = {
  accept: "Prêt accepté.",
  decline: "Demande refusée.",
  withdraw: "Demande annulée.",
  return: "Retour confirmé : le prêt est terminé.",
};
const button = (loan, action, label, style) =>
  html`<button type="button" class="btn ${style}" data-loan="${loan.id}" data-action="${action}">${label}</button>`;

function row(loan, me) {
  const lending = loan.ownerId === me.id;
  const other = person(lending ? loan.borrower : loan.owner);
  let text;
  let actions;
  if (awaitsMe(loan, me)) {
    text = `${other} ${lending ? "souhaite emprunter cet objet" : "vous propose de vous prêter cet objet"}, le ${day(loan.proposedAt)}`;
    actions = [button(loan, "decline", "Refuser"), button(loan, "accept", "Accepter", "primary")];
  } else if (loan.status === "pending") {
    text = `${lending ? `Prêt proposé à ${other}` : `Demandé à ${other}`}, le ${day(loan.proposedAt)}`;
    actions = button(loan, "withdraw", "Annuler");
  } else if (loan.status === "active") {
    text = `${lending ? "Prêté à" : "Emprunté à"} ${other} depuis le ${day(loan.startedAt)}`;
    actions = lending && button(loan, "return", "Confirmer le retour", "primary");
  } else {
    const end =
      loan.status === "completed" ? `terminé le ${day(loan.endedAt)}` : `${loan.withdrawn ? "annulé" : "refusé"} le ${day(loan.respondedAt)}`;
    text = `${lending ? `Prêt à ${other}` : `Emprunt à ${other}`}, ${end}`;
  }
  return html`<li class="loan"><div><b>${loan.itemName}</b><span class="small muted">${text}</span></div>${actions && html`<div class="loan-actions">${actions}</div>`}</li>`;
}

export async function showLoans(root, me) {
  let loans;
  try {
    ({ loans } = await api("GET", "loans"));
  } catch (error) {
    return mount(root, html`<p class="error" role="alert">${error.message}</p>`);
  }
  drawBadge(loans, me);
  const section = (title, empty, keep) => {
    const rows = loans.filter(keep);
    return html`<section class="loans"><h2>${title}</h2>
      ${rows.length ? html`<ul>${rows.map((loan) => row(loan, me))}</ul>` : html`<p class="muted">${empty}</p>`}</section>`;
  };
  const active = (loan) => loan.status === "active";
  mount(root, html`
    ${section("Demandes reçues", "Aucune demande en attente de votre réponse.", (l) => awaitsMe(l, me))}
    ${section("Demandes envoyées", "Aucune demande en attente de réponse.", (l) => l.status === "pending" && !awaitsMe(l, me))}
    ${section("Je prête actuellement", "Aucun de vos objets n'est prêté.", (l) => active(l) && l.ownerId === me.id)}
    ${section("J'emprunte actuellement", "Vous n'empruntez aucun objet.", (l) => active(l) && l.borrowerId === me.id)}
    ${section("Historique", "Les prêts terminés, refusés ou annulés apparaîtront ici.", (l) => ["completed", "declined"].includes(l.status))}`);
  root.onclick = async (event) => {
    const target = event.target.closest("[data-loan]");
    if (!target) return;
    const { loan, action } = target.dataset;
    for (const other of root.querySelectorAll("[data-loan]")) other.disabled = true;
    try {
      await api("PATCH", `loans/${loan}`, { action: action === "withdraw" ? "decline" : action });
      toast(DONE[action]);
    } catch (error) {
      toast(error.message);
    }
    // Rechargé même après une erreur : l'autre personne a pu répondre entre-temps.
    showLoans(root, me);
  };
}

export function requestLoan(item, refresh) {
  const dialog = openDialog(html`${dialogHead("Demander à emprunter ?")}
    <form><p>${item.owner} recevra votre demande pour « ${item.name} » et pourra l'accepter ou la refuser.</p>
      <p class="error" role="alert"></p>
      <div class="actions"><button type="button" class="btn" data-close>Annuler</button><button type="submit" class="btn primary">Envoyer la demande</button></div>
    </form>`);
  onSubmit($("form", dialog), async () => {
    await api("POST", "loans", { itemId: item.id });
    closeDialog();
    toast("Demande envoyée. Suivez-la dans « Mes prêts ».");
    refresh();
  });
}

export async function offerLoan(item, me, refresh) {
  let people;
  try {
    people = (await api("GET", "wardrobes")).wardrobes.filter((wardrobe) => wardrobe.id !== me.id);
  } catch (error) {
    return toast(error.message);
  }
  if (!people.length) return toast("Aucun autre membre pour l'instant.");
  const dialog = openDialog(html`${dialogHead("Proposer un prêt")}
    <form><label class="field"><span>Prêter « ${item.name} » à</span>
        <select name="borrowerId" required><option value="">Choisir…</option>${people.map((p) => html`<option value="${p.id}">${p.username}</option>`)}</select>
        <small>Le prêt commence quand cette personne accepte.</small></label>
      <p class="error" role="alert"></p>
      <div class="actions"><button type="button" class="btn" data-close>Annuler</button><button type="submit" class="btn primary">Proposer</button></div>
    </form>`);
  onSubmit($("form", dialog), async (data) => {
    await api("POST", "loans", { itemId: item.id, borrowerId: data.get("borrowerId") });
    closeDialog();
    toast("Proposition envoyée. Suivez-la dans « Mes prêts ».");
    refresh();
  });
}
