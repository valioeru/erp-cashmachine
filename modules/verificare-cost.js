"use strict";
// Procurement → Verificare cost de achiziție (lib/verificare-cost.js).
const db = require("../lib/db");
const VC = require("../lib/verificare-cost");
const { esc, layout, subnavProcurement } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const CALE = "/procurement/verificare-cost";
const nr = (v) => Number(v) || 0;
const pret = (v, z) => (v === null || v === undefined ? "—" : nr(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: z == null ? 4 : z }));
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };
const zileInUrma = (k) => new Date(Date.now() - k * 86400000).toISOString().slice(0, 10);

async function citeste({ deLa, cauta }) {
  const CF = require("./comenzi-furnizor");
  const args = [deLa];
  let filtru = "";
  if (cauta) { filtru = " AND (l.denumire ILIKE ? OR COALESCE(p.nume, '') ILIKE ? OR COALESCE(c.numar, '') ILIKE ?)"; args.push(`%${cauta}%`, `%${cauta}%`, `%${cauta}%`); }
  const linii = await db
    .prepare(
      `SELECT l.id, l.comanda_id, l.produs_id, l.denumire, l.cantitate, l.um, l.pret_unitar,
              c.numar, c.data, c.moneda, c.curs, c.curs_eur, c.status, c.furnizor_id, COALESCE(p.nume, '—') AS furnizor,
              COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod
         FROM comenzi_furnizor_linii l
         JOIN comenzi_furnizor c ON c.id = l.comanda_id
         LEFT JOIN parteneri p ON p.id = c.furnizor_id
         LEFT JOIN produse pr ON pr.id = l.produs_id
        WHERE c.status <> 'anulata' AND l.pret_unitar IS NOT NULL AND l.pret_unitar > 0 AND COALESCE(c.data, '') >= ?${filtru}
        ORDER BY c.data DESC, c.id DESC, l.id
        LIMIT 1500`
    )
    .all(...args)
    .catch((e) => { console.error("[verificare-cost] liniile:", e.message); return []; });
  if (!linii.length) return [];
  // Cursul fiecărei comenzi, o dată.
  const cursuri = new Map();
  for (const l of linii) {
    if (cursuri.has(l.comanda_id)) continue;
    let curs = String(l.moneda || "RON").toUpperCase() === "RON" ? 1 : nr(l.curs) > 0 ? nr(l.curs) : null;
    if (!curs && typeof CF.cursulEfectiv === "function") curs = (await CF.cursulEfectiv({ moneda: l.moneda, data: l.data, curs: l.curs, curs_eur: l.curs_eur }).catch(() => ({}))).curs || null;
    cursuri.set(l.comanda_id, curs);
  }
  for (const l of linii) l.curs = cursuri.get(l.comanda_id);
  const idLinii = linii.map((l) => Number(l.id));
  const semne = idLinii.map(() => "?").join(",");
  const receptii = await db
    .prepare(
      `SELECT rl.comanda_furnizor_linie_id, rl.receptie_id, r.numar AS receptie_numar, COALESCE(rl.cantitate_primita, rl.cantitate_asteptata) AS cantitate, rl.pret_unitar AS pret
         FROM receptii_linii rl JOIN receptii r ON r.id = rl.receptie_id
        WHERE r.stare <> 'anulata' AND rl.comanda_furnizor_linie_id IN (${semne})`
    )
    .all(...idLinii)
    .catch(() => []);
  const paleti = await db
    .prepare(
      `SELECT rl.comanda_furnizor_linie_id, COALESCE(p.cantitate_intrare, p.cantitate) AS cantitate, p.pret_unitar AS pret
         FROM ct_paleti p JOIN receptii_linii rl ON rl.id = p.receptie_linie_id
        WHERE rl.comanda_furnizor_linie_id IN (${semne}) AND p.pret_unitar > 0`
    )
    .all(...idLinii)
    .catch(() => []);
  const furnizori = [...new Set(linii.map((l) => Number(l.furnizor_id)).filter(Boolean))];
  const produse = [...new Set(linii.map((l) => Number(l.produs_id)).filter(Boolean))];
  const facturi = furnizori.length && produse.length
    ? await db
        .prepare(
          `SELECT f.id AS factura_id, COALESCE(NULLIF(f.document_extern, ''), TRIM(COALESCE(f.serie, '') || ' ' || COALESCE(CAST(f.numar AS TEXT), ''))) AS numar,
                  f.data_emiterii, f.partener_id, COALESCE(NULLIF(f.moneda, ''), 'RON') AS moneda, fl.produs_id, fl.cantitate, fl.pret_unitar AS pret
             FROM facturi_linii fl JOIN facturi f ON f.id = fl.factura_id
            WHERE f.directie = 'achizitie' AND COALESCE(f.activ, 1) = 1 AND f.status NOT IN ('anulata', 'ciorna')
              AND f.partener_id IN (${furnizori.map(() => "?").join(",")}) AND fl.produs_id IN (${produse.map(() => "?").join(",")})
              AND fl.pret_unitar > 0 AND COALESCE(f.data_emiterii, '') >= ?`
        )
        .all(...furnizori, ...produse, deLa)
        .catch((e) => { console.error("[verificare-cost] facturile:", e.message); return []; })
    : [];
  return linii.map((l) => VC.rand(l, receptii, paleti, facturi));
}

function register(router) {
  router.get(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const luni = [3, 6, 12, 24].includes(Number(q.luni)) ? Number(q.luni) : 6;
    const cauta = String(q.q || "").trim().slice(0, 80);
    const arata = ["diferente", "toate", "neverificate"].includes(String(q.arata)) ? String(q.arata) : "diferente";
    const toate = await citeste({ deLa: zileInUrma(luni * 30.5), cauta });
    const z = VC.rezumat(toate);
    const randuri = toate.filter((r) => (arata === "toate" ? true : arata === "neverificate" ? !r.verificat : r.stare === "diferenta"));
    const dif = (d, moneda) =>
      !d ? "" : `<div class="mic" style="color:${d.rosu ? "var(--danger,#b91c1c)" : "var(--text-muted)"};font-weight:${d.rosu ? 700 : 400}">${d.lei > 0 ? "+" : ""}${pret(d.lei)} ${esc(moneda || "lei")} (${d.pct > 0 ? "+" : ""}${String(d.pct).replace(".", ",")}%)</div>`;
    const celula = (v, d, moneda, sub) => (v === null || v === undefined ? '<span style="color:var(--text-muted)">—</span>' : `<b${d && d.rosu ? ' style="color:var(--danger,#b91c1c)"' : ""}>${pret(v)}</b> ${esc(moneda || "lei")}${dif(d, moneda)}${sub || ""}`);
    const link = (p) => `${CALE}?${new URLSearchParams(Object.assign({ luni: String(luni), arata, q: cauta }, p)).toString()}`;
    const tabel = randuri.length
      ? `<div class="tabel-scroll"><table class="table" data-vc-tabel>
          <thead><tr><th>Comanda</th><th>Produs</th><th>Cantitate</th><th>Preț comandat</th><th>La recepție</th><th>Pe paleți (în stoc)</th><th>Pe factură</th><th>Diferență totală</th></tr></thead>
          <tbody>${randuri
            .map((r) => {
              const l = r.linie;
              return `<tr data-vc-stare="${r.stare}"${r.rosu ? ' style="background:#fdf0ee"' : ""}>
                <td><a href="/procurement/comenzi/${l.comanda_id}">${esc(l.numar || "#" + l.comanda_id)}</a><div class="mic" style="color:var(--text-muted)">${dataRo(l.data)} · ${esc(l.furnizor)}</div></td>
                <td style="white-space:normal;min-width:200px">${l.cod ? `<span class="badge gri">${esc(l.cod)}</span> ` : ""}${esc(l.denumire)}${l.produs_id ? "" : ' <span class="badge galben" title="Linia nu e legată de un produs din nomenclator, deci nu poate fi căutată pe facturi">fără produs</span>'}</td>
                <td>${pret(l.cantitate, 3)} ${esc(l.um || "")}</td>
                <td><b>${pret(l.pret_unitar)}</b> ${esc(l.moneda || "RON")}${String(l.moneda || "RON") !== "RON" ? `<div class="mic" style="color:var(--text-muted)">${r.comandatLei === null ? "fără curs" : pret(r.comandatLei) + " lei"}</div>` : ""}</td>
                <td>${celula(r.receptie, r.dRec, "lei", r.receptii.length ? `<div class="mic">${[...new Map(r.receptii.map((x) => [x.receptie_id, x])).values()].map((x) => `<a href="/depozit/receptie/${x.receptie_id}">${esc(x.receptie_numar || "#" + x.receptie_id)}</a>`).join(", ")}</div>` : "")}</td>
                <td>${celula(r.palet, r.dPal, "lei")}</td>
                <td>${celula(r.factura, r.dFac, r.facturaMoneda === "RON" ? "lei" : r.facturaMoneda, r.facturi.length ? `<div class="mic">${r.facturi.map((f) => `<a href="/facturi/${f.factura_id}">${esc(f.numar || "#" + f.factura_id)}</a> ${dataRo(f.data_emiterii)}`).join(", ")}</div>` : "")}</td>
                <td>${r.rosu && r.valoareDiferenta ? `<b style="color:var(--danger,#b91c1c)">${r.valoareDiferenta > 0 ? "+" : ""}${pret(r.valoareDiferenta, 2)} lei</b>` : r.stare === "ok" ? '<span class="badge verde">la fel</span>' : r.stare === "fara_curs" ? '<span class="badge galben">fără curs</span>' : '<span class="badge gri">nimic de comparat</span>'}</td>
              </tr>`;
            })
            .join("")}</tbody></table></div>`
      : `<p data-vc-nimic>${arata === "diferente" ? "Nicio diferență de preț în perioada aleasă." : "Nicio linie de arătat."}</p>`;
    const body = `
      ${subnavProcurement(CALE, ctx.user)}
      <h1 style="margin:6px 0 4px">Verificare cost de achiziție</h1>
      <p style="max-width:900px;color:var(--text-muted)">Prețul din comanda către furnizor, pus lângă prețul cu care marfa a fost recepționată, prețul de pe paleți (cu care a intrat în stoc) și prețul de pe factura de achiziție a aceluiași furnizor, pentru același produs. Cu roșu: diferențele de peste ${VC.PRAG_PCT}% față de comandă.</p>
      <form method="get" action="${CALE}" class="toolbar" style="flex-wrap:wrap;gap:8px">
        <input name="q" value="${esc(cauta)}" placeholder="furnizor, produs sau număr de comandă" style="min-width:260px">
        <select name="luni">${[3, 6, 12, 24].map((k) => `<option value="${k}"${k === luni ? " selected" : ""}>ultimele ${k} luni</option>`).join("")}</select>
        <select name="arata"><option value="diferente"${arata === "diferente" ? " selected" : ""}>doar diferențele</option><option value="toate"${arata === "toate" ? " selected" : ""}>toate liniile</option><option value="neverificate"${arata === "neverificate" ? " selected" : ""}>fără recepție și fără factură</option></select>
        <button class="btn" type="submit">Arată</button>
      </form>
      <div style="display:flex;flex-wrap:wrap;gap:10px;margin:10px 0 14px" data-vc-rezumat>
        <a class="detail-box" style="text-decoration:none;min-width:150px" href="${link({ arata: "toate" })}"><div class="mic">Linii cu preț comandat</div><strong style="font-size:20px">${z.linii}</strong></a>
        <a class="detail-box" style="text-decoration:none;min-width:150px;border-left:5px solid var(--danger,#b91c1c)" href="${link({ arata: "diferente" })}"><div class="mic">Cu diferență de preț</div><strong style="font-size:20px;color:var(--danger,#b91c1c)" data-vc-diferente>${z.diferente}</strong></a>
        <div class="detail-box" style="min-width:150px"><div class="mic">La fel ca în comandă</div><strong style="font-size:20px">${z.ok}</strong></div>
        <a class="detail-box" style="text-decoration:none;min-width:150px" href="${link({ arata: "neverificate" })}"><div class="mic">Nimic de comparat încă</div><strong style="font-size:20px">${z.neverificate}</strong></a>
        <div class="detail-box" style="min-width:190px"><div class="mic">Plătit în plus / în minus față de comenzi</div><strong style="font-size:16px"><span style="color:var(--danger,#b91c1c)">+${pret(z.plus, 2)}</span> / ${pret(z.minus, 2)} lei</strong></div>
      </div>
      ${tabel}
      <p class="mic" style="max-width:900px;color:var(--text-muted);margin-top:12px">Factura se caută după furnizor și produs, emisă în cel mult ${VC.ZILE_FACTURA} de zile după comandă (cele mai apropiate, cel mult trei, în medie). Liniile fără produs din nomenclator nu pot fi găsite pe facturi. Comanda în valută se compară în lei la cursul ei (sau BNR din ziua comenzii); dacă și factura e în aceeași valută, se compară în valuta aceea. „Diferență totală” = diferența pe unitate × cantitatea comandată.</p>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Verificare cost de achiziție", active: "/procurement", body }));
  });
}

module.exports = { register, citeste };
