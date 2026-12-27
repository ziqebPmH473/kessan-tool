// TradingView のページ側。拡張が開いたウィンドウでだけ動く（job が届くまで何もしない）
// 使うのはページが持っている TradingViewApi（公開の仕様ではないので、TradingView の更新で変わることがある）
(() => {
  let job = null, onFit = null;
  // 撮ったあとに自動で閉じるとき、「このサイトを離れますか」を出さない
  window.addEventListener('beforeunload', e => { if (job) { e.stopImmediatePropagation(); delete e.returnValue; } }, true);
  const post = o => window.postMessage({ ktTvc: 'tvmain', ...o }, location.origin);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (f, ms, msg) => { const end = Date.now() + ms; for (;;) { let v = null; try { v = f(); } catch (e) {} if (v) return v; if (Date.now() > end) throw new Error(msg); await sleep(250); } };
  const chart = () => window.TradingViewApi.activeChart();
  // 下の時間の目盛りの高さ（画像からは切る。月の数字はスクリプトが過去の分だけ描く）
  const axisH = () => { const c = document.querySelector('.chart-container'), a = c && c.querySelector('.time-axis'); return a ? Math.max(0, c.getBoundingClientRect().bottom - a.getBoundingClientRect().top) : 0; };
  // 右の株価の目盛りの幅。03・06 は画像から切る（数字はスクリプトが横線ごとに描く）
  const axisW = () => { const c = document.querySelector('.chart-container'), a = c && c.querySelector('.time-axis'); return job.k === '01' || !a ? 0 : Math.max(0, c.getBoundingClientRect().right - a.getBoundingClientRect().right + 2); };
  const RIGHT = { '01': 8, '03': 19, '06': 94, v1: 1, v2: 1 };   // 見せる週の数と、右の余白（週）。スクリプトの帯・矢印の位置と合わせてある

  const isV = () => /^v/.test(job.k);   // 動画用（縦（自動））。見せる週の数はツールが決める（job.weeks）
  const DAY = 86400000, monday = t => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;
  let endWeek = 0;   // 右端の足の週（月曜 0時 UTC）

  async function setup() {
    await until(() => window.TradingViewApi && chart(), 30000, 'チャートを読み込めませんでした。開き直してください');
    // 銘柄と週足（URL で渡している。効かないレイアウトのときのために見て、違えば替える）
    const isSym = () => String(chart().symbol()).toUpperCase().endsWith(job.sym.split(':').pop()), isW = () => /^1?W$/.test(chart().resolution());
    try { await until(() => isSym() && isW(), 8000, ''); } catch (e) { if (!isSym()) chart().setSymbol(job.sym); if (!isW()) chart().setResolution('1W'); await until(() => isSym() && isW(), 12000, '銘柄か週足に切り替えられませんでした'); }
    const st = await until(() => { const s = chart().getAllStudies().find(s => /株価分析スライド用/.test(s.name)); return s && chart().getStudyById(s.id); }, 15000, 'このレイアウトに「株価分析スライド用」がありません');
    // チャートの大きさを、スライドの枠にそろえる
    const fit = async () => {
      for (let i = 0; i < 4; i++) {
        const b = document.querySelector('.chart-container').getBoundingClientRect(), dw = job.w + axisW() - b.width, dh = job.h + axisH() - b.height;
        if (Math.abs(dw) < 3 && Math.abs(dh) < 3) break;
        await new Promise(r => { onFit = r; post({ t: 'fit', dw, dh }); setTimeout(r, 3000); });
        await sleep(600);
      }
    };
    await fit();
    // スクリプトの設定（表示・データ）
    const info = st.getInputsInfo(), find = re => info.find(i => re.test(i.name));
    const mode = find(/^表示$/), data = find(/^データ/), weeks = find(/^表示する週の数/), volW = find(/^出来高の棒の太さ/), WEEKS = job.weeks || 53;
    if (!mode || !data || !weeks || !find(/^スクリプトの版 5/)) throw new Error('スクリプトが古いままです。新しいスクリプトに入れ替えてください');
    const opt = (mode.options || []).find(o => String(o).startsWith(job.k));
    if (!opt) throw new Error('スクリプトが古いままです。新しいスクリプトに入れ替えてください');
    st.setInputValues([{ id: mode.id, value: opt }, { id: data.id, value: job.line }, { id: weeks.id, value: WEEKS }, ...(volW ? [{ id: volW.id, value: isV() ? Math.max(2, Math.min(30, Math.round(job.w / (WEEKS + 2) * 0.62))) : 0 }] : [])]);
    // 拡大率と右の余白（週の数）。01 は左の指標の表（27％）を空ける
    const ts = chart().getTimeScale(), right = RIGHT[job.k];
    // 分析した日が過去なら、その週がいまの週と同じ位置に来るまで戻す（右の余白を0にしたときの右端＝最後の足の週）
    const D = (job.line.split(';')[14] || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    let back = 0;
    if (D || isV()) {
      ts.setRightOffset(0); await sleep(500);
      endWeek = monday(chart().getVisibleRange().to * 1000);
      if (D) back = Math.max(0, Math.round((endWeek - monday(Date.UTC(+D[1], D[2] - 1, +D[3]))) / (7 * DAY)));
      endWeek -= back * 7 * DAY;
    }
    const zoom = () => { const W = ts.width(); ts.setBarSpacing((job.k === '01' ? W * 0.73 - 24 : isV() ? W : W - 10) / (WEEKS + right + (isV() ? 1 : 0))); ts.setRightOffset(right - back); };
    try { const p = chart().getPanes()[0].getMainSourcePriceScale(); p.setMode(0); p.setAutoScale(true); } catch (e) {}
    // 目盛りの「2,000.0」の小数点を消す（安い株と米国株は小数も要るので、もとのまま）
    try { chart().applyOverrides({ 'mainSeriesProperties.minTick': /^TSE/.test(job.sym) && +job.line.split(';')[1] >= 300 ? '1,1,false' : 'default' }); } catch (e) {}
    zoom(); await sleep(800);
    await until(() => !st.isLoading(), 30000, 'スクリプトの計算が終わりません。開き直してください');
    if (st.hasError && st.hasError()) throw new Error('スクリプトでエラーが出ています');
    await fit();   // 目盛りの幅は、計算が終わると変わることがある
    zoom(); await sleep(1200);
  }
  async function shot() {
    const c = await window.TradingViewApi.takeClientScreenshot();
    // 外側の枠（上に作成者名、下にロゴ）を切る。チャートの大きさは分かっているので、上の帯（28px）と左右の余白から位置を出す。
    // 数ピクセルずれて黒い枠が残っても、ツール側（tvcTrim）がもう一度切る
    const z = Math.max(1, devicePixelRatio), b = document.querySelector('.chart-container').getBoundingClientRect(), w = Math.round(b.width * z), h = Math.round(b.height * z);
    const x = Math.round((c.width - w) / 2), y = Math.round(28 * z), cut = 2;
    if (isV() && (x < 0 || y + h > c.height)) throw new Error('size');
    if (x < 0 || y + h > c.height) return post({ t: 'image', url: c.toDataURL('image/png') });
    const o = document.createElement('canvas'); o.width = w - cut * 2 - Math.ceil(axisW() * z); o.height = h - cut * 2 - Math.ceil(axisH() * z);
    o.getContext('2d').drawImage(c, x + cut, y + cut, o.width, o.height, 0, 0, o.width, o.height);
    // 動画用は、画像の端が「何円か」「右端の足から何本目か」も渡す（動画側が、目盛りや線を同じ位置に描くため）
    let meta = null;
    if (isV()) {
      const s = chart().getPanes()[0].getMainSourcePriceScale(), ts = chart().getTimeScale(), bs = ts.barSpacing(), W = ts.width();
      meta = { hi: s.coordinateToPrice(cut / z), lo: s.coordinateToPrice((cut + o.height) / z), left: (W - cut / z) / bs - RIGHT[job.k], right: (W - (cut + o.width) / z) / bs - RIGHT[job.k], end: new Date(endWeek).toISOString().slice(0, 10), weeks: job.weeks };
      if (![meta.hi, meta.lo, meta.left, meta.right].every(Number.isFinite)) throw new Error('scale');
    }
    post({ t: 'image', url: o.toDataURL('image/png'), meta });
  }
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.source !== window || !m || m.ktTvc !== 'tv') return;
    if (m.t === 'job' && !job) { job = m.job; setup().then(() => post({ t: 'ready' }), e => post({ t: 'error', msg: String((e && e.message) || e) })); }
    if (m.t === 'fitted' && onFit) onFit();
    if (m.t === 'shot' && job) shot().catch(e => post({ t: 'error', retry: true, msg: '撮れませんでした（押すともう一度）' }));
  });
})();
