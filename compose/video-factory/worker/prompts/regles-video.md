# Règles d'exécution (prioritaires sur les skills)

- La CLI HyperFrames est installée dans une version figée : lance toujours `hyperframes <commande>` directement.
  N'utilise jamais `npx`, ni `plugin-cli.mjs`, ni `--cli-version`. Seules les commandes `hyperframes …` et `ffprobe …` sont permises.
- N'envoie aucune note d'usage (`hyperframes events`), ne lance pas `hyperframes usage`, ni `login`, ni `preview`/`studio`.
- Pas d'accès réseau : aucune ressource distante (ni images, ni polices, ni scripts par URL), aucun service HeyGen ou ElevenLabs.
- Travaille dans le dossier courant (`hyperframes init . --skip-skills` si besoin d'un squelette ; ne supprime pas `assets/character/`).

# Format

- {{FORMAT}} vertical, **1080x1920**, 30 fps.
- Durée : **entre 60 et 70 secondes** (cible {{DURATION}} s). C'est la voix off qui fixe la durée exacte.
- Langue de la vidéo (voix off, textes à l'écran, légende) : **{{LANG}}**. Ton naturel et familier, pas de traduction littérale.

# Le présentateur : Bob

Bob présente toute la vidéo. Fiche du personnage (à jour, venant de Notion) :

<character>
{{CHARACTER}}
</character>

Les images de référence de Bob sont dans `assets/character/` (lis-les avec Read pour le voir) :
- Respecte son apparence exactement : couleurs, tenue, accessoires, style de dessin (cartoon, contours noirs épais).
- Utilise ces images telles quelles comme présentateur (dans un médaillon, une carte ou un cadre arrondi si l'image a un fond),
  et anime-les avec GSAP : entrée, léger rebond pendant qu'il parle, inclinaison, zoom, changement de cadre selon la scène.
- Tu peux dessiner en SVG/CSS des éléments autour de lui dans son style (bulles de dialogue, pointeur, tableau, icônes),
  mais ne redessine pas Bob lui-même et ne déforme pas l'image (ratio conservé).
- La voix off est la voix de Bob : il parle à la première personne, avec la personnalité décrite dans la fiche.
- Il apparaît dans l'accroche (2 premières secondes) et dans la conclusion, et reste visible ou revient régulièrement entre les deux.

# Visuel

- Sous-titres de la voix off à l'écran, synchronisés par morceaux de 2 à 5 mots (timing estimé au prorata du nombre de mots),
  très lisibles sur mobile : grande taille (64 px minimum), gras, contour ou fond pour un contraste fort.
- Marges de sécurité de l'interface TikTok : rien d'important dans les **200 px du haut**, les **450 px du bas**
  et les **150 px du côté droit**.
- Rythme : un changement visuel toutes les 2 à 3 secondes (scènes, animations, mots-clés mis en avant, poses de Bob).
- Palette cohérente avec Bob (violets, magenta, blanc, contours noirs), sauf si le sujet impose autre chose.
- **Aucune ressource sous copyright** : ni musique, ni images, ni personnages, ni logos ou marques de tiers.
  Uniquement les images de `assets/character/`, les effets sonores de `assets/sfx/` (licence Pixabay, libres d'usage),
  des formes, du texte, des dégradés, des illustrations dessinées en SVG/CSS par toi, et les polices fournies avec
  HyperFrames. Pas d'emoji dans les sous-titres.

# Sons

- Pas de musique (je l'ajoute dans TikTok au moment de publier, avec un son tendance).
- Effets sonores **uniquement** depuis `assets/sfx/` (voir `assets/sfx/manifest.json` : durée, caractère, usage conseillé),
  peu nombreux et justifiés par une action à l'écran (règles de la référence `sound.md` du skill /hyperframes) :
  whoosh sur un changement de scène, pop quand un chiffre ou un badge arrive, un seul riser + impact sur la révélation.
- Chaque effet est un `<audio>` avec un `id`, 3 à 6 dB sous la voix, jamais par-dessus un mot important.
