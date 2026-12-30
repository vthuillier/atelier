// Vignette d'une image ou d'une vidéo (planche contact et résultats de la création en cours).

const time = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export function mediaTile(item, number, onOpen) {
  const li = document.createElement('li');
  li.className = 'tile';
  const figure = document.createElement('figure');
  const button = document.createElement('button');
  button.type = 'button';
  button.style.aspectRatio = `${item.width} / ${item.height}`;
  const label = item.prompt ? item.prompt.slice(0, 120) : item.kind === 'video' ? 'Vidéo' : 'Image';
  button.setAttribute('aria-label', `Ouvrir : ${label}`);

  if (item.kind === 'video') {
    const video = document.createElement('video');
    video.src = item.url;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'metadata';
    button.addEventListener('pointerenter', () => video.play().catch(() => {}));
    button.addEventListener('pointerleave', () => video.pause());
    button.append(video);
    const badge = document.createElement('span');
    badge.className = 'tile-badge';
    badge.textContent = 'Vidéo';
    button.append(badge);
  } else {
    const img = document.createElement('img');
    img.src = item.url;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.width = item.width;
    img.height = item.height;
    button.append(img);
  }
  button.addEventListener('click', () => onOpen(item));

  const caption = document.createElement('figcaption');
  const left = document.createElement('span');
  left.textContent = number ? `N° ${String(number).padStart(3, '0')}` : `${item.width}×${item.height}`;
  const right = document.createElement('span');
  right.textContent = time.format(new Date(item.createdAt));
  caption.append(left, right);
  figure.append(button, caption);
  li.append(figure);
  return li;
}
