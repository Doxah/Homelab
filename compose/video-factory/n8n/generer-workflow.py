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




# Le worker est le bot Discord : il publie les thèmes, gère les menus et boutons, les storyboards, les rendus et les avis.
# n8n ne fait que lancer la journée, et prévient sur Discord si le worker ne répond pas.
node("Chaque jour 8h", "n8n-nodes-base.scheduleTrigger", 1.2,
     {"rule": {"interval": [{"field": "cronExpression", "expression": "0 8 * * *"}]}}, [0, 300])
node("Réglages", "n8n-nodes-base.set", 3.4, {"assignments": {"assignments": [
    {"id": "a1", "name": "worker_url", "value": "http://video-factory-worker:3000", "type": "string"},
    {"id": "a2", "name": "discord_channel_id", "value": "<ID du salon Discord>", "type": "string"},
    {"id": "a4", "name": "nb_videos", "value": 2, "type": "number"},
    {"id": "a5", "name": "duree_s", "value": 65, "type": "number"},
    {"id": "a6", "name": "langue", "value": "en", "type": "string"},
    {"id": "a7", "name": "orientation", "value": "", "type": "string"},
]}, "options": {}}, [220, 300])
http("Lancer la journée", "POST", "={{ " + CFG + ".worker_url }}/jobs", [440, 300],
     "={{ JSON.stringify({ kind: 'themes', brief: " + CFG + ".orientation, lang: " + CFG + ".langue, "
     "nb_videos: " + CFG + ".nb_videos, duration_s: " + CFG + ".duree_s }) }}", onError="continueErrorOutput")
discord_msg("Discord : worker injoignable", "{ content: '❌ **Video factory** : le worker ne répond pas (' + ($json.error && $json.error.message || 'erreur inconnue') + '). "
            "Voir `docker logs video-factory-worker` sur le Mini PC.' }", [660, 420])
chain("Chaque jour 8h", "Réglages", "Lancer la journée")
link("Lancer la journée", "Discord : worker injoignable", 1)

wf = {"name": "Video factory : lancement quotidien (thèmes + vidéos via Discord)", "nodes": nodes, "connections": conns,
      "settings": {"executionOrder": "v1", "timezone": "Europe/Paris"}, "active": False}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(wf, f, ensure_ascii=False, indent=2)
    f.write("\n")
print(len(nodes), "nœuds")
