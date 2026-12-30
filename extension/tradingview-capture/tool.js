// 決算ツールの画面と拡張のあいだの受け渡し
(() => {
  if (!document.getElementById('tvc-box')) return;   // 決算ツール以外の localhost では何もしない
  const me = String(Math.random()); let old = false;   // old＝拡張の更新で新しい tool.js が入った。こちらはもう動かない
  const post = o => window.postMessage({ ktTvc: 'ext', from: me, ...o }, location.origin);
  const send = async o => chrome.runtime.sendMessage(o);   // 更新で切れていると、その場で例外になる。失敗として受け取る
  const waits = {}; let seq = 0;
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.source !== window || !m) return;
    if (m.ktTvc === 'ext' && m.t === 'hello' && m.from !== me && !(chrome.runtime && chrome.runtime.id)) old = true;
    if (m.ktTvc !== 'tool' || old) return;
    if (m.t === 'ping') post({ t: 'hello', v: chrome.runtime.getManifest().version });
    if (m.t === 'open') send({ ...m, sx: screen.availLeft || 0, sy: screen.availTop || 0, sw: screen.availWidth, sh: screen.availHeight })
      .then(r => { if (r && r.ok) post({ t: 'opened' }); else post({ t: 'error', msg: (r && r.msg) || '開けませんでした' }); }, () => post({ t: 'error', msg: '拡張が更新されました。この画面を再読み込みしてください' }));
    if (m.t === 'done' && waits[m.id]) { waits[m.id]({ ok: !!m.ok, msg: m.msg || '', zooms: m.zooms || null }); delete waits[m.id]; }
  });
  chrome.runtime.onMessage.addListener((m, s, reply) => {
    if (m.t !== 'shot') return;
    const id = ++seq; waits[id] = reply; post({ ...m, id });
    setTimeout(() => { if (waits[id]) { waits[id]({ ok: false, msg: 'ツールに入れられませんでした' }); delete waits[id]; } }, 20000);
    return true;
  });
  post({ t: 'hello', v: chrome.runtime.getManifest().version });
})();
