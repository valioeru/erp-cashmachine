"use strict";
// MATERIA GENERICĂ ÎN REȚETE.
//
// CEREREA LUI VALI, 17.12.2026, cu poza rețetei: „La rețetă, aici să alegi
// generic «granulă LDPE cu un MFI» ceva și el să ia FIFO de la orice producător;
// prețul exact însă se fixează când iese marfa din depozit și se știe exact
// prețul ei de la acel furnizor, FIFO."
//
// CE ERA. Rețeta cerea un produs anume („LDPE LD105BR ExxonMobil"), deși în
// producție intră orice LDPE cu același MFI, de la cine e pe stoc. Cine făcea
// rețeta trebuia să ghicească producătorul, iar depozitul vedea „nu e pe stoc"
// când pe raft era aceeași granulă de la altcineva.
//
// CE E ACUM. Un produs din catalog poate fi „materie generică" (`produse.e_generic`):
// nu se cumpără și nu stă pe raft el însuși, ci ține locul mai multor produse
// concrete — membrii lui (`produse.generic_id` pe fiecare). În rețetă se pune
// genericul. De acolo:
//   • depozitul vede, la „De dat în producție", paleții TUTUROR membrilor, cei
//     mai vechi întâi, oricare ar fi producătorul, și scoate FIFO dintre ei;
//   • ce s-a dat se numără pe generic, oricare membru a ieșit;
//   • costul comenzii de producție e cel al loturilor ieșite efectiv
//     (lib/cost-loturi.js) — prețul se fixează la ieșire, de pe lotul scos;
//   • până atunci, costul din rețetă ia prețul lotului care urmează la rând pe
//     FIFO (lib/cost.js), ca estimare.
// Un produs e membrul unui singur generic. Un generic nu e membrul altuia.
//
// SCHIMBAT ÎN ACEEAȘI ZI (Vali, 17.12.2026: „Componenta să fie generică, nu
// produsul. Generic la rețete." — și a ales: „după categoria produsului").
// Genericul nu mai e un produs din nomenclator, ci RÂNDUL DIN REȚETĂ: în rețetă
// se alege o CATEGORIE de produse (`produse.categorie`, de exemplu „Granulă LDPE
// MFI 2") în locul unui produs. Rândul ține minte categoria
// (`retete_componente.categorie`) și, ca toate socotelile de până acum să
// meargă, un produs din ea drept reprezentant (`componenta_id`).
//   • O categorie pusă într-o rețetă e de atunci INTERSCHIMBABILĂ: oricare produs
//     din ea, cerut în producție, se dă FIFO din paleții tuturor produselor din
//     categorie (desfa, mai jos). Materia comenzii de producție e un produs, nu un
//     rând de rețetă, deci regula nu se poate ține doar pe rețeta care a cerut-o.
//   • Categoria trebuie să fie îngustă: toate produsele ei în aceeași unitate și
//     cel mult MAX_CATEGORIE. „Materie primă" sau „diverse" nu sunt o materie.
// Produsele generice făcute în primele ore (e_generic / generic_id) merg mai
// departe, dar nu se mai pot face altele noi din paginile ERP-ului.
//
// SCHIMBAT A TREIA OARĂ, TOT PE 17.12.2026 (Vali: „Nu e bine cu categorii așa: tu trebuie să dai categorii
// definite de noi, băgăm în ele diverse materii prime care pot fi interschimbabile, iar la rețetă aleg ce e în
// stoc sau ce aleg eu dacă sunt mai multe"). Deci:
//   • categoriile sunt cele DEFINITE DE OM (tabela categorii_materii_prime), iar o materie stă într-una prin
//     `produse.categorie_materie` (lib/categorii-materii.js) — nu prin categoria din nomenclator;
//   • depozitul NU mai dă singur „orice din categorie": când rețeta se folosește pe o comandă de producție,
//     rândul pe categorie arată materiile ei și omul o alege pe cea de pe stoc sau pe care vrea
//     (lib/necesar-sugerat.js). `desfa` nu mai lărgește un produs la categoria lui.
//
// Partea de sus e fără bază de date, ca să se poată verifica într-un test.

const db = require("./db");

const nr = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16);

// Se poate lega `membru` de `generic`? { ok } sau { eroare }.
//   generic, membru: { id, denumire, e_generic, generic_id, unitate_masura }; areMembri: membrul are el însuși membri.
function verifica(generic, membru, areMembri) {
  if (!generic || !membru) return { eroare: "Alege materia generică și produsul care îi ține locul." };
  if (nr(generic.id) === nr(membru.id)) return { eroare: "Un produs nu poate ține locul lui însuși." };
  if (!nr(generic.e_generic)) return { eroare: `„${generic.denumire}” nu e marcată ca materie generică.` };
  if (nr(membru.e_generic) || areMembri) return { eroare: `„${membru.denumire}” e ea însăși o materie generică; nu poate ține locul alteia.` };
  if (nr(generic.generic_id)) return { eroare: `„${generic.denumire}” ține deja locul altei materii generice.` };
  if (nr(membru.generic_id) === nr(generic.id)) return { eroare: `„${membru.denumire}” e deja trecută aici.` };
  if (nr(membru.generic_id)) return { eroare: `„${membru.denumire}” ține deja locul altei materii generice. Scoate-o întâi de acolo.` };
  const u = (x) => String(x || "").trim().toLowerCase().replace(/\.$/, "");
  if (u(generic.unitate_masura) && u(membru.unitate_masura) && u(generic.unitate_masura) !== u(membru.unitate_masura)) {
    return { eroare: `Unitățile diferă: „${generic.denumire}” e în ${generic.unitate_masura}, iar „${membru.denumire}” în ${membru.unitate_masura}. Cantitatea din rețetă n-ar mai însemna același lucru.` };
  }
  return { ok: true };
}

// ---- categoria ca materie generică ------------------------------------------
const MAX_CATEGORIE = 40;
const cheieCat = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().toLowerCase();
const unitate = (x) => String(x || "").trim().toLowerCase().replace(/\.$/, "");

// Se poate pune categoria în rețetă? Fără bază de date.
//   produse: [{ id, denumire, unitate_masura }] — produsele active ale categoriei; produsId: al cui e rețeta.
// Întoarce { ok, reprezentant } sau { eroare }.
function verificaCategoria(nume, produse, produsId) {
  const lista = (produse || []).filter((p) => nr(p.id) !== nr(produsId));
  if (!cheieCat(nume)) return { eroare: "Alege categoria." };
  if (!lista.length) return { eroare: `În categoria „${nume}” nu e nicio materie. Pune-le din „Categoriile materiilor prime”.` };
  if (lista.length > MAX_CATEGORIE) return { eroare: `Categoria „${nume}” are ${lista.length} materii — e prea largă ca să fie o singură materie. Fă categorii mai înguste, doar cu materiile care se pot înlocui între ele.` };
  const unitati = [...new Set(lista.map((p) => unitate(p.unitate_masura)).filter(Boolean))];
  if (unitati.length > 1) return { eroare: `Produsele din categoria „${nume}” sunt în unități diferite (${unitati.join(", ")}). Cantitatea din rețetă n-ar mai însemna același lucru.` };
  return { ok: true, reprezentant: lista.slice().sort((a, b) => nr(a.id) - nr(b.id))[0] };
}

const SQL_ACTIVE = "COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL AND COALESCE(e_generic, 0) = 0";

// Produsele unei categorii, cu ce e pe stoc din fiecare.
async function produseleCategoriei(nume) {
  return db
    .prepare(
      `SELECT p.id, p.denumire, p.unitate_masura, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod,
              COALESCE((SELECT SUM(pl.cantitate) FROM ct_palet_linii pl JOIN ct_paleti x ON x.id = pl.palet_id
                         WHERE pl.produs_id = p.id AND x.data_iesire IS NULL AND COALESCE(x.neconform, 0) = 0 AND pl.cantitate > 0), 0) AS stoc,
              (SELECT MIN(x.data_intrare) FROM ct_palet_linii pl JOIN ct_paleti x ON x.id = pl.palet_id
                WHERE pl.produs_id = p.id AND x.data_iesire IS NULL AND COALESCE(x.neconform, 0) = 0 AND pl.cantitate > 0) AS prima_intrare
         FROM produse p WHERE LOWER(TRIM(COALESCE(p.categorie_materie, ''))) = ? AND ${SQL_ACTIVE.replace(/(activ|fuzionat_in|e_generic)/g, "p.$1")} ORDER BY p.denumire`
    )
    .all(cheieCat(nume))
    .catch(() => []);
}

// Categoriile definite de om care au cel puțin o materie, pentru lista din rețetă: [{ categorie, n }].
async function categorii() {
  const r = await db
    .prepare(
      `SELECT c.nume AS categorie, COUNT(p.id) AS n
         FROM categorii_materii_prime c JOIN produse p ON LOWER(TRIM(p.categorie_materie)) = LOWER(TRIM(c.nume)) AND ${SQL_ACTIVE.replace(/(activ|fuzionat_in|e_generic)/g, "p.$1")}
        GROUP BY c.nume ORDER BY LOWER(c.nume)`
    )
    .all()
    .catch(() => []);
  return r.map((x) => ({ categorie: x.categorie, n: nr(x.n) }));
}

// Pune categoria ca rând în rețeta produsului. `pune` = lib/retete.js pune().
async function puneCategoria({ produsId, categorie, cantitate, user }) {
  const lista = await produseleCategoriei(categorie);
  const v = verificaCategoria(categorie, lista, produsId);
  if (!v.ok) return v;
  const nume = String(categorie).replace(/\s+/g, " ").trim();
  // Un produs din categorie pus deja pe nume în rețetă devine rândul categoriei.
  const deja = await db.prepare(`SELECT rc.id, rc.componenta_id FROM retete_componente rc WHERE rc.produs_id = ? AND rc.componenta_id IN (${lista.map((p) => nr(p.id)).join(",")}) ORDER BY rc.id`).all(nr(produsId)).catch(() => []);
  const rep = deja.length ? nr(deja[0].componenta_id) : nr(v.reprezentant.id);
  await require("./retete").pune({ produsId, componentaId: rep, cantitate, sursa: "om", nota: `categoria „${nume}”: materia se alege la producție`, user });
  await db.prepare("UPDATE retete_componente SET categorie = ? WHERE produs_id = ? AND componenta_id = ?").run(nume, nr(produsId), rep);
  await jurnal(produsId, `rețeta cere categoria „${nume}” (${lista.length} produse)`, user);
  return { ok: true, categorie: nume, produse: lista.length };
}

// Rândurile pe categorie ale unei rețete: Map componenta_id → { categorie, produse: [...] }.
async function categoriileRetetei(produsId) {
  const r = await db.prepare("SELECT componenta_id, categorie FROM retete_componente WHERE produs_id = ? AND TRIM(COALESCE(categorie, '')) <> ''").all(nr(produsId)).catch(() => []);
  const m = new Map();
  for (const x of r) m.set(nr(x.componenta_id), { categorie: x.categorie, produse: await produseleCategoriei(x.categorie) });
  return m;
}

// Categoriile cerute de cel puțin o rețetă: Map cheie → [id-urile produselor ei].
async function hartaCategorii() {
  const r = await db
    .prepare(
      `SELECT p.id, LOWER(TRIM(p.categorie_materie)) AS k FROM produse p
        WHERE ${SQL_ACTIVE.replace(/(activ|fuzionat_in|e_generic)/g, "p.$1")}
          AND LOWER(TRIM(COALESCE(p.categorie_materie, ''))) IN (SELECT DISTINCT LOWER(TRIM(rc.categorie)) FROM retete_componente rc WHERE TRIM(COALESCE(rc.categorie, '')) <> '')
        ORDER BY p.id`
    )
    .all()
    .catch(() => []);
  const m = new Map();
  for (const x of r) (m.get(x.k) || m.set(x.k, []).get(x.k)).push(nr(x.id));
  return m;
}

// Map generic_id → [id-urile membrilor]. O singură interogare; goală când nu e niciun generic.
async function harta() {
  const r = await db.prepare("SELECT id, generic_id FROM produse WHERE generic_id IS NOT NULL").all().catch(() => []);
  const m = new Map();
  for (const x of r) {
    const g = Number(x.generic_id);
    if (!m.has(g)) m.set(g, []);
    m.get(g).push(Number(x.id));
  }
  return m;
}

// Pentru fiecare id cerut: [el + membrii lui]. Produsul obișnuit se întoarce singur.
async function desfa(ids) {
  // Doar produsele generice vechi. Categoria NU mai lărgește un produs: materia din categorie o alege omul.
  const h = await harta();
  const out = new Map();
  for (const id of (ids || []).map(Number).filter(Boolean)) out.set(id, [id].concat(h.get(id) || []));
  return out;
}

// Membrii unui generic, cu ce e pe stoc din fiecare.
async function membri(genericId) {
  return db
    .prepare(
      `SELECT p.id, p.denumire, p.unitate_masura, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod,
              COALESCE((SELECT SUM(pl.cantitate) FROM ct_palet_linii pl JOIN ct_paleti x ON x.id = pl.palet_id
                         WHERE pl.produs_id = p.id AND x.data_iesire IS NULL AND COALESCE(x.neconform, 0) = 0 AND pl.cantitate > 0), 0) AS stoc
         FROM produse p WHERE p.generic_id = ? ORDER BY p.denumire`
    )
    .all(Number(genericId) || 0)
    .catch(() => []);
}

// Toate materiile generice din catalog.
async function toate() {
  return db
    .prepare("SELECT id, denumire, unitate_masura, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod FROM produse WHERE COALESCE(e_generic, 0) = 1 AND COALESCE(activ, 1) = 1 ORDER BY denumire")
    .all()
    .catch(() => []);
}

const unul = (id) => db.prepare("SELECT id, denumire, unitate_masura, e_generic, generic_id FROM produse WHERE id = ?").get(Number(id) || 0).catch(() => null);

async function jurnal(produsId, text, user) {
  console.log(`[materie-generica] produsul #${produsId}: ${text} (${(user && user.nume) || "?"}, ${acumRo()})`);
}

// Marchează / demarchează produsul ca materie generică.
async function marcheaza(produsId, da, user) {
  const p = await unul(produsId);
  if (!p) return { eroare: "Produsul nu există." };
  if (da) {
    if (nr(p.generic_id)) return { eroare: `„${p.denumire}” ține locul unei materii generice; nu poate fi ea însăși generică.` };
    const stoc = await db.prepare("SELECT COUNT(*) AS n FROM ct_palet_linii pl JOIN ct_paleti x ON x.id = pl.palet_id WHERE pl.produs_id = ? AND x.data_iesire IS NULL AND pl.cantitate > 0").get(p.id).catch(() => ({ n: 0 }));
    if (nr(stoc && stoc.n) > 0) return { eroare: `„${p.denumire}” are marfă pe stoc sub numele ei. Materia generică nu stă pe raft: fă un produs nou pentru generic (de exemplu „Granulă LDPE MFI 2”) și trece-l pe acesta printre cele care îi țin locul.` };
    await db.prepare("UPDATE produse SET e_generic = 1 WHERE id = ?").run(p.id);
    await jurnal(p.id, "marcat materie generică", user);
    return { ok: true, nume: p.denumire };
  }
  const are = await db.prepare("SELECT COUNT(*) AS n FROM produse WHERE generic_id = ?").get(p.id).catch(() => ({ n: 0 }));
  if (nr(are && are.n) > 0) return { eroare: "Scoate întâi produsele care îi țin locul." };
  await db.prepare("UPDATE produse SET e_generic = 0 WHERE id = ?").run(p.id);
  await jurnal(p.id, "nu mai e materie generică", user);
  return { ok: true, nume: p.denumire };
}

async function leaga(genericId, membruId, user) {
  const g = await unul(genericId);
  const m = await unul(membruId);
  const are = m ? await db.prepare("SELECT COUNT(*) AS n FROM produse WHERE generic_id = ?").get(m.id).catch(() => ({ n: 0 })) : { n: 0 };
  const v = verifica(g, m, nr(are && are.n) > 0);
  if (!v.ok) return v;
  await db.prepare("UPDATE produse SET generic_id = ? WHERE id = ?").run(g.id, m.id);
  await jurnal(g.id, `„${m.denumire}” (#${m.id}) îi ține locul`, user);
  return { ok: true, nume: m.denumire, generic: g.denumire };
}

async function dezleaga(genericId, membruId, user) {
  const m = await unul(membruId);
  if (!m || nr(m.generic_id) !== nr(genericId)) return { eroare: "Produsul nu mai e trecut aici." };
  await db.prepare("UPDATE produse SET generic_id = NULL WHERE id = ?").run(m.id);
  await jurnal(genericId, `„${m.denumire}” (#${m.id}) nu-i mai ține locul`, user);
  return { ok: true, nume: m.denumire };
}

// Lotul care urmează la rând pe FIFO dintre membrii unui generic: cel mai vechi
// palet de pe stoc, cu preț real. Din rândurile citite de lib/cost.js
// (recalculeazaIntrari), ca să nu se mai facă o interogare:
//   linii: [{ produs_id, cantitate, pret_unitar, cod, data_intrare, data_iesire }]
// Întoarce { pret, cod, produs_id, data_intrare, peStoc } sau null.
function urmatorulLot(membriIds, linii) {
  const ids = new Set((membriIds || []).map(Number));
  const ale = (linii || []).filter((l) => ids.has(Number(l.produs_id)) && nr(l.pret_unitar) > 0);
  if (!ale.length) return null;
  const peStoc = ale.filter((l) => !l.data_iesire && nr(l.cantitate) > 0);
  const dupaData = (a, b) => String(a.data_intrare || "").localeCompare(String(b.data_intrare || ""));
  if (peStoc.length) {
    const l = peStoc.slice().sort(dupaData)[0];
    return { pret: nr(l.pret_unitar), cod: l.cod, produs_id: Number(l.produs_id), data_intrare: l.data_intrare, peStoc: true };
  }
  const l = ale.slice().sort(dupaData).pop();
  return { pret: nr(l.pret_unitar), cod: l.cod, produs_id: Number(l.produs_id), data_intrare: l.data_intrare, peStoc: false };
}

module.exports = { MAX_CATEGORIE, verificaCategoria, produseleCategoriei, categorii, puneCategoria, categoriileRetetei, hartaCategorii, verifica, harta, desfa, membri, toate, marcheaza, leaga, dezleaga, urmatorulLot };
