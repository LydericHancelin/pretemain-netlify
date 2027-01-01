/** Liste filtrable, fiche détaillée et formulaire d'un objet. */
import { api, compressPhoto } from "./api.js";
import { AGES, CATEGORIES, CONDITIONS } from "./labels.js";
import { $, closeDialog, dialogHead, html, mount, onSubmit, openDialog, toast } from "./ui.js";

const MAX_PHOTOS = 5;
const photoUrl = (id) => `/api/photos/${id}`;
const pill = (item) =>
  item.isAvailable ? html`<span class="pill">Disponible</span>` : html`<span class="pill off">Indisponible</span>`;
const options = (labels, selected) =>
  Object.entries(labels).map(
    ([value, label]) => html`<option value="${value}" ${value === selected && html`selected`}>${label}</option>`,
  );
const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;

const card = (item, me, showOwner) => html`<li><button type="button" class="card ${!item.isAvailable && "off"}" data-item="${item.id}">
  <img class="photo" src="${photoUrl(item.photos[0])}" alt="" loading="lazy">
  <span class="card-body">
    <b>${item.name}</b>
    <span class="small">${item.size} · ${AGES[item.recommendedAge]}</span>
    ${showOwner && html`<span class="small">${item.ownerId === me.id ? "À moi" : `Chez ${item.owner}`}</span>`}
    <span class="card-foot">${pill(item)}</span>
  </span>
</button></li>`;

/** Affiche les objets dans `root`. `ownerId` limite la liste à une garde-robe. */
export async function showItems(root, { me, ownerId, empty }) {
  const filter = (name, label, all, choices) => html`<label class="field"><span>${label}</span>
    <select name="${name}"><option value="">${all}</option>${choices}</select></label>`;
  mount(root, html`
    <form class="filters" role="search">
      <div class="search">
        <input type="search" name="q" maxlength="200" placeholder="Rechercher un objet…" aria-label="Rechercher un objet">
        <button type="button" class="btn toggle" aria-expanded="false">Filtres</button>
      </div>
      ${filter("category", "Catégorie", "Toutes", options(CATEGORIES))}
      ${filter("size", "Taille", "Toutes", [])}
      ${filter("age", "Âge", "Tous", options(AGES))}
      ${filter("condition", "État", "Tous", options(CONDITIONS))}
      ${filter("status", "Statut", "Tous", options({ available: "Disponible", unavailable: "Indisponible" }))}
    </form>
    <div class="results-head"><span role="status"></span><button type="button" class="link" data-reset hidden>Effacer les filtres</button></div>
    <div data-results></div>
    <div class="more" hidden><button type="button" class="btn">Afficher plus</button></div>`);

  const form = $("form", root);
  const results = $("[data-results]", root);
  const more = $(".more", root);
  const reset = $("[data-reset]", root);
  let items = [];
  let page = 0;
  let request = 0;

  async function load(nextPage = 0) {
    const current = ++request;
    const filters = [...new FormData(form)].filter(([, value]) => value.trim());
    const query = new URLSearchParams(filters);
    if (ownerId) query.set("owner", ownerId);
    query.set("page", nextPage);
    let data;
    try {
      data = await api("GET", `items?${query}`);
    } catch (error) {
      if (current === request) mount(results, html`<p class="error" role="alert">${error.message}</p>`);
      return;
    }
    // Une recherche plus récente est partie entre-temps : cette réponse est périmée.
    if (current !== request) return;
    page = nextPage;
    const known = new Set(items.map((item) => item.id));
    items = page ? [...items, ...data.items.filter((item) => !known.has(item.id))] : data.items;
    reset.hidden = !filters.length;
    $("[role=status]", root).textContent = data.total ? plural(data.total, "objet") : "";
    more.hidden = (page + 1) * data.pageSize >= data.total;
    if (items.length) mount(results, html`<ul class="cards">${items.map((item) => card(item, me, !ownerId))}</ul>`);
    else if (filters.length) mount(results, html`<div class="empty"><h2>Aucun objet trouvé</h2><p>Essayez un autre mot ou retirez un filtre.</p></div>`);
    else mount(results, empty);
  }

  async function loadSizes() {
    const select = form.elements.size;
    const { value } = select;
    const { sizes } = await api("GET", "sizes").catch(() => ({ sizes: [] }));
    mount(select, html`<option value="">Toutes</option>${sizes.map((size) => html`<option>${size}</option>`)}`);
    select.value = value;
    if (select.selectedIndex < 0) select.value = "";
  }

  const refresh = () => loadSizes().then(() => load());
  let typing;
  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("change", () => load());
  form.elements.q.addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(load, 250);
  });
  $(".toggle", form).addEventListener("click", (event) => {
    event.currentTarget.setAttribute("aria-expanded", form.classList.toggle("open"));
  });
  reset.addEventListener("click", () => {
    form.reset();
    load();
  });
  $("button", more).addEventListener("click", () => load(page + 1));
  results.addEventListener("click", (event) => {
    const button = event.target.closest("[data-item]");
    if (button) openItem(button.dataset.item, me, refresh);
  });
  await Promise.all([load(), loadSizes()]);
  return refresh;
}

async function openItem(id, me, refresh) {
  let item;
  try {
    ({ item } = await api("GET", `items/${id}`));
  } catch (error) {
    toast(error.message);
    if (error.status === 404) refresh();
    return;
  }
  const mine = item.ownerId === me.id;
  const dialog = openDialog(html`
    ${dialogHead(item.name)}
    <div class="gallery ${item.photos.length > 1 && "many"}" ${item.photos.length > 1 && html`tabindex="0" role="group" aria-label="Photos"`}>
      ${item.photos.map((photo, i) => html`<img src="${photoUrl(photo)}" alt="${item.name}, photo ${i + 1} sur ${item.photos.length}">`)}
    </div>
    <p>${pill(item)} <span class="muted">${mine ? "Dans votre garde-robe" : html`Garde-robe de <a href="#/garde-robes/${item.ownerId}" data-close>${item.owner}</a>`}</span></p>
    <dl class="facts">
      <div><dt>Catégorie</dt><dd>${CATEGORIES[item.category]}</dd></div>
      <div><dt>Taille</dt><dd>${item.size}</dd></div>
      <div><dt>Tranche d'âge</dt><dd>${AGES[item.recommendedAge]}</dd></div>
      <div><dt>État</dt><dd>${CONDITIONS[item.condition]}</dd></div>
    </dl>
    ${item.description && html`<p class="description">${item.description}</p>`}
    ${mine && html`<div class="actions">
      <button type="button" class="btn danger" data-delete>Supprimer</button>
      <button type="button" class="btn" data-status>${item.isAvailable ? "Rendre indisponible" : "Rendre disponible"}</button>
      <button type="button" class="btn primary" data-edit>Modifier</button>
    </div>`}`);
  if (!mine) {
    if (item.isAvailable) {
      const requestButton = document.createElement("button");
      requestButton.type = "button";
      requestButton.className = "btn primary";
      requestButton.textContent = "Demander à emprunter";
      requestButton.addEventListener("click", async () => {
        requestButton.disabled = true;
        try {
          await api("POST", "exchanges", { itemId: item.id, type: "loan" });
          closeDialog();
          toast("Demande de prêt envoyée.");
          refresh();
        } catch (error) {
          requestButton.disabled = false;
          toast(error.message);
        }
      });
      dialog.querySelector(".gallery").after(requestButton);
    }
    return;
  }
  if (item.isAvailable) {
    const proposeButton = document.createElement("button");
    proposeButton.type = "button";
    proposeButton.className = "btn";
    proposeButton.textContent = "Proposer à un membre";
    proposeButton.addEventListener("click", async () => {
      try {
        const { wardrobes } = await api("GET", "wardrobes");
        const select = document.createElement("select");
        select.setAttribute("aria-label", "Choisir le destinataire");
        select.innerHTML = '<option value="">Choisir un membre…</option>';
        for (const person of wardrobes.filter((entry) => entry.id !== me.id)) {
          const option = document.createElement("option");
          option.value = person.id;
          option.textContent = person.username;
          select.append(option);
        }
        const send = document.createElement("button");
        send.type = "button";
        send.className = "btn primary";
        send.textContent = "Envoyer";
        send.addEventListener("click", async () => {
          if (!select.value) return toast("Choisissez un membre.");
          send.disabled = true;
          try {
            await api("POST", "exchanges", { itemId: item.id, type: "loan", recipientId: select.value });
            closeDialog(); toast("Proposition de prêt envoyée."); refresh();
          } catch (error) { send.disabled = false; toast(error.message); }
        });
        proposeButton.replaceWith(select, send);
      } catch (error) { toast(error.message); }
    });
    dialog.querySelector(".gallery").after(proposeButton);
  }
  $("[data-edit]", dialog).addEventListener("click", () => editItem(item, refresh));
  $("[data-delete]", dialog).addEventListener("click", () => confirmDelete(item, refresh));
  $("[data-status]", dialog).addEventListener("click", async (event) => {
    event.currentTarget.disabled = true;
    try {
      await api("PATCH", `items/${item.id}`, { isAvailable: !item.isAvailable });
      toast(item.isAvailable ? "Objet marqué indisponible." : "Objet marqué disponible.");
    } catch (error) {
      toast(error.message);
    }
    closeDialog();
    refresh();
  });
}

function confirmDelete(item, refresh) {
  const dialog = openDialog(html`${dialogHead("Supprimer cet objet ?")}
    <form><p>« ${item.name} » et ses photos seront effacés définitivement.</p>
      <p class="error" role="alert"></p>
      <div class="actions"><button type="button" class="btn" data-close>Annuler</button><button type="submit" class="btn danger primary">Supprimer</button></div>
    </form>`);
  onSubmit($("form", dialog), async () => {
    await api("DELETE", `items/${item.id}`);
    closeDialog();
    toast("Objet supprimé.");
    refresh();
  });
}

/** Formulaire d'ajout (`item` absent) ou de modification. */
export function editItem(item, refresh) {
  let photos = (item?.photos ?? []).map((id) => ({ id, url: photoUrl(id) }));
  const release = (photo) => photo.blob && URL.revokeObjectURL(photo.url);
  const choose = (name, label, labels) => html`<label class="field"><span>${label}</span>
    <select name="${name}" required><option value="">Choisir…</option>${options(labels, item?.[name])}</select></label>`;
  const dialog = openDialog(
    html`${dialogHead(item ? "Modifier l'objet" : "Ajouter un objet")}
    <form class="form">
      <fieldset class="full">
        <legend>Photos</legend>
        <p class="hint">De 1 à ${MAX_PHOTOS} photos. La première sert de couverture.</p>
        <div class="thumbs"></div>
      </fieldset>
      <label class="field full"><span>Nom</span><input name="name" required minlength="2" maxlength="100" value="${item?.name}" placeholder="Ex. : Manteau d'hiver bleu"></label>
      ${choose("category", "Catégorie", CATEGORIES)}
      <label class="field"><span>Taille</span><input name="size" required maxlength="50" value="${item?.size}" placeholder="Ex. : 4 ans, 38, M" list="common-sizes"><small>« Taille unique » si l'objet n'en a pas.</small></label>
      <datalist id="common-sizes"><option>Taille unique</option></datalist>
      ${choose("recommendedAge", "Tranche d'âge", AGES)}
      ${choose("condition", "État", CONDITIONS)}
      <label class="field full"><span>Description (facultatif)</span><textarea name="description" maxlength="1000">${item?.description}</textarea></label>
      <fieldset class="full"><legend>Statut</legend><div class="choices">
        <label><input type="radio" name="isAvailable" value="true" ${item?.isAvailable !== false && html`checked`}> Disponible</label>
        <label><input type="radio" name="isAvailable" value="false" ${item?.isAvailable === false && html`checked`}> Indisponible</label>
      </div></fieldset>
      <p class="error full" role="alert"></p>
      <div class="actions full"><button type="button" class="btn" data-close>Annuler</button><button type="submit" class="btn primary">${item ? "Enregistrer" : "Ajouter"}</button></div>
    </form>`,
    { closeOnBackdrop: false, onClose: () => photos.forEach(release) },
  );
  const form = $("form", dialog);
  const thumbs = $(".thumbs", form);
  const error = $(".error", form);
  const submit = $("button[type=submit]", form);

  function drawPhotos() {
    mount(thumbs, html`${photos.map((photo, i) => html`<div class="thumb"><img src="${photo.url}" alt="Photo ${i + 1}"><button type="button" data-remove="${i}" aria-label="Retirer la photo ${i + 1}">×</button></div>`)}
      ${photos.length < MAX_PHOTOS && html`<label class="add-photo"><span>+ Ajouter</span><input type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label="Ajouter des photos"></label>`}`);
  }
  drawPhotos();
  thumbs.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button) return;
    photos.splice(Number(button.dataset.remove), 1).forEach(release);
    drawPhotos();
    $("input", thumbs)?.focus();
  });
  thumbs.addEventListener("change", async (event) => {
    const files = [...event.target.files];
    const room = MAX_PHOTOS - photos.length;
    error.textContent = files.length > room ? `${MAX_PHOTOS} photos au maximum : les suivantes n'ont pas été ajoutées.` : "";
    event.target.disabled = submit.disabled = true;
    for (const file of files.slice(0, room)) {
      try {
        const blob = await compressPhoto(file);
        photos.push({ blob, url: URL.createObjectURL(blob) });
      } catch (e) {
        error.textContent = e.message;
      }
    }
    submit.disabled = false;
    drawPhotos();
  });
  onSubmit(form, async (data) => {
    if (!photos.length) throw new Error("Ajoutez au moins une photo.");
    for (const photo of photos) {
      if (photo.blob) data.append("photo", photo.blob, "photo.jpg");
      else data.append("keep", photo.id);
    }
    await api(item ? "PUT" : "POST", item ? `items/${item.id}` : "items", data);
    closeDialog();
    toast(item ? "Modifications enregistrées." : "Objet ajouté à votre garde-robe.");
    refresh();
  });
}
