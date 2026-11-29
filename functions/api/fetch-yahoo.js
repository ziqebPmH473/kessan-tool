// ============================================================
// CF Pages Function: /api/fetch-yahoo?symbol=000660.KS&months=6
// 日本・米国以外の市場（韓国・台湾・香港・欧州 など）の日足の終値を、Yahoo Finance のチャートのデータから取る。
// ・ランキング動画で、株探（日米だけ）で取れない会社の株価チャートに使う（2026-11-29）
// ・正式に公開された API ではないので、取れなくなることがある。取れなければ ok:false を返し、画面は「株価なし」で続ける
// ・終値（close）は株式分割を調整した値（配当は調整しない）
// ============================================================

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
  });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const symbol = (url.searchParams.get("symbol") || "").trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,20}$/.test(symbol)) return json({ ok: false, reason: "シンボルの形が違います（例：000660.KS）" }, 400);
  const months = Math.min(24, Math.max(1, parseInt(url.searchParams.get("months") || "6", 10) || 6));
  const range = months <= 6 ? "6mo" : months <= 12 ? "1y" : "2y";
  try {
    let data = null, last = "";
    for (const host of ["query1", "query2"]) {
      const res = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d&includePrePost=false`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
      });
      if (res.ok) { data = await res.json(); break; }
      last = `HTTP ${res.status}`;
    }
    if (!data) return json({ ok: false, reason: `取得できませんでした（${last}）` });
    const r = data && data.chart && data.chart.result && data.chart.result[0];
    if (!r || !Array.isArray(r.timestamp)) return json({ ok: false, reason: (data.chart && data.chart.error && data.chart.error.description) || "日足がありません" });
    const meta = r.meta || {};
    const off = typeof meta.gmtoffset === "number" ? meta.gmtoffset : 0;   // 取引所の時差（秒）。日付は現地の日付にする
    const closes = (r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].close) || [];
    const days = [];
    r.timestamp.forEach((t, i) => {
      const c = closes[i];
      if (typeof c !== "number" || !(c > 0)) return;   // 休場・欠けた日は入れない（0 にしない）
      days.push({ date: new Date((t + off) * 1000).toISOString().slice(0, 10), close: Math.round(c * 100) / 100 });
    });
    return json({ ok: true, symbol, name: meta.longName || meta.shortName || "", currency: meta.currency || "", exchange: meta.fullExchangeName || meta.exchangeName || "", days });
  } catch (e) {
    return json({ ok: false, reason: String((e && e.message) || e) });
  }
}
