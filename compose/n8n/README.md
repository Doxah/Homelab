# n8n (Mini PC)

Automatisation de workflows : enchaîner des API et des services (notifications ntfy, Home Assistant, GitHub, mails…)
sans écrire de script à chaque fois.

```
Postes d'admin / VPN ──► pfSense (host override) ──► Traefik n8n.<domaine> (lan-admin) ──► n8n :5678 ──► ./data (SQLite)
Sonde blackbox ────────────────────────────────────► Traefik n8n.<domaine>/healthz ───────┘
```

| | |
|---|---|
| Image | `n8nio/n8n` (version figée dans `compose.yaml`, n8n 3.x) |
| Accès | `https://n8n.<DOMAIN>` via Traefik, limité à `ADMIN_CIDRS` + `AMI_CIDRS` (postes d'admin, VPN admin, VPN invités ; middleware `lan-admin-ami@docker`) ; port 5678 non publié |
| Données | `./data` (base `database.sqlite`, fichiers binaires `storage/`, `config`), propriétaire 1000:1000, non versionné |
| Secrets | `secrets.sops.env` : `N8N_ENCRYPTION_KEY` ; `DOMAIN` vient de `compose/commun.sops.env` |

## Choix
| Sujet | Choix | Pourquoi |
|---|---|---|
| Base | SQLite (défaut) | Un seul conteneur ; Portabase la copie à chaud sans mot de passe. PostgreSQL seulement si le volume d'exécutions le demande |
| Accès | `lan-admin-ami` sur tout le domaine | Partagé avec le VPN invités ; l'éditeur reste une interface sensible (identifiants enregistrés) : comptes n8n séparés |
| Webhooks depuis Internet | Désactivés | À ouvrir chemin par chemin quand un besoin réel arrive (voir plus bas) |
| SSRF | Protection activée, seuls `*.<DOMAIN>` autorisés parmi les IP privées | Un workflow ne peut pas joindre pfSense, les NAS ou un socket Docker par IP ; les services du homelab passent par Traefik |
| Exécutions | Purge après 7 jours | Base légère, sauvegardes rapides |
| Code (JavaScript) | Task runner interne (défaut) | Python demande un conteneur `n8nio/runners` à part : pas avant d'en avoir besoin |

## Clé critique : `N8N_ENCRYPTION_KEY`
Elle chiffre tous les identifiants (tokens, mots de passe d'API) enregistrés dans la base. **Sans elle, une base restaurée
ne contient que des identifiants illisibles** (les workflows restent, il faut ressaisir tous les identifiants). Donc :
- copie dans Vaultwarden dès la création ;
- ne jamais la changer sur une instance existante (n8n refuse de démarrer si elle ne correspond pas à `data/config`) ;
- n8n 3 active la rotation des clés de chiffrement (*Settings > Data Encryption Keys*) : sauvegarder avant toute rotation.

## Mise en service
Chemins : dépôt cloné dans `~/Homelab` sur le Mini PC, commandes en `administrateur`. Prérequis : la stack `traefik` tourne.

1. **Secret** (depuis le PC Windows) : le fichier est livré chiffré et pré-rempli.
   ```powershell
   openssl rand -hex 32                          # ou : -join ((1..32) | % { '{0:x2}' -f (Get-Random -Max 256) })
   sops compose/n8n/secrets.sops.env             # décommenter N8N_ENCRYPTION_KEY, coller la valeur
   ```
   Copier la valeur dans Vaultwarden, commit, push, puis `git pull` sur le Mini PC.
2. **Dossier de données**, avant le premier lancement (sinon Docker le crée en root) :
   ```bash
   mkdir -p ~/Homelab/compose/n8n/data && ls -ldn ~/Homelab/compose/n8n/data   # attendu : 1000 1000
   ```
3. **DNS** : pfSense → *Services → DNS Resolver → Host Overrides* : `n8n.<domaine>` → IP du Mini PC.
4. **Lancer** :
   ```bash
   cd ~/Homelab
   scripts/compose-up.sh n8n config --quiet && scripts/compose-up.sh n8n pull && scripts/compose-up.sh n8n
   docker logs -f n8n            # attendre « Editor is now accessible via: https://n8n.<domaine> »
   docker ps --filter name=n8n   # (healthy)
   ```
5. Ouvrir `https://n8n.<domaine>` : **le premier compte créé est le propriétaire** (owner). Le créer tout de suite.

### Après la mise en service
- **Supervision** : décommenter la ligne `n8n` dans `compose/monitoring/prometheus/cibles/https.yml` (sonde `/healthz`),
  puis `scripts/compose-up.sh monitoring restart prometheus` (ou attendre le déploiement automatique).
- **Sauvegardes** : sources `n8n-base` et `n8n-fichiers` déjà déclarées dans l'agent Portabase. Relancer
  `scripts/compose-up.sh portabase-agent`, puis dans le dashboard : rattacher les deux sources au stockage `synology` et à ntfy,
  chiffrement activé, 06:00, rétention 7 j / 4 sem / 6 mois.
- **Déploiement automatique** : facultatif, ajouter `n8n` à [`compose/deploiement-auto.txt`](../deploiement-auto.txt)
  (pas avant : sans `data/` et le secret sur le Mini PC, le déploiement échouerait).

## Appeler les services du homelab depuis un workflow
Toujours par leur nom (`https://ntfy.<domaine>/homelab-…`, `https://ha.<domaine>/api/…`), jamais par IP : la protection SSRF
bloque les IP privées et `localhost`, sauf les noms en `*.<DOMAIN>`. Exemple ntfy : nœud *HTTP Request*, `POST`
`https://ntfy.<domaine>/homelab-n8n`, en-tête `Authorization: Bearer <token>`. Créer un compte/token ntfy dédié `n8n`
(écriture sur `homelab-n8n`, voir [compose/ntfy](../ntfy/README.md)) plutôt que réutiliser `scripts`.

Exception : le worker de video-factory (dépôt privé `Doxah/video-factory`, cloné dans `compose/video-factory`), joint par `http://video-factory-worker:3000` sur le
réseau interne `video-factory-n8n` (créé par cette stack, `internal: true`), et autorisé par son nom dans `N8N_SSRF_ALLOWED_HOSTNAMES`.

Un service qui n'est pas derrière Traefik (NAS, pfSense) : l'ajouter explicitement, par IP précise, avec
`N8N_SSRF_ALLOWED_IP_RANGES: "<ip>/32"` dans `compose.yaml`, en commentant pourquoi.

## Webhooks appelés depuis Internet
Par défaut, `/webhook/` est derrière `lan-admin` : seuls les postes d'admin et le VPN peuvent déclencher un workflow.
Pour un webhook externe (GitHub, formulaire, service SaaS) :
1. Décommenter le router `n8n-webhook` dans `compose.yaml` (`/webhook/` seulement : l'éditeur, l'API REST et `/webhook-test/`
   restent derrière `lan-admin`), relancer la stack.
2. Route dans le tunnel `homelab` ([`compose/cloudflared/README.md`](../cloudflared/README.md)) : `n8n.<domaine>`, service
   `HTTPS` — `traefik:8443`, *Origin Server Name* `n8n.<domaine>`.
3. Cloudflare → *WAF* : n'autoriser que `/webhook/*` sur `n8n.<domaine>` (bloquer le reste du nom depuis Internet), et
   protéger chaque webhook dans n8n (*Authentication* : header ou basic auth). Limite Cloudflare : 100 Mo par requête.

## Moindre privilège
`1000:1000` (utilisateur `node` de l'image), `cap_drop: ALL`, `no-new-privileges`, système de fichiers en lecture seule,
ressources plafonnées. **Lecture seule non testée** : si le conteneur ne démarre pas, relâcher **une seule** option à la fois :

| Symptôme dans les logs | Option à ajuster |
|---|---|
| `EACCES` / `permission denied` sur `/home/node/.n8n` | `data/` créé par Docker en root : `sudo chown -R 1000:1000 compose/n8n/data` (compte sudoer) |
| `EROFS` / `read-only file system` sur un chemin | ajouter ce chemin dans `tmpfs:` (avec `uid=1000,gid=1000`) ; en dernier recours `read_only: false` |
| `Mismatching encryption keys` | `N8N_ENCRYPTION_KEY` différente de celle de `data/config` (clé changée ou mauvaise restauration) |
| Conteneur tué (`OOMKilled`) | augmenter `mem_limit` |
| Nœud HTTP Request : `blocked by SSRF protection` | cible par IP privée : passer par son nom `*.<DOMAIN>` ou l'autoriser (voir plus haut) |

Vérifier :
```bash
docker exec n8n id
docker inspect -f 'user={{.Config.User}} ro={{.HostConfig.ReadonlyRootfs}} capdrop={{.HostConfig.CapDrop}}' n8n
```

## Sauvegardes
| Quoi | Où | Sauvegardé par |
|---|---|---|
| Base (workflows, identifiants chiffrés, historique) | `data/database.sqlite` | Portabase `n8n-base` (`sqlite3 .backup` à chaud) |
| Config (dont la clé), fichiers binaires | `data/` sans la base | Portabase `n8n-fichiers` |
| `N8N_ENCRYPTION_KEY` | SOPS | Vaultwarden (à faire à la mise en service) |

Export lisible en plus (facultatif) : `docker exec n8n n8n export:workflow --all --output=/home/node/.n8n/export/`
→ `data/export/`, sauvegardé avec `n8n-fichiers`.

## Mise à jour
1. Lire les notes de version (<https://docs.n8n.io/release-notes/>) et, avant une majeure, la page *Breaking changes*
   et le *Migration Report* de l'instance (*Settings*).
2. **Renovate** : n8n publie ses bêtas avec des numéros de version normaux (sans `-beta`). Avant de fusionner une PR,
   vérifier dans les notes de version que la version proposée est sur le canal **stable**, sinon attendre.
3. Sauvegarde manuelle `n8n-base` dans Portabase (la base est migrée au démarrage, pas de retour arrière),
   puis `scripts/compose-up.sh n8n pull && scripts/compose-up.sh n8n`.
