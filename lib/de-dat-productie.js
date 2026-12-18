"use strict";
// DEPOZIT → DE DAT ÎN PRODUCȚIE (Vali, 10.12.2026): „Nu văd marfa cerută în
// depozit pentru producție, adică câtă a cerut producția, și fă separat
// producție / depozit ca și culori. Trebuie văzută cantitatea cerută de
// producție; restul va returna."
//
// Ce are depozitul de dat producției, strâns din două locuri:
//   • materiile scrise pe comenzile de producție trimise în producție și
//     neterminate (lib/furnizor-comanda.js, materiileComenzii), cu cantitatea
//     cerută, cât s-a dat deja (ieșirile legate de comandă, lib/loturi.js) și
//     paleții de pe care se ia, cei mai vechi întâi;
//   • cererile de materie primă făcute de producție (cereri_materie_prima),
//     neînchise.
// Depozitul dă de obicei paletul întreg; ce rămâne nefolosit se întoarce cu
// „Întoarce restul" (lib/neconform.js, dinProductie cu bun: true).
const db = require("./db");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const rot = (v) => Math.round(nr(v) * 1000) / 1000;

// „500 kg" → { numar: 500, um: "kg" }; „70%" sau text liber → null (nu e o cantitate de dat).
function cantitateCeruta(text) {
  const m = String(text || "").trim().match(/^(\d+(?:[.,]\d+)?)\s*([A-Za-zăâîșțĂÂÎȘȚ]{0,6})\.?$/);
  if (!m) return null;
  return { numar: nr(m[1]), um: (m[2] || "").toLowerCase() };
}

// MATERIA GENERICĂ (Vali, 17.12.2026; lib/materie-generica.js): pentru un produs
// generic se iau paleții tuturor produselor care îi țin locul, oricare ar fi
// producătorul, tot cei mai vechi întâi. `desfacute`: Map id → [el + membrii lui].
async function paletiPentru(produse, desfacute) {
  const ids = [...new Set(produse.map(Number).filter(Boolean))];
  if (!ids.length) return new Map();
  const MG = desfacute || (await require("./materie-generica").desfa(ids).catch(() => new Map()));
  const toate = [...new Set(ids.flatMap((id) => MG.get(id) || [id]))];
  const r = await db
    .prepare(
      `SELECT pl.produs_id, pl.cantitate, pl.um, p.id AS palet_id, p.cod, p.lot, p.data_intrare, pr.denumire AS produs,
              COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), '')) AS furnizor,
              (SELECT COUNT(*) FROM ct_palet_linii x WHERE x.palet_id = p.id AND x.cantitate > 0) AS linii,
              (SELECT STRING_AGG(l.adresa, ', ') FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS loc
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
         LEFT JOIN produse pr ON pr.id = pl.produs_id LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND pl.cantitate > 0 AND pl.produs_id IN (${toate.join(",")})
        ORDER BY p.data_intrare, p.id`
    )
    .all()
    .catch(() => []);
  const peProdus = new Map();
  for (const p of r) (peProdus.get(Number(p.produs_id)) || peProdus.set(Number(p.produs_id), []).get(Number(p.produs_id))).push(p);
  const h = new Map();
  for (const id of ids) {
    const grup = MG.get(id) || [id];
    if (grup.length === 1) { if (peProdus.has(id)) h.set(id, peProdus.get(id)); continue; }
    // Paleții membrilor, într-o singură coadă FIFO.
    const coada = grup.flatMap((g) => peProdus.get(g) || []).sort((a, b) => String(a.data_intrare || "").localeCompare(String(b.data_intrare || "")) || a.palet_id - b.palet_id);
    if (coada.length) h.set(id, coada);
  }
  return h;
}

// CE SE SCOATE LA O APĂSARE (Vali, 14.12.2026): „la apăsare scoatere, dă toată
// marfa din depozit; recomandă tu ce să scoți pe FIFO."
//
// Paleții ÎNTREGI, cei mai vechi întâi, până acoperă cât mai e de dat din
// materie. Fără cantitate numărabilă pe comandă (text sau procent) se ia un
// singur palet, cel mai vechi. Restul nefolosit se întoarce cu „Întoarce".
// Rămân pe dinafară, cu motivul scris, cazurile în care ERP-ul ar ghici:
//   • paletul are și altă marfă pe el — ar ieși și aceea;
//   • unitatea cerută e alta decât cea de pe palet (kg cerut, role pe palet).
function recomanda(m, paletiiProdusului) {
  const toti = paletiiProdusului || [];
  if (!m.produs_id) return { paleti: [], motiv: "materia nu e din catalog" };
  if (!toti.length) return { paleti: [], motiv: "nu e pe stoc" };
  if (m.ramas !== null && !(m.ramas > 0.0005)) return { paleti: [], motiv: "" };
  if (m.ramas === null && m.dat > 0) return { paleti: [], motiv: "" };
  const curati = toti.filter((p) => Number(p.linii) <= 1);
  if (!curati.length) return { paleti: [], motiv: "paleții au și altă marfă pe ei — se aleg de mână" };
  const umCeruta = m.ceruta ? String(m.ceruta.um || "").toLowerCase() : "";
  const umPalet = String(curati[0].um || "").toLowerCase();
  if (umCeruta && umPalet && umCeruta !== umPalet) return { paleti: [], motiv: `cerut în ${umCeruta}, pe palet e în ${umPalet} — se alege de mână` };
  const out = [];
  let adunat = 0;
  for (const p of curati) {
    out.push(p);
    adunat += nr(p.cantitate);
    if (m.ramas === null || adunat >= m.ramas - 0.0005) break;
  }
  const lipsa = m.ramas !== null && adunat < m.ramas - 0.0005 ? rot(m.ramas - adunat) : 0;
  return { paleti: out, total: rot(adunat), um: curati[0].um || "", motiv: lipsa ? `pe stoc sunt doar ${rot(adunat)}; mai lipsesc ${lipsa}` : "" };
}

// Scoate din depozit, spre producție, paleții recomandați ai unei comenzi.
// `iesire` e funcția de ieșire întreagă din modules/ct-park.js (aceeași ca la
// „Ieșire marfă"), dată din afară ca lib-ul să nu depindă de module.
async function scoate(cpId, user, iesire) {
  const tot = await lista();
  const x = tot.comenzi.find((c) => Number(c.cp.id) === Number(cpId));
  if (!x) return { ok: false, eroare: "Comanda de producție nu mai e în lista „De dat în producție”." };
  const paleti = [];
  for (const m of x.materii) for (const p of (m.recomandare && m.recomandare.paleti) || []) if (!paleti.some((y) => y.palet_id === p.palet_id)) paleti.push(p);
  if (!paleti.length) {
    const motive = x.materii.map((m) => m.recomandare && m.recomandare.motiv).filter(Boolean);
    return { ok: false, eroare: motive.length ? "Nu pot alege singur paleții: " + motive.join("; ") + "." : "Materia cerută e deja dată." };
  }
  const r = await iesire(user, { paleti: paleti.map((p) => p.palet_id), destinatie: "productie", comanda_productie_id: x.cp.id, observatii: `Pentru producție ${x.cp.numar || "#" + x.cp.id} — paleții cei mai vechi (FIFO)` });
  if (r.eroare) return { ok: false, eroare: r.eroare };
  const scosi = paleti.filter((p) => (r.scoase || []).map(Number).includes(Number(p.palet_id)));
  return { ok: true, scoase: r.scoase || [], paleti: scosi, numar: x.cp.numar || "#" + x.cp.id };
}

async function lista() {
  const FC = require("./furnizor-comanda");
  const CL = require("./cost-loturi");
  const comenzi = await db
    .prepare(
      `SELECT cp.*, COALESCE(p.nume, NULLIF(TRIM(cp.client_text), ''), '') AS client
         FROM comenzi_productie cp LEFT JOIN parteneri p ON p.id = cp.partener_id
        WHERE cp.status NOT IN ('anulata', 'finalizata') AND cp.finalizata_etape_la IS NULL
          AND (cp.trimisa_productie_la IS NOT NULL OR EXISTS (SELECT 1 FROM ct_iesiri i WHERE i.comanda_productie_id = cp.id AND i.intoarsa_la IS NULL))
        ORDER BY COALESCE(NULLIF(cp.data_livrare, ''), '9999'), cp.id LIMIT 80`
    )
    .all()
    .catch((e) => { console.error("[de-dat-productie] comenzile:", e.message); return []; });
  const out = [];
  for (const cp of comenzi) {
    const materii = await FC.materiileComenzii(cp).catch(() => []);
    const date = await CL.iesiriPeLoturi("i.comanda_productie_id = ?", [cp.id]);
    if (!materii.length && !date.length) continue;
    out.push({ cp, materii, date });
  }
  const cerute = out.flatMap((x) => x.materii.map((m) => m.produs_id));
  const MG = await require("./materie-generica").desfa(cerute).catch(() => new Map());
  const paleti = await paletiPentru(cerute, MG);
  for (const x of out) {
    for (const m of x.materii) {
      const c = cantitateCeruta(m.cantitate);
      // La materia generică se numără ce a ieșit din oricare produs care îi ține locul.
      const grup = new Set(m.produs_id ? MG.get(Number(m.produs_id)) || [Number(m.produs_id)] : []);
      m.generica = grup.size > 1;
      const dat = m.produs_id ? rot(x.date.filter((d) => grup.has(Number(d.produs_id))).reduce((s, d) => s + d.cantitate, 0)) : 0;
      m.ceruta = c;
      m.dat = dat;
      m.ramas = c ? Math.max(0, rot(c.numar - dat)) : null;
      m.paleti = m.produs_id ? (paleti.get(Number(m.produs_id)) || []).slice(0, 4) : [];
      m.peStoc = m.produs_id ? rot((paleti.get(Number(m.produs_id)) || []).reduce((s, p) => s + nr(p.cantitate), 0)) : 0;
      m.recomandare = recomanda(m, m.produs_id ? paleti.get(Number(m.produs_id)) || [] : []);
    }
    // Comanda mai are de primit dacă o materie n-are cantitate numărabilă sau mai e rest de dat.
    x.deDat = x.materii.some((m) => m.ramas === null ? m.dat === 0 : m.ramas > 0.0005);
  }
  const cereri = await db
    .prepare(
      `SELECT m.*, p.denumire AS produs, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod, cp.numar AS productie_numar
         FROM cereri_materie_prima m LEFT JOIN produse p ON p.id = m.produs_id LEFT JOIN comenzi_productie cp ON cp.id = m.productie_id
        WHERE m.status IN ('ceruta', 'confirmata') ORDER BY COALESCE(NULLIF(m.termen_cerut, ''), '9999'), m.id LIMIT 80`
    )
    .all()
    .catch(() => []);
  const paletiCereri = await paletiPentru(cereri.map((c) => c.produs_id));
  for (const c of cereri) c.paleti = c.produs_id ? (paletiCereri.get(Number(c.produs_id)) || []).slice(0, 4) : [];
  return { comenzi: out, cereri };
}

// RESTUL RĂMAS DUPĂ CE S-A PRODUS (Vali, 17.12.2026: „După ce s-a produs și
// rămâne marfă nu dă să bagi înapoi marfa… înainte mergea, a dispărut în
// ultima vreme"). „Întoarce" stătea doar pe cardurile de mai sus, iar cardul
// unei comenzi dispare când producția o termină — tocmai atunci se vede ce a
// rămas. Aici e marfa dată în producție în ultimele zile care nu mai are card:
// pe comenzi terminate sau anulate și ieșirile fără comandă. Tot ce se mai
// poate întoarce dintr-o ieșire (lib/neconform.js, iesiriProductie) rămâne la
// îndemână, cele mai noi întâi.
const ZILE_REST = 14;
const ZILE_REST_MAX = 45;
async function deIntors(zile, cuCard) {
  const z = Math.min(ZILE_REST_MAX, Math.max(1, Math.round(nr(zile)) || ZILE_REST));
  // Ieșirile închise cu „0" (producția a folosit tot) nu mai au ce întoarce.
  const ies = (await require("./neconform").iesiriProductie(z)).filter((i) => !i.rest_inchis_la);
  if (!ies.length) return [];
  const legate = await db
    .prepare(
      `SELECT i.id, i.comanda_productie_id, cp.numar, cp.tip_produs, cp.status, cp.finalizata_etape_la
         FROM ct_iesiri i LEFT JOIN comenzi_productie cp ON cp.id = i.comanda_productie_id
        WHERE i.id IN (${ies.map((i) => Number(i.id)).join(",")})`
    )
    .all()
    .catch((e) => { console.error("[de-dat-productie] comenzile ieșirilor:", e.message); return []; });
  const h = new Map(legate.map((x) => [Number(x.id), x]));
  const peCard = new Set((cuCard || []).map(Number));
  return ies
    .map((i) => {
      const l = h.get(Number(i.id)) || {};
      const cp = Number(l.comanda_productie_id) || null;
      return {
        iesire_id: Number(i.id), data: i.data, palet_id: Number(i.palet_id), cod: i.cod, lot: i.lot || "", denumire: i.denumire, um: i.um || "",
        iesit: rot(i.iesit), intors: rot(i.intors), ramas: rot(i.ramas),
        productie_id: cp, productie_numar: cp ? l.numar || "#" + cp : "", tip_produs: l.tip_produs || "",
        terminata: Boolean(cp && (["finalizata", "anulata"].includes(String(l.status || "")) || l.finalizata_etape_la)),
      };
    })
    .filter((x) => !(x.productie_id && peCard.has(x.productie_id)));
}

module.exports = { cantitateCeruta, lista, recomanda, scoate, deIntors, ZILE_REST, ZILE_REST_MAX };
