// Téléchargement web prudent : l'agent ne doit pas pouvoir lire le Mac ni le réseau local
// (Draw Things, Ollama, box, NAS…). On refuse toute adresse privée, locale ou réservée.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
// Pas de règle ::ffff:0:0/96 : Node l'applique aussi à toute adresse IPv4. Les adresses mappées sont
// converties en IPv4 avant vérification (voir isBlocked).
for (const [net, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

function isBlocked(address: string, family: number): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return blocked.check(mapped, 'ipv4');
  if (/^::ffff:/i.test(address)) return true; // forme hexadécimale d'une IPv4 mappée : refusée par prudence
  return blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Adresse invalide : ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Seuls http et https sont autorisés');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost')) throw new Error('Adresse locale refusée');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  for (const { address, family } of addresses) {
    if (isBlocked(address, family)) throw new Error('Adresse privée ou locale refusée');
  }
  return url;
}

// User-agent honnête : Atelier ne se fait pas passer pour un navigateur.
const USER_AGENT = 'Atelier/0.1 (studio local de création ; lecture ponctuelle)';

/** fetch avec délai maximal, vérification de l'adresse à chaque redirection et taille plafonnée. */
export async function safeFetch(raw: string, init: RequestInit & { timeoutMs: number; maxBytes?: number }): Promise<{ url: string; type: string; body: string }> {
  let target = raw;
  for (let hop = 0; hop < 5; hop++) {
    const url = await assertPublicUrl(target);
    const res = await fetch(url, {
      ...init,
      redirect: 'manual',
      headers: { 'user-agent': USER_AGENT, 'accept-language': 'fr,en;q=0.8', ...init.headers },
      signal: AbortSignal.timeout(init.timeoutMs),
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      target = new URL(location, url).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url.hostname}`);
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const max = init.maxBytes ?? 2_000_000;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        break;
      }
    }
    return { url: url.toString(), type: res.headers.get('content-type') ?? '', body: Buffer.concat(chunks).toString('utf8') };
  }
  throw new Error('Trop de redirections');
}
