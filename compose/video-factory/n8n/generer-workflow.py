"""Génère workflow-video-factory.json (workflow n8n importable). Modifier ce script plutôt que le JSON.
Usage : python generer-workflow.py workflow-video-factory.json
"""
import json, sys, uuid

OUT = sys.argv[1]
WORKER_CRED = {"httpHeaderAuth": {"id": "", "name": "Video factory worker"}}
DISCORD_CRED = {"httpHeaderAuth": {"id": "", "name": "Discord bot"}}
DISCORD = "https://discord.com/api/v10"
CFG = "$('Réglages').first().json"
CHANNEL = DISCORD + "/channels/{{ " + CFG + ".discord_channel_id }}"

nodes, conns = [], {}
def node(name, type_, version, params, pos, creds=None, **extra):
    n = {"id": str(uuid.uuid5(uuid.NAMESPACE_URL, name)), "name": name, "type": type_, "typeVersion": version,
         "position": pos, "parameters": params, **extra}
    if creds: n["credentials"] = creds
    nodes.append(n)
def link(a, b, out=0):
    conns.setdefault(a, {"main": []})
    while len(conns[a]["main"]) <= out: conns[a]["main"].append([])
    conns[a]["main"][out].append({"node": b, "type": "main", "index": 0})
def chain(*names):
    for a, b in zip(names, names[1:]): link(a, b)

def http(name, method, url, pos, body=None, creds=WORKER_CRED, options=None, **extra):
    p = {"method": method, "url": url, "authentication": "genericCredentialType",
         "genericAuthType": "httpHeaderAuth", "options": options or {"timeout": 30000}}
    if body:
        p.update({"sendBody": True, "specifyBody": "json", "jsonBody": body})
    node(name, "n8n-nodes-base.httpRequest", 4.2, p, pos, creds, **extra)

def discord_msg(name, body_expr, pos, **extra):
    """Message dans le salon Discord. body_expr : expression JS qui donne l'objet message (content, embeds…)."""
    http(name, "POST", "=" + CHANNEL + "/messages", pos, "={{ JSON.stringify(" + body_expr + ") }}", DISCORD_CRED, **extra)

def wait_s(name, secs, pos):
    node(name, "n8n-nodes-base.wait", 1.1, {"amount": secs, "unit": "seconds"}, pos)

def if_true(name, expr, pos):
    node(name, "n8n-nodes-base.if", 2, {
        "conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose"},
                       "conditions": [{"id": str(uuid.uuid5(uuid.NAMESPACE_URL, name + "c")), "leftValue": expr,
                                       "rightValue": "", "operator": {"type": "boolean", "operation": "true", "singleValue": True}}],
                       "combinator": "and"}, "options": {}}, pos)

def code(name, js, pos, **extra):
    node(name, "n8n-nodes-base.code", 2, {"jsCode": js}, pos, **extra)

# ---------- 1. déclenchement et réglages ----------
node("Chaque jour 8h", "n8n-nodes-base.scheduleTrigger", 1.2,
     {"rule": {"interval": [{"field": "cronExpression", "expression": "0 8 * * *"}]}}, [0, 300])
node("Réglages", "n8n-nodes-base.set", 3.4, {"assignments": {"assignments": [
    {"id": "a1", "name": "worker_url", "value": "http://video-factory-worker:3000", "type": "string"},
    {"id": "a2", "name": "discord_channel_id", "value": "<ID du salon Discord>", "type": "string"},
    {"id": "a3", "name": "attente_choix_min", "value": 240, "type": "number"},
    {"id": "a4", "name": "nb_videos", "value": 2, "type": "number"},
    {"id": "a5", "name": "duree_s", "value": 65, "type": "number"},
    {"id": "a6", "name": "langue", "value": "en", "type": "string"},
    {"id": "a7", "name": "orientation", "value": "", "type": "string"},
    {"id": "a8", "name": "notion_page_bob", "value": "<URL de la page Notion de Bob (notion.so ou app.notion.com)>", "type": "string"},
]}, "options": {}}, [220, 300])
link("Chaque jour 8h", "Réglages")

# ---------- 2. thèmes tendance ----------
http("Demander 10 thèmes", "POST", "={{ " + CFG + ".worker_url }}/jobs", [440, 300],
     "={{ JSON.stringify({ kind: 'themes', brief: " + CFG + ".orientation, lang: " + CFG + ".langue }) }}")
wait_s("Attendre les thèmes", 30, [660, 300])
http("Statut des thèmes", "GET", "={{ " + CFG + ".worker_url }}/jobs/{{ $('Demander 10 thèmes').first().json.id }}", [880, 300])
if_true("Thèmes terminés ?", "={{ !['queued','running'].includes($json.status) || $runIndex >= 60 }}", [1100, 300])
if_true("Thèmes OK ?", "={{ $json.status === 'done' }}", [1320, 300])
chain("Réglages", "Demander 10 thèmes", "Attendre les thèmes", "Statut des thèmes", "Thèmes terminés ?")
link("Thèmes terminés ?", "Thèmes OK ?", 0); link("Thèmes terminés ?", "Attendre les thèmes", 1)

discord_msg("Discord : thèmes", "{ content: '🎬 **Thèmes du jour** : réponds dans ce salon avec ' + " + CFG + ".nb_videos + ' lignes, une par vidéo.', "
            "embeds: [{ color: 0x8e2de2, description: $json.themes.map((t, i) => '**' + (i + 1) + '. ' + t.title + '**\\n' + String(t.angle).slice(0, 220)).join('\\n\\n').slice(0, 4000), "
            "footer: { text: 'Exemples : « 3 » · « 3 make it funny » · ton propre sujet. Sans réponse sous ' + Math.round(" + CFG + ".attente_choix_min / 60) + ' h : les ' + " + CFG + ".nb_videos + ' premiers.' } }] }",
            [1540, 200])
discord_msg("Discord : erreur thèmes", "{ content: '❌ **Thèmes du jour : échec**\\n' + ($json.error || 'statut : ' + $json.status) + '\\nDétails : `compose/video-factory/videos/' + $json.id + '/`' }", [1540, 420])
link("Thèmes OK ?", "Discord : thèmes", 0); link("Thèmes OK ?", "Discord : erreur thèmes", 1)

# ---------- 3. choix : réponse dans le salon (lue toutes les minutes, délai attente_choix_min) ----------
wait_s("Attendre une réponse", 60, [1760, 200])
http("Messages du salon", "GET", "=" + CHANNEL + "/messages?after={{ $('Discord : thèmes').first().json.id }}&limit=50",
     [1980, 200], creds=DISCORD_CRED, alwaysOutputData=True)
code("Réponse reçue ?", r"""// Messages humains postés après la liste des thèmes, du plus ancien au plus récent.
const msgs = $input.all().map(i => i.json).filter(m => m.id && m.author && !m.author.bot)
  .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
const text = msgs.map(m => m.content || '').join('\n').trim();
// Message présent mais vide : le bot n'a pas l'intent « Message Content » (portail Discord).
const intent_manquant = msgs.length > 0 && !text;
return [{ json: { fini: msgs.length > 0 || $runIndex >= $('Réglages').first().json.attente_choix_min, text, intent_manquant } }];""", [2200, 200])
if_true("Choix fait ?", "={{ $json.fini }}", [2420, 200])
chain("Discord : thèmes", "Attendre une réponse", "Messages du salon", "Réponse reçue ?", "Choix fait ?")
link("Choix fait ?", "Attendre une réponse", 1)

code("Préparer les briefs", r"""// Une ligne par vidéo : « 3 », « 3 make it funny » (thème 3 + consigne) ou un sujet libre.
// Lignes manquantes : complétées avec les premiers thèmes non choisis.
const cfg = $('Réglages').first().json;
const themes = $('Statut des thèmes').last().json.themes;
const lines = String($input.first().json.text || '').split('\n').map(l => l.trim()).filter(Boolean)
  .filter(l => !/^(ok|go|default|défaut)$/i.test(l));
const pris = new Set(), briefs = [];
for (const l of lines.slice(0, cfg.nb_videos)) {
  const m = l.match(/^#?(\d{1,2})(?:\b|$)[\s.,:;)\-]*(.*)$/);
  const t = m && themes[Number(m[1]) - 1];
  if (t) { pris.add(t); briefs.push(t.title + '\nAngle: ' + t.angle + (m[2] ? '\nInstructions: ' + m[2] : '')); }
  else briefs.push(l);
}
for (const t of themes) {
  if (briefs.length >= cfg.nb_videos) break;
  if (!pris.has(t)) { pris.add(t); briefs.push(t.title + '\nAngle: ' + t.angle); }
}
return briefs.map(brief => ({ json: { brief: brief.slice(0, 2000), duration_s: cfg.duree_s, lang: cfg.langue } }));""", [2640, 200])
link("Choix fait ?", "Préparer les briefs", 0)
discord_msg("Discord : c'est parti", "{ content: ($('Réponse reçue ?').last().json.intent_manquant ? '⚠️ Je ne peux pas lire ta réponse : active *Message Content Intent* du bot (portail Discord). Thèmes par défaut.\\n' : '') + "
            "'✅ **C\\'est parti** :\\n' + $('Préparer les briefs').all().map((i, n) => (n + 1) + '. ' + i.json.brief.split('\\n')[0]).join('\\n') + '\\nRéponse ici dans ~' + 13 * $('Préparer les briefs').all().length + ' min.' }",
            [2860, 0], executeOnce=True)

# ---------- 3 bis. fiche du présentateur, relue dans Notion à chaque exécution ----------
node("Fiche de Bob (Notion)", "n8n-nodes-base.notion", 2.2, {
    "resource": "block", "operation": "getAll",
    # ID (32 caractères hexa) extrait de l'URL : marche pour notion.so comme pour app.notion.com
    "blockId": {"__rl": True, "value": "={{ (" + CFG + ".notion_page_bob.replace(/-/g, '').match(/[0-9a-f]{32}/i) || [''])[0] }}", "mode": "id"},
    "returnAll": True, "fetchNestedBlocks": True, "simplifyOutput": True}, [2860, 200],
    {"notionApi": {"id": "", "name": "Notion Bob"}}, executeOnce=True, alwaysOutputData=True, onError="continueRegularOutput")
code("Ajouter la fiche de Bob", r"""// Texte de la page Notion (blocs simplifiés ou bruts). Notion indisponible : fiche vide, le worker se fie aux images.
const text = $('Fiche de Bob (Notion)').all().map(i => i.json)
  .map(b => b.content ?? ((b[b.type] || {}).rich_text || []).map(t => t.plain_text).join(''))
  .filter(t => typeof t === 'string' && t.trim()).join('\n');
return $('Préparer les briefs').all().map(i => ({ json: { ...i.json, character: text.slice(0, 20000) } }));""", [3080, 200])
link("Préparer les briefs", "Discord : c'est parti")

# ---------- 4. vidéos (file du worker : une à la fois) ----------
http("Lancer les vidéos", "POST", "={{ " + CFG + ".worker_url }}/jobs", [3300, 200],
     "={{ JSON.stringify({ brief: $json.brief, duration_s: $json.duration_s, lang: $json.lang, character: $json.character }) }}")
code("Regrouper", "return [{ json: { ids: $input.all().map(i => i.json.id) } }];", [3520, 200])
wait_s("Attendre les vidéos", 60, [3740, 200])
http("Liste des jobs", "GET", "={{ " + CFG + ".worker_url }}/jobs", [3960, 200])
code("Vidéos terminées ?", r"""// Le worker renvoie ses 50 derniers jobs ; on suit ceux lancés par cette exécution. 90 tours de 60 s maximum.
const ids = $('Regrouper').first().json.ids;
const all = $input.all().map(i => i.json);
const jobs = ids.map(id => all.find(j => j.id === id) || { id, status: 'error', error: 'job introuvable' });
const fini = jobs.every(j => !['queued', 'running'].includes(j.status));
return [{ json: { fini: fini || $runIndex >= 90, jobs } }];""", [4180, 200])
if_true("Toutes finies ?", "={{ $json.fini }}", [4400, 200])
code("Un message par vidéo", "return $input.first().json.jobs.map(j => ({ json: j }));", [4620, 200])
if_true("Vidéo OK ?", "={{ $json.status === 'done' }}", [4840, 200])
chain("Préparer les briefs", "Fiche de Bob (Notion)", "Ajouter la fiche de Bob", "Lancer les vidéos", "Regrouper", "Attendre les vidéos",
      "Liste des jobs", "Vidéos terminées ?", "Toutes finies ?")
link("Toutes finies ?", "Un message par vidéo", 0); link("Toutes finies ?", "Attendre les vidéos", 1)
link("Un message par vidéo", "Vidéo OK ?")

# Aperçu ≤ 10 Mo (discord.mp4, 720p si besoin) joint au message ; l'original 1080p reste sur le Mini PC.
http("Télécharger l'aperçu", "GET", "={{ " + CFG + ".worker_url }}/jobs/{{ $json.id }}/discord.mp4", [5060, 100],
     options={"timeout": 120000, "response": {"response": {"responseFormat": "file", "outputPropertyName": "data"}}},
     alwaysOutputData=True, onError="continueRegularOutput")
if_true("Aperçu disponible ?", "={{ !!$binary.data }}", [5280, 100])
VIDEO_TEXT = ("(j => '✅ **Vidéo prête** (' + j.video_duration_s + ' s) : ' + String(j.brief).split('\\n')[0] + '\\n\\n' + (j.caption || '(pas de caption.txt)') + "
              "'\\n\\n📁 Original 1080p : `compose/video-factory/videos/' + j.id + '/out.mp4`')($('Vidéo OK ?').item.json)")
node("Discord : vidéo", "n8n-nodes-base.httpRequest", 4.2, {
    "method": "POST", "url": "=" + CHANNEL + "/messages", "authentication": "genericCredentialType",
    "genericAuthType": "httpHeaderAuth", "sendBody": True, "contentType": "multipart-form-data",
    "bodyParameters": {"parameters": [
        {"parameterType": "formData", "name": "payload_json", "value": "={{ JSON.stringify({ content: " + VIDEO_TEXT + " }) }}"},
        {"parameterType": "formBinaryData", "name": "files[0]", "inputDataFieldName": "data"}]},
    "options": {"timeout": 120000}}, [5500, 0], DISCORD_CRED)
discord_msg("Discord : vidéo sans aperçu", "{ content: " + VIDEO_TEXT + " + '\\n(aperçu trop lourd pour Discord)' }", [5500, 200])
discord_msg("Discord : erreur vidéo", "{ content: '❌ **Vidéo en échec** : ' + String($json.brief || '').split('\\n')[0] + '\\n' + ($json.error || 'statut : ' + $json.status) + "
            "'\\nDétails : `compose/video-factory/videos/' + $json.id + '/job.json`' }", [5060, 320])
link("Vidéo OK ?", "Télécharger l'aperçu", 0); link("Vidéo OK ?", "Discord : erreur vidéo", 1)
link("Télécharger l'aperçu", "Aperçu disponible ?")
link("Aperçu disponible ?", "Discord : vidéo", 0); link("Aperçu disponible ?", "Discord : vidéo sans aperçu", 1)

wf = {"name": "Video factory : thèmes du jour + 2 vidéos TikTok", "nodes": nodes, "connections": conns,
      "settings": {"executionOrder": "v1", "timezone": "Europe/Paris"}, "active": False}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(wf, f, ensure_ascii=False, indent=2)
    f.write("\n")
print(len(nodes), "nœuds")
