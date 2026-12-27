// 決算ツールの画面と拡張のあいだの受け渡し
(() => {
  if (!document.getElementById('tvc-box')) return;   // 決算ツール以外の localhost では何もしない
  const post = o => window.postMessage({ ktTvc: 'ext', ...o }, location.origin);
  const waits = {}; let seq = 0;
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.source !== window || !m || m.ktTvc !== 'tool') return;
    if (m.t === 'ping') post({ t: 'hello' });
    if (m.t === 'open') chrome.runtime.sendMessage({ ...m, sx: screen.availLeft || 0, sy: screen.availTop || 0, sw: screen.availWidth, sh: screen.availHeight })
      .then(r => { if (!r || !r.ok) post({ t: 'error', msg: (r && r.msg) || '開けませんでした' }); }, () => post({ t: 'error', msg: '拡張が更新されました。この画面を再読み込みしてください' }));
    if (m.t === 'done' && waits[m.id]) { waits[m.id]({ ok: !!m.ok, msg: m.msg || '' }); delete waits[m.id]; }
  });
  chrome.runtime.onMessage.addListener((m, s, reply) => {
    if (m.t !== 'shot') return;
    const id = ++seq; waits[id] = reply; post({ ...m, id });
    setTimeout(() => { if (waits[id]) { waits[id]({ ok: false, msg: 'ツールに入れられませんでした' }); delete waits[id]; } }, 20000);
    return true;
  });
  post({ t: 'hello' });
})();
