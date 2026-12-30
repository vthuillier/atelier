// La boucle de l'agent : le modèle Ollama lit la demande, cherche sur le web si besoin,
// appelle les outils de création, puis résume ce qu'il a fait.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OllamaClient, ChatMessage } from '../providers/ollama/client.ts';
import type { WebTools } from '../providers/web/search.ts';
import type { Studio } from '../media/studio.ts';
import type { MediaItem, Mode, Run, RunStore } from '../jobs/runs.ts';
import { decodeImage, encodeJpeg, probeSize } from '../media/ffmpeg.ts';
import { sizeForAspect } from '../media/studio.ts';
import { systemPrompt } from './prompts.ts';
import { execute, MEDIA_TOOLS, shortId, toolsFor } from './tools.ts';

export interface AgentDeps {
  ollama: OllamaClient;
  studio: Studio;
  web: WebTools | null;
  store: RunStore;
  maxSteps: number;
}

const FORCED_TOOL: Partial<Record<Mode, (typeof MEDIA_TOOLS)[number]>> = {
  image: 'generate_image',
  edit: 'edit_image',
  video: 'generate_video',
};

/** Les images envoyées sont montrées au modèle en petit (il voit, sans saturer la mémoire). */
async function visionCopy(run: Run, item: MediaItem): Promise<string> {
  const file = readFileSync(join(run.dir, item.file));
  const size = await probeSize(file);
  const [width, height] = sizeForAspect(size.width, size.height, 640 * 640);
  return (await encodeJpeg(await decodeImage(file, width, height), 6)).toString('base64');
}

function summarizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' && v.length > 400 ? `${v.slice(0, 400)}…` : v]));
}

export async function runAgent(run: Run, deps: AgentDeps): Promise<void> {
  const { request } = run.record;
  const signal = run.abort.signal;
  const uploads = run.record.uploads;
  // Type imposé (Image, Retouche, Vidéo) : seul l'outil de création correspondant est proposé,
  // sinon le modèle peut en choisir un autre (vu : une retouche transformée en vidéo).
  const only = FORCED_TOOL[request.mode];
  const tools = toolsFor(request.web).filter(
    (t) => !only || !(MEDIA_TOOLS as readonly string[]).includes(t.function.name) || t.function.name === only,
  );

  const resolveMedia = (id: string): MediaItem | undefined => {
    const short = id.trim().replace(/^.*\//, '').replace(/\.\w+$/, '');
    return [...uploads, ...run.record.outputs].find((m) => shortId(m) === short) ?? deps.store.findMedia(id);
  };

  const ids = uploads.map(shortId);
  const userText = ids.length ? `${request.prompt}\n\n(Images jointes : ${ids.join(', ')})` : request.prompt;
  run.emit({ type: 'status', text: 'Le modèle lit la demande…' });
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(request, ids) },
    { role: 'user', content: userText, images: uploads.length ? await Promise.all(uploads.map((u) => visionCopy(run, u))) : undefined },
  ];

  let created = 0;
  let nudged = false;
  // Une fois Draw Things passé, le modèle de langage se décharge à la fin de chaque tour.
  let mediaUsed = false;
  let finalText = '';

  for (let step = 0; step < deps.maxSteps; step++) {
    if (signal.aborted) throw new Error('Création annulée');
    const turn = await deps.ollama.chat(messages, tools, (delta) => run.emit({ type: 'assistant', delta }), signal, mediaUsed);
    messages.push({ role: 'assistant', content: turn.content, tool_calls: turn.toolCalls.length ? turn.toolCalls : undefined });

    if (!turn.toolCalls.length) {
      const forced = FORCED_TOOL[request.mode];
      // Petit modèle qui oublie d'appeler l'outil : on le relance une fois, puis on appelle l'outil nous-mêmes.
      if (forced && created === 0) {
        if (!nudged) {
          nudged = true;
          messages.push({ role: 'user', content: `Appelle maintenant l’outil ${forced} avec un prompt détaillé en anglais.` });
          continue;
        }
        const args: Record<string, unknown> = { prompt: turn.content.trim() || request.prompt };
        if (forced === 'edit_image') args.image_ids = ids;
        if (forced === 'generate_video' && ids[0]) args.start_image_id = ids[0];
        turn.toolCalls.push({ function: { name: forced, arguments: args } });
      } else {
        finalText = turn.content.trim();
        break;
      }
    }

    for (const call of turn.toolCalls) {
      const { name, arguments: args } = call.function;
      if (!tools.some((t) => t.function.name === name)) {
        const refusal = `Outil non disponible pour cette demande : ${name}. Outils autorisés : ${tools.map((t) => t.function.name).join(', ')}.`;
        run.emit({ type: 'tool_result', name, ok: false, summary: refusal });
        messages.push({ role: 'tool', tool_name: name, content: refusal });
        continue;
      }
      run.emit({ type: 'tool', name, args: summarizeArgs(args) });
      if ((MEDIA_TOOLS as readonly string[]).includes(name)) mediaUsed = true;
      if ((MEDIA_TOOLS as readonly string[]).includes(name)) run.emit({ type: 'status', text: 'Draw Things travaille…' });
      let content: string;
      try {
        const outcome = await execute(name, args, { run, studio: deps.studio, web: deps.web, resolveMedia });
        created += outcome.media.length;
        content = outcome.content;
        run.emit({ type: 'tool_result', name, ok: outcome.ok, summary: content.slice(0, 300) });
      } catch (error) {
        if (signal.aborted) throw error;
        content = `Erreur : ${error instanceof Error ? error.message : String(error)}`;
        run.emit({ type: 'tool_result', name, ok: false, summary: content });
      }
      messages.push({ role: 'tool', tool_name: name, content });
    }
    run.emit({ type: 'status', text: 'Le modèle fait le point…' });
  }

  if (!finalText) finalText = created ? 'Création terminée.' : 'Je n’ai rien créé : reformulez la demande ou choisissez un mode.';
  run.emit({ type: 'done', message: finalText });
}
