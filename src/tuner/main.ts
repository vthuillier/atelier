// Lancement du pilote automatique.
//   npm run autopilot              boucle sans fin : travaille quand le Mac est inoccupé et qu'Atelier ne calcule rien
//   npm run autopilot -- --once [cible]   un seul cycle, tout de suite
//   npm run autopilot -- --status         réglages en place et nombre d'essais
//   npm run autopilot -- --rollback <cible>  annule la dernière adoption de cette cible
import { execFileSync } from 'node:child_process';
import { loadSettings } from '../config.ts';
import { DrawThingsClient } from '../providers/drawthings/client.ts';
import { Autopilot, Yielded, loadTunerConfig } from './autopilot.ts';

const settings = loadSettings();
const config = loadTunerConfig();
const drawThings = new DrawThingsClient(settings.drawThings.address, settings.drawThings.sharedSecret);
const pilot = new Autopilot(settings, config, drawThings);
const [command, arg] = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toLocaleString('fr-FR'), '·', ...a);

/** Minutes depuis la dernière action au clavier ou à la souris (macOS). */
function idleMinutes(): number {
  try {
    const out = execFileSync('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { encoding: 'utf8' });
    const ns = Number(/"HIDIdleTime" = (\d+)/.exec(out)?.[1] ?? 0);
    return ns / 1e9 / 60;
  } catch {
    return 0;
  }
}

async function once(target?: string) {
  try {
    log(await pilot.cycle(target));
  } catch (error) {
    if (error instanceof Yielded) log('Pause : Atelier a besoin de Draw Things, le pilote reprendra plus tard.');
    else log('Erreur :', error instanceof Error ? error.message : error);
  }
}

if (command === '--status') {
  console.log(pilot.status());
} else if (command === '--rollback') {
  if (!arg) throw new Error('Préciser la cible, ex. --rollback animate');
  console.log(pilot.rollback(arg));
} else if (command === '--once') {
  await once(arg);
} else {
  log(`Pilote automatique démarré : il travaille après ${config.idleMinutes} min d'inactivité, quand Atelier ne calcule rien.`);
  pilot.writeReport();
  for (;;) {
    if (idleMinutes() >= config.idleMinutes && !(await pilot.atelierBusy())) {
      await once();
      await sleep(config.pauseMinutes * 60_000);
    } else {
      await sleep(60_000);
    }
  }
}
drawThings.close();
