"use strict";
// Recuperarea ieșirilor din depozit pentru marfa deja facturată.
//
// CEREREA LUI VALI, 02.12.2026: „ok, scoate tu marfa din depozit pentru toate
// facturile făcute din ERP și de pe rafturi etc."
//
// DE CE E NEVOIE. Până azi factura nu scădea stocul din CT-Park, iar cele mai
// multe comenzi au plecat fără ieșire scrisă pe ele. Marfa lor apare deci și
// acum pe paleți, deși e facturată și livrată. Aici se face socoteala a ce
// trebuie scos și, la cerere, se scoate.
//
// CE SE SOCOTEȘTE, pe fiecare comandă și produs:
//   facturat = suma liniilor din facturile bune ale comenzii (validate în ERP,
//              sau ciorne plecate deja în SmartBill, cu număr fiscal)
//   ieșit    = ce s-a scos deja din CT-Park pe comandă (lib/iesit-comanda.js)
//   de scos  = facturat − ieșit
// Marfa se ia de pe paleții cei mai vechi (FIFO), aceeași unitate ca pe factură.
// Doi clienți nu primesc aceeași bucată: planul ține minte ce a promis deja.
//
// CE NU SE ATINGE:
//   • produsul care n-a stat niciodată în CT-Park (transport, servicii);
//   • linia cu altă unitate decât paleții (role pe factură, kg pe palet) — nu
//     se poate scădea corect; rămâne de făcut de mână;
//   • ce nu mai e pe stoc: se scoate cât există și se spune cât lipsește.
//
// CUM SE SCOATE. Cu ieșirea parțială obișnuită din CT-Park (modules/ct-park.js),
// pe comandă, cu observația „Recuperare: …" — deci se vede în istoricul
// paletului și în raportul de mișcări. Fără aviz și fără anunțuri: marfa a
// plecat demult. Ieșirea poartă data zilei în care se face recuperarea.
//
// Partea de sus e fără bază de date, ca să se poată verifica într-un test.

const IC = require("./iesit-comanda");
const EPS = 0.0001;
const nr = (v) => { const x = Number(v); return isFinite(x) ? x : 0; };
const rot = (v) => Math.round(nr(v) * 1000) / 1000;
const PREFIX = "Recuperare: marfă facturată";

// facturate — [{ comanda_id, numar, client, status, produs_id, denumire, um, cantitate, facturi }]
// iesite    — Map „comanda:produs" → [{ cantitate, um }]
// paleti    — liniile din depozit: [{ linie_id, palet_id, cod, produs_id, cantitate, um, data_intrare }]
// inStoc    — Set cu produsele care au stat vreodată în CT-Park
function plan({ facturate, iesite, paleti, inStoc }) {
  const ramas = new Map();          // linie de palet → cât mai e de dat
  const peProdus = new Map();
  for (const p of (paleti || []).slice().sort((a, b) => String(a.data_intrare).localeCompare(String(b.data_intrare)) || Number(a.palet_id) - Number(b.palet_id) || Number(a.linie_id) - Number(b.linie_id))) {
    if (!(nr(p.cantitate) > EPS)) continue;
    ramas.set(Number(p.linie_id), nr(p.cantitate));
    const k = Number(p.produs_id);
    (peProdus.get(k) || peProdus.set(k, []).get(k)).push(p);
  }
  const out = [];
  for (const f of (facturate || []).slice().sort((a, b) => Number(a.comanda_id) - Number(b.comanda_id) || Number(a.produs_id) - Number(b.produs_id))) {
    const pid = Number(f.produs_id);
    const um = IC.um(f.um);
    const facturat = rot(f.cantitate);
    const ies = (iesite && iesite.get(Number(f.comanda_id) + ":" + pid)) || [];
    const iesAceeasi = ies.filter((x) => IC.um(x.um) === um || !IC.um(x.um) || !um).reduce((s, x) => s + nr(x.cantitate), 0);
    const iesAlta = ies.some((x) => IC.um(x.um) && um && IC.um(x.um) !== um);
    const rand = { cheie: f.comanda_id + ":" + pid, comanda_id: Number(f.comanda_id), numar: f.numar || "#" + f.comanda_id, client: f.client || "", status: f.status || "", facturi: f.facturi || "",
      produs_id: pid, denumire: f.denumire || "produs #" + pid, um: f.um || "", facturat, iesit: rot(iesAceeasi), deScos: 0, dePe: [], lipsa: 0, stare: "", nota: "" };
    if (!pid || !inStoc.has(pid)) { rand.stare = "nu_e_in_depozit"; rand.nota = "produsul n-a stat niciodată în CT-Park"; out.push(rand); continue; }
    if (iesAlta) { rand.stare = "gata"; rand.nota = "a ieșit deja pe comandă, în altă unitate"; out.push(rand); continue; }
    const rest = rot(facturat - iesAceeasi);
    if (rest <= EPS) { rand.stare = "gata"; rand.nota = "tot ce e facturat a ieșit deja pe comandă"; out.push(rand); continue; }
    const candidati = (peProdus.get(pid) || []).filter((p) => (ramas.get(Number(p.linie_id)) || 0) > EPS);
    const potriviti = candidati.filter((p) => IC.um(p.um) === um || !IC.um(p.um) || !um);
    if (!potriviti.length && candidati.length) { rand.stare = "alta_unitate"; rand.deScos = rest; rand.nota = `pe paleți e în ${[...new Set(candidati.map((p) => p.um || "?"))].join(", ")}, pe factură în ${f.um || "?"}`; out.push(rand); continue; }
    let deLuat = rest;
    for (const p of potriviti) {
      if (deLuat <= EPS) break;
      const are = ramas.get(Number(p.linie_id)) || 0;
      const iau = Math.min(are, deLuat);
      if (iau <= EPS) continue;
      ramas.set(Number(p.linie_id), are - iau);
      rand.dePe.push({ palet_id: Number(p.palet_id), cod: p.cod || "", linie_id: Number(p.linie_id), cantitate: rot(iau) });
      deLuat = rot(deLuat - iau);
    }
    rand.deScos = rot(rest - deLuat);
    rand.lipsa = rot(deLuat);
    rand.stare = rand.deScos > EPS ? (rand.lipsa > EPS ? "partial" : "de_scos") : "fara_stoc";
    if (rand.stare === "fara_stoc") rand.nota = "nu mai e nimic pe paleți din produsul ăsta";
    if (rand.stare === "partial") rand.nota = `pe paleți mai sunt doar ${rand.deScos}; lipsesc ${rand.lipsa}`;
    out.push(rand);
  }
  return out;
}
const SE_SCOATE = ["de_scos", "partial"];
function rezumat(randuri) {
  const n = (s) => randuri.filter((r) => r.stare === s).length;
  return { total: randuri.length, deScos: n("de_scos"), partial: n("partial"), faraStoc: n("fara_stoc"), altaUnitate: n("alta_unitate"), gata: n("gata"), nuInDepozit: n("nu_e_in_depozit"),
    comenzi: new Set(randuri.filter((r) => SE_SCOATE.includes(r.stare)).map((r) => r.comanda_id)).size };
}

// ---------------------------------------------------------------------------
// Cu baza de date.
// ---------------------------------------------------------------------------
async function citeste() {
  const db = require("./db");
  const facturate = await db.prepare(
    `SELECT f.comanda_id, c.numar, c.status, pa.nume AS client, fl.produs_id, p.denumire,
            COALESCE(NULLIF(TRIM(MAX(cl.um)), ''), p.unitate_masura) AS um, SUM(fl.cantitate) AS cantitate,
            STRING_AGG(DISTINCT COALESCE(NULLIF(TRIM(COALESCE(f.smartbill_serie, '') || ' ' || COALESCE(f.smartbill_numar, '')), ''), COALESCE(f.serie, 'FCT') || ' ' || COALESCE(f.numar::text, '')), ', ') AS facturi
       FROM facturi f
       JOIN facturi_linii fl ON fl.factura_id = f.id
       JOIN comenzi c ON c.id = f.comanda_id
       JOIN produse p ON p.id = fl.produs_id
       LEFT JOIN parteneri pa ON pa.id = c.partener_id
       LEFT JOIN comenzi_linii cl ON cl.comanda_id = c.id AND cl.produs_id = fl.produs_id
      WHERE f.comanda_id IS NOT NULL AND COALESCE(f.activ, 1) = 1 AND f.directie = 'vanzare' AND fl.produs_id IS NOT NULL
        AND (f.status IN ('emisa', 'platita', 'platita_partial') OR (f.status = 'ciorna' AND COALESCE(f.smartbill_numar, '') <> ''))
      GROUP BY f.comanda_id, c.numar, c.status, pa.nume, fl.produs_id, p.denumire, p.unitate_masura`
  ).all();
  const iesite = new Map();
  for (const cid of [...new Set(facturate.map((f) => Number(f.comanda_id)))]) {
    for (const i of await IC.iesiri(cid)) {
      const k = cid + ":" + Number(i.produs_id);
      (iesite.get(k) || iesite.set(k, []).get(k)).push(i);
    }
  }
  const ids = [...new Set(facturate.map((f) => Number(f.produs_id)).filter(Boolean))];
  const paleti = ids.length
    ? await db.prepare(
        `SELECT pl.id AS linie_id, pl.palet_id, p.cod, pl.produs_id, pl.cantitate, pl.um, p.data_intrare
           FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
          WHERE p.data_iesire IS NULL AND pl.cantitate > 0 AND pl.produs_id IN (${ids.join(",")})`
      ).all()
    : [];
  return plan({ facturate, iesite, paleti, inStoc: await IC.produseDinStoc(ids) });
}

// Scoate marfa pentru rândurile alese (cheile „comanda:produs"). Planul se
// reface în clipa aceea: se scoate ce e adevărat acum, nu ce arăta pagina.
// Întoarce { scoase: [...], erori: [...] }.
async function aplica(user, chei) {
  const CT = require("../modules/ct-park");
  const alese = new Set((chei || []).map(String));
  const randuri = (await citeste()).filter((r) => alese.has(r.cheie) && SE_SCOATE.includes(r.stare));
  const scoase = [], erori = [];
  for (const r of randuri) {
    for (const d of r.dePe) {
      const b = { destinatie: "comanda", comanda_id: r.comanda_id, observatii: `${PREFIX} (${r.facturi}) și nescoasă din depozit până acum`, faraAviz: true };
      b["pleaca_" + d.linie_id] = String(d.cantitate);
      try {
        // Ieșirea parțială cere și „cât rămâne", verificat cu ce zice sistemul.
        const acum = await require("./db").prepare("SELECT cantitate FROM ct_palet_linii WHERE id = ?").get(d.linie_id);
        b["ramane_" + d.linie_id] = String(Math.round((nr(acum && acum.cantitate) - d.cantitate) * 1000) / 1000);
        const x = await CT.iesirePartiala(user, d.palet_id, b);
        if (x && x.eroare) erori.push(`${r.numar} · ${r.denumire} · ${d.cod}: ${x.eroare}`);
        else scoase.push({ comanda: r.numar, produs: r.denumire, palet: d.cod, cantitate: d.cantitate, um: r.um });
      } catch (e) {
        erori.push(`${r.numar} · ${r.denumire} · ${d.cod}: ${e.message}`);
      }
    }
  }
  return { scoase, erori };
}

module.exports = { PREFIX, SE_SCOATE, plan, rezumat, citeste, aplica };
