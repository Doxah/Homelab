// Notion : lecture d'une page en texte (fiche de Bob, leçons) et réécriture de la page des leçons.
'use strict';
const API = 'https://api.notion.com/v1';
const TOKEN = process.env.NOTION_TOKEN || '';

// Accepte un ID ou une URL (notion.so comme app.notion.com) : l'ID est les 32 caractères hexa.
const pageId = (v) => (String(v || '').replace(/-/g, '').match(/[0-9a-f]{32}/i) || [''])[0];

async function api(method, route, body) {
  const r = await fetch(API + route, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'notion-version': '2022-06-28', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Notion ${method} ${route} : ${r.status} ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const PREFIX = { heading_1: '# ', heading_2: '## ', heading_3: '### ', bulleted_list_item: '- ', numbered_list_item: '1. ', to_do: '- [ ] ', quote: '> ' };

async function children(id) {
  const out = [];
  let cursor;
  do {
    const r = await api('GET', `/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`);
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return out;
}

// Texte de la page en pseudo-Markdown, blocs imbriqués compris (3 niveaux). Les sous-pages ne sont pas suivies.
async function pageText(id, depth = 0) {
  const lines = [];
  for (const b of await children(pageId(id) || id)) {
    const rt = b[b.type] && b[b.type].rich_text;
    if (rt) lines.push('  '.repeat(depth) + (PREFIX[b.type] || '') + rt.map((t) => t.plain_text).join(''));
    if (b.has_children && depth < 3 && b.type !== 'child_page' && b.type !== 'child_database') {
      lines.push(...(await pageText(b.id, depth + 1)).split('\n').filter(Boolean));
    }
  }
  return lines.join('\n');
}

const text = (s) => [{ type: 'text', text: { content: s.slice(0, 1900) } }];

// Markdown simple (## titre, ### titre, - puce, paragraphe) → blocs Notion.
const mdBlocks = (markdown) => markdown.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).map((l) => {
  if (l.startsWith('### ')) return { type: 'heading_3', heading_3: { rich_text: text(l.slice(4)) } };
  if (l.startsWith('## ')) return { type: 'heading_2', heading_2: { rich_text: text(l.slice(3)) } };
  if (l.startsWith('# ')) return { type: 'heading_2', heading_2: { rich_text: text(l.slice(2)) } };
  if (/^\s*[-*] /.test(l)) return { type: 'bulleted_list_item', bulleted_list_item: { rich_text: text(l.replace(/^\s*[-*] /, '')) } };
  return { type: 'paragraph', paragraph: { rich_text: text(l) } };
});

async function append(id, markdown) {
  const blocks = mdBlocks(markdown);
  for (let i = 0; i < blocks.length; i += 100) await api('PATCH', `/blocks/${pageId(id)}/children`, { children: blocks.slice(i, i + 100) });
}

// Remplace tout le contenu de la page.
async function replacePage(id, markdown) {
  for (const b of await children(pageId(id))) await api('DELETE', `/blocks/${b.id}`);
  await append(id, markdown);
}

// Valeur lisible d'une propriété (titre, texte, URL, case, sélection).
function prop(p) {
  if (!p) return '';
  if (p.type === 'title' || p.type === 'rich_text') return p[p.type].map((t) => t.plain_text).join('');
  if (p.type === 'select') return p.select ? p.select.name : '';
  return p[p.type] ?? '';
}

const page = (id) => api('GET', `/pages/${pageId(id)}`);
const title = (pg) => prop(Object.values(pg.properties || {}).find((p) => p.type === 'title'));

// Titre + contenu d'une page (une fiche de base de données peut avoir son texte dans le titre).
async function pageFull(id) {
  const [pg, body] = await Promise.all([page(id), pageText(id)]);
  return `${title(pg)}\n${body}`.trim();
}

async function query(db) {
  const out = [];
  let cursor;
  do {
    const r = await api('POST', `/databases/${pageId(db)}/query`, cursor ? { start_cursor: cursor } : {});
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return out;
}

// Cases à cocher non cochées d'une page (premier niveau) : la file d'idées.
async function todos(id) {
  return (await children(pageId(id))).filter((b) => b.type === 'to_do' && !b.to_do.checked)
    .map((b) => ({ id: b.id.replace(/-/g, ''), text: b.to_do.rich_text.map((t) => t.plain_text).join('').trim() }))
    .filter((t) => t.text);
}
const check = (blockId) => api('PATCH', `/blocks/${blockId}`, { to_do: { checked: true } });

// Nouvelle fiche dans une base : titre + sélection « Étape » si elle existe, contenu en Markdown simple.
async function createRow(db, name, etape, markdown) {
  const schema = await api('GET', `/databases/${pageId(db)}`);
  const props = {};
  for (const [k, v] of Object.entries(schema.properties)) {
    if (v.type === 'title') props[k] = { title: text(name.slice(0, 200)) };
    if (k === 'Étape' && v.type === 'select' && etape) props[k] = { select: { name: etape } };
  }
  return api('POST', '/pages', { parent: { database_id: pageId(db) }, properties: props, children: mdBlocks(markdown).slice(0, 100) });
}
const setEtape = (id, etape) => api('PATCH', `/pages/${pageId(id)}`, { properties: { Étape: { select: { name: etape } } } });

module.exports = { pageId, pageText, pageFull, replacePage, append, page, prop, query, todos, check, createRow, setEtape };
