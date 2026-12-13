# Postiz (Mini PC)

Planification de publications sur les réseaux sociaux (X, LinkedIn, Instagram, Mastodon, Bluesky…) : calendrier,
brouillons, publication automatique à l'heure prévue.

```
Postes d'admin / VPN ──► Traefik postiz.<domaine> (lan-admin) ──► postiz :5000 ──► Internet (API des réseaux sociaux)
                                                                     │
                                         réseau « interne » ─────────┼──► postiz-postgres, postiz-redis (Valkey)
                                         réseau « temporal » ────────┴──► postiz-temporal ──► postiz-temporal-postgres, postiz-temporal-es
                                                                           postiz-db-dump (dumps 05:35) ──► ./data/db-dumps ──► Portabase 06:05
```

| | |
|---|---|
| Image | `ghcr.io/gitroomhq/postiz-app` (version figée dans `compose.yaml`) + Temporal, Elasticsearch, PostgreSQL, Valkey |
| Accès | `https://postiz.<DOMAIN>` via Traefik, limité à `ADMIN_CIDRS` + `AMI_CIDRS` (postes d'admin, VPN admin, VPN invités ; middleware `lan-admin-ami@docker`) ; aucun port publié |
| Données | `./data` (médias, dumps, index Elasticsearch) et `./postgres-data` (deux bases) — jamais dans Git |
| Secrets | `secrets.sops.env` : 4 obligatoires + clés d'API facultatives par réseau ; `DOMAIN` vient de `compose/commun.sops.env` |
| Mémoire | ~2,5 Go en service (Postiz ~1 Go, Elasticsearch ~600 Mo, Temporal ~300 Mo) |

## Choix
| Sujet | Choix | Pourquoi |
|---|---|---|
| Base | Compose officiel (`gitroomhq/postiz-docker-compose`), même architecture | Temporal + Elasticsearch sont ce que Postiz teste ; pas d'économie risquée |
| Versions | Toutes figées (`latest` et `postgres:16` dans l'officiel) | Renovate, jamais de saut à l'insu |
| Retiré | `temporal-ui`, `temporal-admin-tools`, `spotlight` | Débogage seulement : la CLI `temporal` est dans le conteneur `postiz-temporal` |
| Redis | Valkey en mémoire (même image qu'Immich) | Cache seulement depuis le passage à Temporal |
| Réseaux | Seul `postiz` a Internet ; bases, Valkey et Temporal sur deux réseaux `internal` | Rien d'autre n'a besoin de sortir |
| Jetons des réseaux | Chiffrés en base (`ENCRYPTION_PROVIDER=local`, v2.26+) | Une copie de la base ne donne pas accès aux comptes |
| Accès | `lan-admin-ami` sur tout le domaine | Partagé avec le VPN invités ; `/uploads/` ouvrable seul si besoin (plus bas) |
| Sauvegarde des bases | Service `db-dump` (pg_dump) dans `./data/db-dumps` | Mots de passe hors de `databases.json` (dépôt public), comme Immich |

## Clé critique : `POSTIZ_ENCRYPTION_KEY`
Elle chiffre les jetons d'accès des réseaux connectés. **Perdue, tous les réseaux sont à reconnecter** (les publications
et brouillons restent). Copie dans Vaultwarden dès la création, et ne jamais la changer sur une instance en service.
`POSTIZ_DB_PASSWORD` et `TEMPORAL_DB_PASSWORD` sont inscrits dans les bases à leur création : les changer ensuite
demande un `ALTER USER` dans la base, pas seulement dans SOPS.

## Mise en service
Chemins : dépôt dans `~/Homelab` sur le Mini PC. Les commandes `sudo` avec un compte sudoer (`administrateur` ne l'est pas).
Prérequis : la stack `traefik` tourne.

1. **Secrets** (depuis le PC Windows) : fichier livré chiffré et pré-rempli.
   ```powershell
   sops compose/postiz/secrets.sops.env
   ```
   Décommenter les 4 obligatoires (valeurs générées avec `openssl rand -hex 32`, et `openssl rand -base64 32` pour
   `POSTIZ_ENCRYPTION_KEY`), et seulement les réseaux que tu utilises. Copier la clé de chiffrement dans Vaultwarden.
   Commit, push, `git pull` sur le Mini PC.
2. **Dossiers**, avant le premier lancement (sinon Docker les crée en root) :
   ```bash
   cd ~/Homelab/compose/postiz
   mkdir -p data/uploads data/db-dumps data/elasticsearch           # administrateur (1000) : elasticsearch tourne aussi en 1000
   sudo install -d -o 70 -g 70 postgres-data/postiz postgres-data/temporal    # compte sudoer
   ls -ln data postgres-data
   ```
3. **DNS** : pfSense → *Services → DNS Resolver → Host Overrides* : `postiz.<domaine>` → IP du Mini PC.
4. **Lancer** (premier démarrage : 2 à 3 minutes, Temporal crée ses schémas) :
   ```bash
   cd ~/Homelab
   scripts/compose-up.sh postiz config --quiet && scripts/compose-up.sh postiz pull && scripts/compose-up.sh postiz
   scripts/compose-up.sh postiz ps          # les 7 conteneurs (healthy), postiz en dernier
   docker logs -f postiz
   ```
5. Ouvrir `https://postiz.<domaine>` et **créer le compte tout de suite**. Puis fermer les inscriptions :
   `DISABLE_REGISTRATION: "true"` dans `compose.yaml`, commit, `scripts/compose-up.sh postiz up -d postiz`.
6. **Connecter les réseaux** : pour chacun, créer une application développeur chez la plateforme (doc Postiz :
   <https://docs.postiz.com/providers>) avec l'URL de retour `https://postiz.<domaine>/integrations/social/<réseau>`,
   reporter ses clés dans `secrets.sops.env`, relancer `postiz`. Le retour OAuth passe par ton navigateur : il fonctionne
   depuis le LAN/VPN sans exposer Postiz.

### Après la mise en service
- **Sauvegardes** : source `postiz-fichiers` déjà déclarée dans l'agent Portabase. Relancer `scripts/compose-up.sh portabase-agent`,
  puis dans le dashboard : stockage `synology`, ntfy, chiffrement, 06:05, rétention 7 j / 4 sem / 6 mois.
- **Déploiement automatique** : facultatif, ajouter `postiz` à [`compose/deploiement-auto.txt`](../deploiement-auto.txt)
  (pas avant : sans les dossiers et les secrets sur le Mini PC, le déploiement échouerait).
- **Supervision** : pas de sonde blackbox (tout le domaine est derrière `lan-admin`, et Postiz n'a pas de route de santé
  dédiée). `ConteneurDisparu` et `ConteneurRedemarreEnBoucle` couvrent les 7 conteneurs.

## Médias pour Instagram, Facebook, Threads, TikTok, Pinterest
Ces plateformes ne reçoivent pas le fichier : elles **le téléchargent** depuis l'URL publique de Postiz
(`https://postiz.<domaine>/uploads/…`). Derrière `lan-admin`, ce téléchargement échoue (publication en erreur).
X, LinkedIn, Mastodon, Bluesky, Discord envoient le fichier directement : rien à faire pour eux.

Pour les premières :
1. Décommenter le router `postiz-uploads` dans `compose.yaml` (`/uploads/` seulement : l'interface et l'API restent
   derrière `lan-admin`), relancer `scripts/compose-up.sh postiz up -d postiz`.
2. Route dans le tunnel `homelab` ([`compose/cloudflared/README.md`](../cloudflared/README.md)) : `postiz.<domaine>`,
   service `HTTPS` — `traefik:8443`, *Origin Server Name* `postiz.<domaine>`.
3. Cloudflare → *WAF* : bloquer tout `postiz.<domaine>` depuis Internet **sauf** `/uploads/*`. Les noms des médias
   sont aléatoires, mais un média publié est de toute façon public.

## Moindre privilège
| Conteneur | Réglages | Exception |
|---|---|---|
| postiz | `cap_drop: ALL` + `CHOWN DAC_OVERRIDE FOWNER SETUID SETGID`, `no-new-privileges`, limites | **root** : nginx + pm2 dans la même image ; pas de `read_only` |
| postiz-postgres, postiz-temporal-postgres | `70:70`, `cap_drop: ALL`, `read_only`, réseau interne | — |
| postiz-redis | `1000:1000`, `cap_drop: ALL`, `read_only`, `/data` en tmpfs, réseau interne | — |
| postiz-temporal | utilisateur `temporal` de l'image, `cap_drop: ALL`, réseau interne | pas de `read_only` (auto-setup écrit sa config) |
| postiz-temporal-es | `1000:0` (au lieu de root → `chroot`), `cap_drop: ALL`, réseau interne | pas de `read_only` |
| postiz-db-dump | `1000:1000`, `cap_drop: ALL`, `read_only` | — |

**Non testé** : si un conteneur ne démarre pas, relâcher **une seule** option à la fois :

| Symptôme dans les logs | Option à ajuster |
|---|---|
| postiz : `Operation not permitted` (nginx, pm2) | `cap_add` : `NET_BIND_SERVICE`, puis `KILL` ; en dernier recours retirer `cap_drop` |
| postgres : `initdb: error: could not change permissions of directory` ou `data directory ... has wrong ownership` | dossier créé par Docker en root (étape 2 sautée) : `sudo chown -R 70:70 postgres-data/<base>` (vécu au 1er lancement) |
| elasticsearch : `chroot: cannot change root directory to '/': Operation not permitted` (exit 125) | `user: "1000:0"` manquant : l'image tente de quitter root par `chroot` (vécu au 1er lancement) |
| elasticsearch : `AccessDeniedException` sur `/usr/share/elasticsearch/data` | `data/elasticsearch` pas en 1000 : `sudo chown -R 1000:0 data/elasticsearch` |
| elasticsearch : `max virtual memory areas vm.max_map_count [65530] is too low` | sur l'hôte (sudoer) : `sysctl -w vm.max_map_count=262144` + fichier dans `/etc/sysctl.d/` |
| temporal : `connection refused` / reste `starting` | attendre `temporal-postgres` et `temporal-es` (healthy) ; `docker logs postiz-temporal` |
| db-dump `unhealthy` | `docker logs postiz-db-dump` (« ÉCHEC du dump ») ; mot de passe ou base injoignable |
| Conteneur tué (`OOMKilled`) | augmenter son `mem_limit` |

## Sauvegardes
| Quoi | Où | Sauvegardé par |
|---|---|---|
| Base Postiz (publications, comptes, jetons chiffrés) | dumps `data/db-dumps/postiz-*.dump` | Portabase `postiz-fichiers` |
| Base Temporal (publications planifiées en cours) | dumps `data/db-dumps/temporal*-*.dump` | Portabase `postiz-fichiers` |
| Médias | `data/uploads` | Portabase `postiz-fichiers` |
| `POSTIZ_ENCRYPTION_KEY` | SOPS | Vaultwarden (à faire à la mise en service) |
| Index Elasticsearch | `data/elasticsearch` | Jamais : visibilité seulement (liste des workflows), exclu |
| `postgres-data` | — | Jamais en direct : copie à chaud incohérente, les dumps suffisent |

Dump manuel avant une mise à jour : `docker restart postiz-db-dump` (il refait un dump à chaque démarrage).

Restauration de la base Postiz (stack arrêtée sauf `postgres`) :
```bash
scripts/compose-up.sh postiz down && scripts/compose-up.sh postiz up -d postgres
docker exec -i postiz-postgres pg_restore -U postiz -d postiz --clean --if-exists < data/db-dumps/postiz-AAAA-MM-JJ.dump
```
Même principe pour Temporal (`temporal-postgres`, utilisateur `temporal`). Sans le dump Temporal, les publications
déjà planifiées sont à replanifier dans le calendrier.

## Mise à jour
1. Lire les notes de version (<https://github.com/gitroomhq/postiz-app/releases>) : elles signalent les changements de
   schéma et de workflows Temporal (« Upgrade notes »). Comparer aussi le compose officiel avec le nôtre.
2. `docker restart postiz-db-dump` (dump frais), puis changer le tag, `scripts/compose-up.sh postiz pull && scripts/compose-up.sh postiz`.
3. Temporal / Elasticsearch / PostgreSQL : suivre les versions du compose officiel, jamais avant lui.
