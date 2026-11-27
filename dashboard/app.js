// Token Radar page. Reads window.RADAR (data.js, written by main.ts from the snapshot) and renders four
// views: the ranked board (sort, filter, detail drawer), the model and its calibration, the priced peers,
// and the protocols set aside. No network and no framework. The page recomputes every implied value
// from the shipped model inputs (recompute) and reports whether it agrees with board.json's numbers.
(() => {
  'use strict';
  const D = window.RADAR;
  const app = document.getElementById('app');
  if (!D) { app.innerHTML = '<p class="empty">data.js is missing: run main.ts first.</p>'; return; }
  const M = D.model;
  const CAL = D.calibration;
  const bySlug = new Map(D.rows.map((r) => [r.s, r]));

  // ---------- formatting ----------
  const usd = (x) => {
    if (x == null || !isFinite(x)) return 'n/a';
    const a = Math.abs(x);
    if (a >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (x / 1e6).toFixed(1) + 'M';
    if (a >= 1e4) return '$' + Math.round(x / 1e3) + 'K';
    if (a >= 100) return '$' + Math.round(x).toLocaleString('en-US');
    if (a >= 0.01) return '$' + x.toFixed(2);
    return x === 0 ? '$0' : '<$0.01';
  };
  const pct = (x) => (x == null ? 'n/a' : (x > 0 ? '+' : '') + x.toFixed(1) + '%');
  const dirCls = (x) => (x == null ? 'muted' : x > 0 ? 'up' : x < 0 ? 'down' : 'muted');
  const age = (d) => (d == null ? 'unknown' : d >= 365 ? (d / 365).toFixed(1) + ' y' : d + ' d');
  const mins = (m) => (m >= 1440 ? Math.round(m / 1440) + ' d' : m >= 60 ? (m / 60).toFixed(1) + ' h' : Math.round(m) + ' min');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const x2 = (m) => '× ' + m.toFixed(3);

  // ---------- the model, as the page runs it ----------
  function factors(r) {
    const pool = CAL.categories[r.c == null ? '(none)' : r.c] || CAL.families[r.f];
    const g = Math.min(M.growth_cap, Math.max(M.growth_floor, r.g7 == null ? 0 : r.g7));
    const growth = 1 + (M.growth_slope * g) / 100;
    const dur = M.durability_floor + (1 - M.durability_floor) * (1 - Math.exp(-r.au / M.durability_days));
    const breadth = Math.min(M.breadth_cap, 1 + M.breadth_per_ln_chain * Math.log(Math.max(1, r.ch.length)));
    return { pool, g, growth, dur, breadth, mult: Math.exp(pool.mean) };
  }
  function recompute(r) {
    const k = factors(r);
    return Math.max(1, Math.round(r.tvl * k.mult * k.growth * k.dur * k.breadth));
  }
  const agreeing = D.rows.filter((r) => recompute(r) === r.iv).length;

  // Refit the peer pools in the page from the trading protocols alone (fitPools), the same empirical-Bayes
  // shrinkage main.ts ran, and count how many category pools come out equal to the shipped ones.
  function fitPools() {
    const logs = D.trading.filter((p) => p.tvl > 0).map((p) => ({ c: p.c == null ? '(none)' : p.c, f: p.f, x: Math.log(p.mcap / p.tvl) }));
    const xs = logs.map((l) => l.x).sort((a, b) => a - b);
    const q = (p) => { const i = (xs.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return xs[lo] + (xs[hi] - xs[lo]) * (i - lo); };
    const lo = q(M.clip_low_q), hi = q(M.clip_high_q);
    logs.forEach((l) => { l.x = Math.min(hi, Math.max(lo, l.x)); });
    const st = (v) => { const n = v.length, m = n ? v.reduce((s, x) => s + x, 0) / n : 0; return { n, m, sd: n > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1)) : 0 }; };
    const shrink = (v, par) => { const s = st(v), k = M.shrink_k, d = Math.max(s.n - 1, 0); return { n: s.n, mean: (s.n * s.m + k * par.mean) / (s.n + k), sd: Math.sqrt((d * s.sd ** 2 + k * par.sd ** 2) / (d + k)) }; };
    const g = st(logs.map((l) => l.x));
    const glob = { mean: g.m, sd: g.sd };
    const fam = {};
    for (const f of Object.keys(D.family_label)) fam[f] = shrink(logs.filter((l) => l.f === f).map((l) => l.x), glob);
    const cat = {};
    for (const c of Object.keys(CAL.categories)) cat[c] = shrink(logs.filter((l) => l.c === c).map((l) => l.x), fam[D.family_of[c] || 'other']);
    return cat;
  }
  const refit = fitPools();
  const poolsAgree = Object.keys(CAL.categories).filter((c) => Math.abs(refit[c].mean - CAL.categories[c].mean) < 1e-5).length;

  // ---------- state (mirrored in the URL hash so any view can be linked) ----------
  const S = { tab: 'board', q: '', fam: 'all', chain: 'all', seg: 'all', tvl: 0, dir: 'any', sort: 'iv', desc: true, sel: null };
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    for (const k of ['tab', 'q', 'fam', 'chain', 'seg', 'dir', 'sort']) if (h.has(k)) S[k] = h.get(k);
    if (h.has('tvl')) S.tvl = Number(h.get('tvl')) || 0;
    if (h.has('asc')) S.desc = false;
    S.sel = h.get('p');
  }
  function writeHash() {
    const h = new URLSearchParams();
    const def = { tab: 'board', q: '', fam: 'all', chain: 'all', seg: 'all', dir: 'any', sort: 'iv' };
    for (const k in def) if (S[k] !== def[k]) h.set(k, S[k]);
    if (S.tvl) h.set('tvl', S.tvl);
    if (!S.desc) h.set('asc', '1');
    if (S.sel) h.set('p', S.sel);
    history.replaceState(null, '', '#' + h.toString());
  }

  // ---------- header and hero ----------
  const nCats = Object.keys(CAL.categories).length;
  document.getElementById('meta').innerHTML =
    `<span>Snapshot <b>${esc(D.as_of)}</b></span><span>DefiLlama protocol index</span>` +
    `<span>Model <b>${esc(D.model_version)}</b></span><span class="agree">✓ ${poolsAgree}/${nCats} pools refit · ${agreeing}/${D.rows.length} values recomputed in-page</span>`;

  const C = D.counts;
  const totalIv = D.rows.reduce((s, r) => s + r.iv, 0);
  const watchCovered = D.rows.filter((r) => r.w).length;

  function hero() {
    return `<section class="hero"><div>
      <h1><em>${C.ranked}</em> pre-token protocols, priced by <em>${C.priced_peers}</em> peers whose tokens already trade</h1>
      <p>Each protocol's implied value is its TVL times what the market pays per dollar of TVL for its category's
      trading peers, adjusted for its 7-day growth, how long it has run with no token, and how many chains it spans.
      It answers "what if the record stayed as it is", not whether a token will launch.</p></div>
      <div class="kpis">
        <div class="kpi"><span>Watchlist</span><b>${watchCovered} / ${C.watchlist}</b></div>
        <div class="kpi"><span>Radar finds</span><b>${C.early}</b></div>
        <div class="kpi"><span>Implied, total</span><b>${usd(totalIv)}</b></div>
        <div class="kpi"><span>Global multiple</span><b>${CAL.global.multiple.toFixed(2)}×</b></div>
      </div></section>`;
  }

  function tabs() {
    const t = [['board', 'Board', C.ranked], ['model', 'Model', Object.keys(CAL.families).length + ' pools'], ['peers', 'Token trades', D.trading.length], ['aside', 'Set aside', C.set_aside]];
    return `<nav class="tabs" role="tablist">${t.map(([k, l, n]) => `<button class="tab" role="tab" data-tab="${k}" aria-selected="${S.tab === k}">${l}<small>${n}</small></button>`).join('')}</nav>`;
  }

  // ---------- board ----------
  const COLS = [
    ['r', '#', (r) => r.r, false], ['n', 'Protocol', (r) => r.n.toLowerCase(), false], ['tvl', 'TVL', (r) => r.tvl, true],
    ['g7', '7d', (r) => (r.g7 == null ? -1e9 : r.g7), true], ['age', 'No token for', (r) => (r.age == null ? -1 : r.age), true],
    ['mult', 'Peer mult.', (r) => factors(r).mult, true], ['iv', 'Implied value', (r) => r.iv, true],
    ['est', 'Per $1k', (r) => r.farm.est, true], ['cost', 'Farm cost / time', (r) => r.farm.cost, true],
  ];
  const chains = [...new Set(D.rows.flatMap((r) => r.ch))].sort((a, b) => D.rows.filter((r) => r.ch.includes(b)).length - D.rows.filter((r) => r.ch.includes(a)).length).slice(0, 24);

  function filtered() {
    const q = S.q.trim().toLowerCase();
    const rows = D.rows.filter((r) =>
      (S.fam === 'all' || r.f === S.fam) &&
      (S.chain === 'all' || r.ch.includes(S.chain)) &&
      (S.seg === 'all' || (S.seg === 'watch' ? r.w : !r.w)) &&
      r.tvl >= S.tvl &&
      (S.dir === 'any' || (S.dir === 'up' ? r.g7 > 0 : r.g7 != null && r.g7 < 0)) &&
      (!q || (r.n + ' ' + (r.c || '') + ' ' + r.ch.join(' ')).toLowerCase().includes(q)));
    const col = COLS.find((c) => c[0] === S.sort) || COLS[6];
    const sgn = S.desc ? -1 : 1;
    return rows.sort((a, b) => { const x = col[2](a), y = col[2](b); return (x < y ? -1 : x > y ? 1 : 0) * sgn || a.r - b.r; });
  }

  function filters(n) {
    const fams = Object.keys(D.family_label).filter((f) => D.rows.some((r) => r.f === f));
    const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`;
    const chip = (k, v, l) => `<button class="chip" data-k="${k}" data-v="${v}" aria-pressed="${S[k] === v}">${l}</button>`;
    return `<div class="filters">
      <div class="field"><label for="q">Search</label><input id="q" type="search" placeholder="Name, category or chain" value="${esc(S.q)}"></div>
      <div class="field"><label for="fam">Family</label><select id="fam">${opt('all', 'All families', S.fam)}${fams.map((f) => opt(f, D.family_label[f], S.fam)).join('')}</select></div>
      <div class="field"><label for="chain">Chain</label><select id="chain">${opt('all', 'All chains', S.chain)}${chains.map((c) => opt(c, c, S.chain)).join('')}</select></div>
      <div class="field"><label for="tvl">Min TVL</label><select id="tvl">${[[0, 'Any'], [1e7, '$10M+'], [5e7, '$50M+'], [1e8, '$100M+'], [5e8, '$500M+']].map(([v, l]) => opt(String(v), l, String(S.tvl))).join('')}</select></div>
      <div class="field"><label>Segment</label><div class="chips">${chip('seg', 'all', 'All')}${chip('seg', 'watch', 'Watchlist')}${chip('seg', 'early', 'Radar finds')}</div></div>
      <div class="field"><label>7-day TVL</label><div class="chips">${chip('dir', 'any', 'Any')}${chip('dir', 'up', 'Growing')}${chip('dir', 'down', 'Falling')}</div></div>
      <div class="count"><b>${n}</b> of ${D.rows.length} shown<br>sorted by ${esc((COLS.find((c) => c[0] === S.sort) || COLS[6])[1].toLowerCase())}</div>
    </div>`;
  }

  // Log scale from the board's smallest low to its largest high, so every band is visible.
  const LMIN = Math.log10(Math.min(...D.rows.map((r) => r.lo)));
  const LMAX = Math.log10(Math.max(...D.rows.map((r) => r.hi)));
  function bandCell(r) {
    const sc = (v) => Math.max(0, Math.min(100, ((Math.log10(Math.max(v, 1)) - LMIN) / (LMAX - LMIN)) * 100));
    return `<div class="val"><span class="band" title="${usd(r.lo)} to ${usd(r.hi)}"><i style="left:${sc(r.lo)}%;right:${100 - sc(r.hi)}%"></i><b style="left:calc(${sc(r.iv)}% - 1px)"></b></span><span class="num">${usd(r.iv)}</span></div>`;
  }

  function board() {
    const rows = filtered();
    const head = COLS.map(([k, l, , right]) => `<th class="${right ? 'r' : ''}"${S.sort === k ? ` aria-sort="${S.desc ? 'descending' : 'ascending'}"` : ' aria-sort="none"'}><button data-sort="${k}">${l}</button></th>`).join('');
    const body = rows.map((r) => {
      const k = factors(r);
      return `<tr data-s="${esc(r.s)}"${S.sel === r.s ? ' class="sel"' : ''}>
        <td class="rank">${r.r}</td>
        <td><div class="pname">${esc(r.n)}<span class="tag ${r.w ? 'w' : 'e'}">${r.w ? 'watchlist' : 'radar find'}</span></div>
          <div class="psub">${esc(r.c || 'Uncategorised')} · ${esc(r.ch.slice(0, 3).join(', '))}${r.ch.length > 3 ? ' +' + (r.ch.length - 3) : ''}</div></td>
        <td class="r num">${usd(r.tvl)}</td>
        <td class="r num ${dirCls(r.g7)}">${pct(r.g7)}</td>
        <td class="r num">${age(r.age)}</td>
        <td class="r num">${k.mult.toFixed(2)}×</td>
        <td class="r">${bandCell(r)}</td>
        <td class="r num">${usd(r.farm.est)}</td>
        <td class="r num">${usd(r.farm.cost)} · ${mins(r.farm.min)}</td></tr>`;
    }).join('');
    return filters(rows.length) + `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body || '<tr><td colspan="9" class="empty">No protocol matches these filters.</td></tr>'}</tbody></table></div>`;
  }

  // ---------- detail drawer ----------
  const drawer = document.getElementById('detail');
  const scrim = document.getElementById('scrim');
  function detail() {
    const r = S.sel && bySlug.get(S.sel);
    drawer.classList.toggle('open', !!r);
    drawer.setAttribute('aria-hidden', r ? 'false' : 'true');
    scrim.hidden = !r;
    if (!r) return;
    const k = factors(r);
    const fam = CAL.families[r.f];
    const peers = D.trading.filter((p) => p.c === r.c).concat(D.trading.filter((p) => p.c !== r.c && p.f === r.f)).slice(0, 5);
    const step = (s) => `<li><span>${esc(s.text)}</span><span class="num">${usd(s.cost_usd)}</span><span class="num">${mins(s.minutes)}</span></li>`;
    drawer.innerHTML = `<div class="d-head"><div><h2>${esc(r.n)}</h2>
        <div class="psub">#${r.r} of ${D.rows.length} · ${esc(r.c || 'Uncategorised')} · ${esc(D.family_label[r.f])} · ${r.w ? 'on the watchlist' : r.tvl >= D.floor_usd ? 'radar find: above the floor, off the house list' : 'radar find: below the ' + usd(D.floor_usd) + ' floor'} · no token recorded</div></div>
        <button class="close" id="close" aria-label="Close detail">Esc</button></div>
      <div class="d-big"><div><span>Implied value</span><b class="sig">${usd(r.iv)}</b></div><div><span>Peer band</span><b>${usd(r.lo)}–${usd(r.hi)}</b></div><div><span>Per $1k farmed</span><b>${usd(r.farm.est)}</b></div></div>
      <h3>How the value is built</h3>
      <table class="wf"><tbody>
        <tr><td>TVL on ${esc(D.as_of)}</td><td>${usd(r.tvl)}</td></tr>
        <tr><td>Peer multiple: ${esc(k.pool.key)} (${k.pool.n} priced peer${k.pool.n === 1 ? '' : 's'}, shrunk toward ${esc(D.family_label[r.f])} at ${fam.multiple.toFixed(2)}×)</td><td>${x2(k.mult)}</td></tr>
        <tr><td>Growth: 7-day TVL ${pct(r.g7)}${r.g7 != null && r.g7 !== k.g ? ', clipped to ' + pct(k.g) : ''}</td><td>${x2(k.growth)}</td></tr>
        <tr><td>Durability: ${r.age == null ? 'listing date unknown, median ' + D.median_age + ' d used' : age(r.age) + ' tracked with no token'}</td><td>${x2(k.dur)}</td></tr>
        <tr><td>Breadth: ${r.ch.length} chain${r.ch.length === 1 ? '' : 's'}</td><td>${x2(k.breadth)}</td></tr>
        <tr class="total"><td>Implied value (page recompute ${recompute(r) === r.iv ? 'matches' : 'differs from'} board.json)</td><td>${usd(recompute(r))}</td></tr>
      </tbody></table>
      ${r.fl.length ? `<ul class="flags">${r.fl.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
      <h3>Farm plan on ${esc(r.farm.chain)}: $1,000 for ${M.hold_days} days</h3>
      <ol class="steps">${r.farm.steps.map(step).join('')}
        <li class="sum"><span>Total fees and hands-on time</span><span class="num">${usd(r.farm.cost)}</span><span class="num">${mins(r.farm.min)}</span></li></ol>
      <p class="psub">Expected ${usd(r.farm.est)} if a token launched at the implied value with ${M.airdrop_share * 100}% to depositors; net of fees ${usd(r.farm.net)}.</p>
      <h3>Closest priced peers</h3>
      <table class="peers" style="width:100%"><tbody>${peers.map((p) => `<tr><td>${esc(p.n)} <span class="muted">${esc(p.sym || '')}</span></td><td class="muted">${esc(p.c || '')}</td><td class="r num">${usd(p.mcap)}</td><td class="r num">${(p.mcap / p.tvl).toFixed(2)}×</td></tr>`).join('') || '<tr><td class="muted">No priced peer in this family.</td></tr>'}</tbody></table>`;
    document.getElementById('close').onclick = () => select(null);
  }
  function select(slug) { S.sel = slug; writeHash(); detail(); document.querySelectorAll('tbody tr.sel').forEach((t) => t.classList.remove('sel')); if (slug) { const t = document.querySelector(`tr[data-s="${CSS.escape(slug)}"]`); if (t) t.classList.add('sel'); } }

  // ---------- model, peers, set aside ----------
  function model() {
    const fams = Object.values(CAL.families).sort((a, b) => b.n - a.n);
    const cats = Object.values(CAL.categories).filter((c) => D.rows.some((r) => (r.c || '(none)') === c.key)).sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : 1));
    return `<div class="formula">implied = TVL × exp(pool mean of ln(mcap / TVL))
        × (1 + ${M.growth_slope} × clamp(change_7d, ${M.growth_floor}, ${M.growth_cap}) / 100)
        × (${M.durability_floor} + ${1 - M.durability_floor} × (1 − exp(−days_without_token / ${M.durability_days})))
        × min(${M.breadth_cap}, 1 + ${M.breadth_per_ln_chain} × ln(chains))

pool mean = (n × category mean + ${M.shrink_k} × family mean) / (n + ${M.shrink_k}); family pools shrink to the global pool the same way.
Peer ln-multiples are clipped to [${CAL.clip[0].toFixed(2)}, ${CAL.clip[1].toFixed(2)}], the ${M.clip_low_q * 100}th to ${M.clip_high_q * 100}th percentile.
Band = pool mean ± ${M.band_z} sd (the interquartile range).
No protocol name appears in the model: the pools are refit in this page from the ${D.trading.length} trading protocols (fitPools), ${poolsAgree} of ${nCats} equal to the shipped fit.</div>
      <h3>Family pools, fitted from ${C.priced_peers} tokens that trade</h3>
      <div class="cards">${fams.map((f) => `<div class="card"><h4>${esc(D.family_label[f.key])}</h4><div class="num">${f.multiple.toFixed(3)}× <span class="muted">from ${f.n} peers, sd ${f.sd.toFixed(2)}</span></div></div>`).join('')}</div>
      <h3>Category pools used by the board</h3>
      <div class="table-wrap"><table><thead><tr><th><span>Category</span></th><th class="r"><span>Priced peers</span></th><th class="r"><span>Own mean multiple</span></th><th class="r"><span>Shrunk multiple</span></th><th class="r"><span>Rows</span></th></tr></thead>
      <tbody>${cats.map((c) => `<tr><td>${esc(c.key)}</td><td class="r num">${c.n}</td><td class="r num">${c.n ? Math.exp(c.raw_mean).toFixed(3) + '×' : '—'}</td><td class="r num">${c.multiple.toFixed(3)}×</td><td class="r num">${D.rows.filter((r) => (r.c || '(none)') === c.key).length}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function peersView() {
    return `<p class="muted">These protocols' tokens already trade, so the market sets their value. They are never ranked on the board: they are the evidence the board's multiples are fitted from.</p>
      <div class="table-wrap"><table><thead><tr><th><span>Protocol</span></th><th><span>Category</span></th><th class="r"><span>TVL</span></th><th class="r"><span>Market cap</span></th><th class="r"><span>mcap / TVL</span></th><th class="r"><span>7d</span></th></tr></thead>
      <tbody>${D.trading.map((p) => `<tr><td><span class="pname">${esc(p.n)}</span> <span class="muted">${esc(p.sym || '')}</span></td><td class="muted">${esc(p.c || '')}</td><td class="r num">${usd(p.tvl)}</td><td class="r num">${usd(p.mcap)}</td><td class="r num">${(p.mcap / p.tvl).toFixed(2)}×</td><td class="r num ${dirCls(p.g7)}">${pct(p.g7)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function asideView() {
    return `<p class="muted">Pre-token by DefiLlama's record but left off the board by the watchlist's own rule, applied at every size: products of a token that already trades. ${C.token_recorded} more record a token with no market price and are not pre-token.</p>
      <div class="table-wrap"><table><thead><tr><th><span>Protocol</span></th><th><span>Category</span></th><th class="r"><span>TVL</span></th><th><span>Why set aside</span></th></tr></thead>
      <tbody>${D.set_aside.map((p) => `<tr><td class="pname">${esc(p.name)}</td><td class="muted">${esc(p.category || '')}</td><td class="r num">${usd(p.tvl_usd)}</td><td class="muted">${esc(p.reason)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  // ---------- render and events ----------
  function render() {
    const views = { board, model, peers: peersView, aside: asideView };
    app.innerHTML = hero() + tabs() + (views[S.tab] || board)();
    detail();
  }
  app.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-sort],[data-k],tr[data-s]');
    if (!t) return;
    if (t.dataset.tab) { S.tab = t.dataset.tab; S.sel = null; }
    else if (t.dataset.sort) { if (S.sort === t.dataset.sort) S.desc = !S.desc; else { S.sort = t.dataset.sort; S.desc = t.dataset.sort !== 'n' && t.dataset.sort !== 'r'; } }
    else if (t.dataset.k) S[t.dataset.k] = t.dataset.v;
    else if (t.dataset.s) return select(t.dataset.s);
    writeHash(); render();
  });
  app.addEventListener('change', (e) => {
    const id = e.target.id;
    if (id === 'fam' || id === 'chain') S[id] = e.target.value;
    else if (id === 'tvl') S.tvl = Number(e.target.value);
    else return;
    writeHash(); render();
  });
  app.addEventListener('input', (e) => {
    if (e.target.id !== 'q') return;
    S.q = e.target.value; writeHash(); render();
    const q = document.getElementById('q'); q.focus(); q.setSelectionRange(S.q.length, S.q.length);
  });
  scrim.addEventListener('click', () => select(null));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.sel) select(null); });
  window.addEventListener('hashchange', () => { readHash(); render(); });
  readHash();
  render();
})();
