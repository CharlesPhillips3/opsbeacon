// Knowledge base: searchable markdown articles with a live-preview editor.
import { S } from '../store.js';
import { slug as slugify } from '../model.js';
import { $, $$, e, md, icon, toast, busy, promptDialog, confirmDialog, emptyState, debounce } from '../ui.js';
import { go } from '../app.js';

const title = (name) => name.replace(/\.md$/, '').replace(/-/g, ' ');

export async function render({ el, parts, params }) {
  const files = await S.B.listKB();
  const cur = parts[1] || files[0];
  const editing = params.get('edit') === '1';
  const text = cur ? await S.B.getKB(cur) : null;
  el.innerHTML = `
  <header class="page-head"><div><h1>Knowledge base</h1><p class="sub">How-tos and fixes your team keeps reusing · ${files.length} article${files.length === 1 ? '' : 's'}</p></div>
    <div class="actions"><button class="btn primary" id="kb-new">${icon('plus', 16)} New article</button></div></header>
  <div class="split-left">
    <aside class="panel"><input type="search" id="kb-q" placeholder="Search articles…" style="width:100%;margin-bottom:8px" aria-label="Search articles">
      <ul class="kb-list" id="kb-list"></ul></aside>
    <div class="panel" id="kb-main">${cur && text != null ? (editing ? editor(cur, text) : `<div class="panel-head"><span class="muted small">${e(cur)}</span>
        <div class="row"><a class="btn small" href="#/kb/${encodeURIComponent(cur)}?edit=1">${icon('edit', 14)} Edit</a><button class="btn small ghost" id="kb-del" aria-label="Delete article">${icon('trash', 14)}</button></div></div>
        <article class="md">${md(text)}</article>`)
      : emptyState({ ic: 'book', title: cur ? 'Article not found' : 'No articles yet', text: 'Write down the fixes you keep repeating — they show up in search too.' })}</div>
  </div>`;

  const contents = {};
  const drawList = async () => {
    const q = $('#kb-q').value.trim().toLowerCase();
    let list = files;
    if (q) {
      await Promise.all(files.filter((f) => !(f in contents)).map(async (f) => { contents[f] = (await S.B.getKB(f)) || ''; }));
      list = files.filter((f) => `${title(f)} ${contents[f]}`.toLowerCase().includes(q));
    }
    $('#kb-list').innerHTML = list.map((f) => `<li><a class="${f === cur ? 'active' : ''}" href="#/kb/${encodeURIComponent(f)}">${e(title(f))}</a></li>`).join('') || '<li class="muted small">No matches</li>';
  };
  $('#kb-q').addEventListener('input', debounce(drawList, 200));
  drawList();
  $('#kb-new').addEventListener('click', async () => {
    const t = await promptDialog({ title: 'New article', label: 'Title', placeholder: 'e.g. Reset a stuck print queue', confirm: 'Create' });
    if (!t) return;
    const name = `${slugify(t) || 'article'}.md`;
    if (files.includes(name)) return toast('An article with that name already exists', 'err');
    try { await S.B.saveKB(name, `# ${t}\n\n**Applies to:** \n\n## Steps\n\n1. \n\n## If that doesn't work\n\n- \n`); location.hash = `#/kb/${encodeURIComponent(name)}?edit=1`; } catch (err) { toast(err.friendly || err.message, 'err'); }
  });
  $('#kb-del')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `Delete “${title(cur)}”?`, message: 'The article is removed from the knowledge base (it stays in the repo history).', confirm: 'Delete', danger: true }))) return;
    try { await S.B.deleteKB(cur); toast('Article deleted'); go('#/kb'); } catch (err) { toast(err.friendly || err.message, 'err'); }
  });
  if (editing && cur) bindEditor(cur);
}

function editor(name, text) {
  return `<form id="kb-form"><div class="panel-head"><span class="muted small">Editing ${e(name)}</span>
    <span class="chips only-mobile"><button type="button" class="chip active" data-m="w">Write</button><button type="button" class="chip" data-m="p">Preview</button></span></div>
    <div class="editor"><textarea name="text" rows="22" class="code" aria-label="Article markdown">${e(text)}</textarea><div class="preview md" id="kb-prev"></div></div>
    <div class="form-actions"><span class="hint grow">Markdown: # headings, **bold**, - lists, - [ ] checklists, \`code\`, | tables |</span>
      <a class="btn" href="#/kb/${encodeURIComponent(name)}">Cancel</a><button class="btn primary" type="submit">Save article</button></div></form>`;
}

function bindEditor(name) {
  const f = $('#kb-form');
  const prev = $('#kb-prev');
  const draw = () => { prev.innerHTML = md(f.text.value); };
  f.text.addEventListener('input', debounce(draw, 120));
  draw();
  if (matchMedia('(max-width: 860px)').matches) prev.hidden = true;
  $$('[data-m]', f).forEach((b) => b.addEventListener('click', () => {
    $$('[data-m]', f).forEach((x) => x.classList.toggle('active', x === b));
    const p = b.dataset.m === 'p';
    f.text.hidden = p; prev.hidden = !p; draw();
  }));
  f.text.addEventListener('keydown', (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); f.requestSubmit(); } });
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    busy(ev.submitter, true, 'Saving…');
    try { await S.B.saveKB(name, f.text.value); toast('Article saved'); location.hash = `#/kb/${encodeURIComponent(name)}`; } catch (err) { busy(ev.submitter, false); toast(err.friendly || err.message, 'err'); }
  });
}
