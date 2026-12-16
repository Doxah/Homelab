// Discord : API REST + gateway (WebSocket SORTANT, natif dans Node 22).
// Les clics sur les boutons et menus arrivent par le gateway (INTERACTION_CREATE) : aucune URL publique n'est nécessaire.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const API = 'https://discord.com/api/v10';
const TOKEN = process.env.DISCORD_BOT_TOKEN || '';

async function api(method, route, body, files = []) {
  for (let essai = 0; essai < 3; essai++) {
    const init = { method, headers: { authorization: `Bot ${TOKEN}` } };
    if (files.length) {
      const form = new FormData();
      form.append('payload_json', JSON.stringify(body ?? {}));
      files.forEach((f, i) => form.append(`files[${i}]`, new Blob([fs.readFileSync(f)]), path.basename(f)));
      init.body = form;
    } else if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const r = await fetch(API + route, init);
    if (r.status === 429) {                      // limite de débit : attendre ce que Discord demande
      const { retry_after = 1 } = await r.json().catch(() => ({}));
      await new Promise((ok) => setTimeout(ok, retry_after * 1000 + 100));
      continue;
    }
    if (!r.ok) throw new Error(`Discord ${method} ${route} : ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r.status === 204 ? null : r.json();
  }
  throw new Error(`Discord ${method} ${route} : limite de débit`);
}

const send = (channel, payload, files) => api('POST', `/channels/${channel}/messages`, payload, files);
const edit = (channel, id, payload) => api('PATCH', `/channels/${channel}/messages/${id}`, payload);
// Réponse à une interaction (obligatoire sous 3 s). type 4 : message, 6 : accusé sans rien changer,
// 7 : modifier le message du bouton, 9 : ouvrir une fenêtre de saisie (modal).
const respond = (i, type, data) => api('POST', `/interactions/${i.id}/${i.token}/callback`, { type, data });
// Après une réponse différée (type 5 ou 6) : modifier le message de l'interaction (jeton valable 15 min).
const followup = (i, payload) => api('PATCH', `/webhooks/${i.application_id}/${i.token}/messages/@original`, payload);

// Commande /video du serveur du salon (commande de serveur : disponible tout de suite, contrairement aux globales).
async function registerCommands(appId, channel) {
  const { guild_id: guild } = await api('GET', `/channels/${channel}`);
  await api('PUT', `/applications/${appId}/guilds/${guild}/commands`, [{
    name: 'video', type: 1, description: 'Lancer une vidéo : idées Notion ou ton propre sujet',
    options: [{ type: 3, name: 'sujet', description: 'Ton sujet (vide : menu des idées Notion)', required: false, max_length: 1000 }],
  }]);
}

// ponytail: pas de reprise de session (RESUME) ni de détection de connexion zombie ; on se ré-identifie à chaque
// coupure (limite Discord : 1000 par jour). Un clic pendant les quelques secondes de reconnexion est perdu : recliquer.
function connect(onInteraction) {
  let ws, heartbeat, seq = null;
  const open = () => {
    ws = new WebSocket('wss://gateway.discord.gg/?v=10&encoding=json');
    ws.onmessage = (ev) => {
      const p = JSON.parse(ev.data);
      if (p.s) seq = p.s;
      if (p.op === 10) {
        heartbeat = setInterval(() => ws.send(JSON.stringify({ op: 1, d: seq })), p.d.heartbeat_interval);
        ws.send(JSON.stringify({ op: 2, d: { token: TOKEN, intents: 0, properties: { os: 'linux', browser: 'video-factory', device: 'video-factory' } } }));
      } else if (p.op === 7 || p.op === 9) {
        ws.close();                              // Discord demande une reconnexion
      } else if (p.op === 0 && p.t === 'READY') {
        console.log(`discord : connecté en tant que ${p.d.user.username}`);
      } else if (p.op === 0 && p.t === 'INTERACTION_CREATE') {
        onInteraction(p.d).catch((e) => console.error('discord : interaction', e));
      }
    };
    ws.onclose = (ev) => {
      clearInterval(heartbeat);
      if ([4004, 4010, 4011, 4012, 4013, 4014].includes(ev.code)) {
        return console.error(`discord : connexion refusée (code ${ev.code}), jeton ou intents invalides`);
      }
      console.log(`discord : déconnecté (code ${ev.code}), reconnexion dans 5 s`);
      setTimeout(open, 5000);
    };
    ws.onerror = () => {};                       // suivi d'un onclose
  };
  open();
}

module.exports = { api, send, edit, respond, followup, registerCommands, connect };
