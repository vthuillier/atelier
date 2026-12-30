// Appels au serveur Atelier. Tous les envois portent l'en-tête x-atelier (protection anti-formulaires externes).

const HEADERS = { 'x-atelier': '1' };

async function json(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Erreur ${response.status}`);
  return data;
}

export const api = {
  status: () => fetch('/api/status').then(json),
  media: () => fetch('/api/media').then(json),
  run: (id) => fetch(`/api/runs/${encodeURIComponent(id)}`).then(json),
  create: (formData) => fetch('/api/runs', { method: 'POST', headers: HEADERS, body: formData }).then(json),
  cancel: (id) => fetch(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: HEADERS }).then(json),

  /** Suit une création en direct. Renvoie une fonction pour arrêter l'écoute. */
  follow(id, handlers) {
    const source = new EventSource(`/api/runs/${encodeURIComponent(id)}/events`);
    const types = ['snapshot', 'status', 'queued', 'assistant', 'tool', 'tool_result', 'progress', 'preview', 'media', 'done', 'error'];
    for (const type of types) {
      source.addEventListener(type, (event) => {
        const data = JSON.parse(event.data);
        handlers[type]?.(data);
        if (type === 'done' || type === 'error') source.close();
      });
    }
    // Le serveur ferme le flux à la fin : on ne laisse pas EventSource se reconnecter en boucle.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) return;
      source.close();
      handlers.disconnected?.();
    };
    return () => source.close();
  },
};
