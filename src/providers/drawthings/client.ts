// Client gRPC du serveur Draw Things (gRPCServerCLI ou app Draw Things en mode serveur).
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { ROOT } from '../../config.ts';

const PROTO = resolve(ROOT, 'vendor/drawthings/imageService.proto');

export interface Hint {
  /** Type d'indice Draw Things : « shuffle » = image de référence (moodboard). */
  type: string;
  tensors: { tensor: Uint8Array; weight: number }[];
}

export interface GenerateRequest {
  prompt: string;
  negativePrompt: string;
  configuration: Uint8Array;
  /** Image de départ (canevas), au format tenseur. */
  image?: Uint8Array;
  hints?: Hint[];
}

export interface Progress {
  stage: string;
  step?: number;
  /** Aperçu basse définition pendant le calcul, au format tenseur. */
  preview?: Uint8Array;
}

export interface GenerateResult {
  /** Un tenseur par image générée (une vidéo peut tenir dans un seul tenseur multi-images). */
  images: Uint8Array[];
  audio: Uint8Array[];
}

interface RawResponse {
  generatedImages?: Buffer[];
  generatedAudio?: Buffer[];
  currentSignpost?: Record<string, { step?: number } | undefined>;
  previewImage?: Buffer;
  chunkState?: string;
  remoteDownload?: { bytesReceived: string; bytesExpected: string };
}

type Stub = grpc.Client & {
  Echo: (req: object, opts: grpc.CallOptions, cb: (err: grpc.ServiceError | null, res: { files: string[] }) => void) => void;
  GenerateImage: (req: object) => grpc.ClientReadableStream<RawResponse>;
};

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();

export class DrawThingsClient {
  private readonly stub: Stub;
  private readonly sharedSecret: string | undefined;

  constructor(address: string, sharedSecret?: string | null) {
    const definition = protoLoader.loadSync(PROTO, { keepCase: true, longs: String, enums: String, defaults: false });
    const pkg = grpc.loadPackageDefinition(definition) as unknown as {
      ImageGenerationService: new (addr: string, creds: grpc.ChannelCredentials, opts: object) => Stub;
    };
    this.stub = new pkg.ImageGenerationService(address, grpc.credentials.createInsecure(), {
      'grpc.max_receive_message_length': -1,
      'grpc.max_send_message_length': -1,
    });
    this.sharedSecret = sharedSecret ?? undefined;
  }

  /** Vérifie que le serveur répond et liste les fichiers de modèles qu'il voit. */
  listFiles(timeoutMs = 4000): Promise<string[]> {
    return new Promise((ok, fail) => {
      this.stub.Echo(
        { name: 'atelier', sharedSecret: this.sharedSecret },
        { deadline: Date.now() + timeoutMs },
        (err, res) => (err ? fail(err) : ok(res.files ?? [])),
      );
    });
  }

  /**
   * Lance une génération. Les images et références sont envoyées une seule fois dans `contents`
   * et référencées par leur empreinte SHA-256, comme le fait l'app Draw Things.
   */
  generate(request: GenerateRequest, onProgress: (p: Progress) => void, signal?: AbortSignal): Promise<GenerateResult> {
    const contents = new Map<string, Uint8Array>();
    const ref = (tensor: Uint8Array) => {
      const hash = sha256(tensor);
      contents.set(hash.toString('hex'), tensor);
      return hash;
    };

    const body = {
      prompt: request.prompt,
      negativePrompt: request.negativePrompt,
      configuration: Buffer.from(request.configuration),
      scaleFactor: 1,
      user: 'atelier',
      device: 'LAPTOP',
      chunked: true,
      sharedSecret: this.sharedSecret,
      ...(request.image ? { image: ref(request.image) } : {}),
      hints: (request.hints ?? []).map((h) => ({
        hintType: h.type,
        tensors: h.tensors.map((t) => ({ tensor: ref(t.tensor), weight: t.weight })),
      })),
      contents: [...contents.values()].map((c) => Buffer.from(c)),
    };

    return new Promise((ok, fail) => {
      const call = this.stub.GenerateImage(body);
      const images: Uint8Array[] = [];
      const audio: Uint8Array[] = [];
      let imageChunks: Buffer[] = [];
      let audioChunks: Buffer[] = [];
      const onAbort = () => call.cancel();
      signal?.addEventListener('abort', onAbort, { once: true });

      call.on('data', (res: RawResponse) => {
        if (res.currentSignpost) {
          const [stage, detail] = Object.entries(res.currentSignpost).find(([, v]) => v !== undefined) ?? ['unknown', undefined];
          onProgress({ stage, step: detail?.step, preview: res.previewImage });
        } else if (res.remoteDownload) {
          onProgress({ stage: 'download' });
        }
        // Réponses découpées en morceaux de 4 Mo : on recolle jusqu'au dernier morceau.
        const last = res.chunkState !== 'MORE_CHUNKS';
        if (res.generatedImages?.length) {
          imageChunks.push(...res.generatedImages);
          if (last) {
            images.push(new Uint8Array(Buffer.concat(imageChunks)));
            imageChunks = [];
          }
        }
        if (res.generatedAudio?.length) {
          audioChunks.push(...res.generatedAudio);
          if (last) {
            audio.push(new Uint8Array(Buffer.concat(audioChunks)));
            audioChunks = [];
          }
        }
      });
      call.on('error', (err: grpc.ServiceError) => {
        signal?.removeEventListener('abort', onAbort);
        fail(err.code === grpc.status.CANCELLED ? new Error('Génération annulée') : err);
      });
      call.on('end', () => {
        signal?.removeEventListener('abort', onAbort);
        images.length ? ok({ images, audio }) : fail(new Error('Draw Things n’a renvoyé aucune image'));
      });
    });
  }

  close() {
    this.stub.close();
  }
}
