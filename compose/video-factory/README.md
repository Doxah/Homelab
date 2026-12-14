# video-factory (Mini PC)

Usine à vidéos TikTok verticales. Chaque matin, Claude Code propose 10 thèmes tendance. Je choisis les 2 vidéos du jour
en répondant dans un salon Discord, Claude Code les crée avec HyperFrames (HTML → MP4) : vidéos **en anglais, de 60 à 70 s,
présentées par Bob** (personnage maison, fiche relue dans Notion à chaque exécution), avec la voix off Kokoro « Adam ».
Puis la vidéo arrive dans le même salon Discord. **Je publie à la main** dans TikTok Studio.

```
08:00 n8n ──POST /jobs {kind: themes}──► worker ──claude -p (WebSearch)──► themes.json
      n8n ──Discord « 10 thèmes »──► je réponds dans le salon (« 3 make it funny »…) ◄──lu toutes les minutes── n8n (4 h max, sinon les 2 premiers)
      n8n ──Notion : fiche de Bob──► n8n ──POST /jobs × 2 (brief + fiche)──► worker ──claude -p + /hyperframes──► voice.wav (Kokoro) → out.mp4 + caption.txt
      n8n ──GET /jobs (polling 60 s)──► Discord « Vidéo prête » + légende + aperçu MP4 (≤ 10 Mo) + chemin de l'original
```

| | |
|---|---|
| Conteneur | `video-factory-worker` : image locale construite depuis `worker/` (Node 22, Claude Code, HyperFrames, Chromium, FFmpeg, Kokoro) |
| Accès | **Aucun port publié.** Seul n8n le joint, sur le réseau interne `video-factory-n8n` (créé par la stack n8n), avec `Authorization: Bearer <WORKER_TOKEN>` |
| Sortie | `./videos/<id>/` : `out.mp4` (original 1080p), `discord.mp4` (aperçu ≤ 9,5 Mo, 720p si besoin), `caption.txt`, `job.json` (état), `claude.log`, sources HTML. Purge automatique après 30 jours |
| Secrets | `secrets.sops.env` : `CLAUDE_CODE_OAUTH_TOKEN`, `WORKER_TOKEN` |
| Workflow | [`n8n/workflow-video-factory.json`](n8n/workflow-video-factory.json), généré par [`n8n/generer-workflow.py`](n8n/generer-workflow.py) (modifier le script, pas le JSON) |
| Pilotage | Discord : un bot privé poste et lit dans un salon de mon serveur (API REST appelée par n8n, aucun webhook entrant) |

## Choix
| Sujet | Choix | Pourquoi |
|---|---|---|
| Claude | CLI officiel `claude -p` + jeton `claude setup-token` (abonnement Pro) | La seule méthode conforme à l'abonnement. `ANTHROPIC_API_KEY` est interdite : le conteneur refuse de démarrer si elle existe |
| Concurrence | 1 job à la fois, file en mémoire | Les limites de l'abonnement Pro sont partagées avec mon usage perso |
| Outils de Claude | Job `themes` : `WebSearch,WebFetch,Read,Write`. Job `video` : `Read,Write,Edit,Glob,Grep,Bash(hyperframes:*),Bash(ffprobe:*)` | Le job qui lit le web ne lance aucune commande. Le job qui lance des commandes n'a pas le web. Jamais `--dangerously-skip-permissions` |
| CLI HyperFrames | Binaire global figé, jamais `npx` | Le lanceur des skills (`plugin-cli.mjs`) téléchargerait à chaque fois la dernière version publiée sur npm |
| Skills | Copiés depuis le paquet npm figé vers `~/.claude/skills` (`hyperframes`, `hyperframes-cli`, `media-use`) | Même version que la CLI ; équivalent de `npx skills add heygen-com/hyperframes` |
| Voix | Kokoro `am_adam`, en local (`hyperframes tts`), modèle préchargé dans l'image | Gratuit, rien ne sort. Voix anglaise américaine |
| Langue | `en` (réglage `langue` du workflow : `en` ou `fr`) | En français, Adam garde un fort accent américain |
| Présentateur | Bob : images dans [`templates/bob/`](templates/bob/), fiche texte dans Notion | Les images sont copiées dans `assets/character/` de chaque job ; la fiche est lue par n8n (nœud Notion) et transmise dans le job (`character`) |
| Prompts, images | Montés en lecture seule (`./worker/prompts`, `./templates`) | Un `git pull` suffit pour les modifier, sans reconstruire l'image |
| Musique, images | Aucune | Aucune ressource sous copyright : texte, formes, dégradés et SVG générés |
| Discord | Bot appelé par n8n en HTTP (`Authorization: Bot …`), réponse lue par sondage toutes les minutes | Aucune URL publique : Discord n'appelle jamais le homelab, rien à ouvrir dans Cloudflare. Répondre marche hors du LAN, contrairement au formulaire n8n |
| `read_only` | `false` (exception au [modèle](../_modele/README.md)) | Claude Code, HyperFrames et Chromium écrivent dans le dossier personnel et les caches |

## Mise en service
Chemins : dépôt dans `~/Homelab` sur le Mini PC. Prérequis : stacks `traefik` et `n8n` en place.

1. **Jeton Claude** (sur le PC Windows, avec le compte de l'abonnement Pro) :
   ```powershell
   claude setup-token                               # ouvre le navigateur, affiche un jeton sk-ant-oat01-… valable 1 an
   sops compose/video-factory/secrets.sops.env      # décommenter CLAUDE_CODE_OAUTH_TOKEN, coller le jeton
   ```
   `WORKER_TOKEN` est déjà généré dans le fichier. Noter la date d'expiration du jeton Claude (rappel dans un an).
   Commit, push, puis `git pull` sur le Mini PC.
2. **Redémarrer n8n** (réseau `video-factory-n8n`, autorisation SSRF du worker) :
   ```bash
   cd ~/Homelab
   scripts/compose-up.sh n8n
   ```
3. **Dossier de sortie**, avant le premier lancement :
   ```bash
   mkdir -p compose/video-factory/videos && ls -ldn compose/video-factory/videos   # attendu : 1000 1000
   ```
4. **Construire et lancer** (le premier build télécharge environ 2 Go, dont le modèle Kokoro) :
   ```bash
   scripts/compose-up.sh video-factory build
   scripts/compose-up.sh video-factory
   docker ps --filter name=video-factory-worker      # (healthy), colonne PORTS sans 0.0.0.0
   docker exec video-factory-worker hyperframes doctor
   docker exec video-factory-worker claude --version
   ```
5. **Identifiants n8n** (*Credentials → Add → Header Auth*) :
   - `Video factory worker` : nom `Authorization`, valeur `Bearer <WORKER_TOKEN>` (`sops decrypt compose/video-factory/secrets.sops.env`) ;
   - `Discord bot` : nom `Authorization`, valeur `Bot <jeton du bot>` (voir l'étape Discord).
6. **Notion** (fiche de Bob) :
   - <https://www.notion.so/profile/integrations> → *New integration* → type *Internal*, nom `n8n video-factory`,
     capacités : **Read content** uniquement. Copier l'*Internal Integration Secret* (`ntn_…`).
   - Sur la page de Bob dans Notion : `•••` → *Connections* → ajouter `n8n video-factory` (sinon l'API ne voit pas la page).
   - n8n : *Credentials → Create credential → Notion API*, nom `Notion Bob`, coller le secret.
7. **Discord** :
   - <https://discord.com/developers/applications> → *New Application* (`Video factory`) → onglet *Bot* : *Reset Token*, copier
     le jeton (→ identifiant n8n `Discord bot`) ; décocher *Public Bot* ; activer **Message Content Intent** (sinon le bot
     voit les réponses vides et prend les thèmes par défaut).
   - Onglet *OAuth2 → URL Generator* : scope `bot`, permissions *View Channels*, *Send Messages*, *Embed Links*,
     *Attach Files*, *Read Message History*. Ouvrir l'URL générée et inviter le bot sur mon serveur.
   - Créer un salon privé (ex. `#video-factory`), y ajouter le bot. *Paramètres utilisateur → Avancés → Mode développeur*,
     puis clic droit sur le salon → *Copier l'identifiant du salon*.
8. **Workflow** : *Workflows → Import from file* → `n8n/workflow-video-factory.json`. Dans le nœud **Réglages** :
   `discord_channel_id` (ID du salon) et `notion_page_bob` (URL de la page). Rattacher les identifiants aux nœuds HTTP
   et Notion, lancer *Execute workflow* une fois pour tester, puis activer le workflow.

## Utilisation au quotidien
- **08:00** : le bot poste les 10 thèmes du jour dans le salon. Répondre **en un seul message**, une ligne par vidéo :
  ```
  3 make it funny, aimed at students
  why do cats purr?
  ```
  `3` = thème 3 ; ce qui suit = consigne (angle, ton, public) ; une ligne sans numéro = sujet libre.
  `ok` ou une ligne manquante = les premiers thèmes non choisis. Le bot confirme par « C'est parti ».
- **Sans réponse sous 4 h** (`attente_choix_min`), les 2 premiers thèmes sont générés.
- Chaque vidéo prend environ 10 à 15 minutes (une à la fois). Le bot poste la légende, les hashtags, un aperçu MP4
  (≤ 10 Mo, en 720p si l'original est plus lourd) et le chemin de l'original 1080p sur le Mini PC
  (`compose/video-factory/videos/<id>/out.mp4`) : c'est **l'original** qu'il faut publier sur TikTok.
- **Bob** : modifier sa fiche dans Notion suffit (relue à chaque exécution). Nouvelles images : les ajouter dans
  `templates/bob/` (PNG détouré idéal : il peut alors être posé sur n'importe quel décor), commit, push, `git pull`.
- **Réglages** (nœud *Réglages* du workflow) : `discord_channel_id`, `attente_choix_min`, `nb_videos`, `duree_s` (cible, 5 à 90 ; le prompt impose 60–70 s), `langue` (`en`/`fr`), `notion_page_bob`, `orientation`
  (piste pour les thèmes, par exemple « science et histoire »). L'heure se règle dans le nœud *Chaque jour 8h*.

### Lancer un job à la main (test)
Depuis le conteneur n8n, qui est le seul à pouvoir joindre le worker :
```bash
T=$(scripts/compose-up.sh video-factory -- exec -T worker printenv WORKER_TOKEN)
docker exec n8n node -e "fetch('http://video-factory-worker:3000/jobs',{method:'POST',headers:{authorization:'Bearer $T','content-type':'application/json'},body:JSON.stringify({brief:'3 faits surprenants sur les pieuvres',duration_s:20})}).then(r=>r.text()).then(console.log)"
ls compose/video-factory/videos/                  # puis suivre <id>/job.json et <id>/claude.log
```

## API du worker
| Méthode | Route | |
|---|---|---|
| `GET` | `/health` | `{ "ok": true }`, sans authentification (healthcheck) |
| `POST` | `/jobs` | `{ "kind"?: "video"\|"themes", "brief": string ≤ 2000, "duration_s"?: 5–90 (65), "format"?: "9:16", "lang"?: "en"\|"fr", "character"?: string ≤ 20000 }` → `202 { id, status }` |
| `GET` | `/jobs/:id` | `{ id, kind, status: queued\|running\|done\|error, created_at, started_at, finished_at, video_path, video_duration_s, caption, themes, error, claude_cost, usage }` |
| `GET` | `/jobs/:id/discord.mp4` | Aperçu pour Discord (404 si l'original ne passe pas sous 9,5 Mo même compressé) |
| `GET` | `/jobs` | Les 50 derniers jobs |

Un job `video` réussit seulement si `out.mp4` existe, n'est pas vide et fait 1080x1920 (`ffprobe`). Un job `themes` réussit si
`themes.json` est un tableau valide. Timeout dur : 30 min (`JOB_TIMEOUT_MIN`) ; au-delà, tout le groupe de processus
(Claude, Chromium, FFmpeg) est tué. Après un redémarrage, les jobs en attente ou en cours passent en `error`.
Prompts : [`worker/prompts/video.md`](worker/prompts/video.md) et [`worker/prompts/themes.md`](worker/prompts/themes.md),
avec les variables `{{BRIEF}}`, `{{DURATION}}`, `{{FORMAT}}`, `{{LANG}}`, `{{TTS_LANG}}`, `{{VOICE}}`, `{{CHARACTER}}` et `{{DATE}}`.

## Renouveler le jeton Claude
Le jeton de `claude setup-token` est valable **1 an**. Symptôme à l'expiration : tous les jobs passent en `error`, et
`claude.log` signale une erreur d'authentification (401). Refaire l'étape 1 de la mise en service, puis
`scripts/compose-up.sh video-factory up -d --force-recreate`.

## Mise à jour
Les versions sont figées dans [`worker/Dockerfile`](worker/Dockerfile) (`ARG` : Claude Code, HyperFrames, kokoro-onnx,
soundfile ; image `node:22.x-bookworm`). Chromium et FFmpeg suivent les paquets Debian du build.
1. Changer la version, puis augmenter le tag `image:` dans `compose.yaml` (`video-factory-worker:1.0.x`).
2. Commit, push, `git pull`, puis :
   ```bash
   scripts/compose-up.sh video-factory build --pull
   scripts/compose-up.sh video-factory
   docker exec video-factory-worker hyperframes doctor
   ```
3. Faire un test (voir « Lancer un job à la main »). Une nouvelle version de HyperFrames peut changer ses skills :
   relire le prompt `video.md` si le rendu se dégrade.

## Logs et dépannage
```bash
docker logs video-factory-worker                         # démarrage du worker
cat compose/video-factory/videos/<id>/job.json           # état, erreur, coût et usage Claude
less compose/video-factory/videos/<id>/claude.log        # sortie complète de claude -p (JSON final)
```

| Symptôme | Cause probable / remède |
|---|---|
| Le conteneur redémarre en boucle : `ANTHROPIC_API_KEY est définie` | Retirer la variable (compose, secrets) : elle remplacerait l'abonnement |
| `WORKER_TOKEN manquant` / `CLAUDE_CODE_OAUTH_TOKEN manquant` | Secret absent de `secrets.sops.env` |
| Jobs en `error`, 401 dans `claude.log` | Jeton Claude expiré ou révoqué : voir « Renouveler le jeton Claude » |
| `claude.log` mentionne une limite d'usage (*usage limit*, *rate limit*) | Quota de l'abonnement Pro atteint : attendre la réinitialisation, ou réduire `nb_videos` / `duree_s` |
| `timeout de 30 min dépassé` | Rendu trop long ou agent bloqué : lire la fin de `claude.log`. Monter `JOB_TIMEOUT_MIN`, ou baisser `duree_s` |
| Chromium plante (*Target closed*, *crashed*, *Aw, Snap*) | `/dev/shm` trop petit : vérifier `shm_size: 1g` (`docker inspect -f '{{.HostConfig.ShmSize}}' video-factory-worker`) ; RAM : `docker stats` |
| `out.mp4 absent ou vide` | Claude n'a pas terminé le rendu : la fin de `claude.log` donne la raison (lint, outil refusé…) |
| `résolution …, attendu 1080x1920` | La composition n'est pas en vertical : vérifier `index.html` dans le dossier du job |
| Un outil est refusé dans `claude.log` (*permission*) | Commande hors de `--allowedTools` (dans `worker/server.js`, `KINDS`) : l'ajouter seulement si elle est sûre |
| n8n : `blocked by SSRF protection` | `video-factory-worker` absent de `N8N_SSRF_ALLOWED_HOSTNAMES` (stack n8n) |
| n8n : `getaddrinfo ENOTFOUND video-factory-worker` | Worker arrêté, ou n8n pas sur le réseau `video-factory-n8n` : relancer n8n puis le worker |
| n8n : 401 du worker | Le credential « Video factory worker » ne contient pas `Bearer <WORKER_TOKEN>` exact |
| Rien dans le salon Discord, 401 dans l'exécution n8n | Identifiant `Discord bot` : valeur `Bot <jeton>` (pas `Bearer`) |
| 403 / `Missing Access` / `50013` | Le bot n'a pas accès au salon privé ou n'a pas la permission (envoi, fichiers, historique) |
| 404 `Unknown Channel` | `discord_channel_id` faux (ID du salon, pas du serveur) |
| « Je ne peux pas lire ta réponse » | *Message Content Intent* désactivé dans le portail développeur (onglet *Bot*) |
| « aperçu trop lourd pour Discord » | Vidéo trop longue pour tenir sous 9,5 Mo même en 720p : récupérer `out.mp4` sur le Mini PC |
| Bob ne correspond pas à sa fiche Notion | Nœud *Fiche de Bob (Notion)* en erreur (il continue avec une fiche vide) : identifiant `Notion Bob`, page partagée avec l'intégration, URL dans `notion_page_bob`. `character` dans `job.json` montre ce qui a été reçu |

## Sécurité
- Aucun port du worker n'est publié. Réseau `video-factory-n8n` en `internal: true`, partagé avec n8n seul.
- Utilisateur `1000:1000`, `cap_drop: ALL`, `no-new-privileges`, pas de socket Docker, seul `./videos` est monté.
- `spawn` avec un tableau d'arguments, sans shell. Entrées bornées : brief ≤ 2000 caractères, durée 5 à 60 s, corps ≤ 10 Ko.
- Les thèmes viennent du web : un texte piégé pourrait influencer la vidéo (injection de prompt). Les limites : le job vidéo
  n'a pas le web, il ne lance que `hyperframes` et `ffprobe`, tourne dans un conteneur jetable, et je relis chaque vidéo avant publication.
- Rien n'est exposé par Cloudflare : n8n appelle Discord en sortie, Discord n'appelle jamais le homelab.
- Le jeton du bot donne accès à tout ce que le bot voit : bot privé, invité sur mon seul serveur, droits limités au salon.
  Les réponses du salon deviennent des briefs : n'y inviter personne d'autre.
