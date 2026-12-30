// ============================================================
// CF Pages Function: /api/meigara … 東証の銘柄一覧（data_j。コード → 銘柄名）。全PJ・全端末で共通の1つ
//   東証ツール（stock-slide-generator）の /api/meigara-dict と同じ考え方。R2（MEDIA）の common/meigara.json に置く。
//   GET … { ok, dict, meta }。取り込んだものが無い・読めないときは、同梱の assets/meigara.json
//   PUT … { dict, meta } で置き換える（1000件未満は受け付けない）
// ============================================================
const KEY = "common/meigara.json";
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

export async function onRequestGet({ request, env }) {
  try {
    const o = env.MEDIA && await env.MEDIA.get(KEY);
    if (o) { const d = JSON.parse(await o.text()); if (d && d.dict) return json({ ok: true, dict: d.dict, meta: d.meta || {} }); }
  } catch (e) { /* 同梱の一覧を使う */ }
  try {
    const d = await (await env.ASSETS.fetch(new URL("/assets/meigara.json", request.url))).json();
    return json({ ok: true, dict: d.dict, meta: d.meta });
  } catch (e) { return json({ ok: false, error: "銘柄一覧を読めませんでした" }, 500); }
}

export async function onRequestPut({ request, env }) {
  if (!env.MEDIA) return json({ ok: false, error: "保存先（R2）が紐づいていません" }, 503);
  let p; try { p = await request.json(); } catch (e) { return json({ ok: false, error: "中身が JSON ではありません" }, 400); }
  const dict = {}; let count = 0;
  for (const [k, v] of Object.entries((p && typeof p.dict === "object" && p.dict) || {})) {
    const code = String(k).trim(), name = String(v || "").trim().slice(0, 100);
    if (!/^[0-9A-Z]{4,5}$/.test(code) || !name) continue;
    dict[code] = name; count++;
  }
  if (count < 1000) return json({ ok: false, error: `銘柄が少なすぎます（${count}件）` }, 400);
  const m = (p && p.meta) || {}, meta = { source: String(m.source || "").slice(0, 40), date: String(m.date || "").slice(0, 20), count, savedAt: new Date().toISOString() };
  try { await env.MEDIA.put(KEY, JSON.stringify({ dict, meta }), { httpMetadata: { contentType: "application/json" } }); }
  catch (e) { return json({ ok: false, error: String((e && e.message) || e) }, 500); }
  return json({ ok: true, meta });
}
