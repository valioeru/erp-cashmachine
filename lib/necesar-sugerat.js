"use strict";
// CE MATERIE PRIMĂ SĂ CEARĂ PRODUCȚIA DIN DEPOZIT, propus de ERP (Vali, 15.12.2026):
//   „La adăugare în producție, un produs cu rețetă: se sugerează automat ce materie primă să ceară din depozit, bazat
//    pe istoric; doar la produs nou se estimează. Tot timpul din depozit se cere cu 10% mai mult decât s-a utilizat
//    ultima dată."
//
// DE UNDE VINE CANTITATEA, pe fiecare ingredient din rețeta produsului:
//   • ISTORIC — ultima comandă de producție a aceluiași produs la care depozitul a dat materie. „Utilizat" = ce a
//     ieșit din depozit pe comanda aceea minus ce s-a întors (lib/cost-loturi.js, aceleași cifre ca în fișa de lot).
//     Dacă se știe cât s-a produs atunci și cât se cere acum, consumul se raportează la cantitatea comenzii de acum;
//     dacă nu, se ia cantitatea de atunci ca atare. Peste asta, +10%.
//   • ESTIMARE — produs fără istoric: cantitatea din rețetă (pe o unitate) × cantitatea comenzii, +10%.
//     Fără cantitate pe comandă nu se poate estima: ingredientul apare fără cifră și omul o scrie.
// Ce s-a folosit ultima dată și nu e în rețetă apare și el, marcat — de obicei rețeta e cea rămasă în urmă.
//
// Aici nu se scrie nimic: propunerea se vede pe comanda de producție, iar omul o cere cu un buton (tot sau pe rând).
const db = require("./db");

const PLUS = 0.1; // rezerva cerută peste ultimul consum
const nr = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// „5.000 buc", „1 250,5 kg", „800" → numărul. Punctul urmat de exact trei cifre e despărțitor de mii.
function cantitateDinText(t) {
  const m = String(t == null ? "" : t).trim().match(/^(\d[\d.\s]*(?:,\d+)?)/);
  if (!m) return 0;
  let s = m[1].replace(/\s/g, "");
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "");
  return nr(s.replace(",", "."));
}

// Unitatea produsului, dacă e chiar o unitate (unele produse au denumirea în câmpul de unitate).
function unitate(u) {
  const s = String(u || "").trim();
  return s && s.length <= 8 ? s.toLowerCase() : "";
}

// Rotunjirea în sus: bucățile întregi, restul la o zecimală (la zecile de kg, la întreg).
function rotunjit(x, um) {
  if (!(x > 0)) return 0;
  if (/^(buc|bucati|bucăți|pcs|set|role|rola|rolă|coli|coala)\.?$/.test(um) || x >= 50) return Math.ceil(x - 1e-9);
  return Math.ceil(x * 10 - 1e-9) / 10;
}
const text = (x, um) => `${x.toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${um ? " " + um : ""}`;

// Cantitatea cerută pe comanda asta din produsul dat: linia lui, altfel cantitatea comenzii.
async function cantitateaComenzii(cp, produsId) {
  const l = await db.prepare("SELECT cantitate FROM comenzi_productie_linii WHERE comanda_id = ? AND produs_id = ? ORDER BY ordine, id LIMIT 1").get(nr(cp.id), produsId).catch(() => null);
  return cantitateDinText(l && l.cantitate) || cantitateDinText(cp.cantitate);
}

// Ultima comandă de producție a produsului (alta decât asta) la care depozitul a dat materie.
async function ultimaComanda(cp, produsId) {
  return db
    .prepare(
      `SELECT c.* FROM comenzi_productie c
        WHERE c.id <> ? AND c.status <> 'anulata'
          AND (c.produs_id = ? OR EXISTS (SELECT 1 FROM comenzi_productie_linii l WHERE l.comanda_id = c.id AND l.produs_id = ?))
          AND EXISTS (SELECT 1 FROM ct_iesiri i WHERE i.comanda_productie_id = c.id AND i.intoarsa_la IS NULL)
        ORDER BY c.id DESC LIMIT 1`
    )
    .get(nr(cp.id), produsId, produsId)
    .catch(() => null);
}

// Propunerea pentru comanda de producție: [{ produs_id, denumire, cod, um, sugerat, cantitate (text), sursa, de_ce, in_reteta }].
async function pentru(cp) {
  if (!cp) return [];
  const FC = require("./furnizor-comanda");
  const CL = require("./cost-loturi");
  const produse = await FC.produseleProductiei(cp);
  const out = new Map();
  for (const produsId of produse) {
    const reteta = await db
      .prepare(
        `SELECT rc.componenta_id AS produs_id, rc.cantitate, p.denumire, p.unitate_masura, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
           FROM retete_componente rc JOIN produse p ON p.id = rc.componenta_id WHERE rc.produs_id = ? ORDER BY rc.id`
      )
      .all(produsId)
      .catch(() => []);
    if (!reteta.length) continue;
    const acum = await cantitateaComenzii(cp, produsId);
    const veche = await ultimaComanda(cp, produsId);
    const folosit = new Map();
    let atunci = 0;
    if (veche) {
      for (const d of await CL.iesiriPeLoturi("i.comanda_productie_id = ?", [veche.id])) {
        if (!d.produs_id || !(d.cantitate > 0)) continue;
        const x = folosit.get(d.produs_id) || { cantitate: 0, um: d.um || "", denumire: d.denumire };
        x.cantitate += d.cantitate;
        folosit.set(d.produs_id, x);
      }
      atunci = nr(veche.cost_loturi_cantitate) || (await cantitateaComenzii(veche, produsId));
    }
    const pune = (id, date) => {
      const vechi = out.get(id);
      if (vechi && vechi.sugerat && date.sugerat) { vechi.sugerat = rotunjit(vechi.sugerat + date.sugerat, vechi.um); vechi.cantitate = text(vechi.sugerat, vechi.um); vechi.de_ce += "; " + date.de_ce; }
      else if (!vechi) out.set(id, date);
    };
    for (const c of reteta) {
      const id = Number(c.produs_id);
      const f = folosit.get(id);
      const um = unitate((f && f.um) || c.unitate_masura);
      if (f) {
        const scalat = atunci > 0 && acum > 0;
        const baza = scalat ? (f.cantitate * acum) / atunci : f.cantitate;
        const s = rotunjit(baza * (1 + PLUS), um);
        pune(id, {
          produs_id: id, denumire: c.denumire, cod: c.cod || "", um, sugerat: s, cantitate: text(s, um), sursa: "istoric", in_reteta: true,
          de_ce: `la ${veche.numar || "comanda #" + veche.id} s-au folosit ${text(Math.round(f.cantitate * 1000) / 1000, um)}${scalat ? ` pentru ${text(atunci, "")}; acum se cer ${text(acum, "")}` : ""}, plus 10%`,
        });
      } else if (acum > 0 && nr(c.cantitate) > 0) {
        const s = rotunjit(nr(c.cantitate) * acum * (1 + PLUS), um);
        pune(id, { produs_id: id, denumire: c.denumire, cod: c.cod || "", um, sugerat: s, cantitate: text(s, um), sursa: "estimare", in_reteta: true, de_ce: `estimare din rețetă: ${text(nr(c.cantitate), um)} pe unitate × ${text(acum, "")}, plus 10% — produsul n-are încă istoric` });
      } else {
        pune(id, { produs_id: id, denumire: c.denumire, cod: c.cod || "", um, sugerat: 0, cantitate: "", sursa: "fara", in_reteta: true, de_ce: "comanda n-are o cantitate din care să se poată estima; scrie tu cât" });
      }
    }
    // Ce s-a folosit ultima dată și nu e în rețetă.
    const inReteta = new Set(reteta.map((c) => Number(c.produs_id)));
    for (const [id, f] of folosit) {
      if (inReteta.has(id)) continue;
      const um = unitate(f.um);
      const scalat = atunci > 0 && acum > 0;
      const s = rotunjit((scalat ? (f.cantitate * acum) / atunci : f.cantitate) * (1 + PLUS), um);
      pune(id, { produs_id: id, denumire: f.denumire, cod: "", um, sugerat: s, cantitate: text(s, um), sursa: "istoric", in_reteta: false, de_ce: `folosit la ${veche.numar || "comanda #" + veche.id} (${text(Math.round(f.cantitate * 1000) / 1000, um)}), dar nu e în rețetă; plus 10%` });
    }
  }
  return [...out.values()];
}

// Cere din depozit tot ce e propus și încă nu e pe comandă. Întoarce câte materii a adăugat.
async function cereTot(cpId, user) {
  const FC = require("./furnizor-comanda");
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { gasita: false };
  const puse = new Set((await FC.materiileComenzii(cp)).map((m) => nr(m.produs_id)).filter(Boolean));
  let adaugate = 0;
  const fara = [];
  for (const s of await pentru(cp)) {
    if (puse.has(s.produs_id)) continue;
    if (!s.cantitate) { fara.push(s.denumire); continue; }
    const r = await FC.adaugaMaterie(cp.id, { produs_id: s.produs_id, nume: s.denumire, text: "" }, user, s.cantitate);
    if (r && r.adaugata) adaugate++;
  }
  return { gasita: true, adaugate, fara };
}

module.exports = { PLUS, cantitateDinText, rotunjit, pentru, cereTot };
