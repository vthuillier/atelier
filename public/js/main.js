// Assemble la page : état des services, formulaire, suivi en direct, planche contact, visionneuse.
import { api } from './api.js';
import { createComposer } from './composer.js';
import { createSession } from './session.js';
import { createViewer } from './viewer.js';
import { mediaTile } from './media-tile.js';

const announcer = document.getElementById('announcer');
const announce = (text) => {
  announcer.textContent = '';
  requestAnimationFrame(() => (announcer.textContent = text));
};

// ----- Planche contact -----
const sheet = document.getElementById('sheet');
const sheetCount = document.getElementById('sheet-count');
const empty = document.getElementById('empty');
let items = [];

function renderSheet() {
  sheet.replaceChildren(...items.map((item, i) => mediaTile(item, items.length - i, (m) => viewer.open(m))));
  empty.hidden = items.length > 0;
  sheetCount.textContent = items.length ? `${items.length} création${items.length > 1 ? 's' : ''}` : '';
}

// ----- Briques -----
const viewer = createViewer({
  onEdit: (item) => composer.useMedia(item, 'edit'),
  onAnimate: (item) => composer.useMedia(item, 'video'),
  announce,
});

const session = createSession({
  onMedia(item) {
    items.unshift(item);
    renderSheet();
  },
  onOpen: (item) => viewer.open(item),
  announce,
});

const composer = createComposer({
  async onSubmit(formData, prompt) {
    const { id } = await api.create(formData);
    history.replaceState(null, '', `#${id}`);
    session.follow(id, prompt);
  },
});

// ----- État des services -----
async function refreshHealth() {
  const set = (service, state, title) => {
    const li = document.querySelector(`#health [data-service="${service}"]`);
    li.dataset.state = state;
    li.title = title;
  };
  try {
    const s = await api.status();
    set('ollama', s.ollama.ok ? (s.ollama.installed ? 'ok' : 'warn') : 'bad',
      s.ollama.ok ? (s.ollama.installed ? `Modèle ${s.ollama.model} prêt` : `Modèle ${s.ollama.model} non installé`) : 'Ollama ne répond pas');
    set('drawThings', s.drawThings.ok ? 'ok' : 'bad', s.drawThings.ok ? `Serveur ${s.drawThings.address}` : 'Serveur Draw Things injoignable');
    set('video', s.presets.video.ready ? 'ok' : 'warn',
      s.presets.video.ready ? s.presets.video.label : `Manque : ${s.presets.video.missing.join(', ')}`);
  } catch {
    for (const service of ['ollama', 'drawThings', 'video']) set(service, 'bad', 'Serveur Atelier injoignable');
  }
}

// ----- Démarrage -----
refreshHealth();
setInterval(refreshHealth, 30_000);
api.media().then((list) => {
  items = list;
  renderSheet();
});
// Reprend le suivi d'une création si l'adresse en contient une (#id)
const resumeId = location.hash.slice(1);
if (resumeId) {
  api.run(resumeId).then((record) => session.follow(record.id, record.request.prompt)).catch(() => history.replaceState(null, '', location.pathname));
}
