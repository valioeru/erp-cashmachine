"use strict";
// Livrat cu aviz și rămas de livrat, pe comandă.
//
// CE A CERUT VALI, 04.12.2026:
//   „Când se livrează pe bază de aviz parțial să se scadă din total comandă
//    și să se poată factura parțialul dacă se vrea. Rămâne însă vizibil și
//    livrarea parțială și diferența de livrat."
//
// CE FACE. Pe pagina comenzii, sub „Ieșit din depozit și facturabil", apare
// „Livrat cu aviz": pe fiecare produs cât s-a comandat, cât a plecat cu aviz,
// cât a rămas de livrat și cât e facturat; dedesubt, totalul comenzii, cât
// din el a plecat și cât a rămas (totalul scăzut cu ce s-a livrat); apoi
// avizele comenzii, fiecare cu ce a dus. Cât timp mai e ceva de livrat,
// comanda poartă pe ea „livrare parțială".
//
// FACTURAREA PARȚIALULUI. Butonul „Facturează ce s-a livrat" duce la întrebarea
// de la facturare (`/comenzi/:id/facturare`, lib/facturare-comenzi.js), unde
// se facturează ce a ieșit din depozit pe comandă și nu e încă facturat. Nu e
// obligatoriu: comanda poate aștepta să plece toată și să se factureze o dată.
//
// DE UNDE SE IAU CANTITĂȚILE. Din avizele NEANULATE legate de comandă
// (avize.comanda_id), pe produs. Un aviz poate duce părți din mai multe comenzi ale
// clientului (Vali, 16.12.2026): atunci fiecare rând își știe comanda
// (avize_linii.comanda_id) și se numără doar la ea; rândul fără comandă e al
// comenzii avizului, ca la avizele de dinainte. Avizul emis la ieșirea din depozit duce exact
// ce a ieșit din CT-Park. Avizul făcut de mână din comandă se numără și el ca
// livrat — marfa a plecat cu hârtia aia — dar el nu scoate nimic din CT-Park,
// deci nu face marfa facturabilă: regula „nu se facturează marfă nescoasă din
// depozit" rămâne cum e.
//
// UNITĂȚI. Ca la ieșiri: dacă avizul e în altă unitate decât comanda (kg pe
// aviz, role pe comandă), cantitățile nu se pot compara, iar produsul e socotit
// livrat întreg și e marcat cu steluță.
const IC = require("./iesit-comanda");
const db = () => require("./db");

const EPS = IC.EPS;
const nr = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const cant = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const rot = (v) => Math.round(v * 1e6) / 1e6;

// Socoteala, fără bază de date.
//   linii — liniile comenzii: { id, produs_id, denumire, um, cantitate, cantitate_livrata, pret_unitar }
//   avize — [{ id, serie, numar, data, sursa, linii: [{ produs_id, denumire, um, cantitate }] }], doar cele neanulate
function socoteste({ linii, avize }) {
  const peAvize = [];
  for (const a of avize || []) for (const l of a.linii || []) if (Number(l.produs_id) > 0) peAvize.push({ produs_id: l.produs_id, cantitate: l.cantitate, um: l.um });
  // Aceeași împărțire pe linii ca la ieșirile din depozit: toate liniile
  // comenzii „cer", iar ce e pe avize ține loc de ieșiri.
  const toate = new Set((linii || []).map((l) => Number(l.produs_id)));
  const s = IC.socoteste({ comanda: null, linii, iesiri: peAvize, inStoc: toate });
  const cuAviz = new Set(peAvize.map((x) => Number(x.produs_id)));
  const out = s.linii.map((l) => {
    const livrat = l.iesit;
    const ramas = rot(Math.max(0, l.comandat - livrat));
    const pret = nr(l.pret_unitar);
    return {
      id: l.id, produs_id: l.produs_id, denumire: l.denumire, um: l.um,
      comandat: l.comandat, livrat, ramas, facturat: l.facturat,
      altaUnitate: l.altaUnitate, peAviz: cuAviz.has(Number(l.produs_id)),
      valComandat: l.comandat * pret, valLivrat: livrat * pret, valRamas: ramas * pret,
    };
  });
  const ceva = out.some((l) => l.livrat > EPS);
  const tot = out.length > 0 && out.every((l) => l.ramas <= EPS);
  const suma = (k) => out.reduce((t, l) => t + l[k], 0);
  return {
    linii: out,
    avize: avize || [],
    areAvize: (avize || []).length > 0,
    cevaLivrat: ceva,
    totLivrat: ceva && tot,
    // Livrare parțială: a plecat ceva cu aviz și mai e de livrat.
    partial: ceva && !tot,
    valoare: { comanda: suma("valComandat"), livrat: suma("valLivrat"), ramas: suma("valRamas") },
  };
}

async function avizeleComenzii(comandaId) {
  const id = Number(comandaId);
  const avize = await db().prepare(
    `SELECT id, serie, numar, data, sursa FROM avize a
      WHERE COALESCE(anulat, 0) = 0
        AND (a.comanda_id = ? OR EXISTS (SELECT 1 FROM avize_linii x WHERE x.aviz_id = a.id AND x.comanda_id = ?))
      ORDER BY data, id`
  ).all(id, id);
  if (!avize.length) return [];
  const linii = await db().prepare(
    `SELECT al.aviz_id, al.produs_id, al.denumire, COALESCE(al.um, '') AS um, al.cantitate
       FROM avize_linii al JOIN avize a ON a.id = al.aviz_id
      WHERE COALESCE(a.anulat, 0) = 0
        AND (al.comanda_id = ? OR (al.comanda_id IS NULL AND a.comanda_id = ?))
      ORDER BY al.id`
  ).all(id, id);
  const pe = new Map(avize.map((a) => [Number(a.id), Object.assign({}, a, { linii: [] })]));
  for (const l of linii) { const a = pe.get(Number(l.aviz_id)); if (a) a.linii.push(l); }
  return [...pe.values()];
}

// Starea unei comenzi. Null dacă nu există sau n-are niciun aviz neanulat.
async function stare(comandaId) {
  const id = Number(comandaId);
  const avize = await avizeleComenzii(id);
  if (!avize.length) return null;
  const linii = await db().prepare(
    `SELECT cl.id, cl.produs_id, cl.cantitate, COALESCE(NULLIF(TRIM(cl.um), ''), p.unitate_masura) AS um, COALESCE(cl.cantitate_livrata, 0) AS cantitate_livrata, cl.pret_unitar, p.denumire
       FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id`
  ).all(id);
  return socoteste({ linii, avize });
}

// Blocul de pe pagina comenzii.
//   s            — rezultatul lui `stare`
//   bani(v)      — suma scrisă în moneda comenzii
//   poateFactura — s-a livrat ceva ce a ieșit din depozit și nu e facturat
function html(s, { esc, bani, comandaId, poateFactura }) {
  if (!s || !s.areAvize) return "";
  const dataRo = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || "")); return m ? `${m[3]}.${m[2]}.${m[1]}` : String(d || ""); };
  const td = 'style="padding:2px 12px;text-align:right;white-space:nowrap"';
  const rand = (l) => `<tr><td style="padding:2px 12px 2px 0">${esc(l.denumire)}</td>
      <td ${td}>${cant(l.comandat)} ${esc(l.um)}</td>
      <td ${td}>${l.livrat > EPS ? cant(l.livrat) + (l.altaUnitate ? " *" : "") : "0"}</td>
      <td ${td}>${l.ramas > EPS ? `<b style="color:var(--danger,#b91c1c)">${cant(l.ramas)}</b>` : "0"}</td>
      <td style="padding:2px 0 2px 12px;text-align:right;white-space:nowrap">${cant(l.facturat)}</td></tr>`;
  const unAviz = (a) => `<li><a href="/avize/${Number(a.id)}">${esc(a.serie)} ${esc(String(a.numar))}</a> din ${esc(dataRo(a.data))}${a.sursa === "depozit" ? "" : " (făcut de mână, fără ieșire din depozit)"}: ${
    a.linii.map((l) => `${esc(l.denumire)} ${cant(l.cantitate)}${l.um ? " " + esc(l.um) : ""}`).join("; ")}</li>`;
  const insigna = s.partial
    ? `<span data-livrare-partiala style="display:inline-block;margin-left:8px;padding:1px 8px;border-radius:10px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600">livrare parțială</span>`
    : s.totLivrat
      ? `<span data-livrat-tot style="display:inline-block;margin-left:8px;padding:1px 8px;border-radius:10px;background:#dcfce7;color:#166534;font-size:12px;font-weight:600">livrată toată</span>`
      : "";
  return `<div data-livrat-aviz style="margin:12px 0;font-size:13px">
    <div style="font-weight:600;margin-bottom:4px">Livrat cu aviz${insigna}</div>
    <table style="border-collapse:collapse"><tr style="color:var(--text-muted)"><td style="padding:2px 12px 2px 0">Produs</td><td ${td}>Comandat</td><td ${td}>Livrat cu aviz</td><td ${td}>Rămas de livrat</td><td style="padding:2px 0 2px 12px;text-align:right">Facturat</td></tr>
    ${s.linii.map(rand).join("")}</table>
    <div data-total-ramas style="margin-top:6px">Total comandă ${esc(bani(s.valoare.comanda))} · livrat cu aviz ${esc(bani(s.valoare.livrat))} · <b>rămas de livrat ${esc(bani(s.valoare.ramas))}</b></div>
    ${s.linii.some((l) => l.altaUnitate) ? `<div style="color:var(--text-muted);font-size:12px;margin-top:2px">* avizul e în altă unitate decât comanda; produsul e socotit livrat întreg.</div>` : ""}
    <ul style="margin:6px 0 0;padding-left:18px">${s.avize.map(unAviz).join("")}</ul>
    ${poateFactura
      ? `<div style="margin-top:8px"><a class="btn secondary" href="/comenzi/${Number(comandaId)}/facturare" data-factureaza-livrat>Facturează ce s-a livrat</a> <span style="color:var(--text-muted);font-size:12px">Nu e obligatoriu: comanda se poate factura și o dată, la sfârșit.</span></div>`
      : ""}
  </div>`;
}

module.exports = { socoteste, avizeleComenzii, stare, html, EPS };
