// API HTTP + page web. Tout est servi sur 127.0.0.1 : rien n'est exposé au réseau.
import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import { copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Presets, Settings } from '../config.ts';
import { ROOT } from '../config.ts';
import type { DrawThingsClient } from '../providers/drawthings/client.ts';
import type { OllamaClient } from '../providers/ollama/client.ts';
import { probeSize } from '../media/ffmpeg.ts';
import type { Format, MediaItem, Mode, Run, RunRequest, RunStore } from '../jobs/runs.ts';

export interface AppDeps {
  settings: Settings;
  presets: () => Presets;
  store: RunStore;
  ollama: OllamaClient;
  drawThings: DrawThingsClient;
  /** Lance l'agent sur une run (branché dans server.ts). */
  start: (run: Run) => void;
}

const MODES: Mode[] = ['auto', 'image', 'edit', 'video'];
const FORMATS: Format[] = ['square', 'portrait', 'landscape', 'wide'];
const MAX_UPLOADS = 10;
const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
const SAFE_NAME = /^[\w-]+$/;
const SAFE_FILE = /^[\w-]+\.(png|jpe?g|webp|heic|avif|gif|mp4)$/;

const field = (value: unknown) => (typeof value === 'string' ? value : '');
const clampInt = (value: string, min: number, max: number, fallback: number) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function extensionFor(file: File): string {
  const fromType = file.type.split('/')[1]?.replace('jpeg', 'jpg');
  const fromName = file.name.split('.').pop()?.toLowerCase();
  const ext = fromType ?? fromName ?? 'png';
  return /^(png|jpg|webp|heic|avif|gif)$/.test(ext) ? ext : 'png';
}

export function createApp(deps: AppDeps) {
  const { settings, store } = deps;
  const app = new Hono();
  const allowedHosts = new Set([`127.0.0.1:${settings.server.port}`, `localhost:${settings.server.port}`]);

  // Protection contre le « DNS rebinding » et les formulaires envoyés depuis un autre site.
  app.use('*', async (c, next) => {
    if (!allowedHosts.has(c.req.header('host') ?? '')) return c.text('Hôte refusé', 403);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.header('x-atelier') !== '1') return c.text('En-tête x-atelier manquant', 403);
    await next();
  });

  // Léger, pour le pilote automatique : une création est-elle en cours ?
  app.get('/api/busy', (c) => c.json({ busy: store.busy }));

  app.get('/api/status', async (c) => {
    const presets = deps.presets();
    const [models, files] = await Promise.all([
      deps.ollama.listModels().catch(() => null),
      deps.drawThings.listFiles().catch(() => null),
    ]);
    const available = (names: string[]) => (files ? names.filter((n) => !files.includes(n)) : names);
    const presetStatus = Object.fromEntries(
      Object.entries(presets).map(([kind, p]) => {
        const missing = available(p.requires ?? [p.model]);
        return [kind, { label: p.label, ready: missing.length === 0, missing }];
      }),
    );
    return c.json({
      ollama: { ok: models !== null, model: deps.ollama.model, installed: models?.includes(deps.ollama.model) ?? false },
      drawThings: { ok: files !== null, address: settings.drawThings.address },
      presets: presetStatus,
      video: { fps: presets.video.fps ?? 24, maxSeconds: Math.floor(((presets.video.maxFrames ?? 121) - 1) / (presets.video.fps ?? 24)) },
      web: { provider: settings.web.provider },
    });
  });

  app.get('/api/runs', (c) =>
    c.json(
      store.list().slice(0, 100).map(({ record }) => ({
        id: record.id,
        createdAt: record.createdAt,
        status: record.status,
        prompt: record.request.prompt,
        mode: record.request.mode,
        outputs: record.outputs,
      })),
    ),
  );

  app.get('/api/media', (c) => c.json(store.media().slice(0, 300)));

  app.get('/api/runs/:id', (c) => {
    const run = store.get(c.req.param('id'));
    return run ? c.json(run.record) : c.json({ error: 'Création introuvable' }, 404);
  });

  app.post('/api/runs', async (c) => {
    const body = await c.req.parseBody({ all: true });
    const prompt = field(body.prompt).trim();
    if (!prompt) return c.json({ error: 'Écrivez une demande.' }, 400);
    if (prompt.length > 8000) return c.json({ error: 'Demande trop longue (8 000 caractères au plus).' }, 400);

    const mode = MODES.includes(field(body.mode) as Mode) ? (field(body.mode) as Mode) : 'auto';
    const format = FORMATS.includes(field(body.format) as Format) ? (field(body.format) as Format) : 'square';
    const presets = deps.presets();
    const maxSeconds = Math.floor(((presets.video.maxFrames ?? 121) - 1) / (presets.video.fps ?? 24));
    const seedText = field(body.seed).trim();
    const request: RunRequest = {
      prompt,
      rules: field(body.rules).slice(0, 8000),
      web: field(body.web) === 'true',
      mode,
      format,
      count: clampInt(field(body.count), 1, 4, 1),
      seconds: clampInt(field(body.seconds), 1, maxSeconds, 2),
      ...(seedText && /^\d+$/.test(seedText) ? { seed: Number(seedText) % 0xffffffff } : {}),
    };

    const files = [body.files].flat().filter((f): f is File => f instanceof File && f.size > 0);
    const refs = [body.refs].flat().map(field).filter(Boolean);
    if (files.length + refs.length > MAX_UPLOADS) return c.json({ error: `${MAX_UPLOADS} images au maximum.` }, 400);
    if (files.some((f) => f.size > MAX_UPLOAD_BYTES)) return c.json({ error: 'Image trop lourde (40 Mo au maximum).' }, 400);
    if (mode === 'edit' && files.length + refs.length === 0) return c.json({ error: 'Ajoutez au moins une image à retoucher.' }, 400);

    const run = store.create(request);
    const addUpload = (item: Omit<MediaItem, 'id' | 'url' | 'runId' | 'origin' | 'createdAt'>) => {
      run.record.uploads.push({
        ...item,
        id: `${run.id}/${item.file.replace(/\.\w+$/, '')}`,
        runId: run.id,
        origin: 'upload',
        url: `/media/${run.id}/${item.file}`,
        createdAt: new Date().toISOString(),
      });
    };
    try {
      for (const file of files) {
        const name = `upload-${run.record.uploads.length + 1}.${extensionFor(file)}`;
        const bytes = new Uint8Array(await file.arrayBuffer());
        const size = await probeSize(bytes); // refuse ce qui n'est pas une image lisible
        writeFileSync(join(run.dir, name), bytes);
        addUpload({ file: name, kind: 'image', ...size });
      }
      for (const ref of refs) {
        const source = store.findMedia(ref);
        if (!source || source.kind !== 'image') throw new Error(`Image introuvable : ${ref}`);
        const ext = source.file.split('.').pop() ?? 'png';
        const name = `upload-${run.record.uploads.length + 1}.${ext}`;
        copyFileSync(join(run.dir, '..', source.runId, source.file), join(run.dir, name));
        addUpload({ file: name, kind: 'image', width: source.width, height: source.height, prompt: source.prompt });
      }
    } catch (error) {
      run.setStatus('error');
      return c.json({ error: error instanceof Error ? error.message : 'Image illisible' }, 400);
    }
    run.save();
    deps.start(run);
    return c.json({ id: run.id }, 201);
  });

  app.post('/api/runs/:id/cancel', (c) => c.json({ cancelled: store.cancel(c.req.param('id')) }));

  // Flux d'événements en direct : d'abord l'état complet, puis chaque nouvel événement.
  app.get('/api/runs/:id/events', (c) => {
    const run = store.get(c.req.param('id'));
    if (!run) return c.json({ error: 'Création introuvable' }, 404);
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({ event: 'snapshot', data: JSON.stringify(run.record) });
      if (run.finished) return;
      await new Promise<void>((done) => {
        // Les écritures sont enchaînées pour garder l'ordre et ne pas fermer le flux avant la dernière.
        let pending: Promise<unknown> = Promise.resolve();
        const send = (event: string, data: string) => (pending = pending.then(() => stream.writeSSE({ event, data })).catch(() => {}));
        const unsubscribe = run.subscribe((event) => {
          send(event.type, JSON.stringify(event));
          if (event.type === 'done' || event.type === 'error') void pending.then(finish);
        });
        const keepAlive = setInterval(() => send('ping', '{}'), 15_000);
        function finish() {
          clearInterval(keepAlive);
          unsubscribe();
          done();
        }
        stream.onAbort(finish);
      });
    });
  });

  // Fichiers créés ou envoyés : data/runs/<id>/<fichier>.
  const runsRoot = resolve(ROOT, settings.storage.runs);
  app.get('/media/:run/:file', async (c: Context) => {
    const runId = c.req.param('run') ?? '';
    const file = c.req.param('file') ?? '';
    if (!SAFE_NAME.test(runId) || !SAFE_FILE.test(file)) return c.notFound();
    const path = join(runsRoot, runId, file);
    if (relative(runsRoot, path).startsWith('..') || !existsSync(path)) return c.notFound();
    return serveStatic({ root: relative(process.cwd(), runsRoot), rewriteRequestPath: () => `/${runId}/${file}` })(c, async () => {});
  });

  // Page et scripts : toujours revalidés, pour qu'une modification du code soit visible au rechargement.
  app.use('/*', async (c, next) => {
    await next();
    if (c.res.ok && !c.req.path.startsWith('/media/') && !c.req.path.startsWith('/api/')) c.res.headers.set('cache-control', 'no-cache');
  });
  app.use('/*', serveStatic({ root: relative(process.cwd(), resolve(ROOT, 'public')) }));
  return app;
}
