# Musiques des vidéos (hors Git)

Un sous-dossier par personnage, au nom de la colonne « Musique » de la base Notion « Personnages » (BOB : `bob/`).
Il est copié dans `assets/music/` de chaque vidéo ; Claude choisit la piste qui colle au sujet et la mixe sous la voix.

- **Uniquement des musiques libres de droits pour un usage commercial sur les réseaux** (licence vérifiée), en MP3, WAV ou M4A.
- Mettre la licence ou les crédits à côté (`LICENSE.txt` ou `CREDITS.txt`), et un nom de fichier qui décrit l'ambiance
  (`chill-lofi-groove.mp3`, `chiptune-upbeat.mp3`) : c'est ce que Claude lit pour choisir.
- Les fichiers ne vont pas dans Git (`.gitignore`) : les déposer directement sur le Mini PC, dans
  `~/Homelab/compose/video-factory/music/<personnage>/`. Pris en compte à la vidéo suivante, sans redémarrer.
- Dossier vide : vidéo sans musique (le storyboard le signale).
