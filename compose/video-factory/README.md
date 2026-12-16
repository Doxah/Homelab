# video-factory (Mini PC)

Usine à vidéos TikTok verticales en anglais, présentées par des **personnages maison** (un par compte TikTok ; pour
l'instant BOB BREAKS IT DOWN), voix off Kokoro. **Notion est la référence créative** : la base « Personnages » donne pour
chacun sa fiche, sa direction artistique, ses règles de création (prompt), ses idées, ses leçons et la base où suivre ses
vidéos ; tout est relu à chaque étape.
Tout se pilote depuis un salon Discord, avec des menus et des boutons. **Je publie à la main** dans TikTok Studio.

1. **`/video`** dans #video-factory : menu des 5 prochaines idées non cochées de la page d'idées du personnage
   (🔀 pour les 5 suivantes, ✍️ pour mon propre sujet, ou directement `/video sujet:…`). Plusieurs personnages actifs :
   il demande lequel. L'idée choisie est cochée dans Notion et une fiche est créée dans sa base « Vidéos » (Étape
   « En production ») : **chaque choix y est noté** (consignes, réponses au storyboard, retouches, kit, avis) et l'étape suit
   (« À vérifier » après rendu).
   **08:00** (en plus) : n8n lance la journée. Claude Code fait une vraie recherche de tendances (Google Trends, TikTok Creative Center,
   Reddit, actualité) et le bot poste 10 thèmes notés (🔥 tendance, 🎯 adéquation au personnage).
2. **Choix** : menu « Choisis 2 thèmes », ou bouton « Mes propres sujets » (fenêtre de saisie). Sans choix sous 4 h : les 2 premiers.
3. **Storyboard** (environ 5 min par vidéo) : script, déroulé, direction artistique, sons, planche de 6 images clés, et
   2 à 4 **questions** en menus (histoire, style, effets sonores…), avec l'option recommandée présélectionnée.
   Boutons : ✅ Valider (rendu), ✏️ Ajouter une consigne, 🔄 Revoir le storyboard. Sans réponse sous 4 h : rendu avec les options recommandées.
4. **Vidéo** (environ 10 min) : aperçu MP4, légende et hashtags, chemin de l'original 1080p à publier.
   🔁 Retoucher (fenêtre de saisie, autant de fois que voulu ; les versions précédentes restent en `out-vN.mp4`).
5. 📤 **Publier** : Claude prépare le kit (titre, description, hashtags à copier, miniature 1080x1920 avec le personnage, conseils
   de publication) ; 🔄 pour le refaire avec une consigne. Je publie à la main dans TikTok Studio (`out.mp4` + `cover.png`).
6. ⭐ **Donner mon avis** : note, ce qui marche, ce qui ne marche pas, résultats TikTok. Claude en tire des règles et réécrit
   la page de leçons du personnage dans Notion (BOB : « Bob — leçons »), relue à chaque recherche de thèmes, storyboard et rendu. La page reste modifiable à la main.

```
n8n (08:00) ──POST /jobs {kind: themes}──► worker ══ bot Discord (gateway WebSocket SORTANT + API REST) ══ salon #video-factory
worker : claude -p themes.md (web) → plan.md (HyperFrames, voix, snapshot) → render.md (out.mp4) → learn.md (leçons → Notion)
```

| | |
|---|---|
| Conteneur | `video-factory-worker` : image locale construite depuis `worker/` (Node 22, Claude Code, HyperFrames, Chromium, FFmpeg, Kokoro) |
| Accès | **Aucun port publié.** n8n le joint sur le réseau interne `video-factory-n8n` (`Authorization: Bearer <WORKER_TOKEN>`). Discord : connexion sortante |
| Sortie | `./videos/<id>/` : `out.mp4` (original 1080p), `discord.mp4` (aperçu ≤ 9,5 Mo), `caption.txt`, `storyboard.md`, `storyboard/`, `questions.json`, `job.json` (état), `claude.log`, sources HTML. Purge après 30 jours |
| Secrets | `secrets.sops.env` : `CLAUDE_CODE_OAUTH_TOKEN`, `WORKER_TOKEN`, `DISCORD_BOT_TOKEN`, `NOTION_TOKEN` |
| Réglages | Notion, base « Personnages » (colonnes : Actif, Fiche, Direction artistique, Prompt, Idées, Leçons, Vidéos, Voix Kokoro, Images, Musique, Durée). `compose.yaml` : salon Discord, comptes autorisés (`DISCORD_ALLOWED_IDS`), `NOTION_DB_PERSONNAGES`, délai sans réponse (`CHOICE_TIMEOUT_MIN`). n8n, nœud *Réglages* : `nb_videos` (1 à 4), `duree_s`, `langue`, `orientation` |
| Workflow | [`n8n/workflow-video-factory.json`](n8n/workflow-video-factory.json), généré par [`n8n/generer-workflow.py`](n8n/generer-workflow.py) (modifier le script, pas le JSON) |

## Choix
| Sujet | Choix | Pourquoi |
|---|---|---|
| Claude | CLI officiel `claude -p` + jeton `claude setup-token` (abonnement Pro) | La seule méthode conforme à l'abonnement. `ANTHROPIC_API_KEY` est interdite : le conteneur refuse de démarrer si elle existe |
| Concurrence | 1 tâche Claude à la fois, file en mémoire (état dans `job.json`, reprise après redémarrage) | Les limites de l'abonnement Pro sont partagées avec mon usage perso |
| Outils de Claude | Thèmes : `WebSearch,WebFetch,Read,Write`. Storyboard et rendu : `Read,Write,Edit,Glob,Grep,Bash(hyperframes:*),Bash(ffprobe:*)`. Leçons : `Read,Write` | Ce qui lit le web ne lance aucune commande ; ce qui lance des commandes n'a pas le web. Jamais `--dangerously-skip-permissions` |
| Discord | Le worker est le bot : gateway WebSocket (Node 22 natif) pour recevoir les clics, API REST pour poster | Aucune URL publique : rien à ouvrir dans Cloudflare. Seuls le propriétaire de l'application Discord et les comptes de `DISCORD_ALLOWED_IDS` peuvent cliquer, dans le salon configuré |
| Storyboard | Composition complète + `hyperframes snapshot`, sans rendu MP4 | Je valide en 5 min ce qui coûterait 10 min de rendu ; le rendu repart du travail existant |
| CLI HyperFrames | Binaire global figé, jamais `npx` | Le lanceur des skills (`plugin-cli.mjs`) téléchargerait à chaque fois la dernière version publiée sur npm |
| Voix | Kokoro `am_adam`, en local (`hyperframes tts`), modèle préchargé dans l'image | Gratuit, rien ne sort |
| Personnages | Base Notion « Personnages » ; images dans `templates/<Images>/` (Git), musiques dans `music/<Musique>/` (hors Git) | Ajouter un compte = une ligne Notion + ses images, sans toucher au code |
| Style | Règles de création du personnage (BOB : « Prompt Officiel a utiliser », pixel art) > direction artistique > fiche | Ses parties propres à Codex/OmniVoice sont remplacées par HyperFrames et Kokoro ([`regles-video.md`](worker/prompts/regles-video.md)) |
| Musique | Pistes libres de droits déposées à la main ([`music/README.md`](music/README.md)), mixées sous la voix | Aucune génération (HeyGen exige un compte), aucune piste sous copyright |
| Sons | Effets livrés avec HyperFrames (`media-use`, licence Pixabay), copiés dans `assets/sfx/`. Pas de musique | Aucune ressource sous copyright. La musique s'ajoute dans TikTok (son tendance) |
| Prompts, images | Montés en lecture seule (`./worker/prompts`, `./templates`) | Un `git pull` suffit, sans reconstruire (relus à chaque tâche). Le code (`server.js`, `discord.js`, `notion.js`) est dans l'image : **reconstruire** |
| `read_only` | `false` (exception au [modèle](../_modele/README.md)) | Claude Code, HyperFrames et Chromium écrivent dans le dossier personnel et les caches |

## Mise en service
Chemins : dépôt dans `~/Homelab` sur le Mini PC. Prérequis : stacks `traefik` et `n8n` en place.

1. **Jeton Claude** (sur le PC Windows, avec le compte de l'abonnement Pro) :
   ```powershell
   claude setup-token                               # affiche un jeton sk-ant-oat01-… valable 1 an
   sops compose/video-factory/secrets.sops.env      # CLAUDE_CODE_OAUTH_TOKEN=…
   ```
2. **Discord** : <https://discord.com/developers/applications> → *New Application* → onglet *Bot* : *Reset Token*, copier le
   jeton dans `DISCORD_BOT_TOKEN` (`sops compose/video-factory/secrets.sops.env`) ; décocher *Public Bot*. Aucun intent
   privilégié n'est nécessaire. *OAuth2 → URL Generator* : scope `bot`, permissions *View Channels*, *Send Messages*,
   *Embed Links*, *Attach Files*, *Read Message History* ; inviter le bot, l'ajouter au salon privé. ID du salon (mode
   développeur → clic droit → *Copier l'identifiant*) dans `DISCORD_CHANNEL_ID` de `compose.yaml`.
3. **Notion** : <https://www.notion.so/profile/integrations> → intégration interne, capacités **Read content,
   Update content, Insert content**. Secret `ntn_…` dans `NOTION_TOKEN`. Connecter l'intégration (`•••` → *Connections*)
   à la base **« Personnages »** et à l'espace de chaque personnage (BOB : « Studio BOB — espace projet », ses sous-pages
   et bases en héritent ; vérifier que la fiche, la page « Production & automatisation » et les leçons suivent).
   ID de la base (32 caractères hexa de l'URL) dans `NOTION_DB_PERSONNAGES` de `compose.yaml`.
4. **Redémarrer n8n** (réseau `video-factory-n8n`, autorisation SSRF du worker), puis le dossier de sortie, puis le worker :
   ```bash
   cd ~/Homelab
   scripts/compose-up.sh n8n
   mkdir -p compose/video-factory/videos && ls -ldn compose/video-factory/videos   # attendu : 1000 1000
   scripts/compose-up.sh video-factory build
   scripts/compose-up.sh video-factory
   docker logs video-factory-worker            # « discord : connecté en tant que … », « seul <id> peut cliquer »
   docker exec video-factory-worker hyperframes doctor
   ```
5. **n8n** : identifiants *Header Auth* `Video factory worker` (`Authorization` = `Bearer <WORKER_TOKEN>`) et `Discord bot`
   (`Authorization` = `Bot <jeton>`, pour l'alerte « worker injoignable »). *Import from file* →
   `n8n/workflow-video-factory.json`, renseigner `discord_channel_id` dans *Réglages*, rattacher les identifiants, activer.

## Utilisation au quotidien
- Répondre aux menus et boutons du salon (voir le déroulé en haut). Les questions du storyboard s'enregistrent au choix ;
  rien ne part tant que ✅ n'est pas cliqué (ou 4 h passées).
- **Publier l'original** `compose/video-factory/videos/<id>/out.mp4`, pas l'aperçu Discord (720p si l'original dépasse 9,5 Mo).
- **Avis** : après publication, revenir au bout de quelques jours sur ⭐ avec les vues et la rétention : les résultats
  réels pèsent plus que l'impression dans les leçons.
- **Leçons** : la page de leçons est réécrite à chaque avis, mes ajouts manuels y sont gardés en priorité.
- **Personnages** : tout se règle dans Notion. Nouveau personnage : une ligne « Personnages » (Actif coché) avec ses pages,
  ses images dans `templates/<nom>/` (commit, push, `git pull`) et ses musiques dans `music/<nom>/` sur le Mini PC.
- **Idées** : la page d'idées est une liste de cases à cocher « Titre — accroche… » ; seules les cases non cochées du premier
  niveau sont proposées, dans l'ordre de la page.

### Lancer à la main (test)
Depuis le conteneur n8n, le seul à pouvoir joindre le worker :
```bash
T=$(scripts/compose-up.sh video-factory -- exec -T worker printenv WORKER_TOKEN)
docker exec n8n node -e "fetch('http://video-factory-worker:3000/jobs',{method:'POST',headers:{authorization:'Bearer $T','content-type':'application/json'},body:JSON.stringify({kind:'themes',nb_videos:1})}).then(r=>r.text()).then(console.log)"
```
`{"brief":"why do cats purr?"}` (kind `video` par défaut) saute les thèmes et commence au storyboard.

## API du worker
| Méthode | Route | |
|---|---|---|
| `GET` | `/health` | `{ "ok": true }`, sans authentification (healthcheck) |
| `POST` | `/jobs` | `{ "kind"?: "video"\|"themes", "brief": string ≤ 2000 (obligatoire pour video), "nb_videos"?: 1–4 (2), "duration_s"?: 5–90 (65), "lang"?: "en"\|"fr" }` → `202 { id, status }` |
| `GET` | `/jobs/:id` | `{ id, kind, task, status: queued\|running\|awaiting\|done\|error, themes, questions, answers, notes, revisions, reviews, version, video_duration_s, caption, error, claude_cost, … }` |
| `GET` | `/jobs` | Les 50 derniers jobs |

Tâches : `themes` → `themes.json` valide ; `plan` → `storyboard/*.png` + `questions.json` ; `render` → `out.mp4` 1080x1920
(`ffprobe`) ; `learn` → `lecons.md` ; `publish` → `kit.json` + capture dans `cover/` (copiée en `cover.png`). Timeout dur par tâche : 30 min (`JOB_TIMEOUT_MIN`), tout le groupe de processus est tué.
Après un redémarrage, les tâches en attente ou en cours sont relancées (2 fois au plus) ; les délais de 4 h sont conservés.
Prompts dans [`worker/prompts/`](worker/prompts/) ; `regles-video.md` (règles HyperFrames, personnage et règles Notion, format, sons) est inclus
dans `plan.md` et `render.md` par `{{> regles-video.md}}`. Variables : `{{BRIEF}}`, `{{CHARACTER}}`, `{{LEARNINGS}}`,
`{{RECENT}}`, `{{NAME}}`, `{{ACCOUNT}}`, `{{DA}}`, `{{RULES}}`, `{{ANSWERS}}`, `{{NOTES}}`, `{{REVISION}}`, `{{REVIEW}}`, `{{DURATION}}`, `{{LANG}}`, `{{TTS_LANG}}`, `{{VOICE}}`, `{{DATE}}`, `{{NB}}`, `{{VERSION}}`.

## Renouveler le jeton Claude
Valable **1 an**. Symptôme : toutes les tâches échouent (message ❌ dans Discord), 401 dans `claude.log`. Refaire l'étape 1,
commit, push, `git pull`, puis `scripts/compose-up.sh video-factory up -d --force-recreate`.

## Mise à jour
Versions figées dans [`worker/Dockerfile`](worker/Dockerfile) (`ARG` : Claude Code, HyperFrames, kokoro-onnx, soundfile ;
image `node:22.x-bookworm`). Changer la version et le tag `image:` de `compose.yaml`, puis `scripts/compose-up.sh video-factory build --pull`
et `scripts/compose-up.sh video-factory`. Une nouvelle version de HyperFrames peut changer ses skills : relire `regles-video.md`.

## Logs et dépannage
```bash
docker logs video-factory-worker                         # démarrage, connexion Discord, erreurs Notion
cat compose/video-factory/videos/<id>/job.json           # état, erreur, coût Claude cumulé
less compose/video-factory/videos/<id>/claude.log        # sortie de claude -p (toutes les tâches du job)
```

| Symptôme | Cause probable / remède |
|---|---|
| Le conteneur redémarre en boucle : `ANTHROPIC_API_KEY …` | Retirer la variable : elle remplacerait l'abonnement |
| `… manquant` au démarrage | Secret absent de `secrets.sops.env` (`DISCORD_BOT_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `WORKER_TOKEN`) |
| `discord : connexion refusée (code 4004)` | Jeton du bot faux (c'est celui de l'onglet *Bot*, pas le *Client Secret* OAuth2) |
| « Pas autorisé. » en cliquant | Compte absent de `DISCORD_ALLOWED_IDS` (`compose.yaml`) et qui n'est pas le propriétaire de l'application, ou autre salon |
| « Échec de l'interaction » dans Discord | Worker arrêté ou en reconnexion au gateway : recliquer quelques secondes plus tard |
| Rien posté, 403 / `50013` dans les logs | Le bot n'a pas accès au salon ou pas la permission (envoi, fichiers, liens intégrés) |
| Leçons non écrites, fiche vidéo absente, idée pas cochée (`Notion … 403`) | Intégration sans *Update/Insert content*, ou page non connectée à l'intégration |
| `/video` : « Lecture Notion impossible » (404) | Base « Personnages » ou page d'idées non connectée à l'intégration |
| `/video` n'apparaît pas | Logs : « commande /video enregistrée » absent → réinviter le bot avec le scope `applications.commands` |
| Le personnage ne suit pas sa fiche ou ses règles | `Notion … 404` dans les logs : page non connectée à l'intégration |
| `aucune image clé dans storyboard/` | Claude n'a pas lancé `hyperframes snapshot` : fin de `claude.log` |
| `timeout de 30 min dépassé` | Rendu trop long ou agent bloqué : monter `JOB_TIMEOUT_MIN` |
| Limite d'usage dans `claude.log` | Quota de l'abonnement atteint : attendre, ou baisser `nb_videos` |
| Chromium plante (*Target closed*, *Aw, Snap*) | `/dev/shm` : vérifier `shm_size: 1g` ; RAM : `docker stats` |
| « worker ne répond pas » à 8 h (n8n) | Worker arrêté, ou n8n pas sur `video-factory-n8n` : relancer n8n puis le worker |

## Sécurité
- Aucun port publié ; réseau `video-factory-n8n` en `internal: true`, partagé avec n8n seul. Discord et Notion : connexions sortantes.
- Utilisateur `1000:1000`, `cap_drop: ALL`, `no-new-privileges`, pas de socket Docker, seul `./videos` est monté en écriture.
- `spawn` avec un tableau d'arguments, sans shell. Entrées bornées (brief ≤ 2000, saisies Discord ≤ 1000 caractères).
- Interactions acceptées seulement du propriétaire de l'application Discord et des comptes de `DISCORD_ALLOWED_IDS`, dans le
  salon configuré : leurs saisies deviennent des consignes pour Claude, n'y ajouter que des personnes de confiance.
- Les thèmes viennent du web : un texte piégé pourrait influencer une vidéo (injection de prompt). Limites : les tâches vidéo
  n'ont pas le web, ne lancent que `hyperframes` et `ffprobe` dans un conteneur jetable, et je valide le storyboard et la vidéo.
- Le jeton Notion peut réécrire les pages partagées avec l'intégration : ne lui partager que la base « Personnages » et les espaces des personnages.
