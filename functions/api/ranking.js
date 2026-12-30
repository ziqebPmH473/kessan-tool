// ============================================================
// CF Pages Function: /api/ranking?period=1w|1m|ytd&market=0|1|2|3
// 株探の「過去1週間・過去1ヵ月・今年」の株価上昇率／下落率ランキングから、上位10銘柄ずつを返す（個別分析まとめの銘柄選びの参考。日本株だけ）。
//   market：0＝全市場／1＝プライム／2＝スタンダード／3＝グロース
//   結果は Cloudflare のキャッシュに 30 分置く（?fresh=1 で読み直す）。外部取得は 1 回の実行で 2 回。
//   ページの作りが変わって読めないときは ok:false で理由を返す（空の表を「該当なし」と見せない）。
// ============================================================
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";
const TTL = 1800, TOP = 10;
// [上昇率, 下落率] の mode と、ページの題に入っているはずの言葉（別の表が返ってきたときに気づくため）
const PERIODS = { "1w": ["11_13", "11_14", "過去1週間"], "1m": ["11_17", "11_18", "過去1ヵ月"], ytd: ["11_19", "11_20", "今年"] };
const MARKETS = { "東Ｐ": "プライム", "東Ｓ": "スタンダード", "東Ｇ": "グロース" };

const json = (obj, status = 200, cache = false) => new Response(JSON.stringify(obj), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": cache ? `public, max-age=${TTL}` : "no-store" },
});
const txt = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const half = (s) => String(s || "").replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/　/g, " ").trim();
const num = (s) => { const n = parseFloat(txt(s).replace(/,/g, "").replace(/[−－]/g, "-")); return isFinite(n) ? n : null; };

export function parseRanking(html, word) {
  const title = txt((html.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
  if (!title.includes(word)) throw new Error("別のページが返ってきました（" + title.slice(0, 30) + "）");
  const table = (html.match(/<table class="stock_table[^"]*">([\s\S]*?)<\/table>/) || [])[1] || "";
  const list = [];
  for (const m of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const tr = m[1], code = (tr.match(/code=([0-9A-Z]{4})">\1<\/a>/) || [])[1];
    if (!code) continue;
    const td = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => x[1]);
    const mk = txt(td[1]), pct = num((tr.match(/<span class="(?:up|down)">([+\-−][\d.,]+)<\/span>\s*%/) || [])[1]);
    if (pct == null) continue;
    list.push({ rank: list.length + 1, code, name: half(txt((tr.match(/<th[^>]*>([\s\S]*?)<\/th>/) || [])[1])), market: MARKETS[mk] || half(mk), price: num(td[4]), base: num(td[6]), pct });
    if (list.length >= TOP) break;
  }
  if (!list.length) throw new Error("ランキングの表を読めませんでした");
  const d = html.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  return { list, date: d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : "" };
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url), period = url.searchParams.get("period") || "1w", market = url.searchParams.get("market") || "0";
  const p = Object.hasOwn(PERIODS, period) ? PERIODS[period] : null;
  if (!p || !/^[0-3]$/.test(market)) return json({ ok: false, error: "期間か市場の指定が違います" }, 400);
  const cache = caches.default, key = new Request(`https://kessan-cache.local/ranking/v1/${period}/${market}`);
  if (url.searchParams.get("fresh") !== "1") { const hit = await cache.match(key); if (hit) return hit; }
  try {
    const [up, down] = await Promise.all(p.slice(0, 2).map(async (mode) => {
      const res = await fetch(`https://kabutan.jp/warning/?mode=${mode}&market=${market}&capitalization=-1&dispmode=normal&stc=&stm=0&page=1`, { headers: { "User-Agent": UA, "Accept": "text/html,*/*;q=0.8", "Accept-Language": "ja,en;q=0.9" }, cf: { cacheTtl: 0 } });
      if (!res.ok) throw new Error("株探 HTTP " + res.status);
      return parseRanking(await res.text(), p[2]);
    }));
    const out = json({ ok: true, period, market, date: up.date || down.date, up: up.list, down: down.list, fetchedAt: new Date().toISOString() }, 200, true);
    context.waitUntil(cache.put(key, out.clone()));
    return out;
  } catch (e) { return json({ ok: false, error: String((e && e.message) || e) }, 502); }
}
