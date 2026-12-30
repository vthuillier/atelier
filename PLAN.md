# Plan détaillé : Atelier

## 1. Objectif
Une belle page web locale où l'on décrit en français une image, une retouche ou une vidéo. Un modèle Ollama orchestre (pas Claude). Draw Things calcule. La navigation web est optionnelle. Le code est un **connecteur** propre, rapide et facile à modifier.

## 2. Choix techniques et raisons

| Sujet | Choix | Pourquoi |
|---|---|---|
| Langage serveur | **TypeScript sur Node 26**, exécuté directement (type stripping, sans build) | Un seul langage avec la page. gRPC et FlatBuffers officiels existent en JS. Démarrage instantané. |
| Framework HTTP | **Hono** + @hono/node-server | Très léger, SSE intégré, routes lisibles. |
| Draw Things | **gRPC officiel** (`imageService.proto`) + configuration **FlatBuffers** générée depuis `config.fbs` | API la plus complète : aperçus en direct, références, vidéo. Plus rapide que l'API HTTP (tenseurs fp16 bruts, pas de base64 PNG). |
| Modèle agent | **qwen3.5:4b** (Ollama) | Outils, vision et 256K de contexte en 3,3 Go : laisse la place à FLUX et Wan sur 16 Go. |
| Image / retouche | **FLUX.3 [klein] 5.6B** (déjà installé) | Rapide (16 pas). Retouche à partir de références (jusqu'à 10 images). |
| Vidéo | **Wan 2.2 TI2V 5B** (8 bits) | Texte → vidéo et image → vidéo, 24 i/s, raisonnable sur 16 Go. |
| Médias | **ffmpeg** | Décodage de tout format, MP4 H.264 lisible partout. |
| Web | **API Wikipédia** (officielle, sans clé) par défaut, **SearXNG** en option | DuckDuckGo a été essayé, mais renvoie une vérification anti-robot : on ne la contourne pas. `safeFetch` refuse les adresses privées, contrôle chaque redirection, limite la taille et s'identifie honnêtement. |
| Page | **HTML/CSS/JS natifs**, sans build | Rien à compiler. Modules séparés. Suit Modern Web Guidance (`light-dark()`, `<dialog>`, `field-sizing`, `<progress>`, interrupteur). |

## 3. Déroulé d'une création
1. La page envoie `POST /api/runs` (multipart : demande, règles, web, type, format, nombre, durée, images ou références).
2. Le serveur valide, enregistre les images dans `data/runs/<id>/` et met la création en file.
3. **Agent** (`orchestrator.ts`) : consigne système, demande et images (vision) sont envoyées à Qwen avec les outils autorisés.
4. Qwen appelle `web_search` / `read_web_page` (si autorisé), puis `generate_image`, `edit_image` ou `generate_video` avec un prompt anglais détaillé.
5. **Studio** : décharge Qwen de la mémoire, construit la configuration, envoie à Draw Things, relaie les étapes et les aperçus, enregistre en PNG ou MP4.
6. Qwen reçoit le résultat et répond une phrase en français. Si un type a été imposé et que le modèle n'a rien créé, l'outil est appelé de force.
7. La page suit tout en direct par SSE (`/api/runs/:id/events`). Un rechargement rejoue le journal.

## 4. Sécurité
- Le serveur écoute **uniquement sur 127.0.0.1**. L'en-tête `Host` est vérifié, contre le DNS rebinding.
- Toute requête autre que GET exige l'en-tête `x-atelier: 1` : un autre site ne peut pas lancer de création.
- Les fichiers servis ont des noms filtrés par motif, sans remontée de dossier possible.
- Les images envoyées sont vérifiées par ffprobe (au plus 10 images de 40 Mo).
- Les outils web n'atteignent jamais le Mac ni le réseau local (IPv4 et IPv6, y compris les adresses mappées).

## 5. Tests
| Niveau | Contenu | État |
|---|---|---|
| Unitaires (`npm test`) | tenseurs (aller-retour, lot vidéo, refus fpzip), configuration FlatBuffers, 4k+1 images, tailles, fusion des réglages, préréglages, garde-fou réseau, analyse Wikipédia et DuckDuckGo, extraction de texte, filtrage des outils | 17/17 ✔ |
| Typage (`npm run typecheck`) | TypeScript strict | ✔ |
| Draw Things direct (`scripts/smoke-drawthings.ts`) | image 512², vidéo 17 images | ✔ |
| Bout en bout via l'API | type *Auto* + web : affiche du Pont du Gard | ✔ |
| Bout en bout via la page (Playwright) | type *Image* → visionneuse → *Retoucher* → retouche | ✔ |
| Vidéo via la page | *Animer* le renard retouché, 1 s (25 images) | ✔ |
| Web de bout en bout | *Auto* + web : Atomium (recherche, lecture de l'article, puis image) | ✔ |
| Impeccable (`detect`) | anti-patterns visuels | 0 alerte |

Bugs trouvés par les tests, et corrigés :
- Une règle IPv6 du garde-fou bloquait toutes les IPv4 publiques.
- Le flux SSE se fermait avant d'envoyer l'événement final.
- Avec une force de 1, Draw Things ignorait l'image de départ d'une vidéo (comparaison faite à 1, 0,95 et 0,75) : la force passe à 0,8.
- Qwen inventait la durée de la vidéo : le résultat de l'outil donne maintenant la durée réelle.
- Wan 2.2 TI2V 5B n'anime pas vraiment une photo dans Draw Things (`isI2v` vaut false pour ce modèle) : la vidéo restait figée. Ajout de **Wan 2.1 1.3B Fun InP** (préréglage `animate`), vérifié par empreinte SHA-256.
- Gestes : un prompt qui décrit le geste en étapes donne un vrai mouvement (mesure 6,8 contre 1,6 en partant d'une image-clé déjà dans la pose).
- Un type imposé (*Retouche*) pouvait produire une vidéo : seul l'outil du type choisi est maintenant proposé, et les autres appels sont refusés.
- TeaCache n'a aucun effet sur Wan 2.2 TI2V 5B : sortie identique au pixel près, même durée.

## 6. Pistes suivantes
- Agrandissement (upscaler Draw Things) comme 4ᵉ outil
- Choix du modèle dans la page (liste lue depuis Draw Things)
- Démarrage automatique d'Atelier (LaunchAgent, comme Draw Things)
- Modèle Ollama plus grand quand la mémoire le permet (qwen3.5:9b)
