// Outils proposés au modèle Ollama. Pour ajouter un outil : une entrée dans TOOLS + son traitement dans execute().
import type { ToolDefinition } from '../providers/ollama/client.ts';
import type { WebTools } from '../providers/web/search.ts';
import type { Studio } from '../media/studio.ts';
import type { MediaItem, Run } from '../jobs/runs.ts';

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDefinition => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const PROMPT = { type: 'string', description: 'Prompt détaillé, en anglais, sans durée ni réglage technique.' };

export const MEDIA_TOOLS = ['generate_image', 'edit_image', 'generate_video'] as const;

const TOOLS = {
  generate_image: tool(
    'generate_image',
    'Crée une ou plusieurs images à partir d’un texte. Par défaut : FLUX.3 klein, rapide. Avec photo_mode : Chroma1 HD, photo ultra réaliste (peau, lumière), sans censure.',
    {
      prompt: PROMPT,
      photo_mode: {
        type: 'string',
        enum: ['fast', 'precise'],
        description: 'Seulement si l’utilisateur demande une photo ultra réaliste. fast = ~5 min par image ; precise = ~11 min, réalisme maximal (à choisir si l’utilisateur veut le meilleur rendu).',
      },
    },
    ['prompt'],
  ),
  edit_image: tool(
    'edit_image',
    'Retouche une image ou en combine plusieurs. La première image est celle à modifier, les suivantes servent de références (style, objet, personne).',
    { prompt: PROMPT, image_ids: { type: 'array', items: { type: 'string' }, description: 'Identifiants des images, la principale en premier.' } },
    ['prompt', 'image_ids'],
  ),
  generate_video: tool(
    'generate_video',
    'Crée une courte vidéo (quelques secondes, Wan 2.2) à partir d’un texte, éventuellement animée à partir d’une image de départ.',
    { prompt: PROMPT, start_image_id: { type: 'string', description: 'Facultatif : identifiant de l’image de départ.' } },
    ['prompt'],
  ),
  web_search: tool('web_search', 'Cherche sur le web. Renvoie titres, adresses et extraits.', { query: { type: 'string' } }, ['query']),
  read_web_page: tool('read_web_page', 'Lit le texte d’une page web trouvée avec web_search.', { url: { type: 'string' } }, ['url']),
} satisfies Record<string, ToolDefinition>;

export type ToolName = keyof typeof TOOLS;

export function toolsFor(web: boolean): ToolDefinition[] {
  return Object.entries(TOOLS)
    .filter(([name]) => web || (name !== 'web_search' && name !== 'read_web_page'))
    .map(([, def]) => def);
}

export interface ToolContext {
  run: Run;
  studio: Studio;
  web: WebTools | null;
  /** Images utilisables par leur identifiant (envois de l'utilisateur et créations de cette run). */
  resolveMedia: (id: string) => MediaItem | undefined;
}

export interface ToolOutcome {
  ok: boolean;
  /** Texte renvoyé au modèle. */
  content: string;
  media: MediaItem[];
}

/** Identifiant court donné au modèle : « upload-1 », « out-2 »… */
export const shortId = (item: MediaItem) => item.file.replace(/\.\w+$/, '');

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export async function execute(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const { run, studio } = ctx;
  const describe = (items: MediaItem[]) =>
    `Créé : ${items.map((m) => `${shortId(m)} (${m.kind === 'video' ? `vidéo de ${run.record.request.seconds} s` : 'image'}, ${m.width}x${m.height})`).join(', ')}. Ces identifiants sont réutilisables. Décris le résultat tel quel, sans inventer de durée ni de détail.`;

  switch (name as ToolName) {
    case 'generate_image': {
      const prompt = str(args.prompt);
      if (!prompt) return { ok: false, content: 'Il manque le prompt.', media: [] };
      const media = await studio.generateImage(run, prompt, args.photo_mode === 'fast' || args.photo_mode === 'precise' ? args.photo_mode : undefined);
      return { ok: true, content: describe(media), media };
    }
    case 'edit_image': {
      const prompt = str(args.prompt);
      const ids = Array.isArray(args.image_ids) ? args.image_ids.map(String) : [];
      const sources = ids.map((id) => ctx.resolveMedia(id)).filter((m): m is MediaItem => m?.kind === 'image');
      if (!prompt || !sources.length) {
        return { ok: false, content: `Il faut un prompt et au moins un identifiant d’image valide (reçu : ${ids.join(', ') || 'aucun'}).`, media: [] };
      }
      const media = await studio.editImage(run, prompt, sources);
      return { ok: true, content: describe(media), media };
    }
    case 'generate_video': {
      const prompt = str(args.prompt);
      if (!prompt) return { ok: false, content: 'Il manque le prompt.', media: [] };
      const startId = str(args.start_image_id);
      const start = startId ? ctx.resolveMedia(startId) : undefined;
      if (startId && start?.kind !== 'image') return { ok: false, content: `Image de départ inconnue : ${startId}`, media: [] };
      const media = await studio.generateVideo(run, prompt, start);
      return { ok: true, content: describe(media), media };
    }
    case 'web_search': {
      if (!ctx.web) return { ok: false, content: 'Accès au web désactivé.', media: [] };
      const results = await ctx.web.search(str(args.query));
      const content = results.length
        ? results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n')
        : 'Aucun résultat.';
      return { ok: true, content, media: [] };
    }
    case 'read_web_page': {
      if (!ctx.web) return { ok: false, content: 'Accès au web désactivé.', media: [] };
      const page = await ctx.web.read(str(args.url));
      return { ok: true, content: `${page.title}\n${page.url}\n\n${page.text}`, media: [] };
    }
    default:
      return { ok: false, content: `Outil inconnu : ${name}`, media: [] };
  }
}
