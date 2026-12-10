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

async function paletiPentru(produse) {
  const ids = [...new Set(produse.map(Number).filter(Boolean))];
  if (!ids.length) return new Map();
  const r = await db
    .prepare(
      `SELECT pl.produs_id, pl.cantitate, pl.um, p.id AS palet_id, p.cod, p.lot, p.data_intrare,
              (SELECT STRING_AGG(l.adresa, ', ') FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS loc
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
        WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND pl.cantitate > 0 AND pl.produs_id IN (${ids.join(",")})
        ORDER BY p.data_intrare, p.id`
    )
    .all()
    .catch(() => []);
  const h = new Map();
  for (const p of r) (h.get(Number(p.produs_id)) || h.set(Number(p.produs_id), []).get(Number(p.produs_id))).push(p);
  return h;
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
  const paleti = await paletiPentru(out.flatMap((x) => x.materii.map((m) => m.produs_id)));
  for (const x of out) {
    for (const m of x.materii) {
      const c = cantitateCeruta(m.cantitate);
      const dat = m.produs_id ? rot(x.date.filter((d) => Number(d.produs_id) === Number(m.produs_id)).reduce((s, d) => s + d.cantitate, 0)) : 0;
      m.ceruta = c;
      m.dat = dat;
      m.ramas = c ? Math.max(0, rot(c.numar - dat)) : null;
      m.paleti = m.produs_id ? (paleti.get(Number(m.produs_id)) || []).slice(0, 4) : [];
      m.peStoc = m.produs_id ? rot((paleti.get(Number(m.produs_id)) || []).reduce((s, p) => s + nr(p.cantitate), 0)) : 0;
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

module.exports = { cantitateCeruta, lista };
