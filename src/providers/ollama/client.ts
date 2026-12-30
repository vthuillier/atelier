// Client minimal de l'API Ollama (/api/chat en flux, appels d'outils, déchargement du modèle).
import type { Settings } from '../../config.ts';

export interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Images en base64 (sans préfixe data:) pour les modèles qui voient. */
  images?: string[];
  tool_calls?: ToolCall[];
  tool_name?: string;
}

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatTurn {
  content: string;
  toolCalls: ToolCall[];
}

interface StreamChunk {
  message?: { content?: string; thinking?: string; tool_calls?: ToolCall[] };
  done?: boolean;
  error?: string;
}

export class OllamaClient {
  private readonly config: Settings['ollama'];

  constructor(config: Settings['ollama']) {
    this.config = config;
  }

  get model() {
    return this.config.model;
  }

  /** Modèles installés localement. */
  async listModels(): Promise<string[]> {
    const res = await fetch(new URL('/api/tags', this.config.url), { signal: AbortSignal.timeout(3000) });
    const data = (await res.json()) as { models?: { name: string }[] };
    return (data.models ?? []).map((m) => m.name);
  }

  /** Un tour de conversation, en flux : `onText` reçoit le texte au fil de l'eau. */
  async chat(messages: ChatMessage[], tools: ToolDefinition[], onText: (delta: string) => void, signal?: AbortSignal, unloadAfter = false): Promise<ChatTurn> {
    const res = await fetch(new URL('/api/chat', this.config.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        tools,
        stream: true,
        think: this.config.think,
        // 0 = Ollama décharge le modèle dès la réponse terminée (libère la mémoire pour Draw Things).
        ...(unloadAfter ? { keep_alive: 0 } : {}),
        options: { num_ctx: this.config.contextLength, temperature: 0.6 },
      }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`Ollama : HTTP ${res.status} ${await res.text().catch(() => '')}`);

    let content = '';
    const toolCalls: ToolCall[] = [];
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const data = JSON.parse(line) as StreamChunk;
        if (data.error) throw new Error(`Ollama : ${data.error}`);
        const delta = data.message?.content ?? '';
        if (delta) {
          content += delta;
          onText(delta);
        }
        if (data.message?.tool_calls) toolCalls.push(...data.message.tool_calls);
      }
    }
    return { content, toolCalls };
  }

  /** Libère la mémoire du modèle (utile avant une génération Draw Things sur 16 Go). */
  async unload(): Promise<void> {
    await fetch(new URL('/api/generate', this.config.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.config.model, keep_alive: 0 }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    // keep_alive: 0 ne libère pas tout de suite (le modèle reste « Stopping… » quelques secondes) :
    // sans attente, Draw Things démarre pendant que 4 Go sont encore occupés et macOS tue son serveur (JETSAM).
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const loaded = await fetch(new URL('/api/ps', this.config.url), { signal: AbortSignal.timeout(5_000) })
        .then((r) => r.json() as Promise<{ models?: unknown[] }>)
        .then((d) => d.models?.length ?? 0)
        .catch(() => 0);
      if (loaded === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}
