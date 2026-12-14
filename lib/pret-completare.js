"use strict";
// Prețul de intrare completat singur pe paleții care n-au unul.
//
// CEREREA LUI VALI, 14.12.2026, cu poza stocului plin de „fără preț — pune
// prețul pe paleți": „Aici sper că se calculează automat prețurile… De ce nu
// putem calcula noi, funcție de rețetă, acest preț? … Și populează prețurile
// peste tot așa, inclusiv în note."
//
// Paleții fără preț sunt, aproape toți, cei din inventarul de început
// (30.10–02.11.2026), intrați înainte de regula „niciun palet fără preț"
// (modules/ct-park.js), plus marfa făcută de noi al cărei produs n-avea cost.
// Fără preț pe palet, marfa nu intră în valoarea stocului, iese cu cost zero
// (marjă 100%) și dă note contabile fără valoare.
//
// DE UNDE SE IA PREȚUL, în ordine — primul găsit câștigă:
//   1. rândul de recepție din care vine paletul („prețul din recepție");
//   2. costul din rețetă al produsului (materii × cantități — lib/cost.js),
//      pentru ce facem noi;
//   3. ultimul preț de intrare al aceluiași produs, de pe alt palet;
//   4. ultima recepție cu preț a produsului;
//   5. ultima comandă la furnizor cu preț pe produsul ăsta (în lei, sau în
//      valută la cursul comenzii);
//   5b. ultima factură de la furnizor cu produsul ăsta pe un rând;
//   6. costul de producție, apoi prețul de achiziție de pe fișa produsului;
//   7. ca la marja comenzilor: prețul de vânzare × rata de cost a produsului din
//      contabilitate, iar în lipsa ei × rata de cost a firmei.
//
// DOUĂ REGULI care țin socoteala cinstită:
//   • UNITATEA DE MĂSURĂ trebuie să fie aceeași. Un preț pe kg pus pe o marfă
//     numărată în role e mai rău decât niciun preț (paleții CT261204-0692/-0695).
//     Unde unitatea diferă, paletul rămâne fără preț și apare în lista „de pus
//     de mână", cu motivul.
//   • Prețul pus de aici e o ESTIMARE și își spune numele: sursa începe cu
//     „estimat:" (sau e „costul din rețetă", ca la intrare). Un preț scris de om
//     nu se atinge niciodată. Costul real pe loturi (lib/cost-loturi.js) și
//     prețul corectat din recepție îl înlocuiesc când apar.
//
// Notele contabile (lib/note-contabile.js) și costul ieșirilor
// (lib/cost-loturi.js) citesc prețul de pe palet, deci îl văd imediat.

const db = require("./db");

const PREFIX = "estimat: ";
const nr = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const rot6 = (v) => Math.round(nr(v) * 1e6) / 1e6;
const um = (v) => String(v == null ? "" : v).trim().toLowerCase().replace(/\.$/, "");
// „buc" și „bucăți", „rola" și „role": aceeași unitate, scrisă altfel.
const UM_LA_FEL = { bucati: "buc", "bucăți": "buc", bucata: "buc", "bucată": "buc", pcs: "buc", role: "rola", "rolă": "rola", kilograme: "kg", kilogram: "kg", saci: "sac", cutii: "cutie", seturi: "set" };
const umN = (v) => UM_LA_FEL[um(v)] || um(v);
const aceeasiUm = (a, b) => !umN(a) || !umN(b) || umN(a) === umN(b);

// Liniile de palet fără preț, cu produs din catalog. `doarPeStoc`: doar paleții încă în depozit.
async function faraPret(doarPeStoc) {
  return db
    .prepare(
      `SELECT pl.id AS linie_id, pl.palet_id, pl.produs_id, pl.cantitate, pl.um, p.cod AS palet, p.receptie_linie_id, p.data_intrare, p.data_iesire,
              pr.denumire, pr.unitate_masura, pr.pret_vanzare, pr.cost_reteta, pr.cost_reteta_lipsa, pr.pret_productie, pr.pret_achizitie, pr.cost_rata
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id JOIN produse pr ON pr.id = pl.produs_id
        WHERE COALESCE(pl.pret_unitar, 0) = 0 ${doarPeStoc ? "AND p.data_iesire IS NULL AND pl.cantitate > 0" : ""}
        ORDER BY pl.id`
    )
    .all()
    .catch((e) => { console.error("[pret-completare] liniile fără preț:", e.message); return []; });
}

// Tot ce știe ERP-ul despre prețurile unor produse, adus o singură dată.
async function cunoscute(produse) {
  const ids = [...new Set(produse.map(Number).filter(Boolean))];
  const gol = { receptie: new Map(), paleti: new Map(), receptii: new Map(), comenzi: new Map(), facturi: new Map() };
  if (!ids.length) return gol;
  const semne = ids.map(() => "?").join(",");
  const adauga = (h, k, x) => (h.get(k) || h.set(k, []).get(k)).push(x);
  // 3. alți paleți ai produsului, cu preț — cei scriși de om și cei din recepție înaintea estimărilor, apoi cei mai noi.
  const pal = await db
    .prepare(
      `SELECT pl.produs_id, pl.um, pl.pret_unitar, p.cod, p.data_intrare, COALESCE(pl.pret_sursa, '') AS sursa
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
        WHERE pl.produs_id IN (${semne}) AND pl.pret_unitar > 0 AND COALESCE(p.neconform, 0) = 0
        ORDER BY (CASE WHEN COALESCE(pl.pret_sursa, '') LIKE '${PREFIX}%' THEN 1 ELSE 0 END), p.data_intrare DESC, pl.id DESC`
    )
    .all(...ids)
    .catch(() => []);
  for (const x of pal) adauga(gol.paleti, Number(x.produs_id), x);
  // 4. recepțiile cu preț.
  const rec = await db
    .prepare(
      `SELECT rl.id, rl.produs_id, rl.um, rl.pret_unitar, r.numar, r.data
         FROM receptii_linii rl JOIN receptii r ON r.id = rl.receptie_id
        WHERE rl.produs_id IN (${semne}) AND rl.pret_unitar > 0 AND r.stare <> 'anulata'
        ORDER BY r.data DESC, rl.id DESC`
    )
    .all(...ids)
    .catch(() => []);
  for (const x of rec) { adauga(gol.receptii, Number(x.produs_id), x); gol.receptie.set(Number(x.id), x); }
  // 5. comenzile la furnizor cu preț; valuta, la cursul comenzii.
  const com = await db
    .prepare(
      `SELECT l.produs_id, l.um, l.pret_unitar, c.numar, c.id AS comanda_id, c.data, COALESCE(NULLIF(TRIM(c.moneda), ''), 'RON') AS moneda, c.curs
         FROM comenzi_furnizor_linii l JOIN comenzi_furnizor c ON c.id = l.comanda_id
        WHERE l.produs_id IN (${semne}) AND l.pret_unitar > 0 AND COALESCE(c.status, '') NOT IN ('anulata', 'anulată')
        ORDER BY c.data DESC, l.id DESC`
    )
    .all(...ids)
    .catch(() => []);
  for (const x of com) {
    const lei = x.moneda === "RON" ? nr(x.pret_unitar) : nr(x.curs) > 0 ? nr(x.pret_unitar) * nr(x.curs) : 0;
    if (lei > 0) adauga(gol.comenzi, Number(x.produs_id), Object.assign(x, { lei }));
  }
  // 5b. facturile de la furnizori (Vali, 14.12.2026: „…sau chiar factura de la furnizor, pentru
  // materii prime sau mărfuri"): rândul de factură al produsului — legat de produs, ori cu exact
  // denumirea sau codul lui. Rândul de factură n-are unitate de măsură, deci se ia ca fiind pe
  // unitatea produsului. Facturile aduse fără detaliu („Total factură") nu au ce da.
  const fac = await db
    .prepare(
      `SELECT pr.id AS produs_id, fl.pret_unitar, f.id AS factura_id, COALESCE(NULLIF(TRIM(f.document_extern), ''), COALESCE(f.serie, '') || ' ' || COALESCE(CAST(f.numar AS TEXT), '')) AS document, f.data_emiterii, pa.nume AS furnizor
         FROM facturi_linii fl JOIN facturi f ON f.id = fl.factura_id
         JOIN produse pr ON pr.id IN (${semne}) AND (fl.produs_id = pr.id OR (fl.produs_id IS NULL AND (LOWER(TRIM(fl.denumire)) = LOWER(TRIM(pr.denumire)) OR (COALESCE(TRIM(pr.cod), '') <> '' AND LOWER(TRIM(fl.denumire)) = LOWER(TRIM(pr.cod))))))
         LEFT JOIN parteneri pa ON pa.id = f.partener_id
        WHERE f.directie = 'achizitie' AND COALESCE(f.activ, 1) = 1 AND COALESCE(f.status, '') <> 'anulata' AND fl.pret_unitar > 0 AND fl.cantitate > 0
        ORDER BY f.data_emiterii DESC, fl.id DESC`
    )
    .all(...ids)
    .catch((e) => { console.error("[pret-completare] facturile furnizorilor:", e.message); return []; });
  for (const x of fac) adauga(gol.facturi, Number(x.produs_id), x);
  return gol;
}

// Prețul unei linii, din ce se știe: { pret, sursa } sau { motiv } când nu se poate.
function pretPentru(l, k) {
  const u = l.um || l.unitate_masura;
  let altaUm = "";
  // PREȚ DE BUN-SIMȚ. Un cost de peste trei ori prețul cu care se vinde produsul e
  // aproape sigur scris pe lot sau pe mie, nu pe unitate (lib/cost.js, verdictReteta):
  // „Sac Blue PE 860*1000", 5.000 buc, ieșise 10,1 milioane de lei. Nu se folosește.
  const reper = nr(l.reper);
  let nefiresc = "";
  const bun = (pret, ce) => {
    if (!(nr(pret) > 0)) return false;
    if (reper > 0 && aceeasiUm(l.unitate_masura, u) && nr(pret) > 3 * reper) {
      nefiresc = nefiresc || `${ce} (${String(rot6(pret)).replace(".", ",")} lei) e de peste trei ori prețul de vânzare (${String(Math.round(reper * 10000) / 10000).replace(".", ",")} lei): pare pe lot sau pe mie, nu pe unitate`;
      return false;
    }
    return true;
  };
  const rl = nr(l.receptie_linie_id) ? k.receptie.get(nr(l.receptie_linie_id)) : null;
  if (rl && Number(rl.produs_id) === Number(l.produs_id) && aceeasiUm(rl.um, u) && bun(rl.pret_unitar, "prețul din recepție")) return { pret: rot6(rl.pret_unitar), sursa: `prețul din recepție ${rl.numar || ""}`.trim() };
  if (nr(l.cost_reteta) > 0 && bun(l.cost_reteta, "costul din rețetă")) {
    if (aceeasiUm(l.unitate_masura, u)) {
      const lipsa = Math.round(nr(l.cost_reteta_lipsa));
      return { pret: rot6(l.cost_reteta), sursa: lipsa > 0 ? `costul din rețetă (${lipsa} ${lipsa === 1 ? "componentă" : "componente"} fără cost)` : "costul din rețetă" };
    }
    altaUm = `costul din rețetă e pe ${l.unitate_masura}, paletul e în ${l.um}`;
  }
  const p = (k.paleti.get(Number(l.produs_id)) || []).find((x) => aceeasiUm(x.um, u) && bun(x.pret_unitar, `prețul de pe paletul ${x.cod}`));
  if (p) return { pret: rot6(p.pret_unitar), sursa: `${PREFIX}ultimul preț de intrare al produsului (paletul ${p.cod})` };
  const r = (k.receptii.get(Number(l.produs_id)) || []).find((x) => aceeasiUm(x.um, u) && bun(x.pret_unitar, `prețul din recepția ${x.numar || ""}`));
  if (r) return { pret: rot6(r.pret_unitar), sursa: `${PREFIX}ultima recepție cu preț (${r.numar || "#" + r.id})` };
  const c = (k.comenzi.get(Number(l.produs_id)) || []).find((x) => aceeasiUm(x.um, u) && bun(x.lei, `prețul din comanda ${x.numar || ""}`));
  if (c) return { pret: rot6(c.lei), sursa: `${PREFIX}comanda la furnizor ${c.numar || "#" + c.comanda_id}${c.moneda !== "RON" ? `, ${String(c.pret_unitar).replace(".", ",")} ${c.moneda} la cursul comenzii` : ""}` };
  const fz = aceeasiUm(l.unitate_masura, u) ? (k.facturi.get(Number(l.produs_id)) || []).find((x) => bun(x.pret_unitar, `prețul de pe factura ${x.document || ""}`)) : null;
  if (fz) return { pret: rot6(fz.pret_unitar), sursa: `${PREFIX}factura furnizorului ${String(fz.document || "#" + fz.factura_id).trim()}${fz.furnizor ? " (" + fz.furnizor + ")" : ""}` };
  for (const [camp, nume] of [["pret_productie", "costul de producție de pe produs"], ["pret_achizitie", "preț de achiziție de pe produs"]]) {
    if (!(nr(l[camp]) > 0) || !bun(l[camp], nume)) continue;
    if (aceeasiUm(l.unitate_masura, u)) return { pret: rot6(l[camp]), sursa: nume };
    altaUm = altaUm || `prețul de pe produs e pe ${l.unitate_masura}, paletul e în ${l.um}`;
  }
  // 7. CA LA MARJĂ (Vali, 14.12.2026, cu notele „fără valoare": „dacă ai calculat marja, ar trebui
  // să ai tot"). Marja comenzilor nu rămâne niciodată fără cost: când nu e nimic mai bun, costul e
  // prețul de vânzare × rata de cost a produsului din contabilitate, iar în lipsa ei × rata firmei
  // (lib/cost.js, costLinie). Aceeași treaptă și aici, ca paletul, nota contabilă și marja să spună
  // același lucru. E cea mai slabă estimare și își spune numele.
  if (reper > 0 && aceeasiUm(l.unitate_masura, u)) {
    const rataP = nr(l.cost_rata) > 0 && nr(l.cost_rata) < 3 ? nr(l.cost_rata) : 0;
    const rataF = nr(k.rataFirmei) > 0 && nr(k.rataFirmei) < 3 ? nr(k.rataFirmei) : 0;
    const pe = (r) => `${String(Math.round(r * 1000) / 10).replace(".", ",")}% din prețul de vânzare de ${String(Math.round(reper * 10000) / 10000).replace(".", ",")} lei`;
    if (rataP) return { pret: rot6(reper * rataP), sursa: `${PREFIX}rata de cost a produsului din contabilitate, ${pe(rataP)}` };
    if (rataF) return { pret: rot6(reper * rataF), sursa: `${PREFIX}rata de cost a firmei, ${pe(rataF)}` };
  }
  const alteUm = [...(k.paleti.get(Number(l.produs_id)) || []), ...(k.receptii.get(Number(l.produs_id)) || []), ...(k.comenzi.get(Number(l.produs_id)) || [])].map((x) => x.um).filter(Boolean);
  if (!altaUm && alteUm.length) altaUm = `prețurile știute sunt pe ${[...new Set(alteUm)].join(", ")}, paletul e în ${l.um || "—"}`;
  if (nefiresc) return { motiv: nefiresc };
  return { motiv: altaUm || "ERP-ul nu știe niciun preț: nici recepție, nici rețetă, nici comandă la furnizor, nici preț pe produs" };
}

// Ce s-ar completa, fără să scrie nimic: { deScris: [...], ramase: [...] }.
async function propune(opt) {
  const linii = await faraPret(opt && opt.doarPeStoc);
  const k = await cunoscute(linii.map((l) => l.produs_id));
  // Prețul cu care se vinde: media facturată, apoi prețul de catalog.
  const COST = require("./cost");
  const medii = linii.length ? await COST.preturiReper().catch(() => new Map()) : new Map();
  // …iar pentru ce nu s-a facturat încă și n-are preț de catalog, prețul mediu de pe comenzile clienților.
  const ids = [...new Set(linii.map((l) => Number(l.produs_id)).filter(Boolean))];
  const peComenzi = ids.length
    ? await db.prepare(`SELECT cl.produs_id, AVG(cl.pret_unitar) AS pret FROM comenzi_linii cl JOIN comenzi c ON c.id = cl.comanda_id WHERE cl.produs_id IN (${ids.map(() => "?").join(",")}) AND cl.pret_unitar > 0 AND COALESCE(c.status, '') <> 'anulata' GROUP BY cl.produs_id`).all(...ids).catch(() => [])
    : [];
  const pretComanda = new Map(peComenzi.map((x) => [Number(x.produs_id), nr(x.pret)]));
  for (const l of linii) l.reper = COST.pretReperProdus(medii, l.produs_id, l.pret_vanzare, pretComanda.get(Number(l.produs_id))).pret;
  k.rataFirmei = linii.length ? await COST.rataFirma().catch(() => 0) : 0;
  const deScris = [], ramase = [];
  for (const l of linii) {
    const r = pretPentru(l, k);
    if (r.pret > 0) deScris.push(Object.assign({}, l, r));
    else ramase.push(Object.assign({}, l, r));
  }
  return { deScris, ramase };
}

// Scrie prețurile găsite pe liniile de palet și pe paleții lor. Întoarce
// { scrise, paleti, valoare, ramase, peProdus: [{ denumire, linii, motiv }] }.
async function completeaza(opt) {
  const { deScris, ramase } = await propune(opt);
  const paleti = new Set();
  let valoare = 0;
  for (const l of deScris) {
    const u = await db.prepare("UPDATE ct_palet_linii SET pret_unitar = ?, pret_sursa = ? WHERE id = ? AND COALESCE(pret_unitar, 0) = 0").run(l.pret, l.sursa, l.linie_id).catch((e) => { console.error("[pret-completare] linia", l.linie_id, e.message); return null; });
    if (!u) continue;
    // Antetul paletului poartă prețul doar când paletul are produsul ăsta (paleții cu un singur produs).
    await db.prepare("UPDATE ct_paleti SET pret_unitar = ?, pret_sursa = ? WHERE id = ? AND COALESCE(pret_unitar, 0) = 0 AND produs_id = ?").run(l.pret, l.sursa, l.palet_id, l.produs_id).catch(() => null);
    paleti.add(Number(l.palet_id));
    if (!l.data_iesire) valoare += nr(l.cantitate) * l.pret;
  }
  const h = new Map();
  for (const l of ramase) {
    const g = h.get(Number(l.produs_id)) || { produs_id: Number(l.produs_id), denumire: l.denumire, linii: 0, cantitate: 0, um: l.um || "", motiv: l.motiv };
    g.linii++; g.cantitate += nr(l.cantitate);
    h.set(Number(l.produs_id), g);
  }
  const rez = { scrise: deScris.length, paleti: paleti.size, valoare: Math.round(valoare * 100) / 100, ramase: ramase.length, peProdus: [...h.values()].sort((a, b) => b.linii - a.linii) };
  // Prețurile de intrare ale produselor și costul rețetelor se țin la zi cu ce e în depozit (lib/cost.js).
  await require("./cost").recalculeazaRetete().catch((e) => console.error("[pret-completare] rețetele:", e.message));
  if (rez.scrise) console.log(`[pret-completare] ${rez.scrise} linii pe ${rez.paleti} paleți au primit preț (${rez.valoare} lei în stoc); ${rez.ramase} rămân fără`);
  return rez;
}

// O dată la câteva ore, la deschiderea unei pagini de stoc sau de note: fără
// buton apăsat, prețurile noi (o rețetă scrisă azi, o recepție cu preț) ajung
// și pe paleții vechi.
let ultima = 0;
async function dacaETimpul(ore) {
  const acum = Date.now();
  if (acum - ultima < (nr(ore) || 6) * 3600 * 1000) return null;
  ultima = acum;
  return completeaza({}).catch((e) => { console.error("[pret-completare]", e.message); return null; });
}

module.exports = { PREFIX, aceeasiUm, pretPentru, propune, completeaza, dacaETimpul };
