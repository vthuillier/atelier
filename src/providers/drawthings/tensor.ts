// Format d'image de Draw Things : tenseur CCV NNC (en-tête de 68 octets + pixels float16 NHWC).
// Les valeurs vont de -1 à 1. Référence : Libraries/GRPC du dépôt draw-things-community.

const HEADER_BYTES = 68;
const CCV_TENSOR_CPU_MEMORY = 0x1;
const CCV_TENSOR_FORMAT_NHWC = 0x02;
const CCV_16F = 0x20000;
const FPZIP_MAGIC = 1012247;

export interface RgbImage {
  width: number;
  height: number;
  /** Pixels RGB 8 bits, ligne par ligne (width * height * 3 octets). */
  data: Uint8Array;
}

/** Image RGB 8 bits → tenseur float16 attendu par Draw Things. */
export function rgbToTensor(image: RgbImage): Uint8Array {
  const { width, height, data } = image;
  const out = new Uint8Array(HEADER_BYTES + width * height * 3 * 2);
  const header = new DataView(out.buffer, 0, HEADER_BYTES);
  const fields = [0, CCV_TENSOR_CPU_MEMORY, CCV_TENSOR_FORMAT_NHWC, CCV_16F, 0, 1, height, width, 3];
  fields.forEach((value, index) => header.setUint32(index * 4, value, true));
  const pixels = new Float16Array(out.buffer, HEADER_BYTES, width * height * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (data[i] ?? 0) / 127.5 - 1;
  return out;
}

/**
 * Tenseur Draw Things → une image RGB par élément du lot.
 * Une vidéo peut arriver en un seul tenseur dont le lot (N) est le nombre d'images.
 */
export function tensorToRgb(bytes: Uint8Array): RgbImage[] {
  if (bytes.byteLength < HEADER_BYTES) throw new Error('Tenseur trop court');
  const header = new DataView(bytes.buffer, bytes.byteOffset, HEADER_BYTES);
  const magic = header.getUint32(0, true);
  if (magic === FPZIP_MAGIC) {
    throw new Error('Tenseur compressé (fpzip) : lancez le serveur Draw Things avec --no-response-compression');
  }
  const dataType = header.getUint32(12, true);
  if (dataType !== CCV_16F) throw new Error(`Type de tenseur non géré : 0x${dataType.toString(16)}`);
  const batch = header.getUint32(20, true) || 1;
  const height = header.getUint32(24, true);
  const width = header.getUint32(28, true);
  const channels = header.getUint32(32, true);
  const perImage = width * height * channels;
  const expected = HEADER_BYTES + batch * perImage * 2;
  if (bytes.byteLength < expected) throw new Error(`Tenseur incomplet (${bytes.byteLength}/${expected} octets)`);

  // Copie alignée : Float16Array exige un décalage pair.
  const raw = bytes.slice(HEADER_BYTES, expected);
  const values = new Float16Array(raw.buffer, raw.byteOffset, batch * perImage);
  const images: RgbImage[] = [];
  for (let n = 0; n < batch; n++) {
    const data = new Uint8Array(width * height * 3);
    const base = n * perImage;
    for (let p = 0, o = 0; p < width * height; p++) {
      for (let c = 0; c < 3; c++) {
        const v = values[base + p * channels + Math.min(c, channels - 1)] ?? -1;
        data[o++] = Math.max(0, Math.min(255, Math.round((v + 1) * 127.5)));
      }
    }
    images.push({ width, height, data });
  }
  return images;
}
