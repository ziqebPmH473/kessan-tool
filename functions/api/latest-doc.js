// ============================================================
// CF Pages Function: /api/latest-doc?market=jp&code=7203 ／ ?market=us&code=AAPL
// 決算分析の「📥 決算資料を取得」：その会社の最新の決算資料の URL を探す（中身は /api/fetch-doc で取る）。2026-12-15
// ・日本株：株探の開示一覧（kabutan.jp/stock/news?nmode=3）から、いちばん新しい「決算短信」と、同じ日の決算説明資料。
//   PDF は株探の置き場（tdnet-pdf.kabutan.jp）を指す。TDnet は1か月で消えるが、こちらは古いものも残っている
// ・米国株：SEC（EDGAR）。ティッカー → CIK（efts の検索）→ 提出一覧（data.sec.gov）から、決算の 8-K（Item 2.02）。
//   提出物の一覧（www.sec.gov/Archives）から Exhibit 99.1／99.2 を探す。www.sec.gov は名乗り（会社名とメール）の無い
//   自動の取得を断る（HTTP 403）。環境変数 SEC_UA があればそれで名乗る。断られたら 8-K の一覧ページを links で返す
// ・AI は使わない（探して返すだけ）
// ============================================================

const UA_WEB = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";
const UA_BOT = "Mozilla/5.0 (compatible; IR-document-reader/1.0)";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
  });
}
const strip = s => String(s || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const ymd = s => s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);

// ---- 日本株 ----
const RE_TANSHIN = /決算短信/;
const RE_SETSUMEI = /(決算|四半期|中間期?).*(説明|プレゼンテーション|補足)|説明会資料|決算概要/;
async function latestJp(code) {
  for (let page = 1; page <= 5; page++) {
    const res = await fetch(`https://kabutan.jp/stock/news?code=${encodeURIComponent(code)}&nmode=3&page=${page}`,
      { headers: { "User-Agent": UA_WEB, "Accept-Language": "ja,en;q=0.9" } });
    if (!res.ok) throw new Error(`株探の開示一覧を開けませんでした（HTTP ${res.status}）`);
    const html = await res.text();
    const rows = [];
    const re = /href="https:\/\/kabutan\.jp\/disclosures\/pdf\/(\d{8})\/(\d+)\/"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html))) rows.push({ date: m[1], id: m[2], title: strip(m[3]) });
    if (!rows.length) break;
    // 英語版・訂正は外す（日本語の短信を読む）
    const ja = rows.filter(r => /[ぁ-んァ-ヶ一-龠]/.test(r.title) && !/訂正/.test(r.title));
    const t = ja.find(r => RE_TANSHIN.test(r.title));
    if (!t) continue;
    const pick = [t].concat(ja.filter(r => r !== t && r.date === t.date && !RE_TANSHIN.test(r.title) && RE_SETSUMEI.test(r.title)));
    return {
      docs: pick.map(r => ({
        kind: r === t ? "決算短信" : "決算説明資料",
        title: r.title,
        date: ymd(r.date),
        url: `https://tdnet-pdf.kabutan.jp/${r.date}/${r.id}.pdf`,
        page: `https://kabutan.jp/disclosures/pdf/${r.date}/${r.id}/`,
      })),
    };
  }
  return { docs: [], note: "株探の開示一覧に決算短信が見つかりませんでした" };
}

// ---- 米国株 ----
async function latestUs(ticker, secUa) {
  const T = ticker.toUpperCase();
  const s = await fetch(`https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(T)}`, { headers: { "User-Agent": secUa } });
  if (!s.ok) throw new Error(`SEC でティッカーを探せませんでした（HTTP ${s.status}）`);
  const hits = ((await s.json()).hits || {}).hits || [];
  const hit = hits.find(h => String((h._source || {}).tickers || "").split(/[,\s]+/).map(x => x.toUpperCase()).includes(T));
  if (!hit) return { docs: [], note: `SEC に ${T} の会社が見つかりませんでした（米国以外の会社は SEC に決算を出していないことがあります）` };
  const cik = String(hit._id).replace(/^0+/, "");
  const sub = await fetch(`https://data.sec.gov/submissions/CIK${cik.padStart(10, "0")}.json`, { headers: { "User-Agent": secUa } });
  if (!sub.ok) throw new Error(`SEC の提出一覧を開けませんでした（HTTP ${sub.status}）`);
  const r = ((await sub.json()).filings || {}).recent || {};
  let i = -1;
  for (let k = 0; k < (r.form || []).length; k++) if (/^8-K/.test(r.form[k]) && /2\.02/.test(r.items[k] || "")) { i = k; break; }
  if (i < 0) return { docs: [], note: "決算の 8-K（Item 2.02）が見つかりませんでした（米国以外の会社は 6-K で出すことがあります）" };
  const acc = r.accessionNumber[i].replace(/-/g, "");
  const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/`;
  const date = r.filingDate[i];
  const indexUrl = `${base}${r.accessionNumber[i]}-index.html`;
  const indexPage = { kind: "8-K の一覧", title: `8-K（${date}）`, date, url: indexUrl };
  // 提出物の一覧ページの表（Document と Type）から EX-99.x を拾う。ファイル名は会社ごとにばらばら（q3fy27pr.htm など）
  const idx = await fetch(indexUrl, { headers: { "User-Agent": secUa } });
  if (!idx.ok) return { docs: [], links: [indexPage], note: `SEC が自動の取得を断りました（HTTP ${idx.status}）` };
  const html = await idx.text();
  const docs = [];
  const re = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = re.exec(html))) {
    const href = (m[1].match(/href="(\/Archives\/[^"]+\.(?:htm|html|pdf))"/i) || [])[1];
    const n = (strip(m[1]).match(/EX-99\.(\d+)/i) || [])[1];
    if (href && n && Number(n) <= 3) docs.push({ kind: "Exhibit 99." + n, title: href.split("/").pop(), date, url: "https://www.sec.gov" + href, n: Number(n) });
  }
  docs.sort((a, b) => a.n - b.n).forEach(d => delete d.n);
  return docs.length ? { docs, links: [indexPage] } : { docs: [], links: [indexPage], note: "8-K に Exhibit 99 が見つかりませんでした" };
}

export async function onRequestGet(context) {
  const q = new URL(context.request.url).searchParams;
  const market = q.get("market") === "us" ? "us" : "jp";
  const code = String(q.get("code") || "").trim();
  if (!/^[0-9A-Za-z.\-]{1,10}$/.test(code)) return json({ ok: false, reason: "コード（ティッカー）を入れてください" }, 400);
  try {
    const r = market === "jp" ? await latestJp(code) : await latestUs(code, (context.env && context.env.SEC_UA) || UA_BOT);
    return json({ ok: true, market, code, docs: r.docs || [], links: r.links || [], note: r.note || "" });
  } catch (e) {
    return json({ ok: false, reason: String((e && e.message) || e) });
  }
}
