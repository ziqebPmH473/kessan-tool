// ============================================================
// CF Pages Function: /api/fetch-doc?url=https://www.sec.gov/Archives/edgar/data/…/ex99-1.htm
// 決算資料の URL から中身を取り、AI に渡せる形にする（ランキングの決算資料。2026-11-29）。
// ・8-K の Exhibit 99.1 などの HTML は、ブラウザの印刷 → PDF だと全ページにならないことがあるため、URL から直接取る
// ・HTML は文字にする（表は行ごとに「｜」区切り）。PDF はそのまま base64 で返す
// ・https だけ。大きすぎるもの（8MB 超）は断る
// ============================================================

// SEC（EDGAR）は、ブラウザのふりをした名乗りを断る（HTTP 403）。自動で取りに行くことがわかる名乗りにする（個人の連絡先は入れない）
const UA = "Mozilla/5.0 (compatible; IR-document-reader/1.0)";
const MAX = 8 * 1024 * 1024;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
  });
}

const ENT = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "・", hellip: "…" };
function decode(s) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** HTML → 文字。表は行ごとに「項目｜数字｜数字」（マスの中の段落で改行しない。「$」「)」「%」が別のマスでも1つに）。隠れた部分（iXBRL の見出し）は外す */
function htmlToText(html) {
  let s = html.replace(/<(script|style|head|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<ix:header[\s\S]*?<\/ix:header>/gi, " ");
  s = s.replace(/<tr[\s>][\s\S]*?<\/tr>/gi, (tr) => {
    const cells = [];
    for (const m of tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)) {
      const v = decode(m[1].replace(/<[^>]+>/g, " ")).replace(/[\s\u00a0]+/g, " ").trim();
      if (!v) continue;
      if (/^[)%]+$/.test(v) && cells.length) { cells[cells.length - 1] += v; continue; }
      if (cells.length && /^[$€¥￥]$/.test(cells[cells.length - 1])) { cells[cells.length - 1] += v; continue; }
      cells.push(v);
    }
    return "\n" + cells.join(" ｜ ") + "\n";
  });
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|li|table|section)>/gi, "\n");
  s = decode(s.replace(/<[^>]+>/g, " "));
  return s.split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim()).filter(Boolean).join("\n");
}

function b64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function onRequestGet(context) {
  const u = new URL(context.request.url).searchParams.get("url") || "";
  let target;
  try { target = new URL(u); } catch { return json({ ok: false, reason: "URL の形が違います" }, 400); }
  if (target.protocol !== "https:") return json({ ok: false, reason: "https の URL だけ取れます" }, 400);
  try {
    const res = await fetch(target.toString(), { headers: { "User-Agent": UA, Accept: "text/html,application/pdf,*/*;q=0.8", "Accept-Language": "en,ja;q=0.8" }, redirect: "follow" });
    if (!res.ok) return json({ ok: false, reason: `取得できませんでした（HTTP ${res.status}）` });
    const type = (res.headers.get("content-type") || "").toLowerCase();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX) return json({ ok: false, reason: "資料が大きすぎます（8MB まで）" });
    const name = decodeURIComponent(target.pathname.split("/").pop() || target.hostname);
    if (type.includes("pdf") || /\.pdf$/i.test(target.pathname)) return json({ ok: true, name, mimeType: "application/pdf", size: buf.length, data: b64(buf) });
    const text = htmlToText(new TextDecoder("utf-8").decode(buf));
    if (text.length < 200) return json({ ok: false, reason: "中身の文字がほとんどありません（ログインが要るページか、PDF の URL を入れてください）" });
    const bytes = new TextEncoder().encode(`出典：${target.toString()}\n\n${text}`);
    return json({ ok: true, name: name.replace(/\.(htm|html)$/i, "") + ".txt", mimeType: "text/plain", size: bytes.length, data: b64(bytes), chars: text.length });
  } catch (e) {
    return json({ ok: false, reason: String((e && e.message) || e) });
  }
}
