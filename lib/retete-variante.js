"use strict";
// Variante de materie primă pe un rând de rețetă.
//
// CEREREA LUI VALI, 16.12.2026: „Să ai mai multe variante de materii prime
// pentru același produs și să le alegi efectiv pe una sau alta când acesta intră
// în producție."
//
// CE ÎNSEAMNĂ. Un rând de rețetă are componenta lui (cea de bază) și poate avea
// oricâte variante: alte materii prime care pot ține locul ei — alt furnizor,
// alt grad de granulă, folie reciclată în loc de virgină. Fiecare variantă are
// cantitatea ei pe bucată; fără cantitate, se ia cea a componentei de bază.
//
// UNDE SE ALEGE. Pe comanda de producție, la „De cerut din depozit, după rețetă"
// (lib/necesar-sugerat.js, lib/furnizor-comanda.js): rândul cu variante are o
// listă din care se alege care se cere. Implicit e cea folosită la ultima
// producție a produsului, altfel cea de bază. Ce se cere rămâne pe comandă ca
// orice materie (comenzi_productie_materii) — de acolo se vede ce s-a ales.
// Odată cerută una din grup, rândul nu mai e propus.
//
// CE NU SE SCHIMBĂ. Costul din rețetă și forecastul de comandat se socotesc tot
// pe componenta de bază: varianta e o posibilitate, nu un consum sigur.
//
// Fiecare variantă adăugată sau scoasă lasă un rând în `retete_istoric`
// (fel „varianta_adaugata" / „varianta_scoasa"), ca restul schimbărilor de rețetă.

const db = require("./db");

const nr = (v) => {
  const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16);

// Validarea, fără bază: { ok } sau { eroare }.
//   reteta: [componenta_id...] ale produsului; existente: [{ componenta_id, varianta_id }]
function verifica({ produsId, componentaId, variantaId, cantitate, reteta, existente }) {
  const P = Number(produsId), C = Number(componentaId), V = Number(variantaId);
  if (!(P > 0) || !(C > 0) || !(V > 0)) return { eroare: "Alege componenta și varianta ei." };
  if (!(reteta || []).map(Number).includes(C)) return { eroare: "Componenta nu mai e în rețetă." };
  if (V === C) return { eroare: "Varianta e chiar componenta de bază." };
  if (V === P) return { eroare: "Produsul nu poate fi variantă în propria rețetă." };
  if ((existente || []).some((x) => Number(x.componenta_id) === C && Number(x.varianta_id) === V)) return { eroare: "Varianta e deja trecută la componenta asta." };
  if (cantitate !== "" && cantitate != null) {
    const q = nr(cantitate);
    if (!(q > 0)) return { eroare: "Cantitatea variantei trebuie să fie un număr mai mare ca zero (sau lasă câmpul gol: ia cantitatea componentei de bază)." };
  }
  return { ok: true };
}

// Variantele unui produs: Map componenta_id → [{ id, produs_id, denumire, cod, um, cantitate (null = a bazei) }].
async function aleProdusului(produsId) {
  const m = new Map();
  const randuri = await db
    .prepare(
      `SELECT v.id, v.componenta_id, v.varianta_id AS produs_id, v.cantitate, p.denumire, p.unitate_masura AS um,
              COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
         FROM retete_variante v JOIN produse p ON p.id = v.varianta_id
        WHERE v.produs_id = ? ORDER BY v.id`
    )
    .all(Number(produsId) || 0)
    .catch(() => []);
  for (const r of randuri) {
    const c = Number(r.componenta_id);
    if (!m.has(c)) m.set(c, []);
    m.get(c).push({ id: Number(r.id), produs_id: Number(r.produs_id), denumire: r.denumire, cod: r.cod || "", um: r.um || "", cantitate: r.cantitate == null ? null : Number(r.cantitate) });
  }
  return m;
}

async function istoric(produsId, componentaId, fel, nume, cantitate, user, nota) {
  await db
    .prepare(
      `INSERT INTO retete_istoric (produs_id, componenta_id, componenta_nume, fel, cantitate_noua, sursa, nota, utilizator_id, utilizator_nume, la)
       VALUES (?, ?, ?, ?, ?, 'om', ?, ?, ?, ?)`
    )
    .run(produsId, componentaId, nume, fel, cantitate, nota || null, (user && user.id) || null, (user && user.nume) || null, acumRo())
    .catch((e) => console.error("[retete-variante] istoric:", e.message));
}

async function adauga(produsId, componentaId, variantaId, cantitate, user) {
  const P = Number(produsId), C = Number(componentaId), V = Number(variantaId);
  const reteta = (await db.prepare("SELECT componenta_id FROM retete_componente WHERE produs_id = ?").all(P).catch(() => [])).map((x) => Number(x.componenta_id));
  const existente = await db.prepare("SELECT componenta_id, varianta_id FROM retete_variante WHERE produs_id = ?").all(P).catch(() => []);
  const v = verifica({ produsId: P, componentaId: C, variantaId: V, cantitate, reteta, existente });
  if (!v.ok) return v;
  const prod = await db.prepare("SELECT id, denumire FROM produse WHERE id = ?").get(V).catch(() => null);
  if (!prod) return { eroare: "Varianta aleasă nu există în catalog." };
  const baza = await db.prepare("SELECT denumire FROM produse WHERE id = ?").get(C).catch(() => null);
  const q = cantitate === "" || cantitate == null ? null : nr(cantitate);
  await db
    .prepare("INSERT INTO retete_variante (produs_id, componenta_id, varianta_id, cantitate, creat_la, creat_de) VALUES (?, ?, ?, ?, ?, ?)")
    .run(P, C, V, q, acumRo(), (user && user.nume) || null);
  await istoric(P, V, "varianta_adaugata", prod.denumire, q, user, `variantă pentru ${baza ? baza.denumire : "#" + C}`);
  return { ok: true, nume: prod.denumire, baza: baza ? baza.denumire : "" };
}

async function scoate(produsId, id, user) {
  const r = await db
    .prepare("SELECT v.*, p.denumire, b.denumire AS baza FROM retete_variante v LEFT JOIN produse p ON p.id = v.varianta_id LEFT JOIN produse b ON b.id = v.componenta_id WHERE v.id = ? AND v.produs_id = ?")
    .get(Number(id) || 0, Number(produsId) || 0)
    .catch(() => null);
  if (!r) return { eroare: "Varianta nu mai există." };
  await db.prepare("DELETE FROM retete_variante WHERE id = ?").run(r.id);
  await istoric(r.produs_id, r.varianta_id, "varianta_scoasa", r.denumire, r.cantitate, user, `variantă pentru ${r.baza || "#" + r.componenta_id}`);
  return { ok: true, nume: r.denumire };
}

module.exports = { verifica, aleProdusului, adauga, scoate };
