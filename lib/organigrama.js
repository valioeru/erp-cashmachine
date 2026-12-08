"use strict";
// Organigrama și fișele de post.
//
// CEREREA LUI VALI, 08.12.2026: „Vreau și un mediu organigramă. Unde să pot eu
// construi organigrama luând angajații și de pe Cash, și de pe Warehouse, și
// unde îi pot pune sub cineva sau altcineva. Eu sunt primul și sub mine,
// adjunct, e Florentin Udrea, chiar dacă nu e între salariați. La fiecare în
// parte trebuie să construim apoi fișa postului."
//
// CUM E ȚINUT. O poziție (organigrama_pozitii) = un om într-un loc din arbore:
// are un șef (parinte_id; gol = vârful) și, dacă e salariat, legătura cu
// rândul lui din Angajați (angajat_id), de unde îi vin firma și funcția de pe
// stat. Cine nu e pe stat (extern = 1) se scrie de mână. Fișa postului stă pe
// poziție, pe secțiuni.
const db = require("./db");

const nr = (v) => Number(v) || 0;
const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
const acum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 16);

// Secțiunile fișei de post, în ordinea de pe pagină.
const SECTIUNI = [
  ["fp_scop", "Scopul postului", "De ce există postul, într-o frază-două."],
  ["fp_responsabilitati", "Responsabilități", "De ce răspunde: rezultatele pe care le datorează, câte una pe rând."],
  ["fp_sarcini", "Sarcini și atribuții", "Ce face concret, zilnic, săptămânal, lunar — câte una pe rând."],
  ["fp_autoritate", "Limite de decizie", "Ce poate hotărî singur, ce aprobă, până la ce sumă; ce trebuie să ceară de la șef."],
  ["fp_cerinte", "Cerințe", "Studii, experiență, competențe, permise, limbi."],
  ["fp_indicatori", "Cum se măsoară", "Indicatorii după care se vede dacă postul e făcut bine."],
  ["fp_conditii", "Program și condiții", "Program, loc de muncă, echipament, deplasări."],
  ["fp_inlocuire", "Înlocuire", "Pe cine înlocuiește și cine îl înlocuiește în lipsă."],
];

async function toate() {
  return db
    .prepare(
      `SELECT o.*, a.nume AS angajat_nume, a.functie AS angajat_functie, a.activ AS angajat_activ, a.sediu AS angajat_sediu,
              COALESCE(f.nume, fa.nume) AS firma, COALESCE(f.culoare, fa.culoare) AS firma_culoare
         FROM organigrama_pozitii o
         LEFT JOIN angajati a ON a.id = o.angajat_id
         LEFT JOIN firme f ON f.id = o.firma_id
         LEFT JOIN firme fa ON fa.id = a.firma_id
        ORDER BY o.ordine, o.id`
    )
    .all()
    .catch(() => []);
}
const numeleLui = (p) => text(p.nume) || text(p.angajat_nume) || "poziție #" + p.id;
const functiaLui = (p) => text(p.functie) || text(p.angajat_functie);
const areFisa = (p) => SECTIUNI.some(([c]) => text(p[c]));

// Arborele: rădăcinile, fiecare nod cu `copii`. Un nod al cărui șef a dispărut
// urcă la vârf, ca să nu se piardă din vedere.
function arbore(randuri) {
  const dupaId = new Map(randuri.map((r) => [nr(r.id), Object.assign({}, r, { copii: [] })]));
  const radacini = [];
  for (const n of dupaId.values()) {
    const sef = nr(n.parinte_id) ? dupaId.get(nr(n.parinte_id)) : null;
    if (sef && sef !== n) sef.copii.push(n);
    else radacini.push(n);
  }
  return { radacini, dupaId };
}
// Toți cei de sub un nod (cu el cu tot): sub ei nu poate fi mutat.
function subarbore(nod) {
  const out = [nr(nod.id)];
  for (const c of nod.copii) out.push(...subarbore(c));
  return out;
}

// Angajații activi care nu sunt încă în organigramă, de la toate firmele.
async function deAdaugat() {
  return db
    .prepare(
      `SELECT a.id, a.nume, a.functie, a.sediu, f.nume AS firma FROM angajati a LEFT JOIN firme f ON f.id = a.firma_id
        WHERE COALESCE(a.activ, 1) = 1 AND NOT EXISTS (SELECT 1 FROM organigrama_pozitii o WHERE o.angajat_id = a.id)
        ORDER BY f.nume, a.nume`
    )
    .all()
    .catch(() => []);
}

// Prima deschidere: vârful și adjunctul, cum a spus Vali.
async function seamana() {
  const n = await db.prepare("SELECT COUNT(*) AS n FROM organigrama_pozitii").get().catch(() => null);
  if (!n || nr(n.n)) return false;
  const gaseste = async (bucata) => db.prepare("SELECT id FROM angajati WHERE COALESCE(activ, 1) = 1 AND LOWER(nume) LIKE ? ORDER BY id LIMIT 1").get("%" + bucata + "%").catch(() => null);
  const vali = await gaseste("oeru");
  const v = await db
    .prepare("INSERT INTO organigrama_pozitii (nume, functie, angajat_id, parinte_id, ordine, extern, creat_la) VALUES (?, ?, ?, NULL, 1, ?, ?) RETURNING id")
    .get("Valentin Oeru", "Administrator", vali ? vali.id : null, vali ? 0 : 1, acum());
  const flo = await gaseste("udrea");
  await db
    .prepare("INSERT INTO organigrama_pozitii (nume, functie, angajat_id, parinte_id, ordine, extern, creat_la) VALUES (?, ?, ?, ?, 1, ?, ?)")
    .run("Florentin Udrea", "Director adjunct", flo ? flo.id : null, v.id, flo ? 0 : 1, acum());
  return true;
}

// Adaugă o poziție: un angajat de pe stat sau o persoană scrisă de mână.
async function adauga(b) {
  const parinte = nr(b.parinte_id) || null;
  if (parinte && !(await db.prepare("SELECT id FROM organigrama_pozitii WHERE id = ?").get(parinte))) return { ok: false, eroare: "Șeful ales nu mai e în organigramă." };
  const ids = (Array.isArray(b.angajat_id) ? b.angajat_id : b.angajat_id ? [b.angajat_id] : []).map(nr).filter(Boolean);
  if (ids.length) {
    let puse = 0;
    for (const id of ids) {
      const a = await db.prepare("SELECT id, nume FROM angajati WHERE id = ?").get(id);
      if (!a) continue;
      if (await db.prepare("SELECT id FROM organigrama_pozitii WHERE angajat_id = ?").get(id)) continue;
      await db.prepare("INSERT INTO organigrama_pozitii (nume, angajat_id, parinte_id, ordine, extern, creat_la) VALUES (?, ?, ?, 100, 0, ?)").run(a.nume, a.id, parinte, acum());
      puse++;
    }
    return puse ? { ok: true, puse } : { ok: false, eroare: "Angajații aleși sunt deja în organigramă." };
  }
  const nume = text(b.nume).slice(0, 120);
  if (!nume) return { ok: false, eroare: "Alege un angajat sau scrie numele persoanei." };
  await db
    .prepare("INSERT INTO organigrama_pozitii (nume, functie, firma_id, parinte_id, ordine, extern, creat_la) VALUES (?, ?, ?, ?, 100, 1, ?)")
    .run(nume, text(b.functie).slice(0, 120) || null, nr(b.firma_id) || null, parinte, acum());
  return { ok: true, puse: 1 };
}

// Mută o poziție sub alt șef (sau la vârf). Nu sub ea însăși și nu sub cineva din subordinea ei.
async function muta(id, parinteId) {
  const { dupaId } = arbore(await toate());
  const nod = dupaId.get(nr(id));
  if (!nod) return { ok: false, lipsa: true };
  const tinta = nr(parinteId) || null;
  if (tinta) {
    if (!dupaId.has(tinta)) return { ok: false, eroare: "Șeful ales nu mai e în organigramă." };
    if (subarbore(nod).includes(tinta)) return { ok: false, eroare: `${numeleLui(nod)} nu poate fi pus sub cineva din subordinea lui.` };
  }
  await db.prepare("UPDATE organigrama_pozitii SET parinte_id = ? WHERE id = ?").run(tinta, nod.id);
  return { ok: true };
}

async function editeaza(id, b) {
  const p = await db.prepare("SELECT id FROM organigrama_pozitii WHERE id = ?").get(nr(id));
  if (!p) return { ok: false, lipsa: true };
  const nume = text(b.nume).slice(0, 120);
  if (!nume) return { ok: false, eroare: "Numele nu poate fi gol." };
  await db.prepare("UPDATE organigrama_pozitii SET nume = ?, functie = ?, ordine = ? WHERE id = ?").run(nume, text(b.functie).slice(0, 120) || null, Math.max(0, Math.min(999, Math.round(nr(b.ordine)) || 100)), p.id);
  return { ok: true };
}

// Scoate o poziție: cei de sub ea urcă la șeful ei. Fișa postului se pierde odată cu poziția.
async function scoate(id) {
  const p = await db.prepare("SELECT id, parinte_id FROM organigrama_pozitii WHERE id = ?").get(nr(id));
  if (!p) return { ok: false, lipsa: true };
  await db.prepare("UPDATE organigrama_pozitii SET parinte_id = ? WHERE parinte_id = ?").run(nr(p.parinte_id) || null, p.id);
  await db.prepare("DELETE FROM organigrama_pozitii WHERE id = ?").run(p.id);
  return { ok: true };
}

async function scrieFisa(id, b, user) {
  const p = await db.prepare("SELECT id FROM organigrama_pozitii WHERE id = ?").get(nr(id));
  if (!p) return { ok: false, lipsa: true };
  const v = SECTIUNI.map(([c]) => text(b[c]).slice(0, 6000) || null);
  await db
    .prepare(`UPDATE organigrama_pozitii SET ${SECTIUNI.map(([c]) => c + " = ?").join(", ")}, fisa_actualizata_la = ?, fisa_actualizata_de = ? WHERE id = ?`)
    .run(...v, acum(), (user && user.nume) || "", p.id);
  return { ok: true };
}

module.exports = { SECTIUNI, toate, arbore, subarbore, deAdaugat, seamana, adauga, muta, editeaza, scoate, scrieFisa, numeleLui, functiaLui, areFisa };
