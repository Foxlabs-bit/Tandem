const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ago = t => { if (!t) return 'never'; const s = (Date.now() - t) / 1000; return s < 10 ? 'just now' : s < 60 ? Math.round(s) + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : s < 86400 ? Math.round(s / 3600) + 'h ago' : new Date(t).toLocaleDateString(); };
const size = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(2) + ' GB';
const ICON = { added: '＋', updated: '✎', modified: '✎', deleted: '🗑', conflict: '⚠️', sync: '⇅', peer: '📡', error: '❌' };
let logs = [], mode = 'new', status = null;

async function init() {
  const st = await dc.getState();
  if (!st.configured) {
    $('setup').classList.remove('hide'); $('app').classList.add('hide');
    $('s-name').value = st.defaultName; $('s-key-new').value = await dc.generateKey();
    return;
  }
  $('setup').classList.add('hide'); $('app').classList.remove('hide');
  $('root').textContent = st.cfg.root; $('key').value = st.cfg.key; $('login').checked = st.login; $('awake').checked = st.keepAwake;
  for (const u of st.cfg.servers) { /* shown via peers */ }
  logs = st.logs; renderLogs(); if (st.status) render(st.status);
}

function render(s) {
  status = s;
  $('title').textContent = s.name;
  $('dot').className = 'dot ' + (s.peers.some(p => p.status === 'error') ? 'err' : s.busy ? 'busy' : 'ok');
  $('sub').textContent = s.busy ? 'Syncing…' : 'Up to date';
  $('stats').textContent = `${s.fileCount} files · ${size(s.bytes)}`;
  $('ips').textContent = s.lanAddresses.map(a => a + ':' + s.port).join(', ');
  $("nopeers").classList.toggle('hide', s.peers.length > 0);
  $('peers').innerHTML = s.peers.map(p => {
    const cls = p.status === 'error' ? 'err' : p.status === 'syncing' ? 'busy' : (p.status === 'synced' || p.status === 'idle') ? 'ok' : '';
    return `<div><div class="grow"><b>${esc(p.name)}</b> <span class="tag">${p.via === 'server' ? 'server' : p.via === 'internet' ? 'internet' : 'wifi'}</span>
      <div class="mut mono">${esc(p.url)}</div>${p.error ? `<div class="err-t">${esc(p.error)}</div>` : ''}</div>
      <span class="tag ${cls}">${esc(p.status)} · ${ago(p.lastSync)}</span>
      ${p.kind === 'server' ? `<button data-rm="${esc(p.url)}">Remove</button>` : ''}</div>`;
  }).join('');
}
function renderLogs() {
  $('act').innerHTML = logs.length ? logs.slice(0, 100).map(l => `<div><span>${ICON[l.kind] || '•'}</span><div class="grow"><b>${esc(l.kind)}</b> ${esc(l.path || '')}
    <span class="mut">${esc(l.message || (l.source && l.source !== 'local' ? 'from ' + l.source.replace('peer:', '').replace('peer', 'device') : ''))}</span></div><span class="mut">${ago(l.at)}</span></div>`).join('') : '<div class="mut">No activity yet.</div>';
}
async function renderTrash() {
  const items = await dc.listTrash();
  $('trash').innerHTML = items.length ? items.map(i => `<div><div class="grow"><b>${esc(i.path)}</b> <span class="mut">${i.reason === 'deleted' ? 'deleted by sync' : 'older version'} · ${size(i.size)} · ${ago(i.at)}</span></div>
    <button data-restore="${esc(i.id)}">Restore</button></div>`).join('') : '<div class="mut">Nothing here. Files removed or overwritten by sync are kept for 30 days.</div>';
}

dc.onStatus(render);
dc.onLog(l => { logs.unshift(l); renderLogs(); });
setInterval(() => status && render(status), 15000);

$('s-pick').onclick = async () => { const f = await dc.pickFolder(); if (f) $('s-root').value = f; };
$('m-new').onclick = () => { mode = 'new'; $('m-new').classList.add('on'); $('m-join').classList.remove('on'); $('newbox').classList.remove('hide'); $('joinbox').classList.add('hide'); };
$('m-join').onclick = () => { mode = 'join'; $('m-join').classList.add('on'); $('m-new').classList.remove('on'); $('joinbox').classList.remove('hide'); $('newbox').classList.add('hide'); };
$('s-copy').onclick = () => dc.copy($('s-key-new').value);
$('s-go').onclick = async () => {
  $('s-err').textContent = '';
  try { await dc.setup({ name: $('s-name').value, root: $('s-root').value, key: mode === 'new' ? $('s-key-new').value : $('s-key-join').value }); await init(); }
  catch (e) { $('s-err').textContent = e.message.replace(/^Error invoking remote method '.*?': Error: /, ''); }
};
$('open').onclick = () => dc.openFolder();
$('syncnow').onclick = () => dc.syncNow();
$('copykey').onclick = () => dc.copy($('key').value);
$('addsrv').onclick = () => { const v = $('srv').value.trim(); if (v) { dc.addServer(v); $('srv').value = ''; } };
$('login').onchange = e => dc.setLogin(e.target.checked);
$('reset').onclick = async () => { if (confirm('Stop syncing on this Mac? Your files stay where they are.')) { await dc.reset(); location.reload(); } };
$('t-act').onclick = () => { $('t-act').classList.add('on'); $('t-trash').classList.remove('on'); $('act').classList.remove('hide'); $('trash').classList.add('hide'); };
$('t-trash').onclick = () => { $('t-trash').classList.add('on'); $('t-act').classList.remove('on'); $('trash').classList.remove('hide'); $('act').classList.add('hide'); renderTrash(); };
document.addEventListener('click', async e => {
  const rm = e.target.dataset && e.target.dataset.rm, rs = e.target.dataset && e.target.dataset.restore;
  if (rm) dc.removeServer(rm);
  if (rs) { e.target.disabled = true; await dc.restore(rs); renderTrash(); }
});
init();

function openGuide() { $('guide-key').value = $('key').value || $('s-key-new').value || ''; $('guide').classList.remove('hide'); }
$('guidebtn').onclick = openGuide; $('guide-setup').onclick = openGuide;
$('guide-x').onclick = () => $('guide').classList.add('hide');
$('guide-copy').onclick = () => dc.copy($('guide-key').value);
$('guide').onclick = e => { if (e.target.id === 'guide') $('guide').classList.add('hide'); };
document.addEventListener('click', e => { if (e.target.id === 'nopeers-guide') { e.preventDefault(); openGuide(); } });

$('wan-btn').onclick = async () => { $('wan-btn').disabled = true; await dc.setWan(!(status && status.wan && status.wan.enabled)); $('wan-btn').disabled = false; };

$('awake').onchange = e => dc.setKeepAwake(e.target.checked);
