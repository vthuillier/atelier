// Visionneuse plein écran (<dialog> natif) avec les actions sur une création.

const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

export function createViewer({ onEdit, onAnimate, announce }) {
  const dialog = document.getElementById('viewer');
  const media = document.getElementById('viewer-media');
  const title = document.getElementById('viewer-title');
  const prompt = document.getElementById('viewer-prompt');
  const meta = document.getElementById('viewer-meta');
  const download = document.getElementById('viewer-download');
  let current = null;

  document.getElementById('viewer-edit').addEventListener('click', () => {
    dialog.close();
    onEdit(current);
  });
  document.getElementById('viewer-animate').addEventListener('click', () => {
    dialog.close();
    onAnimate(current);
  });
  document.getElementById('viewer-copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText(current?.prompt ?? '');
    announce('Prompt copié');
  });
  dialog.addEventListener('close', () => media.querySelector('video')?.pause());

  return {
    open(item) {
      current = item;
      dialog.dataset.kind = item.kind;
      const el = document.createElement(item.kind === 'video' ? 'video' : 'img');
      el.src = item.url;
      if (item.kind === 'video') {
        el.controls = true;
        el.autoplay = true;
        el.loop = true;
        el.playsInline = true;
      } else {
        el.alt = item.prompt ?? 'Création';
      }
      media.replaceChildren(el);
      title.textContent = item.kind === 'video' ? 'Vidéo' : item.origin === 'upload' ? 'Image envoyée' : 'Image';
      prompt.textContent = item.prompt ?? '';
      const rows = [
        ['Créée le', date.format(new Date(item.createdAt))],
        ['Taille', `${item.width} × ${item.height}`],
        item.model && ['Modèle', item.model],
        item.seed !== undefined && ['Seed', String(item.seed)],
      ].filter(Boolean);
      meta.replaceChildren(
        ...rows.flatMap(([k, v]) => {
          const dt = document.createElement('dt');
          dt.textContent = k;
          const dd = document.createElement('dd');
          dd.textContent = v;
          return [dt, dd];
        }),
      );
      download.href = item.url;
      download.download = item.url.split('/').slice(-2).join('-');
      dialog.showModal();
    },
  };
}
