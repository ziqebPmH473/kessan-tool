// ============================================================
// CF Pages Function: /api/fetch-stock?code=XXXX&market=jp
// 株探の個別銘柄ページをサーバー側で取得・パースし、
// 個別銘柄分析ツールが必要とする値（株価・出来高・時価総額・PER等）を返す。
// ・CORS回避のためサーバー側で fetch する（AIは使わない：取得＋パースのみ）
// ・market-image-app / stock-slide-generator の Function パターンを踏襲
// ・株探ページは HTML 構造変更で壊れ得るため、取れない項目は空で返し
//   フロント側は手入力／NotebookLM にフォールバックする想定。
// ============================================================

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";

function cellText(c) {
  return String(c || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// 全角英数字・記号を半角へ（例: "ＳＣＲＥＥＮホールディングス" → "SCREENホールディングス"）
function toHalfWidth(s) {
  return String(s || "")
    .replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/　/g, " ")
    .trim();
}

// 数値と単位の間の空白を詰める（例: "132 倍" → "132倍"）
function tightUnit(s) {
  return String(s || "").replace(/(\d)\s+(倍|%|％|円|株|億円|兆円|万円|ドル)/g, "$1$2");
}

// 数値化（カンマ・通貨・単位を除去）。パース失敗は null
function toNum(s) {
  const n = parseFloat(String(s || "").replace(/[,，円$¥%％倍株\s　]/g, ""));
  return isNaN(n) ? null : n;
}

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept": "text/html,*/*;q=0.8", "Accept-Language": "ja,en;q=0.9" },
    redirect: "follow",
    cf: { cacheTtl: 0 },
  });
  if (!(res.status >= 200 && res.status < 300)) throw new Error(`HTTP ${res.status}`);
  return await res.text(); // 株探は UTF-8
}

// --- 株探トップページ（/stock/?code=）：会社名・PER・PBR・利回り・時価総額 ---
function parseTopPage(html) {
  const out = {};
  // 会社名は <title> から取る。h2（stockinfo_i1）は株探独自の短縮名
  // （例: 7735 → "スクリン"）なので正式名にならない。
  // title 例: "ＳＣＲＥＥＮホールディングス（スクリン）【7735】株の基本情報｜株探（かぶたん）"
  //           "ＮＴＴ【9432】…"（よみ無しの銘柄もある）
  const titleM = html.match(/<title>([\s\S]*?)<\/title>/);
  if (titleM) {
    const full = cellText(titleM[1]).split("【")[0]       // 【コード】より前が社名＋よみ
      .replace(/（[^（）]*）\s*$/, "")                    // 末尾のよみ（カタカナ）を除去
      .trim();
    if (full) out.name = toHalfWidth(full);
  }
  // フォールバック：title が取れない場合は h2（短縮名）
  if (!out.name) {
    const nameM = html.match(/id="stockinfo_i1"[\s\S]*?<h2>([\s\S]*?)<\/h2>/);
    if (nameM) {
      // 先頭のコード数字（例: 3778）を除去して会社名だけ残す
      out.name = cellText(nameM[1]).replace(/^\d{3,4}[A-Za-z]?\s*/, "").trim();
    }
  }
  // stockinfo_i3：thead=PER/PBR/利回り/信用倍率、tbody 先頭行に各値
  const i3 = html.match(/id="stockinfo_i3"([\s\S]*?)<\/div>/);
  const scope = i3 ? i3[1] : html;
  const firstRow = scope.match(/<tbody>[\s\S]*?<tr>([\s\S]*?)<\/tr>/);
  if (firstRow) {
    const tds = (firstRow[1].match(/<td[\s\S]*?<\/td>/g) || []).map(cellText);
    if (tds[0]) out.per   = tightUnit(tds[0].replace(/％/g, "%"));
    if (tds[1]) out.pbr   = tightUnit(tds[1].replace(/％/g, "%"));
    if (tds[2]) out.yield = tightUnit(tds[2].replace(/％/g, "%"));
  }
  // 時価総額（v_zika2）
  const zikaM = scope.match(/v_zika2[^>]*>([\s\S]*?)<\/td>/);
  if (zikaM) out.marketCap = tightUnit(cellText(zikaM[1]));
  // PTS（時間外）価格＋時刻
  const ptsM = html.match(/kabuka1">PTS<\/div>\s*<div class="kabuka2">([^<]+)<\/div>\s*<div class="kabuka3">([^<]+)<\/div>/);
  if (ptsM) out.pts = { price: cellText(ptsM[1]).replace(/円/g, ""), time: cellText(ptsM[2]), label: "PTS" };
  return out;
}

// --- 株探 日足ページ（/stock/kabuka?code=）：日次OHLCV表 ---
// 列: 日付, 始値, 高値, 安値, 終値, 前日比, 前日比％, 売買高(株)
// ※「本日」行(stock_kabuka0)と履歴表(stock_kabuka_dwm)は別テーブルのため、
//   ページ全体から <time datetime> を持つ行を走査して両方拾う（当日=本日行も含める）。
function parseKabuka(html) {
  const out = { rows: [] };
  const trs = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || [];
  for (const tr of trs) {
    const dateM = tr.match(/datetime="([\d-]+)"/);
    if (!dateM) continue;
    const tds = (tr.match(/<td[\s\S]*?<\/td>/g) || []).map(cellText);
    if (tds.length < 7) continue;
    out.rows.push({
      date: dateM[1],
      open: tds[0], high: tds[1], low: tds[2], close: tds[3],
      volume: tds[6],
    });
  }
  return out;
}

// --- 米国株（us.kabutan.jp）トップページ：会社名・PER・PBR・利回り・時価総額 ---
function parseTopPageUs(html) {
  const out = {};
  const nm = html.match(/og:title['"]?\s*content=['"]([^'"【]+)/);
  // og:title 例: "ペプシコ (PepsiCo, Inc.)【PEP】…"。括弧内の英語の社名は入れない（「ペプシコ」だけにする）
  if (nm) out.name = nm[1].replace(/\s*[(（][^()（）]*[A-Za-z][^()（）]*[)）]\s*$/, "").trim();
  const mc = html.match(/時価総額<\/span>\s*<span[^>]*>([^<]+)<\/span>/);
  if (mc) out.marketCap = cellText(mc[1]);
  const per = html.match(/>PER<\/div>\s*<div[^>]*>([\d.,]+)\s*<span/);
  if (per) out.per = per[1] + "倍";
  const psr = html.match(/>PSR<\/div>\s*<div[^>]*>([\d.,]+)\s*<span/);
  if (psr) out.psr = psr[1] + "倍";
  const pbr = html.match(/>PBR<\/div>\s*<div[^>]*>([\d.,]+)\s*<span/);
  if (pbr) out.pbr = pbr[1] + "倍";
  // 米国株の利回りラベルは「利回り」（配当利回りではない）
  const yld = html.match(/>利回り<\/div>\s*<div[^>]*>([\d.]+)\s*<span[^>]*>[%％]/);
  if (yld) out.yield = yld[1] + "%";
  // 会社概要（事業内容）
  const biz = html.match(/概要<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/);
  if (biz) out.business = cellText(biz[1]);
  // 時間外（アフターマーケット）価格：bg-light-lavender 箱内の mr-1 flex-1 text-right
  const ah = html.match(/bg-light-lavender[\s\S]*?mr-1 flex-1 text-right">\s*\$?([\d.,]+)/);
  if (ah) out.pts = { price: ah[1], time: "アフターマーケット", label: "時間外" };
  return out;
}

// --- 米国株 日足ページ：ページ全体の <tr>（8列, 日付=YY/MM/DD）を走査 ---
// 列: 日付, 始値, 高値, 安値, 終値, 前日比, 前日比%, 売買高(株)
function parseKabukaUs(html) {
  const out = { rows: [] };
  const seen = new Set();
  const trs = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || [];
  for (const tr of trs) {
    const tds = (tr.match(/<td[\s\S]*?<\/td>/g) || []).map(cellText);
    if (tds.length < 8) continue;
    const m = (tds[0] || "").match(/(\d{2})\/(\d{2})\/(\d{2})/);
    if (!m) continue;
    const date = `20${m[1]}-${m[2]}-${m[3]}`;
    if (seen.has(date)) continue;
    seen.add(date);
    out.rows.push({ date, open: tds[1], high: tds[2], low: tds[3], close: tds[4], volume: tds[7] });
  }
  return out;
}

// --- 52週の高値・安値（株探の時系列ページに日付つきで載っている） ---
// 国内「52週高値 5,284.0 26/06/23」、米国「52週高値 243.37 (26/10/06)」
function parse52w(html) {
  const t = cellText(html), pick = k => {
    const m = t.match(new RegExp(k + "\\s*[$＄]?\\s*([\\d,.]+)\\s*円?\\s*[(（]?\\s*(\\d{2})/(\\d{2})/(\\d{2})"));
    return m ? { date: `20${m[2]}-${m[3]}-${m[4]}`, price: m[1] } : null;
  };
  return { high: pick("52週高値"), low: pick("52週安値") };
}

// 日足の時系列は1ページ30営業日。国内は10ページ（300営業日）まで載っている（保存済みのデータで確認。2026-12-28）
const DAY_ROWS = 30;
const maxDayPage = isUs => (isUs ? 24 : 10);

// --- 少ない読み方（株価分析）：トップ・日足1ページ目・月足1ページ目だけを読む ---
// older＝52週より前で、52週の高値（安値）を超える月。日付は find で、その月の日足ページを逆算して読む
function olderMonths(months, w52, oldest) {
  const top = (key, base, sign) => months
    .filter(r => r.date.slice(0, 7) >= oldest.slice(0, 7) && toNum(r[key]) != null && base && (toNum(r[key]) - toNum(base.price)) * sign > 0)
    .sort((a, b) => (toNum(b[key]) - toNum(a[key])) * sign)
    .slice(0, 2)
    .map(r => ({ month: r.date.slice(0, 7), price: r[key] }));
  return { high: top("high", w52.high, 1), low: top("low", w52.low, -1) };
}
const addDays = (ymd, n) => new Date(Date.parse(ymd + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
// 直近の営業日 from から見て、ymd の日足が載っているはずのページ（平日の数から祝日の分を引いて逆算）
function dayPageOf(ymd, from, isUs) {
  let n = 0;
  for (let d = ymd; d < from; d = addDays(d, 1)) { const w = new Date(d + "T00:00:00Z").getUTCDay(); if (w && w < 6) n++; }
  return Math.max(1, Math.floor(n * (isUs ? 251 : 245) / 261 / DAY_ROWS) + 1);
}
// その月の高値（安値）の日を探す。逆算したページ → 隣の順に、見つかったら止める（最大4ページ）。
// 日足が載っているのが月の途中からで見つからないときは、載っている分の中でいちばん高い（安い）日を best で返す
async function findDay({ month, price, side, from, isUs, load }) {
  const first = month + "-01", last = addDays(addDays(first, 31).slice(0, 7) + "-01", -1), max = maxDayPage(isUs);
  const a = dayPageOf(last < from ? last : from, from, isUs), b = dayPageOf(first, from, isUs), mid = dayPageOf(month + "-15", from, isUs);
  const order = [...new Set([mid, a, b, b + 1, a - 1])].filter(p => p >= 1 && p <= max).slice(0, 4);
  const key = side === "low" ? "low" : "high", want = toNum(price);
  let read = 0, best = null;
  for (const p of order) {
    read++;
    for (const r of await load(p)) {
      const n = toNum(r[key]);
      if (r.date.slice(0, 7) !== month || n == null) continue;
      if (n === want) return { found: { date: r.date, price: r[key] }, best: null, read };
      if (!best || (key === "low" ? n < toNum(best.price) : n > toNum(best.price))) best = { date: r.date, price: r[key] };
    }
  }
  return { found: null, best, read };
}
// 日足1ページ目（rows）より前の日付の株価。逆算したページ → 隣の順に、見つかったら止める（決算分析で、前の決算を取り直すときだけ動く）
async function olderDays(dates, rows, { isUs, load }) {
  const out = [], from = rows[0].date, oldest = rows[rows.length - 1].date, max = maxDayPage(isUs), seen = {};
  for (const ymd of dates) {
    if (ymd >= oldest || out.some(r => r.date === ymd)) continue;
    const c = dayPageOf(ymd, from, isUs);
    for (const p of [c, c + 1, c - 1].filter(p => p >= 2 && p <= max)) {
      const got = seen[p] || (seen[p] = await load(p)), hit = got.find(r => r.date === ymd);
      if (hit) { out.push(hit); break; }
    }
  }
  return out;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const code = (url.searchParams.get("code") || "").trim();
  const market = (url.searchParams.get("market") || "jp").trim();

  const cors = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
  };
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: cors });

  if (!code) return json({ ok: false, reason: "証券コードが指定されていません" }, 400);
  const isUs = market === "us";

  // 日足を何ページ取得するか（1ページ≒30営業日）。?pages= で上書き可（最大24 ≒ 約2.5年）。
  const PAGES = Math.min(24, Math.max(1, parseInt(url.searchParams.get("pages") || "6", 10) || 6));

  try {
    // 国内株 / 米国株でURL・パーサを切り替え
    const topUrl = isUs
      ? `https://us.kabutan.jp/stocks/${encodeURIComponent(code)}`
      : `https://kabutan.jp/stock/?code=${encodeURIComponent(code)}`;
    const kabukaUrl = isUs
      ? p => `https://us.kabutan.jp/stocks/${encodeURIComponent(code)}/historical_prices/daily?page=${p}`
      : p => `https://kabutan.jp/stock/kabuka?code=${encodeURIComponent(code)}&ashi=day&page=${p}`;
    const parseTop    = isUs ? parseTopPageUs : parseTopPage;
    const parseDaily  = isUs ? parseKabukaUs  : parseKabuka;

    // トップページ（指標）＋日足の複数ページを並列取得
    // 少ない読み方（株価分析）
    if (url.searchParams.get("find")) {
      const q = url.searchParams, month = q.get("find"), from = q.get("from") || "";
      if (!/^\d{4}-\d{2}$/.test(month) || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return json({ ok: false, reason: "日付の指定が正しくありません" }, 400);
      const f = await findDay({ month, from, price: q.get("price"), side: q.get("side"), isUs, load: async p => parseDaily(await fetchHtml(kabukaUrl(p))).rows });
      return json({ ok: true, ...f });
    }
    // 決算分析：トップと日足1ページ目だけ。決算前後の日（dates）が1ページ目より前のときだけ、その日のページを足す
    if (url.searchParams.get("lite") === "2") {
      const [topHtml, dayHtml] = await Promise.all([fetchHtml(topUrl), fetchHtml(kabukaUrl(1))]);
      const top = parseTop(topHtml), rows = parseDaily(dayHtml).rows.sort((a, b) => (a.date < b.date ? 1 : -1)), w52 = parse52w(dayHtml);
      if (!rows.length) return json({ ok: false, reason: "株探ページからデータを取得できませんでした（コードをご確認ください）" });
      const dates = (url.searchParams.get("dates") || "").split(",").filter(x => /^\d{4}-\d{2}-\d{2}$/.test(x)).slice(0, 2);
      const older = await olderDays(dates, rows, { isUs, load: async p => parseDaily(await fetchHtml(kabukaUrl(p))).rows });
      const row = r => (r ? { date: r.date, close: r.close, volume: r.volume } : null), nc = s => String(s || "").replace(/,/g, "");
      return json({
        ok: true, lite: true, code,
        name: top.name || "", per: top.per || "", psr: top.psr || "", pbr: top.pbr || "", yield: top.yield || "",
        marketCap: top.marketCap || "", business: top.business || "", pts: top.pts || null,
        current: row(rows[0]), prev: row(rows[1]), high: w52.high, low: w52.low, w52,
        days: [...rows, ...older].map(row),
        recent: rows.filter(r => r.close).map(r => [r.date, nc(r.open), nc(r.high), nc(r.low), nc(r.close), nc(r.volume)].join(",")).join(";"),
        source: { top: topUrl, kabuka: kabukaUrl(1) },
      });
    }
    if (url.searchParams.get("lite") === "1") {
      const monthUrl = isUs
        ? `https://us.kabutan.jp/stocks/${encodeURIComponent(code)}/historical_prices/monthly`
        : `https://kabutan.jp/stock/kabuka?code=${encodeURIComponent(code)}&ashi=mon&page=1`;
      // 月足は1ページ約30か月。国内は日足が約15か月分なので1ページ、米国は約3年分なので2ページ
      const [topHtml, dayHtml, monHtml, monHtml2] = await Promise.all([fetchHtml(topUrl), fetchHtml(kabukaUrl(1)), fetchHtml(monthUrl).catch(() => ""), isUs ? fetchHtml(monthUrl + "?page=2").catch(() => "") : ""]);
      const top = parseTop(topHtml), rows = parseDaily(dayHtml).rows.sort((a, b) => (a.date < b.date ? 1 : -1));
      if (!rows.length) return json({ ok: false, reason: "株探ページからデータを取得できませんでした（コードをご確認ください）" });
      const d1 = parse52w(dayHtml), m1 = parse52w(monHtml), w52 = { high: d1.high || m1.high, low: d1.low || m1.low };
      // 探す範囲は、日足が載っている所まで
      const oldest = addDays(rows[0].date, -Math.round(maxDayPage(isUs) * DAY_ROWS * 365 / (isUs ? 251 : 245)));
      const row = r => (r ? { date: r.date, close: r.close, volume: r.volume } : null);
      return json({
        ok: true, lite: true, code,
        name: top.name || "", per: top.per || "", psr: top.psr || "", pbr: top.pbr || "", yield: top.yield || "",
        marketCap: top.marketCap || "", business: top.business || "", pts: top.pts || null,
        current: row(rows[0]), prev: row(rows[1]),
        high: w52.high, low: w52.low, w52,
        older: olderMonths([...parseDaily(monHtml).rows, ...parseDaily(monHtml2).rows], w52, oldest),
        source: { top: topUrl, kabuka: kabukaUrl(1), month: monthUrl },
      });
    }

    const pageNums = Array.from({ length: PAGES }, (_, i) => i + 1);
    const [topHtml, ...kabHtmls] = await Promise.all([
      fetchHtml(topUrl),
      ...pageNums.map(p => fetchHtml(kabukaUrl(p)).catch(() => "")),
    ]);

    const top = parseTop(topHtml);

    // 全ページの日足行を結合し、日付で重複排除して降順に整列
    const byDate = new Map();
    for (const html of kabHtmls) {
      for (const r of parseDaily(html).rows) {
        if (r.date && !byDate.has(r.date)) byDate.set(r.date, r);
      }
    }
    const rows = Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? 1 : -1));

    if (!rows.length && !top.name) {
      return json({ ok: false, reason: "株探ページからデータを取得できませんでした（コードをご確認ください）" });
    }

    const current = rows[0] ? { date: rows[0].date, close: rows[0].close, volume: rows[0].volume } : null;
    const prev    = rows[1] ? { date: rows[1].date, close: rows[1].close, volume: rows[1].volume } : null;

    // 取得範囲内の高値（＋その日付）＝期間・基準比較の基準候補
    let high = null;
    for (const r of rows) {
      const n = toNum(r.high);
      if (n != null && (!high || n > high._n)) high = { date: r.date, price: r.high, _n: n };
    }
    if (high) delete high._n;

    // 取得範囲内の安値（＋その日付）＝上昇銘柄の基準候補（株価分析ツールが使用）
    let low = null;
    for (const r of rows) {
      const n = toNum(r.low);
      if (n != null && (!low || n < low._n)) low = { date: r.date, price: r.low, _n: n };
    }
    if (low) delete low._n;

    // 日付→株価ルックアップ用（終値・出来高）
    const days = rows.map(r => ({ date: r.date, close: r.close, volume: r.volume }));

    // CHART_DATA 用の文字列「YYYY-MM-DD,始値,高値,安値,終値,出来高;」（カンマ無しの数値）
    const nc = s => String(s || "").replace(/,/g, "");
    const chartData = rows
      .filter(r => r.date && r.close)
      .map(r => `${r.date},${nc(r.open)},${nc(r.high)},${nc(r.low)},${nc(r.close)},${nc(r.volume)}`)
      .join(";");

    return json({
      ok: true,
      code,
      name: top.name || "",
      per: top.per || "",
      psr: top.psr || "",
      pbr: top.pbr || "",
      yield: top.yield || "",
      marketCap: top.marketCap || "",
      business: top.business || "",
      pts: top.pts || null,
      current,
      prev,
      high,
      low,
      days,
      chartData,
      range: rows.length ? { newest: rows[0].date, oldest: rows[rows.length - 1].date, pages: PAGES } : null,
      source: { top: topUrl, kabuka: kabukaUrl(1) },
    });
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    // 株探にこのコードのページが無い（コード違い・国内／米国の選び違い・上場前や上場廃止）
    if (msg === "HTTP 404") {
      return json({ ok: false, reason: `株探に「${code}」のページが見つかりませんでした（${isUs ? "米国株" : "国内株"}で探しました）。\nコードが正しいか、国内／米国の選び方が合っているかを確かめてください。` });
    }
    return json({ ok: false, reason: msg });
  }
}
