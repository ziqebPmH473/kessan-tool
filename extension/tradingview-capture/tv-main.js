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
  const RIGHT = { '01': 8, '03': 19, '06': 94, v1: 1, v2: 1, e1: 1, e2: 1, m1: 1, m2: 1 };   // 見せる週の数と、右の余白（週）。スクリプトの帯・矢印の位置と合わせてある

  const K = () => job.k.split(':')[0];   // 個別分析まとめは「m1:コード」
  const isM = () => /^m/.test(job.k);   // 個別分析まとめ：m1＝日足、m2＝週足。変化率はスクリプトが計算し、凡例から読む
  const isE = () => /^(e|m1)/.test(job.k);   // 日足（job.weeks は日の数）
  const isV = () => /^[vem]/.test(job.k);   // 動画用（縦（自動））。見せる週の数はツールが決める（job.weeks）
  const DAY = 86400000, monday = t => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;
  // 右の余白を right 本にしたときの、右端の足から r 本前の足の日付（YYYY-MM-DD。足が無ければ ''）
  const dayAt = (ts, right, r) => { const t = ts.coordinateToTime(ts.width() - (right + r + 0.5) * ts.barSpacing()); return Number.isFinite(t) ? new Date(t * 1000).toISOString().slice(0, 10) : ''; };
  // 1時間足（個別分析まとめの1週間）の足の日時「YYYY-MM-DDTHH:mm」。取引所の時刻で書く。ページの時刻がもう取引所の時刻になっているときは、そのまま使う
  const hourAt = (ts, right, r, raw) => {
    const t = ts.coordinateToTime(ts.width() - (right + r + 0.5) * ts.barSpacing()); if (!Number.isFinite(t)) return '';
    const s = new Date(t * 1000).toLocaleString('sv-SE', { timeZone: raw ? 'UTC' : /^TSE/.test(job.sym) ? 'Asia/Tokyo' : 'America/New_York' }); return s.slice(0, 10) + 'T' + s.slice(11, 16);
  };
  let endWeek = 0;   // 右端の足の週（月曜 0時 UTC）

  async function setup() {
    await until(() => window.TradingViewApi && chart(), 30000, 'チャートを読み込めませんでした。開き直してください');
    // 銘柄と週足（URL で渡している。効かないレイアウトのときのために見て、違えば替える）
    const isSym = () => String(chart().symbol()).toUpperCase().endsWith(job.sym.split(':').pop()), isW = () => (isE() ? /^1?D$/ : /^1?W$/).test(chart().resolution());
    try { await until(() => isSym() && isW(), 8000, ''); } catch (e) { if (!isSym()) chart().setSymbol(job.sym); if (!isW()) chart().setResolution(isE() ? '1D' : '1W'); await until(() => isSym() && isW(), 12000, '銘柄か足の種類に切り替えられませんでした'); }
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
    const opt = (mode.options || []).find(o => String(o).startsWith(K())) || (isM() && (mode.options || []).find(o => String(o).startsWith(isE() ? 'e1' : 'v1')));   // 入れ替える前のスクリプトでも、画像だけは撮れる
    if (!opt) throw new Error('スクリプトが古いままです。新しいスクリプトに入れ替えてください');
    const ts = chart().getTimeScale(), right = RIGHT[K()], D = (job.line.split(';')[14] || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    let back = 0, line = job.line;
    if (isE()) {
      // 決算：分析した日（無ければその前の営業日）が、最後の足から何本前か
      if (!D) throw new Error('株価の日付がありません。ツールで自動取得を押してください');
      const want = D[0], span = Math.ceil((Date.now() - Date.parse(want)) / DAY * 0.72) + 15;
      ts.setBarSpacing(Math.max(0.6, Math.min(8, ts.width() / span))); ts.setRightOffset(0); await sleep(1200);
      const max = Math.floor(ts.width() / ts.barSpacing()) - 1;
      while (back < max && !(dayAt(ts, 0, back) && dayAt(ts, 0, back) <= want)) back++;
      const day = dayAt(ts, 0, back);
      if (!day || day > want) throw new Error('株価の日付（' + want + '）まで戻せませんでした');
      line = job.line.split(';').map((x, i) => (i === 14 ? day : x)).join(';');
    }
    st.setInputValues([{ id: mode.id, value: opt }, { id: data.id, value: line }, { id: weeks.id, value: WEEKS + (isE() ? back : 0) }, ...(volW ? [{ id: volW.id, value: isV() ? Math.max(2, Math.min(30, Math.round(job.w / (WEEKS + 2) * 0.62))) : 0 }] : [])]);
    // 拡大率と右の余白（週の数）。01 は左の指標の表（27％）を空ける
    // 分析した日が過去なら、その週がいまの週と同じ位置に来るまで戻す（右の余白を0にしたときの右端＝最後の足の週）
    if (!isE() && (D || isV())) {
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
    if (isM() && String(opt).startsWith('m')) {
      let last = '';   // 計算し直した値に変わりきるまで待つ（2回続けて同じ値になったら読む）
      try { await until(() => { const v = legend(), s = JSON.stringify(v), ok = sameDay(v) && s === last; last = s; return ok; }, 8000, ''); } catch (e) {}
      values = legend();
    }
  }
  // スクリプトが計算した値を、チャートの凡例（画面の文字）から読む。名前はスクリプトの plot と組
  // 凡例は、カーソルが乗っている足の値になる。株価の日が、ツールが頼んだ日と同じときだけ使う
  let values = null;
  const sameDay = v => v && v.now_date === (job.line.split(';')[14] || '');
  function legend() {
    const get = t => { const e = [...document.querySelectorAll('[data-qa-id="legend"] [title], [data-name="legend"] [title], [class*="valueValue"][title]')].find(x => x.title === t); const s = e ? e.textContent.replace(/[,\s]/g, '').replace(/[−–]/g, '-') : ''; return /^-?\d+(\.\d+)?$/.test(s) ? +s : null; };
    const day = n => (n ? String(n).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : '');
    const v = { pct: get('まとめの変化率'), base: get('まとめの基準の株価'), base_date: day(get('まとめの基準の日')), now: get('まとめの株価'), now_date: day(get('まとめの株価の日')),
      // 基本情報と、区間の高値・安値の日（スクリプトの版が古いと null・空）
      facts: { per: get('まとめの実績PER'), pbr: get('まとめの実績PBR'), div: get('まとめの配当利回り'), cap: get('まとめの時価総額（億）'), hi: get('まとめの52週高値'), lo: get('まとめの52週安値') },
      hl: get('まとめの山谷はヒゲの先') === 1,   // 区間の値が高値・安値か（前のスクリプトは終値）
      pts: Array.from({ length: 10 }, (_, i) => [day(get('まとめの山谷の日' + (i + 1))), get('まとめの山谷の株価' + (i + 1))]).filter(p => p[0] && p[1] > 0) };
    return v.pct != null && v.base > 0 && v.now > 0 ? v : null;
  }
  /** 個別分析まとめの区間：その範囲だけを見せて撮る（z.end＝右端の足までの日付、z.bars＝足の数）。目盛りの範囲もスクリプトが計算し直すので、足が上下で切れない */
  async function zoomShot(z) {
    const st = chart().getStudyById(chart().getAllStudies().find(s => /株価分析スライド用/.test(s.name)).id), info = st.getInputsInfo(), id = re => (info.find(i => re.test(i.name)) || {}).id;
    const ts = chart().getTimeScale(), right = RIGHT[K()], line = job.line.split(';').map((x, i) => (i === 14 ? z.end : x)).join(';');
    let back = 0, end = 0;
    if (isE()) {
      const span = Math.ceil((Date.now() - Date.parse(z.end)) / DAY * 0.72) + 15;
      ts.setBarSpacing(Math.max(0.6, Math.min(8, ts.width() / span))); ts.setRightOffset(0); await sleep(1000);
      const max = Math.floor(ts.width() / ts.barSpacing()) - 1;
      while (back < max && dayAt(ts, 0, back) !== z.end) back++;
      if (dayAt(ts, 0, back) !== z.end) throw new Error('zoom');
    } else {
      ts.setRightOffset(0); await sleep(500);
      const last = monday(chart().getVisibleRange().to * 1000);
      back = Math.max(0, Math.round((last - monday(Date.parse(z.end))) / (7 * DAY))); end = last - back * 7 * DAY;
    }
    st.setInputValues([{ id: id(/^データ/), value: line }, { id: id(/^表示する週の数/), value: z.bars + (isE() ? back : 0) }, { id: id(/^出来高の棒の太さ/), value: Math.max(2, Math.min(30, Math.round(job.w / (z.bars + 2) * 0.62))) }]);
    const fit = () => { ts.setBarSpacing(ts.width() / (z.bars + right + 1)); ts.setRightOffset(right - back); };
    fit(); await sleep(800);
    await until(() => !st.isLoading(), 15000, 'zoom');
    // 計算し直した値に変わったことを、凡例の株価の日で確かめる
    await until(() => { const v = legend(); return v && v.now_date <= z.end && Date.parse(z.end) - Date.parse(v.now_date) < 7 * DAY; }, 8000, 'zoom');
    fit(); await sleep(1000);
    await shot({ ...z, end });
  }
  /** 1週間を1時間足で見せて撮る（z.from＝基準の日、z.end＝株価の日）。基準の日の終わりの2本から、株価の日の最後の足まで。本数はここで数える */
  async function hourShot(z) {
    const find = () => chart().getAllStudies().find(s => /株価分析スライド用/.test(s.name));
    if (!chart().getStudyById(find().id).getInputsInfo().some(i => /^1時間足の版 1/.test(i.name))) throw new Error('スクリプトが1時間足に対応していません');
    chart().setResolution('60');
    await until(() => /^(60|1H)$/i.test(chart().resolution()) && find(), 12000, 'hour'); await sleep(1200);
    const st = chart().getStudyById(find().id), info = st.getInputsInfo(), id = re => (info.find(i => re.test(i.name)) || {}).id;
    await until(() => !st.isLoading(), 20000, 'hour');
    const ts = chart().getTimeScale(), right = RIGHT[K()], line = job.line.split(';').map((x, i) => (i === 14 ? z.end : x)).join(';');
    const span = Math.ceil((Date.now() - Date.parse(z.from)) / DAY * 0.72 * 7) + 40;
    ts.setBarSpacing(Math.max(0.6, Math.min(8, ts.width() / span))); ts.setRightOffset(0); await sleep(1200);
    const max = Math.floor(ts.width() / ts.barSpacing()) - 1, inDay = s => +s.slice(11, 13) >= 8 && +s.slice(11, 13) <= 16;
    const raw = [false, true].find(w => Array.from({ length: Math.min(20, max) }, (_, r) => hourAt(ts, 0, r, w)).filter(Boolean).every(inDay));
    if (raw === undefined) throw new Error('時刻を読めませんでした');
    const day = r => hourAt(ts, 0, r, raw).slice(0, 10);
    let back = 0; while (back < max && day(back) !== z.end) back++;
    let n = 0; while (back + n < max && day(back + n) > z.from) n++;
    if (day(back) !== z.end || day(back + n) !== z.from || n < 4) throw new Error('hour range');
    const bars = n + 2;
    st.setInputValues([{ id: id(/^データ/), value: line }, { id: id(/^表示する週の数/), value: bars + back }, { id: id(/^出来高の棒の太さ/), value: Math.max(2, Math.min(30, Math.round(job.w / (bars + 2) * 0.62))) }]);
    const fit = () => { ts.setBarSpacing(ts.width() / (bars + right + 1)); ts.setRightOffset(right - back); };
    fit(); await sleep(800);
    await until(() => !st.isLoading(), 15000, 'hour');
    await until(() => { const v = legend(); return v && v.now_date === z.end; }, 8000, 'hour');
    fit(); await sleep(1000);
    await shot({ ...z, bars, raw });
  }
  async function shot(part) {
    // 準備のときに読めていなければ、読み直す（緑のボタンを押すときは、カーソルがチャートから外れている）
    const N = part ? part.bars : job.weeks;
    if (isM() && !part && !sameDay(values)) { try { await until(() => sameDay(values = legend()), 3000, ''); } catch (e) {} if (!sameDay(values)) values = null; }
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
      meta = { hi: s.coordinateToPrice(cut / z), lo: s.coordinateToPrice((cut + o.height) / z), left: (W - cut / z) / bs - RIGHT[K()], right: (W - (cut + o.width) / z) / bs - RIGHT[K()], end: new Date((part ? part.end : endWeek) || 0).toISOString().slice(0, 10), weeks: N };
      if (![meta.hi, meta.lo, meta.left, meta.right].every(Number.isFinite)) throw new Error('scale');
      // 決算：見えている足の日付（古い順）。休みの日があるので、本数からは日付が決まらない
      if (isE()) { meta.dates = Array.from({ length: N }, (_, i) => (part && part.res ? hourAt(ts, RIGHT[K()], N - 1 - i, part.raw) : dayAt(ts, RIGHT[K()], N - 1 - i))).filter(Boolean); meta.end = meta.dates[meta.dates.length - 1] || ''; if (meta.dates.length < 2) throw new Error('dates'); }
    }
    if (part) meta.zoom = part.key; else if (isM()) meta.values = values;
    post({ t: 'image', url: o.toDataURL('image/png'), meta });
  }
  window.addEventListener('message', e => {
    const m = e.data;
    if (e.source !== window || !m || m.ktTvc !== 'tv') return;
    if (m.t === 'job' && !job) { job = m.job; setup().then(() => post({ t: 'ready' }), e => post({ t: 'error', msg: String((e && e.message) || e) })); }
    if (m.t === 'fitted' && onFit) onFit();
    // 区間が撮れなかったときは、その区間だけ飛ばす（動画は拡大せずに見せる）
    if (m.t === 'zoom' && job) (async () => {
      for (const z of m.list) { try { await (z.res ? hourShot(z) : zoomShot(z)); } catch (e) { console.warn('[tvc] zoom', z, e); } }
      if (m.list.some(z => z.res)) { try { chart().setResolution('1D'); await sleep(300); } catch (e) {} }   // レイアウトの足を日足に戻しておく
      post({ t: 'zoomEnd' });
    })();
    if (m.t === 'shot' && job) shot().catch(e => post({ t: 'error', retry: true, msg: '撮れませんでした（押すともう一度）' }));
  });
})();
