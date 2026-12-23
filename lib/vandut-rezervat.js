"use strict";
// Marfa vândută dar încă în depozit: rezervare fermă pe comanda ei.
//
// CE A CERUT VALI, 23.12.2026, după ce o factură a plecat cu marfă nescoasă din
// depozit (comanda 248):
//   „Să pot să facturez și fără marfa scoasă, dar marfa să rămână rezervată
//    ferm, să nu o mai poată scoate cineva, eventual să apară peste tot marfa
//    vândută, dar să pot face aviz după."
//   „Să se poată scoate doar pentru comanda pentru care a fost deja vândută."
//   „Și când o scoatem, să putem face aviz, că o livrăm."
//
// CE SCHIMBĂ FAȚĂ DE 04.12.2026. Atunci regula era zid: nu se facturează marfă
// nescoasă din depozit. Zidul a apărut pentru că o factură nu scăzuse stocul și
// marfa a rămas în ERP după ce plecase fizic. Acum regula se relaxează, dar nu
// se desființează: facturarea fără ieșire e o ALEGERE explicită la facturare,
// iar prețul ei e că marfa se blochează ferm pe comanda aia.
//
// CELE PATRU REGULI ALE REZERVĂRII FERME:
//   1. NU EXPIRĂ. Rezervarea obișnuită (lib/rezervare-comanda.js) are o dată
//      până la care ține; asta nu are. Marfa e vândută, nu pusă deoparte.
//   2. NU SE ELIBEREAZĂ DIN BUTON. Rezervarea obișnuită se eliberează de cine
//      are acces la depozit. Asta se desface doar prin stornarea facturii sau
//      anularea comenzii (Vali, 23.12.2026: „ok cu decizia ta"). Dacă ar exista
//      buton, cineva l-ar apăsa ca să rezolve o urgență și n-ai mai avea
//      garanția pentru care ai făcut-o.
//   3. SE SCOATE DOAR PE COMANDA EI. Pentru orice altă comandă, depozitul o
//      refuză: cantitatea nu intră în stocul disponibil al nimănui altcuiva.
//   4. SE STINGE LA IEȘIRE. Când marfa iese din CT-Park pe comanda ei, se
//      consumă singură — a plecat de-adevăratelea — și atunci se poate face
//      avizul de livrare, ca la orice ieșire.
//
// UNDE SE VEDE. „vândută", nu „rezervată": în Stoc la zi, pe fișa produsului și
// în potrivirea comenzii cu depozitul. Cuvântul contează — „rezervată" lasă
// impresia că se mai poate desface.
//
// CÂT SE REZERVĂ. Pe fiecare linie care cere ieșire din depozit:
//      vândut și nescos = facturat − ieșit,  minim 0
// adică exact bucata plătită de client care stă încă pe raft. Ce a ieșit deja
// nu se mai rezervă: a plecat.

const STARE = "vanduta";
const EPS = 1e-6;

const nr = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const rot6 = (v) => Math.max(0, Math.round(v * 1e6) / 1e6);

// Socoteala, fără bază de date.
//   linii — rezultatul lui lib/iesit-comanda.socoteste().linii, adică fiecare cu
//           { id, produs_id, denumire, um, comandat, facturat, iesit, cere }
// Întoarce doar liniile care au de rezervat ferm.
function socoteste(linii) {
  const out = [];
  for (const l of linii || []) {
    if (!l || !l.cere) continue;            // ce nu stă în CT-Park n-are ce rezerva
    if (l.altaUnitate) continue;            // ieșire în altă unitate: nu se pot compara cantitățile
    const cant = rot6(nr(l.facturat) - nr(l.iesit));
    if (cant <= EPS) continue;
    out.push({ linie_id: l.id, produs_id: Number(l.produs_id), denumire: l.denumire || "", um: l.um || "", cantitate: cant });
  }
  return out;
}

const db = () => require("./db");

// Rezervările ferme ale unei comenzi, așa cum sunt acum în bază.
async function aleComenzii(comandaId) {
  return db()
    .prepare(`SELECT id, linie_id, produs_id, cantitate FROM rezervari_stoc WHERE comanda_id = ? AND stare = '${STARE}'`)
    .all(Number(comandaId))
    .catch(() => []);
}

// Pune rezervarea fermă pe comandă, după facturare. Idempotentă: rescrie ce era
// ferm pe comanda asta cu ce rezultă acum din facturat − ieșit, deci o a doua
// facturare parțială nu dublează cantitățile.
//   linii — liniile din lib/iesit-comanda.socoteste(), RECALCULATE după facturare
async function pune(comandaId, linii, user) {
  const d = db();
  const id = Number(comandaId);
  const de = (user && (user.nume || user.email)) || "?";
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const noi = socoteste(linii);
  await d.prepare(`UPDATE rezervari_stoc SET stare = 'inlocuita' WHERE comanda_id = ? AND stare = '${STARE}'`).run(id).catch(() => null);
  for (const r of noi) {
    await d
      .prepare(
        `INSERT INTO rezervari_stoc (comanda_id, linie_id, produs_id, cantitate, creata_la, expira_la, stare, creata_de)
         VALUES (?, ?, ?, ?, ?, NULL, '${STARE}', ?)`
      )
      .run(id, r.linie_id || null, r.produs_id, r.cantitate, acum, de)
      .catch(() => null);
  }
  return noi;
}

// Marfa a ieșit din depozit pe comanda ei: rezervarea fermă s-a consumat, pe cât
// a ieșit. Se recalculează din nou din facturat − ieșit, deci o ieșire parțială
// lasă în urmă exact restul.
async function dupaIesire(comandaId, linii, user) {
  return pune(comandaId, linii, user);
}

// Storno de factură sau anulare de comandă: marfa se întoarce în stocul liber.
async function elibereaza(comandaId, motiv) {
  const d = db();
  const r = await d
    .prepare(`UPDATE rezervari_stoc SET stare = 'eliberata' WHERE comanda_id = ? AND stare = '${STARE}'`)
    .run(Number(comandaId))
    .catch(() => null);
  return r && r.changes ? r.changes : 0;
}

// Cât e vândut și nescos, pe produs, în toată baza. Pentru Stoc la zi.
async function peProduse() {
  const randuri = await db()
    .prepare(
      `SELECT produs_id, comanda_id, COALESCE(SUM(cantitate), 0) AS cantitate
         FROM rezervari_stoc WHERE stare = '${STARE}' GROUP BY produs_id, comanda_id`
    )
    .all()
    .catch(() => []);
  const m = new Map();
  for (const r of randuri) {
    const k = Number(r.produs_id);
    const x = m.get(k) || { cantitate: 0, comenzi: [] };
    x.cantitate += nr(r.cantitate);
    x.comenzi.push(Number(r.comanda_id));
    m.set(k, x);
  }
  return m;
}

// Refuzul pe care îl vede omul din depozit când încearcă să scoată marfă
// vândută pe altă comandă.
function refuzAltaComanda(denumire, comenzi) {
  const care = (comenzi || []).filter(Boolean);
  return `${denumire || "Produsul"} e vândut și rezervat ferm pe ${
    care.length === 1 ? "comanda " + care[0] : "comenzile " + care.join(", ")
  }. Marfa are factură emisă și se poate scoate doar pe comanda ei. Dacă factura a fost greșită, se stornează întâi.`;
}

module.exports = { STARE, EPS, socoteste, aleComenzii, pune, dupaIesire, elibereaza, peProduse, refuzAltaComanda };
