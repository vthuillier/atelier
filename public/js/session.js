// Suivi en direct d'une création : étapes de l'agent, calcul Draw Things avec aperçu, résultats.
import { api } from './api.js';
import { mediaTile } from './media-tile.js';

const TOOL_LABELS = {
  web_search: 'Recherche sur le web',
  read_web_page: 'Lecture d’une page',
  generate_image: 'Création d’image',
  edit_image: 'Retouche',
  generate_video: 'Création de vidéo',
};

export function createSession({ onMedia, onOpen, announce }) {
  const root = document.getElementById('session');
  const promptEl = document.getElementById('session-prompt');
  const steps = document.getElementById('steps');
  const render = document.getElementById('render');
  const previewBox = document.getElementById('preview-box');
  const showPreview = (src) => {
    let img = previewBox.querySelector('img');
    if (!img) {
      img = document.createElement('img');
      img.alt = 'Aperçu du calcul en cours';
      previewBox.append(img);
    }
    img.src = src;
  };
  const progress = document.getElementById('progress');
  const progressLabel = document.getElementById('progress-label');
  const message = document.getElementById('session-message');
  const results = document.getElementById('session-results');
  const cancel = document.getElementById('cancel');

  let stop = () => {};
  let currentId = null;
  let liveStep = null;
  let thinking = '';

  cancel.addEventListener('click', () => currentId && api.cancel(currentId));

  function addStep(kind, text, detail) {
    liveStep?.removeAttribute('data-live');
    const li = document.createElement('li');
    li.className = 'step';
    li.dataset.kind = kind;
    const body = document.createElement('div');
    body.textContent = text;
    if (detail) {
      const pre = document.createElement('span');
      pre.className = 'prompt-text';
      pre.textContent = detail;
      body.append(pre);
    }
    li.append(body);
    steps.append(li);
    return li;
  }

  function setLive(text) {
    liveStep?.removeAttribute('data-live');
    liveStep = addStep('status', text);
    liveStep.dataset.live = '';
  }

  function finish(state, text) {
    liveStep?.removeAttribute('data-live');
    root.dataset.state = state;
    render.hidden = true;
    message.textContent = text;
    announce(state === 'done' ? 'Création terminée' : text);
  }

  function reset(prompt) {
    stop();
    root.hidden = false;
    root.dataset.state = 'running';
    promptEl.textContent = prompt;
    steps.replaceChildren();
    results.replaceChildren();
    message.textContent = '';
    render.hidden = true;
    previewBox.replaceChildren();
    progress.removeAttribute('value');
    liveStep = null;
    thinking = '';
  }

  function follow(id, prompt) {
    reset(prompt);
    currentId = id;
    stop = api.follow(id, {
      snapshot(record) {
        // Reconnexion à une création déjà commencée : on rejoue ce qui est connu.
        if (record.log.length) {
          for (const event of record.log) this[event.type]?.(event, true);
        }
        if (record.status === 'done') finish('done', record.message);
      },
      queued({ position }) {
        if (position > 1) setLive(`En attente : ${position - 1} création${position > 2 ? 's' : ''} avant celle-ci`);
      },
      status({ text }) {
        setLive(text);
      },
      assistant({ delta }) {
        thinking += delta;
        message.textContent = thinking;
      },
      tool({ name, args }) {
        thinking = '';
        message.textContent = '';
        const detail = args.prompt ?? args.query ?? args.url ?? '';
        addStep('tool', TOOL_LABELS[name] ?? name, detail);
        if (['generate_image', 'edit_image', 'generate_video'].includes(name)) {
          render.hidden = false;
          progress.removeAttribute('value');
          progressLabel.textContent = 'Chargement du modèle';
        }
      },
      tool_result({ name, ok, summary }) {
        if (!ok) addStep('bad', `${TOOL_LABELS[name] ?? name} : échec`, summary);
        else if (name === 'web_search' || name === 'read_web_page') addStep('ok', `${TOOL_LABELS[name]} : fait`);
        render.hidden = true;
      },
      progress({ label, step, total }) {
        render.hidden = false;
        progressLabel.textContent = step ? `${label} · étape ${step}/${total}` : label;
        if (step) progress.value = Math.min(1, step / total);
        else progress.removeAttribute('value');
      },
      preview({ dataUrl }) {
        showPreview(dataUrl);
      },
      media({ item }, replay) {
        results.append(mediaTile(item, 0, onOpen));
        if (!replay) onMedia(item);
      },
      done({ message: text }) {
        finish('done', text);
      },
      error({ message: text }) {
        finish('error', text);
      },
      disconnected() {
        setLive('Connexion perdue avec le serveur. Rechargez la page pour reprendre le suivi.');
      },
    });
  }

  return { follow };
}
