# Worker video-factory : Node + Claude Code + Codex CLI (miniatures) + HyperFrames + Chromium + FFmpeg + Kokoro (TTS local).
# Versions figées ici ; mise à jour : voir ../README.md.
FROM node:22.24.0-bookworm

ARG CLAUDE_CODE_VERSION=2.1.346
ARG CODEX_VERSION=0.178.0
ARG HYPERFRAMES_VERSION=0.10.42
ARG KOKORO_ONNX_VERSION=0.6.1
ARG SOUNDFILE_VERSION=0.14.0

# Chromium et FFmpeg pour le rendu, polices (accents + emoji), tini (PID 1), Python pour Kokoro
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium ffmpeg fonts-noto fonts-noto-color-emoji tini python3-venv libsndfile1 \
 && rm -rf /var/lib/apt/lists/*

# Kokoro (voix off locale) dans un venv dédié, utilisé par « hyperframes tts »
RUN python3 -m venv /opt/kokoro \
 && /opt/kokoro/bin/pip install --no-cache-dir kokoro-onnx==${KOKORO_ONNX_VERSION} soundfile==${SOUNDFILE_VERSION}

RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} @openai/codex@${CODEX_VERSION} hyperframes@${HYPERFRAMES_VERSION} \
 && npm cache clean --force \
 && mkdir -p /opt/hyperframes-cache && chown node:node /opt/hyperframes-cache

ENV HYPERFRAMES_BROWSER_PATH=/usr/bin/chromium \
    HYPERFRAMES_FFMPEG_PATH=/usr/bin/ffmpeg \
    HYPERFRAMES_FFPROBE_PATH=/usr/bin/ffprobe \
    HYPERFRAMES_PYTHON=/opt/kokoro/bin/python \
    HYPERFRAMES_CACHE_DIR=/opt/hyperframes-cache \
    HYPERFRAMES_NO_AUTO_INSTALL=1 \
    HYPERFRAMES_NO_UPDATE_CHECK=1 \
    HYPERFRAMES_NO_TELEMETRY=1 \
    DO_NOT_TRACK=1 \
    DISABLE_AUTOUPDATER=1 \
    DISABLE_TELEMETRY=1 \
    DISABLE_ERROR_REPORTING=1 \
    CODEX_HOME=/codex

USER node
WORKDIR /app

# Skills HyperFrames pour Claude Code : ceux livrés DANS le paquet npm figé (même version que la CLI),
# installés en global (~/.claude/skills) donc visibles depuis chaque dossier de job.
# Équivalent de « npx skills add heygen-com/hyperframes », sans dépendre de la branche principale du dépôt GitHub.
RUN mkdir -p /home/node/.claude/skills \
 && cp -r "$(npm root -g)/hyperframes/dist/skills/." /home/node/.claude/skills/

# Modèle Kokoro (~311 Mo) et voix (~27 Mo) préchargés au build, vérifiés par SHA-256 par HyperFrames :
# aucun téléchargement pendant un job. Sert aussi de test de la chaîne TTS.
RUN cd /tmp && hyperframes tts "Bonjour, ceci est un test." --voice am_adam --lang fr-fr --output /tmp/test.wav \
 && rm /tmp/test.wav

COPY --chown=node:node package.json server.js discord.js notion.js entrypoint.sh ./
COPY --chown=node:node prompts ./prompts

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/bin/sh", "/app/entrypoint.sh"]
