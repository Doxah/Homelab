// Worker video-factory : file de jobs (concurrence 1) qui lance Claude Code en mode headless (claude -p).
// API : GET /health, POST /jobs, GET /jobs, GET /jobs/:id (Bearer WORKER_TOKEN sauf /health). Voir ../README.md.
// Aucune dépendance npm : uniquement la bibliothèque standard de Node.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const DATA = process.env.DATA_DIR || '/data/videos';
const PROMPTS = path.join(__dirname, 'prompts');
const TOKEN = process.env.WORKER_TOKEN || '';
const TIMEOUT_MS = Number(process.env.JOB_TIMEOUT_MIN || 20) * 60_000;
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS || 30);
const VOICE = process.env.TTS_VOICE || 'am_adam';
const TEMPLATES = process.env.TEMPLATES_DIR || '/app/templates';   // personnage(s) : copié(s) dans assets/ de chaque job vidéo

// Outils autorisés par type de job. Le job « themes » cherche sur le web mais ne lance aucune commande ;
// le job « video » n'a pas le web et ne lance que la CLI HyperFrames figée dans l'image (pas npx : le lanceur
// des skills téléchargerait la dernière version publiée ; pas node : ce serait du code arbitraire).
const KINDS = {
  video: {
    prompt: 'video.md',
    tools: 'Read,Write,Edit,Glob,Grep,Bash(hyperframes:*),Bash(ffprobe:*)',
    check: checkVideo,
  },
  themes: {
    prompt: 'themes.md',
    tools: 'WebSearch,WebFetch,Read,Write',
    check: checkThemes,
  },
};
const LANGS = { fr: { name: 'français', tts: 'fr-fr' }, en: { name: 'English', tts: 'en-us' } };

if (process.env.ANTHROPIC_API_KEY !== undefined) throw new Error('ANTHROPIC_API_KEY ne doit pas exister (elle remplacerait l\'abonnement)');
if (TOKEN.length < 32) throw new Error('WORKER_TOKEN manquant ou trop court (32 caractères minimum)');
if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) throw new Error('CLAUDE_CODE_OAUTH_TOKEN manquant');

// ---------- état des jobs (mémoire + job.json) ----------
const jobs = new Map();
const queue = [];
let busy = false;

function save(job) {
  fs.writeFileSync(path.join(DATA, job.id, 'job.json'), JSON.stringify(job, null, 2));
}

function load() {
  for (const id of fs.readdirSync(DATA)) {
    try {
      const job = JSON.parse(fs.readFileSync(path.join(DATA, id, 'job.json'), 'utf8'));
      if (job.status === 'queued' || job.status === 'running') {
        Object.assign(job, { status: 'error', error: 'interrompu par un redémarrage du worker', finished_at: now() });
        save(job);
      }
      jobs.set(job.id, job);
    } catch { /* dossier sans job.json valide : ignoré */ }
  }
}

function purge() {
  const limit = Date.now() - RETENTION_DAYS * 86_400_000;
  for (const [id, job] of jobs) {
    if (job.status !== 'queued' && job.status !== 'running' && Date.parse(job.created_at) < limit) {
      fs.rmSync(path.join(DATA, id), { recursive: true, force: true });
      jobs.delete(id);
    }
  }
}

const now = () => new Date().toISOString();

// ---------- validation ----------
function validate(body) {
  const kind = body.kind ?? 'video';
  if (!KINDS[kind]) return 'kind : "video" ou "themes"';
  const brief = body.brief ?? '';
  if (typeof brief !== 'string' || brief.length > 2000) return 'brief : texte de 2000 caractères maximum';
  if (kind === 'video' && !brief.trim()) return 'brief obligatoire pour une vidéo';
  const d = body.duration_s ?? 65;
  if (!Number.isInteger(d) || d < 5 || d > 90) return 'duration_s : entier entre 5 et 90';
  if ((body.format ?? '9:16') !== '9:16') return 'format : seul "9:16" est pris en charge';
  if (!LANGS[body.lang ?? 'en']) return 'lang : "en" ou "fr"';
  const c = body.character ?? '';
  if (typeof c !== 'string' || c.length > 20000) return 'character : texte de 20000 caractères maximum';
  return null;
}

// ---------- exécution ----------
function buildPrompt(job) {
  const lang = LANGS[job.lang];
  const vars = {
    BRIEF: job.brief, DURATION: String(job.duration_s), FORMAT: job.format,
    CHARACTER: job.character || '(fiche indisponible : se fier aux images de assets/character/)',
    LANG: lang.name, TTS_LANG: lang.tts, VOICE, DATE: job.created_at.slice(0, 10),
  };
  return fs.readFileSync(path.join(PROMPTS, KINDS[job.kind].prompt), 'utf8')
    .replace(/{{(\w+)}}/g, (m, k) => vars[k] ?? m);   // remplacement unique : le brief n'est pas réinterprété
}

function next() {
  if (busy || !queue.length) return;
  busy = true;
  const job = jobs.get(queue.shift());
  run(job).catch((e) => finish(job, e.message)).finally(() => { busy = false; next(); });
}

function finish(job, error, extra = {}) {
  Object.assign(job, extra, { status: error ? 'error' : 'done', finished_at: now() }, error ? { error } : {});
  save(job);
}

function run(job) {
  const dir = path.join(DATA, job.id);
  Object.assign(job, { status: 'running', started_at: now() });
  save(job);
  if (job.kind === 'video' && fs.existsSync(TEMPLATES)) {
    fs.cpSync(TEMPLATES, path.join(dir, 'assets', 'character'), { recursive: true });
  }

  const log = fs.openSync(path.join(dir, 'claude.log'), 'a');
  // spawn avec un tableau d'arguments, sans shell : le brief ne peut rien injecter.
  // detached : groupe de processus à part, pour tuer aussi Chromium/FFmpeg au timeout.
  const child = spawn('claude', ['-p', buildPrompt(job), '--output-format', 'json', '--allowedTools', KINDS[job.kind].tools], {
    cwd: dir, detached: true, stdio: ['ignore', 'pipe', log],
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; fs.writeSync(log, c); });

  return new Promise((resolve) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 10_000).unref();
    }, TIMEOUT_MS);

    child.on('error', (e) => {   // claude introuvable, etc. : 'close' ne suit pas forcément
      clearTimeout(timer);
      resolve(finish(job, `lancement de claude impossible : ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.closeSync(log);
      if (job.status !== 'running') return resolve();
      const extra = {};
      try {
        const r = JSON.parse(out);
        Object.assign(extra, { claude_cost: r.total_cost_usd, usage: r.usage, claude_result: String(r.result ?? '').slice(0, 2000) });
      } catch {}
      if (timedOut) return resolve(finish(job, `timeout de ${TIMEOUT_MS / 60_000} min dépassé`, extra));
      try {
        Object.assign(extra, KINDS[job.kind].check(dir));
        finish(job, null, extra);
      } catch (e) {
        finish(job, `${e.message} (code de sortie claude : ${code}, voir claude.log)`, extra);
      }
      resolve();
    });
  });
}

function checkVideo(dir) {
  const mp4 = path.join(dir, 'out.mp4');
  if (!fs.existsSync(mp4) || fs.statSync(mp4).size === 0) throw new Error('out.mp4 absent ou vide');
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:format=duration', '-of', 'json', mp4]));
  const { width, height } = probe.streams[0];
  if (width !== 1080 || height !== 1920) throw new Error(`résolution ${width}x${height}, attendu 1080x1920`);
  const caption = fs.existsSync(path.join(dir, 'caption.txt')) ? fs.readFileSync(path.join(dir, 'caption.txt'), 'utf8').slice(0, 2200) : null;
  const duration = Number(probe.format.duration);
  return { video_path: mp4, video_duration_s: Number(duration.toFixed(1)), caption, discord_video: discordCopy(dir, mp4, duration) };
}

// Copie d'aperçu pour Discord (bot : 10 Mo par fichier). out.mp4 reste intact pour la publication.
const DISCORD_MAX = 9.5e6;
function discordCopy(dir, mp4, duration) {
  const out = path.join(dir, 'discord.mp4');
  if (fs.statSync(mp4).size <= DISCORD_MAX) { fs.copyFileSync(mp4, out); return true; }
  const kbps = Math.floor((8.5e6 * 8) / duration / 1000) - 96;   // vise ~8,5 Mo, audio 96 kb/s compris
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', mp4, '-vf', 'scale=720:-2', '-c:v', 'libx264', '-preset', 'medium',
      '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`, '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart', out], { timeout: 600_000 });
  } catch { return false; }
  if (fs.statSync(out).size <= DISCORD_MAX) return true;
  fs.rmSync(out);
  return false;
}

function checkThemes(dir) {
  const themes = JSON.parse(fs.readFileSync(path.join(dir, 'themes.json'), 'utf8'));
  if (!Array.isArray(themes) || !themes.length || !themes.every((t) => typeof t.title === 'string')) {
    throw new Error('themes.json invalide : tableau d\'objets { title, angle, why } attendu');
  }
  return { themes: themes.slice(0, 10) };
}

// ---------- HTTP ----------
function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function authorized(req) {
  const a = Buffer.from(req.headers.authorization || '');
  const b = Buffer.from(`Bearer ${TOKEN}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });

  if (req.method === 'GET' && url.pathname === '/jobs') {
    const list = [...jobs.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50);
    return send(res, 200, list);
  }
  const v = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})\/discord\.mp4$/);
  if (req.method === 'GET' && v && jobs.has(v[1])) {
    const f = path.join(DATA, v[1], 'discord.mp4');
    if (!fs.existsSync(f)) return send(res, 404, { error: 'pas de version Discord' });
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(f).size });
    return fs.createReadStream(f).pipe(res);
  }
  const m = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})$/);
  if (req.method === 'GET' && m) {
    const job = jobs.get(m[1]);
    return job ? send(res, 200, job) : send(res, 404, { error: 'job inconnu' });
  }
  if (req.method === 'POST' && url.pathname === '/jobs') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 50_000) req.destroy(); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'JSON invalide' }); }
      const err = body && typeof body === 'object' ? validate(body) : 'objet JSON attendu';
      if (err) return send(res, 400, { error: err });
      const job = {
        id: crypto.randomUUID(), kind: body.kind ?? 'video', status: 'queued', created_at: now(),
        brief: body.brief ?? '', duration_s: body.duration_s ?? 65, format: '9:16', lang: body.lang ?? 'en',
        character: body.character ?? '',
      };
      fs.mkdirSync(path.join(DATA, job.id));
      jobs.set(job.id, job);
      save(job);
      queue.push(job.id);
      next();
      send(res, 202, { id: job.id, status: job.status });
    });
    return;
  }
  send(res, 404, { error: 'route inconnue' });
});

load();
purge();
setInterval(purge, 86_400_000);
server.listen(3000, '0.0.0.0', () => console.log(`worker prêt, ${jobs.size} job(s) chargés, voix ${VOICE}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
