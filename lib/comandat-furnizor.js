"use strict";
// „E COMANDAT LA FURNIZOR?" pe comanda clientului (Vali, 14.12.2026): „La
// produs, unde scrie lipsă, pune încă o coloană în care să se vadă dacă
// respectivul produs sau materia primă pentru el a fost deja comandată la un
// furnizor și când va ajunge."
//
// Pentru fiecare produs care lipsește:
//   • comenzile deschise la furnizori care îl au pe o linie, cu cât a mai rămas
//     de primit și data cerută pentru livrare;
//   • la fel pentru materia primă aleasă de om pe comanda de producție a comenzii,
//     plus cât e din materia aceea pe stoc acum — ca „necomandat" să nu sperie
//     când materia stă deja pe raft. Rețeta NU se folosește (vezi mai jos de ce).
// Data e cea scrisă pe comanda către furnizor (data solicitată). Nu se
// inventează alta; fără dată scrie „fără dată". Ciorna netrimisă se vede ca
// atare: comanda există, dar furnizorul n-a primit-o.
const db = require("./db");

const nr = (v) => Number(v) || 0;
const EPS = 0.0001;
const DESCHISE = ["ciorna", "trimisa", "confirmata", "partial"];
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cant = (v) => nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const zi = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ""; };
const dataRo = (s) => { const z = zi(s); return z ? z.split("-").reverse().join(".") : ""; };

// Map produs → { comenzi: [...], materii: [{ produs_id, denumire, cod, stoc, um, comenzi: [...] }] }
async function pentru(produse, opt) {
  const ids = [...new Set((produse || []).map(nr).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const semne = (l) => l.map(() => "?").join(",");

  // MATERIA PRIMĂ SE IA DOAR DE PE COMANDA DE PRODUCȚIE, NU DIN REȚETĂ (Vali, 14.12.2026, cu poza
  // unei pungi la care apăreau cutii, cerneluri, paleți și benzi: „De unde ai luat toate astea?
  // Trebuie doar produsul lipsă"). Rețetele vechi, aduse din rapoartele de producție din SmartBill,
  // amestecă tot ce s-a consumat pe un lot (și pentru alte produse), deci nu spun ce materie îi
  // trebuie produsului. Aici rămân: produsul însuși și materia ALEASĂ DE OM pe comanda de producție
  // a comenzii ăsteia (lib/furnizor-comanda.js) — aia e sigură.
  const retete = [];
  const comandaId = nr(opt && opt.comandaId);
  if (comandaId) {
    const alese = await db
      .prepare(
        `SELECT DISTINCT x.produs_id, x.componenta_id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
           FROM (
             SELECT COALESCE(l.produs_id, cp.produs_id) AS produs_id, cp.materie_produs_id AS componenta_id
               FROM comenzi_productie cp LEFT JOIN comenzi_productie_linii l ON l.comanda_id = cp.id
              WHERE cp.comanda_id = ? AND cp.status <> 'anulata' AND cp.materie_produs_id IS NOT NULL
             UNION
             SELECT COALESCE(l.produs_id, cp.produs_id), m.produs_id
               FROM comenzi_productie cp JOIN comenzi_productie_materii m ON m.comanda_productie_id = cp.id
               LEFT JOIN comenzi_productie_linii l ON l.comanda_id = cp.id
              WHERE cp.comanda_id = ? AND cp.status <> 'anulata' AND m.produs_id IS NOT NULL
           ) x JOIN produse p ON p.id = x.componenta_id
          WHERE x.produs_id IN (${semne(ids)})`
      )
      .all(comandaId, comandaId, ...ids)
      .catch((e) => { console.error("[comandat-furnizor] materiile alese:", e.message); return []; });
    for (const a of alese) if (!retete.some((r) => nr(r.produs_id) === nr(a.produs_id) && nr(r.componenta_id) === nr(a.componenta_id))) retete.push(a);
  }
  const toate = [...new Set(ids.concat(retete.map((r) => nr(r.componenta_id))))];

  const linii = await db
    .prepare(
      `SELECT l.produs_id, l.um, l.cantitate - COALESCE(l.cantitate_primita, 0) AS rest,
              c.id, c.numar, c.status, c.data_solicitata, f.nume AS furnizor
         FROM comenzi_furnizor_linii l
         JOIN comenzi_furnizor c ON c.id = l.comanda_id
         LEFT JOIN parteneri f ON f.id = c.furnizor_id
        WHERE l.produs_id IN (${semne(toate)}) AND c.status IN (${semne(DESCHISE)})
          AND l.cantitate - COALESCE(l.cantitate_primita, 0) > ${EPS}
        ORDER BY COALESCE(NULLIF(c.data_solicitata, ''), '9999'), c.id`
    )
    .all(...toate, ...DESCHISE)
    .catch((e) => { console.error("[comandat-furnizor]", e.message); return []; });
  const peProdus = new Map();
  for (const l of linii) (peProdus.get(nr(l.produs_id)) || peProdus.set(nr(l.produs_id), []).get(nr(l.produs_id))).push(l);

  const componente = [...new Set(retete.map((r) => nr(r.componenta_id)))];
  const stoc = new Map();
  if (componente.length) {
    const s = await db
      .prepare(
        `SELECT pl.produs_id, LOWER(TRIM(COALESCE(pl.um, ''))) AS um, SUM(pl.cantitate) AS cantitate, COUNT(DISTINCT p.id) AS paleti
           FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
          WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND pl.cantitate > 0 AND pl.produs_id IN (${semne(componente)})
          GROUP BY pl.produs_id, LOWER(TRIM(COALESCE(pl.um, '')))
          ORDER BY 3 DESC`
      )
      .all(...componente)
      .catch(() => []);
    // Paleții aceleiași materii pot fi ținuți în unități diferite (kg pe unii,
    // role pe alții). Nu se adună între ele: 624 kg + 1.552 role nu sunt 2.176 de nimic.
    for (const x of s) {
      const k = nr(x.produs_id);
      const e = stoc.get(k) || stoc.set(k, { cantitate: 0, um: "", bucati: [] }).get(k);
      e.cantitate += nr(x.cantitate);
      e.bucati.push(`${cant(x.cantitate)} ${x.um || ""}`.trim());
      e.um = e.bucati.length === 1 ? x.um || "" : "";
      e.text = e.bucati.join(" + ");
    }
  }

  for (const id of ids) {
    out.set(id, {
      comenzi: peProdus.get(id) || [],
      materii: retete
        .filter((r) => nr(r.produs_id) === id)
        .map((r) => ({ produs_id: nr(r.componenta_id), denumire: r.denumire, cod: r.cod || "", stoc: (stoc.get(nr(r.componenta_id)) || {}).cantitate || 0, um: (stoc.get(nr(r.componenta_id)) || {}).um || "", stocText: (stoc.get(nr(r.componenta_id)) || {}).text || "", comenzi: peProdus.get(nr(r.componenta_id)) || [] })),
    });
  }
  return out;
}

// Un rând pe comandă de furnizor: cât, de la cine, când. `azi` = „aaaa-ll-zz".
function randComanda(c, azi, cuLegatura) {
  const d = zi(c.data_solicitata);
  const cand = !d
    ? '<span style="color:var(--text-muted)">fără dată</span>'
    : d < azi
      ? `<b style="color:var(--danger)">era așteptat ${dataRo(d)}</b>`
      : `așteptat <b>${dataRo(d)}</b>`;
  const numar = esc(c.numar || "#" + c.id);
  return `${cant(c.rest)} ${esc(c.um || "")} · ${esc(c.furnizor || "furnizor nescris")} · ${cuLegatura ? `<a href="/procurement/comenzi/${c.id}">${numar}</a>` : numar}${c.status === "ciorna" ? ' <span class="badge galben">ciornă, netrimisă</span>' : ""} · ${cand}`;
}

// Celula din tabelul comenzii. `info` e ce întoarce `pentru` pentru produs.
function celula(info, { azi, cuLegatura } = {}) {
  if (!info) return "—";
  const z = azi || new Date().toISOString().slice(0, 10);
  const bucati = [];
  if (info.comenzi.length) bucati.push(`<div data-comandat-produs><span class="badge albastru">comandat</span> ${info.comenzi.map((c) => randComanda(c, z, cuLegatura)).join("<br>")}</div>`);
  for (const m of info.materii) {
    const nume = `${m.cod ? esc(m.cod) + " · " : ""}${esc(m.denumire)}`;
    if (m.comenzi.length) bucati.push(`<div data-comandat-materie style="margin-top:3px"><span class="mic" style="color:var(--text-muted)">materia primă ${nume}:</span><br><span class="badge albastru">comandată</span> ${m.comenzi.map((c) => randComanda(c, z, cuLegatura)).join("<br>")}${m.stoc > EPS ? `<br><span class="mic">pe stoc acum: ${esc(m.stocText || cant(m.stoc) + " " + m.um)}</span>` : ""}</div>`);
    else if (m.stoc > EPS) bucati.push(`<div data-materie-pe-stoc style="margin-top:3px"><span class="mic" style="color:var(--text-muted)">materia primă ${nume}:</span><br><span class="badge verde">pe stoc ${esc(m.stocText || cant(m.stoc) + " " + m.um)}</span></div>`);
    else bucati.push(`<div data-materie-necomandata style="margin-top:3px"><span class="mic" style="color:var(--text-muted)">materia primă ${nume}:</span><br><span class="badge rosu">necomandată, fără stoc</span></div>`);
  }
  if (!bucati.length) return '<span class="badge rosu" data-necomandat>necomandat</span>';
  if (!info.comenzi.length && !info.materii.length) return '<span class="badge rosu" data-necomandat>necomandat</span>';
  return `<div style="font-size:12.5px;line-height:1.45">${bucati.join("")}</div>`;
}

module.exports = { pentru, celula, randComanda, DESCHISE };
