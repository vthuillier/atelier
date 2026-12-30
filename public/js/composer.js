// Le formulaire de demande : prompt, mode, images de départ, format, web, règles (gardées localement).

const STORE = { rules: 'atelier.rules', web: 'atelier.web', format: 'atelier.format' };
const MAX_REFS = 10;

export function createComposer({ onSubmit }) {
  const form = document.getElementById('composer');
  const prompt = document.getElementById('prompt');
  const rules = document.getElementById('rules');
  const web = document.getElementById('web');
  const fileInput = document.getElementById('file-input');
  const dropzone = document.getElementById('dropzone');
  const refList = document.getElementById('ref-list');
  const rulesCount = document.getElementById('rules-count');
  const error = document.getElementById('form-error');
  const submit = document.getElementById('submit');

  /** Images de départ : fichiers locaux ou créations reprises de la planche. */
  let refs = [];

  // Préférences gardées dans le navigateur
  rules.value = localStorage.getItem(STORE.rules) ?? '';
  web.checked = localStorage.getItem(STORE.web) === 'true';
  const savedFormat = localStorage.getItem(STORE.format);
  if (savedFormat) form.querySelector(`input[name="format"][value="${CSS.escape(savedFormat)}"]`)?.click();
  const syncRules = () => {
    const lines = rules.value.split('\n').filter((l) => l.trim()).length;
    rulesCount.textContent = lines ? `${lines} active${lines > 1 ? 's' : ''}` : '';
  };
  syncRules();
  if (rules.value.trim()) document.getElementById('rules-details').open = true;
  rules.addEventListener('input', () => {
    localStorage.setItem(STORE.rules, rules.value);
    syncRules();
  });
  web.addEventListener('change', () => localStorage.setItem(STORE.web, String(web.checked)));
  form.addEventListener('change', (event) => {
    if (event.target.name === 'format') localStorage.setItem(STORE.format, event.target.value);
    if (event.target.name === 'mode') syncMode();
  });

  function syncMode() {
    form.dataset.mode = form.elements.mode.value;
    submit.textContent = { auto: 'Créer', image: 'Créer l’image', edit: 'Retoucher', video: 'Créer la vidéo' }[form.dataset.mode];
  }
  syncMode();

  // ----- Images de départ -----
  function renderRefs() {
    for (const img of refList.querySelectorAll('img[data-object-url]')) URL.revokeObjectURL(img.src);
    refList.replaceChildren(
      ...refs.map((ref, index) => {
        const li = document.createElement('li');
        const img = document.createElement('img');
        img.alt = ref.name;
        if (ref.file) {
          img.src = URL.createObjectURL(ref.file);
          img.dataset.objectUrl = '';
        } else {
          img.src = ref.url;
        }
        const tag = document.createElement('span');
        tag.className = 'ref-index';
        tag.textContent = index === 0 ? 'base' : `réf ${index}`;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `Retirer ${ref.name}`);
        remove.addEventListener('click', () => {
          refs.splice(index, 1);
          renderRefs();
        });
        li.append(img, tag, remove);
        return li;
      }),
    );
  }

  function addFiles(files) {
    const images = [...files].filter((f) => f.type.startsWith('image/'));
    for (const file of images) {
      if (refs.length >= MAX_REFS) break;
      refs.push({ file, name: file.name || 'image collée' });
    }
    renderRefs();
  }

  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });
  for (const type of ['dragenter', 'dragover']) {
    dropzone.addEventListener(type, (event) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      dropzone.classList.add('dragging');
    });
  }
  for (const type of ['dragleave', 'drop']) dropzone.addEventListener(type, () => dropzone.classList.remove('dragging'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  document.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.some((f) => f.type.startsWith('image/'))) {
      event.preventDefault();
      addFiles(files);
    }
  });

  // ⌘/Ctrl + Entrée pour lancer (sans conflit avec les méthodes de saisie IME)
  prompt.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    if (!prompt.value.trim()) {
      error.textContent = 'Écrivez d’abord ce que vous voulez créer.';
      prompt.focus();
      return;
    }
    if (form.elements.mode.value === 'edit' && !refs.length) {
      error.textContent = 'Ajoutez l’image à retoucher.';
      return;
    }
    const data = new FormData();
    for (const name of ['prompt', 'rules', 'mode', 'format', 'count', 'seconds', 'seed']) {
      data.set(name, form.elements[name].value);
    }
    data.set('web', String(web.checked));
    for (const ref of refs) {
      if (ref.file) data.append('files', ref.file, ref.file.name || 'image.png');
      else data.append('refs', ref.id);
    }
    submit.disabled = true;
    try {
      await onSubmit(data, prompt.value.trim());
      refs = [];
      renderRefs();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      submit.disabled = false;
    }
  });

  return {
    /** Reprend une création comme image de départ (bouton « Retoucher » / « Animer »). */
    useMedia(item, mode) {
      if (!refs.some((r) => r.id === item.id) && refs.length < MAX_REFS) {
        refs.push({ id: item.id, url: item.url, name: item.prompt?.slice(0, 40) ?? 'création' });
      }
      form.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
      syncMode();
      renderRefs();
      prompt.focus();
      prompt.select();
    },
  };
}
