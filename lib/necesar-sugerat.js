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
// VARIANTELE DE MATERIE PRIMĂ (Vali, 16.12.2026; lib/retete-variante.js). Un rând de rețetă cu variante devine un
// grup: componenta de bază și variantele ei, fiecare cu cantitatea ei propusă (istoricul ei, sau estimarea din
// cantitatea ei pe bucată). Pe comandă se alege din listă care se cere. Aleasă implicit e cea folosită la ultima
// producție a produsului, altfel cea de bază. Odată cerută una din grup, grupul nu mai e propus.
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
        `SELECT rc.componenta_id AS produs_id, rc.cantitate, rc.categorie, p.denumire, p.unitate_masura, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
           FROM retete_componente rc JOIN produse p ON p.id = rc.componenta_id WHERE rc.produs_id = ? ORDER BY rc.id`
      )
      .all(produsId)
      .catch(() => []);
    if (!reteta.length) continue;
    const variante = await require("./retete-variante").aleProdusului(produsId).catch(() => new Map());
    // Materia generică (lib/materie-generica.js): ce s-a folosit din oricare produs care îi ține locul e consumul ei.
    const MG = await require("./materie-generica").desfa(reteta.map((c) => c.produs_id).concat([...variante.values()].flatMap((v) => v.map((x) => x.produs_id)))).catch(() => new Map());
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
    const inCategorii = new Set(); // materiile categoriilor din rețetă: nu apar ca „folosit, dar nu e în rețetă"
    const pune = (id, date) => {
      const vechi = out.get(id);
      if (vechi && vechi.sugerat && date.sugerat) { vechi.sugerat = rotunjit(vechi.sugerat + date.sugerat, vechi.um); vechi.cantitate = text(vechi.sugerat, vechi.um); vechi.de_ce += "; " + date.de_ce; }
      else if (!vechi) out.set(id, date);
    };
    // Propunerea pentru o materie: { id, denumire, cod, um_produs, cantitate pe bucată }.
    const propune = (m) => {
      const id = Number(m.produs_id);
      const grup = MG.get(id) || [id];
      let f = folosit.get(id);
      if (grup.length > 1) {
        const ale = grup.map((g) => folosit.get(g)).filter(Boolean);
        f = ale.length ? { cantitate: ale.reduce((s, x) => s + x.cantitate, 0), um: ale[0].um, denumire: m.denumire } : undefined;
      }
      const um = unitate((f && f.um) || m.unitate_masura);
      if (f) {
        const scalat = atunci > 0 && acum > 0;
        const baza = scalat ? (f.cantitate * acum) / atunci : f.cantitate;
        const s = rotunjit(baza * (1 + PLUS), um);
        return {
          produs_id: id, denumire: m.denumire, cod: m.cod || "", um, sugerat: s, cantitate: text(s, um), sursa: "istoric", in_reteta: true,
          de_ce: `la ${veche.numar || "comanda #" + veche.id} s-au folosit ${text(Math.round(f.cantitate * 1000) / 1000, um)}${scalat ? ` pentru ${text(atunci, "")}; acum se cer ${text(acum, "")}` : ""}, plus 10%`,
        };
      }
      if (acum > 0 && nr(m.cantitate) > 0) {
        const s = rotunjit(nr(m.cantitate) * acum * (1 + PLUS), um);
        return { produs_id: id, denumire: m.denumire, cod: m.cod || "", um, sugerat: s, cantitate: text(s, um), sursa: "estimare", in_reteta: true, de_ce: `estimare din rețetă: ${text(nr(m.cantitate), um)} pe unitate × ${text(acum, "")}, plus 10% — fără istoric` };
      }
      return { produs_id: id, denumire: m.denumire, cod: m.cod || "", um, sugerat: 0, cantitate: "", sursa: "fara", in_reteta: true, de_ce: "comanda n-are o cantitate din care să se poată estima; scrie tu cât" };
    };
    for (const c of reteta) {
      const id = Number(c.produs_id);
      // RÂNDUL PE CATEGORIE (Vali, 17.12.2026: „la rețetă aleg ce e în stoc sau ce aleg eu dacă sunt mai multe";
      // lib/categorii-materii.js): materiile categoriei, cele de pe stoc întâi, cea mai veche marfă prima.
      // Una singură pe stoc → e propusă ea. Mai multe pe stoc, sau niciuna → alege omul (`deAles`), iar
      // „Cere tot" sare rândul. Varianta folosită ultima dată nu mai hotărăște singură aici.
      const numeCat = String(c.categorie || "").trim();
      if (numeCat) {
        const ale = (await require("./materie-generica").produseleCategoriei(numeCat).catch(() => [])).map((m) => ({ produs_id: Number(m.id), denumire: m.denumire, cod: m.cod, unitate_masura: m.unitate_masura, cantitate: c.cantitate, stocCat: nr(m.stoc), prima: m.prima_intrare || "" }));
        if (ale.length) {
          ale.sort((a, b) => (b.stocCat > 0) - (a.stocCat > 0) || String(a.prima || "9999").localeCompare(String(b.prima || "9999")) || a.produs_id - b.produs_id);
          const propuneri = ale.map((m) => Object.assign(propune(m), { de_baza: false, peStocCat: m.stocCat }));
          const peStoc = propuneri.filter((x) => x.peStocCat > 0);
          const rand = Object.assign({}, peStoc[0] || propuneri[0]);
          rand.categorie = numeCat;
          rand.deAles = peStoc.length !== 1;
          rand.motivAles = peStoc.length > 1 ? `${peStoc.length} materii din categorie sunt pe stoc` : peStoc.length ? "" : "nicio materie din categorie nu e pe stoc";
          rand.variante = propuneri;
          rand.grup = propuneri.map((x) => x.produs_id);
          rand.baza = { produs_id: id, denumire: "categoria " + numeCat };
          for (const x of propuneri) inCategorii.add(x.produs_id);
          pune(rand.produs_id, rand);
          continue;
        }
      }
      const alte = variante.get(id) || [];
      const membri = [c].concat(alte.map((v) => ({ produs_id: v.produs_id, denumire: v.denumire, cod: v.cod, unitate_masura: v.um, cantitate: v.cantitate == null ? c.cantitate : v.cantitate })));
      const propuneri = membri.map((m, i) => Object.assign(propune(m), { de_baza: i === 0 }));
      // Implicit: cea folosită ultima dată, altfel cea de bază.
      const aleasa = propuneri.find((x) => x.sursa === "istoric") || propuneri[0];
      const rand = Object.assign({}, aleasa);
      if (propuneri.length > 1) {
        rand.variante = propuneri;
        rand.grup = propuneri.map((x) => x.produs_id);
        rand.baza = { produs_id: id, denumire: c.denumire };
      }
      pune(rand.produs_id, rand);
    }
    // Ce s-a folosit ultima dată și nu e în rețetă.
    const inReteta = new Set(reteta.map((c) => Number(c.produs_id)));
    for (const v of variante.values()) for (const x of v) inReteta.add(Number(x.produs_id));
    for (const grup of MG.values()) for (const g of grup) inReteta.add(Number(g));
    for (const g of inCategorii) inReteta.add(Number(g));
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
  const deAles = [];
  for (const s of await pentru(cp)) {
    if ((s.grup || [s.produs_id]).some((id) => puse.has(nr(id)))) continue;
    // Rândul pe categorie cu mai multe materii pe stoc (sau niciuna): îl alege omul, nu „Cere tot".
    if (s.deAles) { deAles.push(s.categorie); continue; }
    if (!s.cantitate) { fara.push(s.denumire); continue; }
    const r = await FC.adaugaMaterie(cp.id, { produs_id: s.produs_id, nume: s.denumire, text: "" }, user, s.cantitate);
    if (r && r.adaugata) adaugate++;
  }
  return { gasita: true, adaugate, fara, deAles };
}

module.exports = { PLUS, cantitateDinText, rotunjit, pentru, cereTot };
