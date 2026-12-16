// Worker video-factory : bot Discord + file de tâches (concurrence 1) qui lance Claude Code en mode headless (claude -p).
// Cycle : /video (idées Notion) ou thèmes du jour → storyboard + questions → rendu → retouches → kit → avis → leçons.
// Personnages (un par compte TikTok) : base Notion « Personnages » (fiche, DA, prompt, idées, leçons, fiches vidéo).
// API (n8n) : GET /health, POST /jobs, GET /jobs, GET /jobs/:id (Bearer WORKER_TOKEN sauf /health). Voir ../README.md.
// Aucune dépendance npm : bibliothèque standard de Node 22 (fetch, WebSocket, FormData).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const discord = require('./discord');
const notion = require('./notion');

const env = process.env;
const DATA = env.DATA_DIR || '/data/videos';
const PROMPTS = path.join(__dirname, 'prompts');
const TOKEN = env.WORKER_TOKEN || '';
const TIMEOUT_MS = Number(env.JOB_TIMEOUT_MIN || 30) * 60_000;
const CHOICE_MS = Number(env.CHOICE_TIMEOUT_MIN || 240) * 60_000;
const RETENTION_DAYS = Number(env.RETENTION_DAYS || 30);
const VOICE = env.TTS_VOICE || 'am_adam';
const TEMPLATES = env.TEMPLATES_DIR || '/app/templates';   // images des personnages, un sous-dossier chacun
const MUSIC = env.MUSIC_DIR || '/app/music';               // musiques libres de droits, un sous-dossier par personnage
const SFX = '/home/node/.claude/skills/media-use/audio/assets/sfx';   // effets livrés avec HyperFrames (licence Pixabay)
const CHANNEL = env.DISCORD_CHANNEL_ID;
// Comptes autorisés à cliquer : le propriétaire de l'application Discord (lu au démarrage) + DISCORD_ALLOWED_IDS.
const ALLOWED = new Set(String(env.DISCORD_ALLOWED_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));

// Outils de Claude par tâche. Les thèmes lisent le web mais ne lancent aucune commande ; les tâches vidéo n'ont pas
// le web et ne lancent que la CLI HyperFrames figée dans l'image (pas npx : le lanceur des skills téléchargerait la
// dernière version publiée ; pas node : ce serait du code arbitraire).
const HF_TOOLS = 'Read,Write,Edit,Glob,Grep,Bash(hyperframes:*),Bash(ffprobe:*)';
const TASKS = {
  themes: { prompt: 'themes.md', tools: 'WebSearch,WebFetch,Read,Write', after: afterThemes, label: 'Thèmes du jour' },
  plan: { prompt: 'plan.md', tools: HF_TOOLS, after: afterPlan, label: 'Storyboard' },
  render: { prompt: 'render.md', tools: HF_TOOLS, after: afterRender, label: 'Rendu' },
  learn: { prompt: 'learn.md', tools: 'Read,Write', after: afterLearn, label: 'Leçons' },
  publish: { prompt: 'publish.md', tools: HF_TOOLS, after: afterPublish, label: 'Kit de publication' },
};
const LANGS = { fr: { name: 'français', tts: 'fr-fr' }, en: { name: 'English', tts: 'en-us' } };

if (env.ANTHROPIC_API_KEY !== undefined) throw new Error('ANTHROPIC_API_KEY ne doit pas exister (elle remplacerait l\'abonnement)');
if (TOKEN.length < 32) throw new Error('WORKER_TOKEN manquant ou trop court (32 caractères minimum)');
for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID']) {
  if (!env[k]) throw new Error(`${k} manquant`);
}

// ---------- état (mémoire + job.json) ----------
const jobs = new Map();
const queue = [];          // { id, task }
let busy = false;
const now = () => new Date().toISOString();
const dirOf = (job) => path.join(DATA, job.id);
const title = (job) => String(job.brief || '').split('\n')[0].slice(0, 120);
const save = (job) => fs.writeFileSync(path.join(dirOf(job), 'job.json'), JSON.stringify(job, null, 2));
const readIf = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

function load() {
  for (const id of fs.readdirSync(DATA)) {
    try {
      const job = JSON.parse(fs.readFileSync(path.join(DATA, id, 'job.json'), 'utf8'));
      if (job.kind === 'video') for (const k of ['notes', 'revisions', 'reviews']) job[k] ??= [];
      if (job.kind === 'video') job.answers ??= {};
      jobs.set(job.id, job);
    } catch { /* dossier sans job.json valide : ignoré */ }
  }
  // Tâches interrompues par un redémarrage : relancées depuis le début (2 fois au plus).
  for (const job of [...jobs.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (job.status !== 'queued' && job.status !== 'running') continue;
    if (!TASKS[job.task] || (job.restarts = (job.restarts || 0) + 1) > 2) fail(job, 'interrompu par un redémarrage du worker');
    else enqueue(job, job.task);
  }
}

function purge() {
  const limit = Date.now() - RETENTION_DAYS * 86_400_000;
  for (const [id, job] of jobs) {
    if (!['queued', 'running'].includes(job.status) && Date.parse(job.created_at) < limit) {
      fs.rmSync(path.join(DATA, id), { recursive: true, force: true });
      jobs.delete(id);
    }
  }
}

function create(fields) {
  const job = { id: crypto.randomUUID(), status: 'queued', created_at: now(), format: '9:16', ...fields };
  fs.mkdirSync(dirOf(job));
  jobs.set(job.id, job);
  return job;
}

function enqueue(job, task) {
  Object.assign(job, { status: 'queued', task });
  save(job);
  queue.push({ id: job.id, task });
  next();
}

function next() {
  if (busy || !queue.length) return;
  busy = true;
  const { id, task } = queue.shift();
  const job = jobs.get(id);
  runTask(job, task)
    .catch((e) => fail(job, e.message, task))
    .finally(() => { busy = false; next(); });
}

function fail(job, error, task = job.task) {
  console.error(`job ${job.id} (${task}) : ${error}`);
  // Une leçon ou un kit raté ne casse pas la vidéo, qui reste livrée.
  Object.assign(job, ['learn', 'publish'].includes(task) ? { status: 'done' } : { status: 'error', error, finished_at: now() });
  save(job);
  discord.send(CHANNEL, {
    content: `❌ **${TASKS[task] ? TASKS[task].label : 'Tâche'} en échec** : ${title(job) || 'thèmes du jour'}\n${error.slice(0, 1200)}\n` +
      `Détails : \`compose/video-factory/videos/${job.id}/\``,
  }).catch((e) => console.error('discord :', e.message));
}

// ---------- personnages (Notion) ----------
async function notionText(fn, id, fallback) {
  if (!env.NOTION_TOKEN || !id) return fallback;
  try { return (await fn(id)).trim() || fallback; } catch (e) {
    console.error('notion :', e.message);
    return fallback;
  }
}

function persoFrom(row) {
  const p = (k) => String(notion.prop(row.properties[k]) || '').trim();
  return { id: notion.pageId(row.id), nom: p('Nom'), actif: row.properties.Actif?.checkbox === true, compte: p('Compte TikTok'),
    fiche: p('Fiche'), da: p('Direction artistique'), prompt: p('Prompt'), idees: p('Idées'), lecons: p('Leçons'), videos: p('Vidéos'),
    voix: p('Voix Kokoro') || VOICE, images: p('Images'), musique: p('Musique'), duree: p('Durée') };
}
const persos = async () => (await notion.query(env.NOTION_DB_PERSONNAGES)).map(persoFrom).filter((x) => x.actif);
// Personnage du job, ou le premier actif (anciens jobs, thèmes du jour lancés par n8n).
async function persoOf(job) {
  if (job.perso) return persoFrom(await notion.page(job.perso));
  const [first] = await persos();
  if (!first) throw new Error('aucun personnage actif dans la base Notion « Personnages »');
  return first;
}

// Fiche vidéo Notion : chaque choix y est noté (et l'étape mise à jour). Sans fiche ou en cas d'erreur : log seulement.
function note(job, markdown, etape) {
  if (!job.notion_page) return;
  const day = now().slice(0, 16).replace('T', ' ');
  Promise.all([notion.append(job.notion_page, markdown.replace(/^### /, `### ${day} — `)), etape && notion.setEtape(job.notion_page, etape)])
    .catch((e) => console.error('notion (fiche vidéo) :', e.message));
}

function recentTopics() {
  const limit = Date.now() - 30 * 86_400_000;
  return [...jobs.values()].filter((j) => j.kind === 'video' && Date.parse(j.created_at) > limit)
    .map((j) => `- ${j.created_at.slice(0, 10)} : ${title(j)}`).join('\n') || '(aucune)';
}

function answersText(job) {
  return (job.questions || []).map((q, i) => {
    const o = q.options[job.answers?.[i] ?? q.recommended] || q.options[0];
    return `- ${q.question} → ${o.label}${o.description ? ` (${o.description})` : ''}`;
  }).join('\n') || '(aucune question)';
}

async function context(job, task, perso) {
  const lang = LANGS[job.lang || 'en'];
  const review = (job.reviews || []).at(-1) || {};
  const [character, da, rules, learnings] = await Promise.all([
    notionText(notion.pageText, perso.fiche, '(fiche indisponible : se fier aux images de assets/character/)'),
    task === 'learn' ? '' : notionText(notion.pageText, perso.da, '(pas de page de direction artistique)'),
    task === 'learn' ? '' : notionText(notion.pageFull, perso.prompt, '(pas de règles de création)'),
    notionText(notion.pageText, perso.lecons, '(aucune leçon pour l\'instant)'),
  ]);
  return {
    BRIEF: job.brief || '', FORMAT: job.format, NB: String(job.nb_videos || 2),
    LANG: lang.name, TTS_LANG: lang.tts, VOICE: perso.voix, DATE: job.created_at.slice(0, 10),
    NAME: perso.nom, ACCOUNT: perso.compte || perso.nom, DURATION: perso.duree || 'selon les règles de création',
    CHARACTER: character, DA: da, RULES: rules, LEARNINGS: learnings,
    RECENT: recentTopics(),
    ANSWERS: answersText(job),
    NOTES: (job.notes || []).map((n) => `- ${n}`).join('\n') || '(aucune)',
    PUBLISH_NOTES: (job.publish_notes || []).map((n) => `- ${n}`).join('\n') || '(aucune)',
    CAPTION: job.caption || '',
    REVISION: (job.revisions || []).at(-1) || '',
    VERSION: String((job.version || 0) + 1),
    REVIEW: `Note : ${review.note || '?'}/10\nCe qui marche : ${review.bien || '-'}\nCe qui ne marche pas : ${review.moins || '-'}\n` +
      `Résultats TikTok : ${review.stats || '-'}`,
  };
}

// ---------- exécution d'une tâche ----------
async function runTask(job, task) {
  const dir = dirOf(job);
  Object.assign(job, { status: 'running', task, started_at: now() });
  save(job);
  const perso = await persoOf(job);
  const vars = await context(job, task, perso);
  if (task === 'learn') job.lecons_page = perso.lecons;
  if (task === 'plan') {
    const copy = (src, dest) => fs.existsSync(src) && fs.cpSync(src, path.join(dir, 'assets', dest), { recursive: true });
    copy(path.join(TEMPLATES, perso.images || ''), 'character');
    copy(path.join(MUSIC, perso.musique || '-'), 'music');
    copy(SFX, 'sfx');
    fs.rmSync(path.join(dir, 'storyboard'), { recursive: true, force: true });
  }
  if (task === 'publish') fs.rmSync(path.join(dir, 'cover'), { recursive: true, force: true });
  if (task === 'render' && fs.existsSync(path.join(dir, 'out.mp4'))) {   // retouche : on garde la version précédente
    fs.renameSync(path.join(dir, 'out.mp4'), path.join(dir, `out-v${job.version || 1}.mp4`));
  }
  const prompt = fs.readFileSync(path.join(PROMPTS, TASKS[task].prompt), 'utf8')
    .replace(/{{> ([\w-]+\.md)}}/g, (m, f) => fs.readFileSync(path.join(PROMPTS, f), 'utf8'))   // blocs communs
    .replace(/{{(\w+)}}/g, (m, k) => vars[k] ?? m);   // remplacement unique : le brief n'est pas réinterprété
  const r = await claude(dir, prompt, TASKS[task].tools);
  job.claude_cost = Number(((job.claude_cost || 0) + (r.total_cost_usd || 0)).toFixed(4));
  job.claude_result = String(r.result ?? '').slice(0, 2000);
  if (r.timedOut) throw new Error(`timeout de ${TIMEOUT_MS / 60_000} min dépassé`);
  try {
    await TASKS[task].after(job, dir);
  } catch (e) {
    throw new Error(`${e.message} (code de sortie claude : ${r.code}, voir claude.log)`);
  }
}

// spawn avec un tableau d'arguments, sans shell : le brief ne peut rien injecter.
// detached : groupe de processus à part, pour tuer aussi Chromium/FFmpeg au timeout.
function claude(dir, prompt, tools) {
  const log = fs.openSync(path.join(dir, 'claude.log'), 'a');
  const child = spawn('claude', ['-p', prompt, '--output-format', 'json', '--allowedTools', tools], {
    cwd: dir, detached: true, stdio: ['ignore', 'pipe', log],
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; fs.writeSync(log, c); });
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 10_000).unref();
    }, TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`lancement de claude impossible : ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.closeSync(log);
      let r = {};
      try { r = JSON.parse(out); } catch {}
      resolve({ ...r, code, timedOut });
    });
  });
}

// ---------- étapes ----------
async function afterThemes(job, dir) {
  job.perso_cache = await persoOf(job).catch(() => null);
  const themes = JSON.parse(fs.readFileSync(path.join(dir, 'themes.json'), 'utf8'));
  if (!Array.isArray(themes) || !themes.length || !themes.every((t) => typeof t.title === 'string')) {
    throw new Error('themes.json invalide : tableau d\'objets { title, angle, hook, why_now, scores } attendu');
  }
  job.themes = themes.slice(0, 10);
  const nb = Math.min(job.nb_videos, job.themes.length);
  const lines = job.themes.map((t, i) => {
    const s = t.scores || {};
    return `**${i + 1}. ${t.title}**\n${t.hook || t.angle || ''}\n🔥 ${s.trend ?? '?'}/5 · 🎯 ${s.fit ?? '?'}/5 · ${String(t.why_now || '').slice(0, 160)}`;
  });
  const msg = await discord.send(CHANNEL, {
    content: `🎬 **Thèmes du jour** : choisis ${nb} thème${nb > 1 ? 's' : ''} dans le menu, ou propose tes propres sujets.`,
    embeds: [{ color: 0x8e2de2, description: lines.join('\n\n').slice(0, 4000),
      footer: { text: `Sans choix sous ${CHOICE_MS / 3_600_000} h : les ${nb} premiers sont lancés.` } }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: `th:pick:${job.id}`, placeholder: `Choisis ${nb} thème(s)`, min_values: nb, max_values: nb,
        options: job.themes.map((t, i) => ({ label: `${i + 1}. ${t.title}`.slice(0, 100), value: String(i),
          description: String(t.hook || t.angle || '').slice(0, 100) || undefined })) }] },
      { type: 1, components: [{ type: 2, style: 2, label: 'Mes propres sujets', emoji: { name: '✍️' }, custom_id: `th:free:${job.id}` }] },
    ],
  });
  Object.assign(job, { status: 'awaiting', message_id: msg.id, deadline: Date.now() + CHOICE_MS });
  save(job);
}

const briefOf = (t) => `${t.title}\nAngle: ${t.angle || ''}${t.hook ? `\nHook: ${t.hook}` : ''}`;

// Nouvelle vidéo : job + fiche dans la base « Vidéos » du personnage (en arrière-plan), puis storyboard.
function startVideo(perso, brief, origine, extra = {}) {
  const v = create({ kind: 'video', perso: perso && perso.id, brief: brief.slice(0, 2000), lang: 'en',
    answers: {}, notes: [], revisions: [], reviews: [], ...extra });
  enqueue(v, 'plan');
  if (perso && perso.videos && env.NOTION_TOKEN) {
    notion.createRow(perso.videos, title(v), 'En production',
      `Personnage : ${perso.nom}\nOrigine : ${origine}\nDossier : compose/video-factory/videos/${v.id}/\n## Sujet\n${brief}\n## Choix et suivi`)
      .then((pg) => { v.notion_page = notion.pageId(pg.id); save(v); })
      .catch((e) => console.error('notion (création fiche vidéo) :', e.message));
  }
  return v;
}

function launchVideos(themesJob, briefs) {
  const perso = themesJob.perso_cache;
  const ids = briefs.map((brief) => startVideo(perso, brief, 'thèmes du jour', { run_id: themesJob.id }).id);
  Object.assign(themesJob, { status: 'done', video_ids: ids, deadline: null, finished_at: now() });
  save(themesJob);
  return briefs.map((b, i) => `${i + 1}. ${b.split('\n')[0]}`).join('\n');
}

async function afterPlan(job, dir) {
  const questions = JSON.parse(readIf(path.join(dir, 'questions.json')) || '[]');
  if (!Array.isArray(questions)) throw new Error('questions.json invalide');
  job.questions = questions.slice(0, 4).filter((q) => q.question && Array.isArray(q.options) && q.options.length >= 2)
    .map((q) => ({ question: String(q.question), recommended: Math.min(Number(q.recommended) || 0, q.options.length - 1),
      options: q.options.slice(0, 5).map((o) => (typeof o === 'string' ? { label: o } : { label: String(o.label), description: o.description })) }));
  const sheet = contactSheet(dir);
  const story = readIf(path.join(dir, 'storyboard.md')).trim() || '(storyboard.md absent)';
  const msg = await discord.send(CHANNEL, {
    content: `🎞️ **Storyboard : ${title(job)}**`,
    embeds: [{ color: 0x8e2de2, description: story.slice(0, 4000), image: { url: 'attachment://storyboard.jpg' },
      footer: { text: `Sans réponse sous ${CHOICE_MS / 3_600_000} h : rendu avec les options recommandées.` } }],
    components: [
      ...job.questions.map((q, qi) => ({ type: 1, components: [{ type: 3, custom_id: `sb:q:${job.id}:${qi}`, placeholder: q.question.slice(0, 150),
        options: q.options.map((o, oi) => ({ label: o.label.slice(0, 100), value: String(oi), default: oi === (job.answers[qi] ?? q.recommended),
          description: o.description ? String(o.description).slice(0, 100) : undefined })) }] })),
      { type: 1, components: [
        { type: 2, style: 3, label: 'Valider et lancer le rendu', emoji: { name: '✅' }, custom_id: `sb:go:${job.id}` },
        { type: 2, style: 2, label: 'Ajouter une consigne', emoji: { name: '✏️' }, custom_id: `sb:note:${job.id}` },
        { type: 2, style: 2, label: 'Revoir le storyboard', emoji: { name: '🔄' }, custom_id: `sb:replan:${job.id}` },
      ] },
    ],
  }, [sheet]);
  Object.assign(job, { status: 'awaiting', storyboard_message_id: msg.id, deadline: Date.now() + CHOICE_MS });
  save(job);
}

// Planche des images clés (storyboard/*.png, triées par instant) en un seul JPG léger pour Discord.
function contactSheet(dir) {
  const sb = path.join(dir, 'storyboard');
  const num = (f) => Number((f.match(/\d+(\.\d+)?/) || [0])[0]);
  const pngs = (fs.existsSync(sb) ? fs.readdirSync(sb) : [])
    .filter((f) => f.endsWith('.png') && !/sheet|contact/i.test(f)).sort((a, b) => num(a) - num(b)).slice(0, 6);
  if (!pngs.length) throw new Error('aucune image clé dans storyboard/ (hyperframes snapshot)');
  const tmp = fs.mkdtempSync('/tmp/sb-');
  const cols = Math.min(3, pngs.length);
  const total = cols * Math.ceil(pngs.length / cols);
  for (let i = 0; i < total; i++) fs.copyFileSync(path.join(sb, pngs[Math.min(i, pngs.length - 1)]), path.join(tmp, `${String(i).padStart(2, '0')}.png`));
  const out = path.join(dir, 'storyboard.jpg');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', path.join(tmp, '%02d.png'), '-vf', `scale=360:-2,tile=${cols}x${total / cols}:padding=8:color=white`,
    '-frames:v', '1', '-q:v', '4', out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
}

async function afterRender(job, dir) {
  Object.assign(job, checkVideo(dir));
  job.version = (job.version || 0) + 1;
  const changes = readIf(path.join(dir, 'changes.md')).trim();
  const content = [`✅ **Vidéo prête** (v${job.version}, ${job.video_duration_s} s) : ${title(job)}`, '', job.caption || '(pas de caption.txt)',
    changes && job.version > 1 ? `\n🔧 ${changes.slice(0, 500)}` : '', '',
    job.discord_video ? '' : '(aperçu trop lourd pour Discord)',
    `📁 Original 1080p à publier : \`compose/video-factory/videos/${job.id}/out.mp4\``].join('\n');
  const msg = await discord.send(CHANNEL, {
    content: content.slice(0, 2000),
    components: [{ type: 1, components: [
      { type: 2, style: 2, label: 'Retoucher', emoji: { name: '🔁' }, custom_id: `fin:retouch:${job.id}` },
      { type: 2, style: 3, label: 'Publier', emoji: { name: '📤' }, custom_id: `fin:publish:${job.id}` },
      { type: 2, style: 1, label: 'Donner mon avis', emoji: { name: '⭐' }, custom_id: `fin:review:${job.id}` },
    ] }],
  }, job.discord_video ? [path.join(dir, 'discord.mp4')] : []);
  Object.assign(job, { status: 'done', final_message_id: msg.id, finished_at: now(), deadline: null });
  save(job);
  note(job, `### Vidéo v${job.version} rendue (${job.video_duration_s} s)\n- Fichier : compose/video-factory/videos/${job.id}/out.mp4` +
    (changes ? `\n- Changements : ${changes}` : '') + (job.caption ? `\n- Légende : ${job.caption}` : ''), 'À vérifier');
}

// Kit de publication : titre, description, hashtags (kit.json) et miniature 1080x1920 (cover.png), à copier dans TikTok Studio.
async function afterPublish(job, dir) {
  const kit = JSON.parse(readIf(path.join(dir, 'kit.json')) || 'null');
  if (!kit || typeof kit.title !== 'string' || typeof kit.description !== 'string') throw new Error('kit.json invalide : { title, description, hashtags } attendu');
  const shots = fs.existsSync(path.join(dir, 'cover')) ? fs.readdirSync(path.join(dir, 'cover')).filter((f) => f.endsWith('.png') && !/sheet|contact/i.test(f)) : [];
  if (!shots.length) throw new Error('aucune capture dans cover/ (hyperframes snapshot cover.html)');
  const png = path.join(dir, 'cover.png');
  fs.copyFileSync(path.join(dir, 'cover', shots.sort()[0]), png);
  const jpg = path.join(dir, 'cover.jpg');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', png, '-q:v', '2', jpg]);
  const tags = (Array.isArray(kit.hashtags) ? kit.hashtags : []).map((t) => `#${String(t).replace(/^#/, '')}`).join(' ');
  const block = (s) => '```\n' + s.replace(/```/g, "'''") + '\n```';
  job.kit = { ...kit, at: now() };
  const msg = await discord.send(CHANNEL, {
    content: `📤 **Kit de publication** : ${title(job)}`,
    embeds: [{ color: 0x8e2de2, image: { url: 'attachment://cover.jpg' }, description: [
      '**Titre**', block(kit.title), '**Description**', block(`${kit.description}\n\n${tags}`.trim()),
      kit.tips ? `**Conseils** : ${kit.tips}` : '', `📁 Vidéo : \`compose/video-factory/videos/${job.id}/out.mp4\`\n🖼️ Miniature : \`cover.png\` (même dossier)`,
    ].filter(Boolean).join('\n').slice(0, 4000) }],
    components: [{ type: 1, components: [
      { type: 2, style: 2, label: 'Refaire le kit', emoji: { name: '🔄' }, custom_id: `pub:redo:${job.id}` },
    ] }],
  }, [jpg]);
  Object.assign(job, { status: 'done', kit_message_id: msg.id });
  save(job);
  note(job, `### Kit de publication\n- Titre : ${kit.title}\n- Description : ${kit.description.replace(/\n/g, ' ')}\n- Hashtags : ${tags}` +
    (kit.tips ? `\n- Conseils : ${kit.tips}` : ''));
}

async function afterLearn(job, dir) {
  const lecons = readIf(path.join(dir, 'lecons.md')).trim();
  if (!lecons) throw new Error('lecons.md absent');
  if (env.NOTION_TOKEN && job.lecons_page) await notion.replacePage(job.lecons_page, lecons);
  const resume = readIf(path.join(dir, 'lecon-resume.txt')).trim();
  await discord.send(CHANNEL, {
    content: `📚 **Leçons mises à jour** après ton avis sur « ${title(job)} »\n${resume.slice(0, 800)}`,
    embeds: [{ color: 0x8e2de2, description: lecons.slice(0, 4000) }],
  });
  Object.assign(job, { status: 'done' });
  save(job);
}

function checkVideo(dir) {
  const mp4 = path.join(dir, 'out.mp4');
  if (!fs.existsSync(mp4) || fs.statSync(mp4).size === 0) throw new Error('out.mp4 absent ou vide');
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:format=duration', '-of', 'json', mp4]));
  const { width, height } = probe.streams[0];
  if (width !== 1080 || height !== 1920) throw new Error(`résolution ${width}x${height}, attendu 1080x1920`);
  const duration = Number(probe.format.duration);
  return { video_path: mp4, video_duration_s: Number(duration.toFixed(1)), caption: readIf(path.join(dir, 'caption.txt')).slice(0, 2200) || null,
    discord_video: discordCopy(dir, mp4, duration) };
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

// ---------- Discord : clics sur les menus, boutons et fenêtres de saisie ----------
const input = (id, label, style, required, placeholder) => ({ type: 1, components: [{ type: 4, custom_id: id, label, style, required,
  placeholder, max_length: style === 1 ? 100 : 1000 }] });
const ephemeral = (i, content) => discord.respond(i, 4, { content, flags: 64 });
// Met à jour le message du bouton : retire les composants et ajoute une ligne d'état.
const close = (i, line) => discord.respond(i, 7, { content: `${i.message.content}\n${line}`.slice(0, 2000), components: [] });

async function onInteraction(i) {
  const user = ((i.member && i.member.user) || i.user || {}).id;
  if (i.channel_id !== CHANNEL || !ALLOWED.has(user)) return ephemeral(i, 'Pas autorisé.');
  if (i.type === 2 && i.data.name === 'video') return slashVideo(i);
  const [scope, action, id, extra] = String((i.data && i.data.custom_id) || '').split(':');
  if (scope === 'vf') return onVideoMenu(i, action, id, Number(extra) || 0);
  const job = jobs.get(id);
  if (!job) return ephemeral(i, 'Job inconnu (supprimé après 30 jours ?).');
  const fields = Object.fromEntries((i.data.components || []).flatMap((r) => r.components).map((c) => [c.custom_id, String(c.value || '').trim()]));
  const waiting = job.status === 'awaiting';

  switch (`${scope}:${action}`) {
    case 'th:pick':
      if (!waiting) return ephemeral(i, 'Déjà lancé.');
      return close(i, `✅ **C'est parti** :\n${launchVideos(job, i.data.values.map((v) => briefOf(job.themes[Number(v)])))}`);
    case 'th:free':
      if (!waiting) return ephemeral(i, 'Déjà lancé.');
      return discord.respond(i, 9, { custom_id: `th:freem:${id}`, title: 'Mes propres sujets', components: Array.from({ length: job.nb_videos },
        (_, n) => input(`s${n}`, `Sujet ${n + 1}`, 2, n === 0, n ? 'Vide : premier thème proposé non choisi' : 'Sujet, angle, ton, public…')) });
    case 'th:freem': {
      if (!waiting) return ephemeral(i, 'Déjà lancé.');
      const briefs = Object.values(fields).filter(Boolean);
      for (const t of job.themes) if (briefs.length < job.nb_videos) briefs.push(briefOf(t));
      await discord.edit(CHANNEL, job.message_id, { components: [] }).catch(() => {});
      return discord.respond(i, 4, { content: `✅ **C'est parti** :\n${launchVideos(job, briefs)}` });
    }
    case 'sb:q':
      if (!waiting) return ephemeral(i, 'Ce storyboard est déjà validé.');
      job.answers[extra] = Number(i.data.values[0]);
      save(job);
      return discord.respond(i, 6);
    case 'sb:note':
      return discord.respond(i, 9, { custom_id: `sb:notem:${id}`, title: 'Consigne pour cette vidéo',
        components: [input('note', 'Ta consigne (histoire, style, sons…)', 2, true)] });
    case 'sb:notem':
      job.notes.push(fields.note);
      save(job);
      note(job, `### Consigne ajoutée\n- ${fields.note}`);
      return ephemeral(i, `✏️ Noté : « ${fields.note.slice(0, 300)} ». Clique sur **Valider** (appliquée au rendu) ou **Revoir le storyboard**.`);
    case 'sb:replan':
      if (!waiting) return ephemeral(i, 'Déjà lancé.');
      enqueue(job, 'plan');
      note(job, `### Storyboard revu\n${answersText(job)}`);
      return close(i, '🔄 **Nouveau storyboard en préparation** (~5 min).');
    case 'sb:go':
      if (!waiting) return ephemeral(i, 'Déjà lancé.');
      enqueue(job, 'render');
      note(job, `### Storyboard validé\n${answersText(job)}`);
      return close(i, `🎬 **Rendu lancé** (~10 min) :\n${answersText(job)}`);
    case 'fin:publish':
      if (['queued', 'running'].includes(job.status)) return ephemeral(i, 'Une tâche est déjà en cours sur cette vidéo.');
      job.publish_notes = [];
      enqueue(job, 'publish');
      return discord.respond(i, 4, { content: `📤 Je prépare le kit (titre, description, miniature) de « ${title(job)} » (~3 min).` });
    case 'pub:redo':
      return discord.respond(i, 9, { custom_id: `pub:redom:${id}`, title: 'Refaire le kit',
        components: [input('change', 'Que faut-il changer ?', 2, false, 'Titre plus choc, miniature plus lisible…')] });
    case 'pub:redom':
      if (['queued', 'running'].includes(job.status)) return ephemeral(i, 'Une tâche est déjà en cours sur cette vidéo.');
      if (fields.change) (job.publish_notes ||= []).push(fields.change);
      if (fields.change) note(job, `### Kit à refaire\n- ${fields.change}`);
      enqueue(job, 'publish');
      return discord.respond(i, 4, { content: `🔄 Nouveau kit en préparation${fields.change ? ` : ${fields.change.slice(0, 300)}` : ''}.` });
    case 'fin:retouch':
      return discord.respond(i, 9, { custom_id: `fin:retouchm:${id}`, title: 'Retoucher la vidéo',
        components: [input('change', 'Que faut-il changer ?', 2, true)] });
    case 'fin:retouchm':
      if (['queued', 'running'].includes(job.status)) return ephemeral(i, 'Une tâche est déjà en cours sur cette vidéo.');
      job.revisions.push(fields.change);
      enqueue(job, 'render');
      note(job, `### Retouche demandée (v${(job.version || 1) + 1})\n- ${fields.change}`, 'En production');
      return discord.respond(i, 4, { content: `🔁 **Retouche lancée** (v${(job.version || 1) + 1}, ~10 min) : ${fields.change.slice(0, 500)}` });
    case 'fin:review':
      return discord.respond(i, 9, { custom_id: `fin:reviewm:${id}`, title: 'Ton avis sur la vidéo', components: [
        input('note', 'Note sur 10', 1, true, '8'),
        input('bien', 'Ce qui marche', 2, true, 'Accroche, rythme, visuel, sons, sujet…'),
        input('moins', 'Ce qui ne marche pas', 2, false),
        input('stats', 'Résultats TikTok (facultatif)', 2, false, 'Vues, likes, rétention, commentaires…'),
      ] });
    case 'fin:reviewm':
      if (['queued', 'running'].includes(job.status)) return ephemeral(i, 'Une tâche est déjà en cours sur cette vidéo, réessaie après.');
      job.reviews.push({ ...fields, at: now() });
      enqueue(job, 'learn');
      note(job, `### Avis : ${fields.note}/10\n- Ce qui marche : ${fields.bien}\n- Ce qui ne marche pas : ${fields.moins || '-'}\n- Résultats TikTok : ${fields.stats || '-'}`);
      return discord.respond(i, 4, { content: `⭐ Merci (${fields.note}/10). Je mets les leçons à jour…` });
    default:
      return ephemeral(i, 'Action inconnue.');
  }
}

// ---------- /video : idées Notion du personnage → lancement ----------
const fieldsOf = (i) => Object.fromEntries((i.data.components || []).flatMap((r) => r.components).map((c) => [c.custom_id, String(c.value || '').trim()]));
// « Titre — accroche… » (format de la page d'idées) → titre court + reste.
const splitIdea = (t) => { const [head, ...rest] = t.split(' — '); return { name: head.trim(), rest: rest.join(' — ').trim() }; };

async function ideasMessage(perso, offset) {
  const all = await notion.todos(perso.idees);
  if (!all.length) return { content: `Plus aucune idée non cochée dans la page d'idées de **${perso.nom}**.`, components: [] };
  const start = offset < all.length ? offset : 0;
  const ideas = all.slice(start, start + 5);
  return {
    content: `🎬 **${perso.nom}** : choisis une idée (${start + 1} à ${start + ideas.length} sur ${all.length}), ou propose ton sujet.`,
    components: [
      { type: 1, components: [{ type: 3, custom_id: `vf:idea:${perso.id}:${start}`, placeholder: 'Choisis une idée',
        options: ideas.map((x) => { const { name, rest } = splitIdea(x.text);
          return { label: name.slice(0, 100), value: x.id, description: rest.slice(0, 100) || undefined }; }) }] },
      { type: 1, components: [
        ...(all.length > 5 ? [{ type: 2, style: 2, label: 'Autres idées', emoji: { name: '🔀' }, custom_id: `vf:more:${perso.id}:${start + 5}` }] : []),
        { type: 2, style: 2, label: 'Mon sujet', emoji: { name: '✍️' }, custom_id: `vf:free:${perso.id}` },
      ] },
    ],
  };
}

async function slashVideo(i) {
  const sujet = String((i.data.options || []).find((o) => o.name === 'sujet')?.value || '').trim();
  await discord.respond(i, 5);   // réponse différée : Notion peut prendre plus de 3 s
  try {
    const list = await persos();
    if (!list.length) return discord.followup(i, { content: 'Aucun personnage actif dans la base Notion « Personnages ».' });
    if (sujet && list.length === 1) {
      startVideo(list[0], sujet, '/video (sujet libre)');
      return discord.followup(i, { content: `✅ **C'est parti** avec ${list[0].nom} : ${sujet.slice(0, 500)}\nStoryboard dans ~5 min.` });
    }
    if (list.length === 1) return discord.followup(i, await ideasMessage(list[0], 0));
    return discord.followup(i, { content: '🎭 Quel personnage ?', components: [{ type: 1, components: [{ type: 3, custom_id: 'vf:perso',
      placeholder: 'Choisis un personnage', options: list.map((x) => ({ label: x.nom.slice(0, 100), value: x.id,
        description: x.compte ? x.compte.slice(0, 100) : undefined })) }] }] });
  } catch (e) {
    console.error('/video :', e.message);
    return discord.followup(i, { content: `❌ Lecture Notion impossible : ${e.message.slice(0, 300)}` });
  }
}

async function onVideoMenu(i, action, persoId, offset) {
  if (action === 'free') {
    return discord.respond(i, 9, { custom_id: `vf:freem:${persoId}`, title: 'Ton sujet de vidéo',
      components: [{ type: 1, components: [{ type: 4, custom_id: 'sujet', label: 'Sujet, angle, ton…', style: 2, required: true, max_length: 1000 }] }] });
  }
  if (action === 'freem') {
    const { sujet } = fieldsOf(i);
    await discord.respond(i, 7, { content: `✅ **C'est parti** : ${sujet.slice(0, 500)}\nStoryboard dans ~5 min.`, components: [] });
    return startVideo(persoFrom(await notion.page(persoId)), sujet, '/video (sujet libre)');
  }
  await discord.respond(i, 6);   // accusé : la suite modifie le message
  try {
    if (action === 'perso') return discord.followup(i, await ideasMessage(persoFrom(await notion.page(i.data.values[0])), 0));
    const perso = persoFrom(await notion.page(persoId));
    if (action === 'more') return discord.followup(i, await ideasMessage(perso, offset));
    if (action === 'idea') {
      const idea = (await notion.todos(perso.idees)).find((x) => x.id === i.data.values[0]);
      if (!idea) return discord.followup(i, { content: 'Cette idée a déjà été prise ou modifiée : relance /video.', components: [] });
      const { name, rest } = splitIdea(idea.text);
      await notion.check(idea.id).catch((e) => console.error('notion (cocher l\'idée) :', e.message));
      startVideo(perso, `${name}\n${rest}`, '/video (idée Notion)');
      return discord.followup(i, { content: `✅ **C'est parti** avec ${perso.nom} : **${name}**\nIdée cochée dans Notion, storyboard dans ~5 min.`, components: [] });
    }
  } catch (e) {
    console.error('/video :', e.message);
    return discord.followup(i, { content: `❌ ${e.message.slice(0, 300)}`, components: [] });
  }
}

// Délai dépassé sans réponse : thèmes → les premiers ; storyboard → rendu avec les options recommandées.
function sweep() {
  for (const job of jobs.values()) {
    if (job.status !== 'awaiting' || !job.deadline || job.deadline > Date.now()) continue;
    if (job.kind === 'themes') {
      const list = launchVideos(job, job.themes.slice(0, job.nb_videos).map(briefOf));
      discord.edit(CHANNEL, job.message_id, { components: [] }).catch(() => {});
      discord.send(CHANNEL, { content: `⏰ Pas de choix : je lance\n${list}` }).catch(() => {});
    } else {
      enqueue(job, 'render');
      note(job, `### Storyboard validé automatiquement (pas de réponse sous ${CHOICE_MS / 3_600_000} h)\n${answersText(job)}`);
      discord.edit(CHANNEL, job.storyboard_message_id, { components: [] }).catch(() => {});
      discord.send(CHANNEL, { content: `⏰ Pas de réponse au storyboard « ${title(job)} » : rendu avec\n${answersText(job)}` }).catch(() => {});
    }
  }
}

// ---------- HTTP (n8n) ----------
function validate(body) {
  const kind = body.kind ?? 'video';
  if (!['video', 'themes'].includes(kind)) return 'kind : "video" ou "themes"';
  const brief = body.brief ?? '';
  if (typeof brief !== 'string' || brief.length > 2000) return 'brief : texte de 2000 caractères maximum';
  if (kind === 'video' && !brief.trim()) return 'brief obligatoire pour une vidéo';
  const d = body.duration_s ?? 65;
  if (!Number.isInteger(d) || d < 5 || d > 90) return 'duration_s : entier entre 5 et 90';
  const n = body.nb_videos ?? 2;
  if (!Number.isInteger(n) || n < 1 || n > 4) return 'nb_videos : entier entre 1 et 4';
  if ((body.format ?? '9:16') !== '9:16') return 'format : seul "9:16" est pris en charge';
  if (!LANGS[body.lang ?? 'en']) return 'lang : "en" ou "fr"';
  return null;
}

const reply = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));

function authorized(req) {
  const a = Buffer.from(req.headers.authorization || '');
  const b = Buffer.from(`Bearer ${TOKEN}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, { ok: true });
  if (!authorized(req)) return reply(res, 401, { error: 'unauthorized' });
  if (req.method === 'GET' && url.pathname === '/jobs') {
    return reply(res, 200, [...jobs.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 50));
  }
  const m = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})$/);
  if (req.method === 'GET' && m) return jobs.has(m[1]) ? reply(res, 200, jobs.get(m[1])) : reply(res, 404, { error: 'job inconnu' });
  if (req.method === 'POST' && url.pathname === '/jobs') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 50_000) req.destroy(); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(raw); } catch { return reply(res, 400, { error: 'JSON invalide' }); }
      const err = body && typeof body === 'object' ? validate(body) : 'objet JSON attendu';
      if (err) return reply(res, 400, { error: err });
      const kind = body.kind ?? 'video';
      const job = create({ kind, brief: body.brief ?? '', duration_s: body.duration_s ?? 65, lang: body.lang ?? 'en',
        ...(kind === 'themes' ? { nb_videos: body.nb_videos ?? 2 } : { answers: {}, notes: [], revisions: [], reviews: [] }) });
      enqueue(job, kind === 'themes' ? 'themes' : 'plan');
      reply(res, 202, { id: job.id, status: job.status });
    });
    return;
  }
  reply(res, 404, { error: 'route inconnue' });
});

if (require.main === module) {
  load();
  purge();
  setInterval(purge, 86_400_000);
  setInterval(sweep, 60_000);
  discord.api('GET', '/applications/@me').then((app) => {
    if (app.owner) ALLOWED.add(app.owner.id);
    console.log(`discord : application ${app.name}, comptes autorisés : ${[...ALLOWED].join(', ')}`);
    return discord.registerCommands(app.id, CHANNEL).then(() => console.log('discord : commande /video enregistrée'));
  }).catch((e) => console.error('discord :', e.message));
  discord.connect(onInteraction);
  server.listen(3000, '0.0.0.0', () => console.log(`worker prêt, ${jobs.size} job(s) chargés, voix ${VOICE}`));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}

module.exports = { onInteraction, launchVideos, answersText, contactSheet, jobs, briefOf, splitIdea, persoFrom };
