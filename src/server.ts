// Point d'entrée : assemble les briques et démarre le serveur web.
import { serve } from '@hono/node-server';
import { presetSource, loadSettings, storagePath } from './config.ts';
import { DrawThingsClient } from './providers/drawthings/client.ts';
import { OllamaClient } from './providers/ollama/client.ts';
import { createWebTools } from './providers/web/search.ts';
import { Studio } from './media/studio.ts';
import { RunStore } from './jobs/runs.ts';
import { runAgent } from './agent/orchestrator.ts';
import { createApp } from './http/app.ts';

const settings = loadSettings();
const presets = presetSource(settings);
const ollama = new OllamaClient(settings.ollama);
const drawThings = new DrawThingsClient(settings.drawThings.address, settings.drawThings.sharedSecret);
const web = createWebTools(settings.web);
const store = new RunStore(storagePath(settings, 'runs'));
const studio = new Studio({
  drawThings,
  presets,
  // Sur 16 Go, le modèle de langage et le modèle d'image ne tiennent pas ensemble en mémoire.
  beforeGeneration: () => (settings.ollama.unloadBeforeGeneration ? ollama.unload() : Promise.resolve()),
});

const app = createApp({
  settings,
  presets,
  store,
  ollama,
  drawThings,
  start: (run) =>
    store.enqueue(run, (r) =>
      runAgent(r, { ollama, studio, store, web: r.record.request.web ? web : null, maxSteps: settings.ollama.maxAgentSteps }),
    ),
});

const server = serve({ fetch: app.fetch, hostname: settings.server.host, port: settings.server.port }, ({ port }) => {
  console.log(`Atelier : http://${settings.server.host === '127.0.0.1' ? '127.0.0.1' : 'localhost'}:${port}`);
});

const shutdown = () => {
  server.close();
  drawThings.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
