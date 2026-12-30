<div align="center">

<img src="docs/atelier.webp" alt="La page d'Atelier : la demande à gauche, les créations en planche contact à droite" width="100%">

# Atelier

**Écris ce que tu veux voir. Ton Mac le dessine.**

Images, retouches et courtes vidéos, créées en local :<br>
un modèle Ollama joue le directeur artistique et pilote Draw Things.

![macOS](https://img.shields.io/badge/macOS-Apple_Silicon-120e0b?style=flat-square&logo=apple&logoColor=white)
![Node 26](https://img.shields.io/badge/Node-26-120e0b?style=flat-square&logo=nodedotjs&logoColor=5FA04E)
![TypeScript](https://img.shields.io/badge/TypeScript-7-120e0b?style=flat-square&logo=typescript&logoColor=3178C6)
![Ollama](https://img.shields.io/badge/Ollama-agent-120e0b?style=flat-square&logo=ollama&logoColor=white)
![GPL-3.0](https://img.shields.io/badge/licence-GPL--3.0-f4693b?style=flat-square)

[Démarrer](#démarrer) · [La page](#ce-que-fait-la-page) · [Personnaliser](#modifier-facilement) · [Pilote automatique](#pilote-automatique) · [Licence](#licence)

</div>

L'agent comprend la demande, cherche sur le web si tu l'autorises, écrit le prompt et lance le calcul.

```mermaid
flowchart LR
    A(["Navigateur"]) --> B["Atelier<br>127.0.0.1:7870"]
    B --> C["Ollama<br>agent et vision"]
    B --> D["Draw Things<br>FLUX.3 klein, Wan 2.2"]
    B -. "si autorisé" .-> E["Web<br>Wikipédia ou SearXNG"]
```

Atelier sert aussi de moteur d'images et de clips à [Rude](https://github.com/vthuillier/Rude), le studio vidéo piloté par Claude Code.

## Démarrer

Il faut un Mac Apple Silicon, Node 26, [Homebrew](https://brew.sh) et, pour les réglages livrés, 16 Go de mémoire.

**1. Atelier et le modèle de langage**

```sh
git clone https://github.com/vthuillier/atelier.git
cd atelier
npm ci
brew install ffmpeg ollama
brew services start ollama
ollama pull qwen3.5:4b
```

**2. Le serveur Draw Things**

Télécharge `gRPCServerCLI-macOS` depuis les [versions de Draw Things](https://github.com/drawthingsai/draw-things-community/releases), rends-le exécutable, puis lance-le sur ton dossier de modèles :

```sh
gRPCServerCLI-macOS <dossier des modèles> --address 127.0.0.1 --port 7859 --no-tls --no-response-compression
```

`--no-response-compression` est indispensable : Atelier ne lit pas les réponses compressées. Les modèles se téléchargent depuis l'application Draw Things ; les fichiers attendus sont listés dans [`config/models.json`](config/models.json) (`model` et `requires`).

**3. La page**

```sh
npm start            # puis ouvrir http://127.0.0.1:7870
npm run dev          # idem, redémarre à chaque modification du code serveur
```

Les pastilles en haut à droite indiquent si chaque service répond.

## Ce que fait la page

| Zone | Rôle |
|---|---|
| **Demande** | Texte libre. <kbd>⌘ Entrée</kbd> lance la création. |
| **Type** | *Auto* : l'agent choisit. *Image*, *Retouche* ou *Vidéo* forcent l'outil. |
| **Images de départ** | Glisser, coller ou choisir. La 1ʳᵉ est la « base », les suivantes servent de références (style, objet, personne). |
| **Format / Nombre / Durée** | Carré, portrait, paysage ou panoramique. De 1 à 4 images. Vidéo de 1 à 5 s. |
| **Navigation web** | Désactivée : l'agent ne voit même pas les outils web. Activée : il peut chercher et lire des pages publiques. Les adresses locales et privées sont toujours refusées. |
| **Mes règles** | Consignes permanentes (style maison, interdits), gardées dans le navigateur et prioritaires pour l'agent. |
| **Planche contact** | Toutes les créations. Un clic ouvre la visionneuse : *Retoucher*, *Animer*, *Télécharger*, *Copier le prompt*. |

Les fichiers sont rangés dans `data/runs/<date-heure-id>/`, avec un `run.json` qui garde la demande, le journal de l'agent et les résultats.

## Organisation du code

```
config/
  settings.json         réglages (ports, modèle Ollama, web, stockage)
  settings.local.json   (facultatif, ignoré par git) tes surcharges locales
  models.json           préréglages Draw Things : image, edit, video, animate
  models.tuned.json     (écrit par le pilote automatique, ignoré par git) ajustements par-dessus models.json
  tuner.json            pilote automatique : variantes et plages permises, cas d'essai, poids de la note
src/
  server.ts             point d'entrée : assemble les briques
  config.ts             lecture et fusion des réglages
  http/app.ts           API REST, flux d'événements (SSE), fichiers, page
  jobs/runs.ts          créations : file d'attente, journal, sauvegarde
  agent/
    prompts.ts          consigne système de l'agent (en français)
    tools.ts            outils proposés au modèle et leur exécution
    orchestrator.ts     boucle agent : modèle → outils → modèle…
  tuner/                pilote automatique (agent Ollama qui améliore les réglages tout seul)
    main.ts             lancement : boucle, --once, --status, --rollback
    autopilot.ts        cycle : mesurer l'actuel, proposer, essayer, juger, adopter
    space.ts            espace de réglages borné (rien hors des plages de tuner.json)
    runner.ts           calcul d'un cas d'essai auprès de Draw Things
    metrics.ts          mesures ffmpeg : mouvement, flou, scintillement, planche d'images
    judge.ts            note par le modèle Ollama (vision, JSON imposé, moyenne de 3 avis)
    score.ts            note finale pondérée
  media/
    studio.ts           image / retouche / vidéo via Draw Things, aperçus, enregistrement
    ffmpeg.ts           décodage, PNG/JPEG, MP4
  providers/
    ollama/client.ts    chat en streaming avec outils, déchargement mémoire
    drawthings/         client gRPC, configuration FlatBuffers, tenseurs
    web/                recherche, lecture de page, garde-fou anti-réseau-local
public/                 page web (HTML/CSS/JS sans build)
  css/tokens.css        couleurs, typo, espacements : tout le thème
  js/                   un fichier par brique (api, composer, session, viewer…)
test/                   tests unitaires (node:test)
vendor/drawthings/      schémas officiels (.proto, .fbs)
scripts/                génération FlatBuffers, test direct de Draw Things
```

## Modifier facilement

- **Changer de modèle Ollama** : `ollama pull <modèle>`, puis `"ollama": { "model": "<modèle>" }` dans `config/settings.local.json`. Le modèle doit gérer les *tools*, et la *vision* pour comprendre les images envoyées.
- **Changer de modèle d'image ou de vidéo, de pas, de taille** : modifier `config/models.json`. Le nom du modèle est celui du fichier `.ckpt` dans le dossier de modèles Draw Things. `requires` liste les fichiers qui doivent être présents.
- **Changer le comportement de l'agent** : `src/agent/prompts.ts`.
- **Ajouter un outil** (par ex. « agrandir ») : une entrée dans `TOOLS` et un `case` dans `execute()` (`src/agent/tools.ts`), puis la méthode correspondante dans `Studio`.
- **Recherche web** : par défaut l'API officielle de Wikipédia (français puis anglais, sans clé), idéale pour vérifier un lieu, un monument, un objet ou un animal. Pour une vraie recherche web générale, branche ton SearXNG : `"web": { "provider": "searxng", "searxngUrl": "http://…" }`. DuckDuckGo est aussi disponible, mais il bloque souvent les programmes par une vérification anti-robot. Atelier ne la contourne pas.
- **Fidélité ou mouvement d'une vidéo animée depuis une image** : `imageStrength` dans le préréglage `video` (0,8 par défaut ; plus bas = plus fidèle, moins de mouvement). À 1, Draw Things ignore l'image.
- **Animer une photo** : quand une vidéo part d'une image, Atelier utilise le préréglage `animate` : depuis le 16/12/2026, **Wan 2.2 I2V A14B + Lightning, 8 étapes** (deux modèles 14B qui se passent le relais à 10 % du calcul, chacun avec son LoRA Lightning ; ≈ 6 min pour 2 s, le plus net mesuré). L'ancien Wan 2.1 1.3B Fun InP reste déclaré comme variante dans `config/tuner.json`. C'est un vrai modèle image → vidéo : la vidéo démarre exactement sur la photo. Wan 2.2 TI2V 5B (`video`) reste utilisé pour les vidéos créées à partir du texte seul. Dans Draw Things, il ne sait pas animer une photo (vérifié dans son code source). Les gestes passent par le prompt : Qwen les décrit comme une suite d'étapes visibles (`src/agent/prompts.ts`).
- **TeaCache** (accélération) : option `teaCache` d'un préréglage, par exemple `"teaCache": { "threshold": 0.1 }`. Mesuré le 16/12/2026 : **aucun effet sur Wan 2.2 TI2V 5B**. Vidéo identique au pixel près, même durée (180 s), car Draw Things ne prévoit pas TeaCache pour ce modèle. Elle reste disponible pour d'autres modèles vidéo.
- **Thème** : `public/css/tokens.css`. Le clair et le sombre suivent le système.
- **Mise à jour de Draw Things** : remplacer les fichiers de `vendor/drawthings/`, puis `npm run gen`.

## Pilote automatique

Un agent Ollama (le même Qwen) améliore les réglages tout seul, sans rien demander :

1. il attend que le Mac soit inoccupé depuis 20 min et qu'Atelier ne calcule rien ;
2. il mesure le réglage en place sur des cas d'essai fixes (`config/tuner.json` : pompier et renard à animer, un port en vidéo, un portrait et une affiche en image) ;
3. il propose un nouvel essai (2 fois sur 3 c'est Qwen qui raisonne sur les résultats précédents, 1 fois sur 3 un petit pas au hasard) ;
4. il note chaque résultat : avis de Qwen sur une planche d'images (moyenne de 3), netteté, mouvement, scintillement, durée de calcul ;
5. si l'essai bat le réglage en place de plus de 0,04, il le confirme avec une seconde graine, puis l'**adopte** en écrivant `config/models.tuned.json`. Atelier le prend en compte immédiatement, sans redémarrer.

Il cède la place dès que tu lances une création dans Atelier : l'essai en cours est abandonné et sera refait plus tard.

**Garde-fous** : il ne modifie pas le code, ne touche pas à la consigne de l'agent, ne télécharge aucun modèle et ne supprime rien. Il n'essaie que les variantes et les plages déclarées dans `config/tuner.json` (les propositions de Qwen y sont ramenées de force), et ignore une variante dont un fichier manque.

```sh
npm run autopilot -- --status            # réglages en place, nombre d'essais
npm run autopilot -- --once animate      # un cycle tout de suite (cibles : animate, video, image)
npm run autopilot -- --rollback animate  # annule la dernière adoption de cette cible
```

- Rapport lisible : `data/tuner/RAPPORT.md` ; journal complet : `data/tuner/journal.jsonl` ; vidéos et images d'essai : `data/tuner/essais/`.
- Revenir aux réglages d'origine : supprimer `config/models.tuned.json`.
- Pour qu'il tourne en permanence, lance `npm run autopilot` depuis un service macOS (LaunchAgent). Le dépôt n'en fournit pas.
- Le juge est un petit modèle (4B) : il repère très bien un résultat raté, moins bien les nuances. C'est pour cela qu'il y a 3 avis, une marge et une seconde graine.

## Vérifier

```sh
npm test              # tests unitaires
npm run typecheck     # TypeScript strict
node scripts/smoke-drawthings.ts image   # appel direct à Draw Things → data/smoke.png
```

## Mémoire (16 Go)

Le modèle de langage et le modèle d'image ne tiennent pas ensemble en mémoire. Atelier décharge donc Qwen d'Ollama juste avant chaque calcul Draw Things (`unloadBeforeGeneration`). Les créations passent une par une dans une file d'attente.

Temps mesurés sur ce Mac mini :
- image 1216×832 : ≈ 50 s
- retouche : ≈ 2 min
- vidéo de 1 s (25 images, 832×448) : plusieurs minutes
- animation d'une photo, 2 s (33 images, 512×768) : ≈ 5 min ; 4 s : ≈ 11 min

## Licence

Atelier est publié sous [GNU GPL version 3](LICENSE).

`vendor/drawthings/` contient les schémas officiels de [draw-things-community](https://github.com/drawthingsai/draw-things-community), sous GPL-3.0, et `src/providers/drawthings/generated/` en est tiré : voir [`vendor/drawthings/ORIGINE.md`](vendor/drawthings/ORIGINE.md).

Les modèles (FLUX, Wan, Chroma, Qwen) ne font pas partie du dépôt. Chacun a sa propre licence : vérifie-la avant un usage commercial.
