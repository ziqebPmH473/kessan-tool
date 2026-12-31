// 拡張が開いたウィンドウだけに「入れる」ボタンを出す。設定と撮影は tv-main.js（ページ側）が行う
(async () => {
  const job = await chrome.runtime.sendMessage({ t: 'hello' }).catch(() => null);
  if (!job || !job.k) return;
  const post = o => window.postMessage({ ktTvc: 'tv', ...o }, location.origin);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.style.cssText = 'position:fixed;left:50%;top:3px;transform:translateX(-50%);z-index:2147483647;height:32px;padding:0 20px;border:0;border-radius:6px;font:700 14px sans-serif;color:#fff;background:#64748b;box-shadow:0 2px 8px rgba(0,0,0,.4);cursor:pointer;white-space:nowrap;max-width:96vw;overflow:hidden;text-overflow:ellipsis';
  const say = (t, c, on) => { btn.textContent = t; btn.title = t; btn.style.background = c; btn.disabled = !on; };
  const ready = () => say(`${job.name} に入れる`, '#16a34a', true);
  say(`${job.name}：準備中…`, '#64748b', false);
  document.body.appendChild(btn);
  let chain = Promise.resolve();   // 区間の画像は、撮れた順に1枚ずつ渡す
  btn.onclick = () => { say('撮っています…', '#64748b', false); post({ t: 'shot' }); };
  window.addEventListener('message', async e => {
    const m = e.data;
    if (e.source !== window || !m || m.ktTvc !== 'tvmain') return;
    if (m.t === 'fit') { await chrome.runtime.sendMessage({ t: 'fit', dw: m.dw, dh: m.dh }).catch(() => {}); post({ t: 'fitted' }); }
    if (m.t === 'ready') ready();
    if (m.t === 'error') say(m.msg, '#dc2626', !!m.retry);
    // 個別分析まとめ：全体の画像を入れたあと、続けて区間だけの画像を渡す（ボタンは1回）
    if (m.t === 'image' && m.meta && m.meta.zoom) { chain = chain.then(() => chrome.runtime.sendMessage({ t: 'shot', url: m.url, meta: m.meta })).catch(() => {}); return; }
    if (m.t === 'zoomEnd') { chain.then(() => chrome.runtime.sendMessage({ t: 'end' })).catch(() => {}).then(() => say('✓ 入れました', '#16a34a', false)); return; }
    if (m.t === 'image') {
      const r = await chrome.runtime.sendMessage({ t: 'shot', url: m.url, meta: m.meta }).catch(() => ({ ok: false, msg: '拡張が更新されました。ツールから開き直してください' }));
      if (r && r.ok && r.zooms && r.zooms.length) { say((r.zooms.some(z => z.res) ? '1時間足に替えて撮っています' : '区間を拡大して撮っています') + '…（このまま待つ）', '#64748b', false); post({ t: 'zoom', list: r.zooms }); }
      else if (r && r.ok) say('✓ 入れました', '#16a34a', false);
      else say(((r && r.msg) || '入れられませんでした') + '（押すともう一度）', '#dc2626', true);
    }
  });
  post({ t: 'job', job });
})();
