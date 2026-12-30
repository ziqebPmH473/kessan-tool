// ウィンドウを開く・大きさを合わせる・画像をツールのタブへ渡す。仕様：docs/design/2026-12-27_株価分析_TradingViewキャプチャ.md
// jobs（開いたウィンドウ）は storage.session に置く（サービスワーカーは途中で止まるため）
const load = async () => (await chrome.storage.session.get('jobs')).jobs || {};
const save = jobs => chrome.storage.session.set({ jobs });
// 読んで書き直す処理が重ならないよう、1つずつ行う
let chain = Promise.resolve();
const lock = f => { const p = chain.then(f); chain = p.catch(() => {}); return p; };

async function open(m, toolTab) {
  if (!/^https:\/\/([a-z]+\.)?tradingview\.com\/chart\//.test(m.url)) throw new Error('TradingView の URL ではありません');
  const jobs = await load(), n = m.items.length;
  // 同じタブから開いた、同じ枠の前のウィンドウが残っていたら閉じる（ほかのタブが開いたものには触らない）
  for (const id of Object.keys(jobs)) if (jobs[id].toolTab === toolTab && m.items.some(i => i.k === jobs[id].k)) { chrome.windows.remove(jobs[id].win).catch(() => {}); delete jobs[id]; }
  for (let i = 0; i < n; i++) {
    // 個別分析まとめは、項目ごとに銘柄が違う（it.code・it.sym・it.line。k は「m1:コード」）。ほかは今までどおり m の1銘柄
    const it = m.items[i], ih = it.h + 28, iw = it.w + (it.k === '01' ? 0 : 60);   // 28・60＝あとで切る、下と右の目盛りの分
    // 文字と線をきれいにするため、画面に入る範囲で拡大して開く（115・130 は TradingView のメニューの分）
    const zoom = Math.max(0.8, Math.min(1.5, (m.sw - 30) / (iw + 115), (m.sh - 70) / (ih + 130)));
    const width = Math.round((iw + 115) * zoom), height = Math.round((ih + 90) * zoom + 40);
    // ずらして並べる（完全に隠れると、描画が止まるため）
    let left = m.sx + (n > 1 && i === 2 ? Math.max(0, m.sw - width) : i * 40), top = m.sy + (n > 1 && i === 1 ? Math.max(0, m.sh - height) : i * 60);
    // 動画用の2つは縦長なので、横に並べる
    if (/^v/.test(it.k)) { left = m.sx + Math.min(i * (width + 10), Math.max(0, m.sw - width)); top = m.sy; }
    const w = await chrome.windows.create({ url: `${m.url}?symbol=${encodeURIComponent(it.sym || m.sym)}&interval=${/^(e|m1)/.test(it.k) ? 'D' : 'W'}`, type: 'popup', width, height, left, top });
    jobs[w.tabs[0].id] = { ...it, zoom, win: w.id, toolTab, code: it.code || m.code, sym: it.sym || m.sym, line: it.line || m.line, pj: m.pj, tok: m.tok };
    await save(jobs);
  }
}

async function handle(m, sender) {
  const tab = sender.tab.id;
  if (m.t === 'open') { await lock(() => open(m, tab)); return { ok: true }; }
  const jobs = await lock(load), job = jobs[tab];
  if (!job) return null;   // 自分で開いた TradingView では何もしない
  if (m.t === 'hello') {
    await chrome.tabs.setZoomSettings(tab, { scope: 'per-tab' });   // ふだんの TradingView の拡大率は変えない
    await chrome.tabs.setZoom(tab, job.zoom);
    return job;
  }
  if (m.t === 'fit') {
    const w = await chrome.windows.get(job.win);
    await chrome.windows.update(job.win, { width: Math.round(w.width + m.dw * job.zoom), height: Math.round(w.height + m.dh * job.zoom) });
    return { ok: true };
  }
  // end＝個別分析まとめで、区間の画像まで渡し終えた合図
  if (m.t === 'shot' || m.t === 'end') {
    let r;
    try { r = await chrome.tabs.sendMessage(job.toolTab, { t: 'shot', end: m.t === 'end', k: job.k, code: job.code, pj: job.pj, tok: job.tok, url: m.url, meta: m.meta }); }
    catch (e) { return { ok: false, msg: '決算ツールの画面が見つかりません。ツールを開き直してください' }; }
    const more = m.t === 'shot' && ((m.meta && m.meta.zoom) || (r && r.zooms && r.zooms.length));   // まだ続きがある
    if (!more && ((r && r.ok) || m.t === 'end')) {
      const left = await lock(async () => { const j = await load(); delete j[tab]; await save(j); return Object.values(j).filter(x => x.toolTab === job.toolTab).length; });
      setTimeout(async () => {
        await chrome.windows.remove(job.win).catch(() => {});
        if (!left) { try { const t = await chrome.tabs.update(job.toolTab, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); } catch (e) {} }
      }, 500);
    }
    return r || { ok: false, msg: 'ツールから返事がありません' };
  }
  return null;
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  handle(m, sender).then(reply, e => reply({ ok: false, msg: String((e && e.message) || e) }));
  return true;
});
// 拡張を更新しても、開いたままの決算ツールで使えるようにする（前の tool.js は更新で動かなくなるので、入れ直す）
chrome.runtime.onInstalled.addListener(async () => {
  const c = chrome.runtime.getManifest().content_scripts.find(x => x.js.includes('tool.js'));
  for (const t of await chrome.tabs.query({ url: c.matches })) chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['tool.js'] }).catch(() => {});
});
chrome.tabs.onRemoved.addListener(id => lock(async () => { const j = await load(); if (j[id]) { delete j[id]; await save(j); } }));
