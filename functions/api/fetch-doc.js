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

// windows-1252（0x80〜0x9F の「€」「“」など）を自前の表で読む（TextDecoder の windows-1252 は環境によって latin1 と同じになる）
function cp1252(buf){const T="\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";let s="";const b=new Uint8Array(buf);for(let i=0;i<b.length;i++){const c=b[i];s+=c>=0x80&&c<0xa0?T[c-0x80]:String.fromCharCode(c);}return s;}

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
    // SEC は名乗り（会社名とメール）の無い自動の取得を断る。環境変数 SEC_UA があれば sec.gov にはそれで名乗る（/api/latest-doc と同じ。2026-12-15）
    const ua = (/(^|\.)sec\.gov$/i.test(target.hostname) && context.env && context.env.SEC_UA) || UA;
    const res = await fetch(target.toString(), { headers: { "User-Agent": ua, Accept: "text/html,application/pdf,*/*;q=0.8", "Accept-Language": "en,ja;q=0.8" }, redirect: "follow" });
    if (!res.ok) return json({ ok: false, reason: `取得できませんでした（HTTP ${res.status}）` });
    const type = (res.headers.get("content-type") || "").toLowerCase();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX) return json({ ok: false, reason: "資料が大きすぎます（8MB まで）" });
    const name = decodeURIComponent(target.pathname.split("/").pop() || target.hostname);
    if (type.includes("pdf") || /\.pdf$/i.test(target.pathname)) return json({ ok: true, name, mimeType: "application/pdf", size: buf.length, data: b64(buf) });
    // 文字コード：Content-Type → ページの meta → UTF-8（だめなら windows-1252。SEC の古い HTML で「€」が化けた）
    const head = new TextDecoder("latin1").decode(buf.slice(0, 4096));
    const cs = (type.match(/charset=([\w-]+)/) || head.match(/charset\s*=\s*["']?([\w-]+)/i) || [])[1];
    let html;
    try { html = cs && !/1252|8859-1|latin1|ascii/i.test(cs) ? new TextDecoder(cs).decode(buf) : new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { html = cp1252(buf); }
    const text = htmlToText(html);
    if (text.length < 200) return json({ ok: false, reason: "中身の文字がほとんどありません（ログインが要るページか、PDF の URL を入れてください）" });
    const bytes = new TextEncoder().encode(`出典：${target.toString()}\n\n${text}`);
    return json({ ok: true, name: name.replace(/\.(htm|html)$/i, "") + ".txt", mimeType: "text/plain", size: bytes.length, data: b64(bytes), chars: text.length });
  } catch (e) {
    return json({ ok: false, reason: String((e && e.message) || e) });
  }
}
