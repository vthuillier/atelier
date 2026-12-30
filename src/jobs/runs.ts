// Une « création » (run) = une demande de l'utilisateur, ses fichiers et le journal de ce qui s'est passé.
// Chaque run vit dans data/runs/<id>/ (run.json + images et vidéos). Une seule run tourne à la fois :
// la mémoire du Mac (16 Go) ne permet pas de faire tourner deux modèles lourds en parallèle.
import { EventEmitter } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type Mode = 'auto' | 'image' | 'edit' | 'video';
export type Format = 'square' | 'portrait' | 'landscape' | 'wide';

export interface RunRequest {
  prompt: string;
  rules: string;
  web: boolean;
  mode: Mode;
  format: Format;
  count: number;
  /** Durée visée pour une vidéo, en secondes. */
  seconds: number;
  seed?: number;
}

export interface MediaItem {
  id: string;
  runId: string;
  kind: 'image' | 'video';
  origin: 'upload' | 'generated';
  file: string;
  url: string;
  width: number;
  height: number;
  prompt?: string;
  seed?: number;
  model?: string;
  createdAt: string;
}

export type RunEvent =
  | { type: 'status'; text: string }
  | { type: 'queued'; position: number }
  | { type: 'assistant'; delta: string }
  | { type: 'tool'; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; name: string; ok: boolean; summary: string }
  | { type: 'progress'; label: string; step: number; total: number }
  | { type: 'preview'; dataUrl: string }
  | { type: 'media'; item: MediaItem }
  | { type: 'done'; message: string }
  | { type: 'error'; message: string };

export type RunStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface RunRecord {
  id: string;
  createdAt: string;
  status: RunStatus;
  request: RunRequest;
  uploads: MediaItem[];
  outputs: MediaItem[];
  message: string;
  log: RunEvent[];
}

/** Événements qu'on ne garde pas dans run.json (trop gros ou trop fréquents). */
const EPHEMERAL = new Set<RunEvent['type']>(['preview', 'progress', 'assistant']);

export class Run {
  readonly record: RunRecord;
  readonly dir: string;
  readonly abort = new AbortController();
  private readonly events = new EventEmitter();
  private saveTimer: NodeJS.Timeout | undefined;

  constructor(record: RunRecord, dir: string) {
    this.record = record;
    this.dir = dir;
    this.events.setMaxListeners(50);
  }

  get id() {
    return this.record.id;
  }

  get finished() {
    return ['done', 'error', 'cancelled'].includes(this.record.status);
  }

  emit(event: RunEvent) {
    if (!EPHEMERAL.has(event.type)) this.record.log.push(event);
    if (event.type === 'media') this.record.outputs.push(event.item);
    if (event.type === 'done') this.record.message = event.message;
    this.events.emit('event', event);
    this.scheduleSave();
  }

  /** S'abonne aux événements à venir ; renvoie la fonction de désabonnement. */
  subscribe(listener: (event: RunEvent) => void): () => void {
    this.events.on('event', listener);
    return () => this.events.off('event', listener);
  }

  setStatus(status: RunStatus) {
    this.record.status = status;
    this.events.emit('status', status);
    this.save();
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 500);
  }

  save() {
    clearTimeout(this.saveTimer);
    writeFileSync(join(this.dir, 'run.json'), JSON.stringify(this.record, null, 2));
  }
}

export class RunStore {
  private readonly root: string;
  private readonly runs = new Map<string, Run>();
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor(root: string) {
    this.root = root;
    mkdirSync(root, { recursive: true });
    this.loadExisting();
  }

  private loadExisting() {
    for (const id of readdirSync(this.root)) {
      const file = join(this.root, id, 'run.json');
      if (!existsSync(file)) continue;
      try {
        const record = JSON.parse(readFileSync(file, 'utf8')) as RunRecord;
        // Une run interrompue par un redémarrage du serveur ne reprendra pas.
        if (record.status === 'queued' || record.status === 'running') record.status = 'cancelled';
        this.runs.set(id, new Run(record, join(this.root, id)));
      } catch {
        // run.json illisible : on l'ignore plutôt que d'empêcher le démarrage.
      }
    }
  }

  create(request: RunRequest): Run {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    const id = `${stamp}-${randomUUID().slice(0, 6)}`;
    const dir = join(this.root, id);
    mkdirSync(dir, { recursive: true });
    const run = new Run(
      { id, createdAt: new Date().toISOString(), status: 'queued', request, uploads: [], outputs: [], message: '', log: [] },
      dir,
    );
    this.runs.set(id, run);
    run.save();
    return run;
  }

  get(id: string): Run | undefined {
    return this.runs.get(id);
  }

  list(): Run[] {
    return [...this.runs.values()].sort((a, b) => b.record.createdAt.localeCompare(a.record.createdAt));
  }

  /** Toutes les images et vidéos (envois et créations), des plus récentes aux plus anciennes. */
  media(): MediaItem[] {
    return this.list().flatMap((run) => [...run.record.outputs].reverse());
  }

  findMedia(id: string): MediaItem | undefined {
    for (const run of this.runs.values()) {
      const item = [...run.record.uploads, ...run.record.outputs].find((m) => m.id === id);
      if (item) return item;
    }
    return undefined;
  }

  /** Vrai tant qu'une création est en cours ou en attente (le pilote automatique cède alors la place). */
  get busy(): boolean {
    return this.waiting > 0 || [...this.runs.values()].some((r) => r.record.status === 'running');
  }

  /** Met la run dans la file ; `execute` ne démarre que lorsque les précédentes sont finies. */
  enqueue(run: Run, execute: (run: Run) => Promise<void>) {
    this.waiting++;
    run.emit({ type: 'queued', position: this.waiting });
    this.queue = this.queue.then(async () => {
      this.waiting--;
      if (run.abort.signal.aborted) return;
      run.setStatus('running');
      try {
        await execute(run);
        if (run.record.status === 'running') run.setStatus('done');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (run.abort.signal.aborted) {
          run.emit({ type: 'error', message: 'Création annulée' });
          run.setStatus('cancelled');
        } else {
          run.emit({ type: 'error', message });
          run.setStatus('error');
        }
      }
    });
  }

  cancel(id: string): boolean {
    const run = this.runs.get(id);
    if (!run || run.finished) return false;
    run.abort.abort();
    if (run.record.status === 'queued') {
      run.emit({ type: 'error', message: 'Création annulée' });
      run.setStatus('cancelled');
    }
    return true;
  }
}
