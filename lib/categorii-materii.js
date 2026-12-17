"use strict";
// CATEGORIILE MATERIILOR PRIME: definite de om, cu materiile băgate în ele de om.
//
// CE A CERUT VALI, 17.12.2026 (după două variante respinse): „Nu e bine cu
// categorii așa: tu trebuie să dai categorii definite de noi, băgăm în ele
// diverse materii prime care pot fi interschimbabile, iar la rețetă aleg ce e
// în stoc sau ce aleg eu dacă sunt mai multe."
//
// CE E O CATEGORIE. Un nume ales de om („Granulă LDPE MFI 2") și materiile
// prime puse de om în ea — cele care se pot înlocui una cu alta în producție.
// O materie stă într-o singură categorie (`produse.categorie_materie`). Asta NU
// e categoria din nomenclator (`produse.categorie`, cea cu adaosul), care
// rămâne neatinsă.
//
// CE FACE ERP-UL. Nu inventează categorii și nu mută nimic singur. Lângă
// fiecare materie fără categorie scrie doar cu ce seamănă, citit din denumire
// (felul, polimerul, MFI-ul, culoarea), ca omul să o găsească mai ușor.
//
// LA CE FOLOSEȘTE. În rețetă se pune categoria în locul unui produs
// (lib/materie-generica.js). Când rețeta se folosește pe o comandă de
// producție, rândul arată materiile categoriei cu stocul lor: dacă e una
// singură pe stoc, e propusă aceea; dacă sunt mai multe, alege omul
// (lib/necesar-sugerat.js).
//
// CARE SUNT „MATERII PRIME". Produsele active cu gestiunea sau categoria simplă
// „materie primă" și cele care stau pe paleți din categoria „materie primă".
const db = { prepare: (...a) => require("./db").prepare(...a) };

const fara = (t) => String(t == null ? "" : t).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const curat = (t) => String(t == null ? "" : t).replace(/\s+/g, " ").trim();

// Polimerii, de la cel mai specific la cel mai general (LLDPE înaintea lui LDPE, PE la urmă).
const POLIMERI = [
  ["mLLDPE", /\bM[- ]?LLDPE\b|METALOCEN/],
  ["LLDPE", /\bLLDPE\b/],
  ["LDPE", /\bLDPE\b/],
  ["HDPE", /\bHDPE\b/],
  ["MDPE", /\bMDPE\b/],
  ["EVA", /\bEVA\b/],
  ["BOPP", /\bBOPP\b/],
  ["PP", /\bPP\b|POLIPROPILEN/],
  ["PET", /\bPET\b/],
  ["PVC", /\bPVC\b/],
  ["PE", /\bPE\b|POLIETILEN/],
];
const CULORI = [["alb", /\bALB[AE]?\b|\bWHITE\b/], ["negru", /\bNEGR[UA]\b|\bBLACK\b/], ["natur", /\bNATUR(AL)?\b|TRANSPARENT/], ["color", /\bCOLOR\b|COLORAT/]];

// Categoria propusă pentru o denumire, sau "" când denumirea nu spune destul.
function propune(denumire) {
  const t = fara(denumire).toUpperCase().replace(/[_/,;()]+/g, " ");
  if (!curat(t)) return "";
  const polimer = (POLIMERI.find(([, re]) => re.test(t)) || [""])[0];
  const culoare = (CULORI.find(([, re]) => re.test(t)) || [""])[0];
  const mfi = (t.match(/\bMFI\s*[:=]?\s*(\d+(?:[.,]\d+)?)/) || [])[1];
  const regranulat = /REGRAN|RECICLAT|MACINAT|\bDESEU\b|\bSCRAP\b/.test(t);
  const masterbatch = /MASTERBATCH|MASTER BATCH|\bMB\b|COLORANT|\bADITIV\b/.test(t);
  const folie = /FOLIE|\bFILM\b/.test(t);
  const granula = /GRANUL/.test(t);
  if (masterbatch) return curat(`Masterbatch ${culoare === "natur" ? "" : culoare}`);
  if (regranulat) return curat(`Regranulat ${polimer} ${culoare}`);
  if (folie) return polimer ? curat(`Folie ${polimer}`) : "";
  if (polimer) return curat(`Granulă ${polimer}${mfi ? " MFI " + mfi.replace(".", ",") : ""} ${culoare === "natur" ? "" : culoare}`);
  return granula ? "Granulă" : "";
}

// Materiile prime, cu categoria lor (dacă au), cu ce seamănă și stocul.
async function lista() {
  const r = await db
    .prepare(
      `SELECT p.id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod, p.unitate_masura, TRIM(COALESCE(p.categorie_materie, '')) AS grup,
              COALESCE((SELECT SUM(pl.cantitate) FROM ct_palet_linii pl JOIN ct_paleti x ON x.id = pl.palet_id
                         WHERE pl.produs_id = p.id AND x.data_iesire IS NULL AND pl.cantitate > 0), 0) AS stoc
         FROM produse p
        WHERE COALESCE(p.activ, 1) = 1 AND p.fuzionat_in IS NULL AND COALESCE(p.e_generic, 0) = 0
          AND (TRIM(COALESCE(p.categorie_materie, '')) <> ''
               OR LOWER(COALESCE(p.gestiune, '')) LIKE 'materi%prim%' OR LOWER(COALESCE(p.categorie_depozit, '')) LIKE 'materi%prim%'
               OR EXISTS (SELECT 1 FROM ct_paleti x WHERE x.produs_id = p.id AND LOWER(COALESCE(x.categorie, '')) LIKE 'materi%prim%'))
        ORDER BY p.denumire, p.id LIMIT 3000`
    )
    .all()
    .catch((e) => { console.error("[categorii-materii] lista:", e.message); return []; });
  return r.map((p) => ({ id: Number(p.id), denumire: p.denumire, cod: p.cod || "", um: p.unitate_masura || "", grup: p.grup || "", seamana: propune(p.denumire), stoc: Number(p.stoc) || 0 }));
}

// ---- categoriile ---------------------------------------------------------
const cheie = (v) => curat(v).toLowerCase();
async function definite() {
  const r = await db.prepare("SELECT nume, creat_de, creat_la FROM categorii_materii_prime ORDER BY LOWER(nume)").all().catch(() => []);
  return r.map((x) => ({ nume: x.nume, creat_de: x.creat_de || "", creat_la: x.creat_la || "" }));
}
async function gaseste(nume) {
  return (await definite()).find((x) => cheie(x.nume) === cheie(nume)) || null;
}
async function adauga(nume, user) {
  const n = require("./stoc-categorii").curataCategorie(nume);
  if (!n) return { eroare: "Scrie numele categoriei." };
  if (n.length < 3) return { eroare: "Numele categoriei e prea scurt." };
  const exista = await gaseste(n);
  if (exista) return { eroare: `Categoria „${exista.nume}” există deja.` };
  const acum = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16);
  await db.prepare("INSERT INTO categorii_materii_prime (nume, creat_de, creat_la) VALUES (?, ?, ?)").run(n, (user && user.nume) || null, acum);
  return { ok: true, nume: n };
}
// O categorie se scoate doar goală și nefolosită în rețete: altfel ar rămâne materii și rețete agățate de un nume care nu mai e.
async function scoate(nume) {
  const e = await gaseste(nume);
  if (!e) return { eroare: "Categoria nu mai e în listă." };
  const are = await db.prepare("SELECT COUNT(*) AS n FROM produse WHERE LOWER(TRIM(COALESCE(categorie_materie, ''))) = ?").get(cheie(e.nume)).catch(() => ({ n: 0 }));
  if (Number(are && are.n) > 0) return { eroare: `Categoria „${e.nume}” are ${are.n} ${Number(are.n) === 1 ? "materie" : "materii"}. Scoate-le întâi din ea.` };
  const retete = await db.prepare("SELECT COUNT(*) AS n FROM retete_componente WHERE LOWER(TRIM(COALESCE(categorie, ''))) = ?").get(cheie(e.nume)).catch(() => ({ n: 0 }));
  if (Number(retete && retete.n) > 0) return { eroare: `Categoria „${e.nume}” e pusă în ${retete.n} ${Number(retete.n) === 1 ? "rețetă" : "rețete"}. Scoate-o întâi de acolo.` };
  await db.prepare("DELETE FROM categorii_materii_prime WHERE nume = ?").run(e.nume);
  return { ok: true, nume: e.nume };
}

// Bagă materii într-o categorie definită. `ids` = produsele alese. Materia care era în altă categorie se mută.
async function pune(ids, nume, user) {
  const e = await gaseste(nume);
  if (!e) return { eroare: "Alege o categorie din cele definite. Dacă lipsește, fă-o întâi la „Categorie nouă”." };
  const curate = [...new Set((ids || []).map(Number).filter((x) => x > 0))];
  if (!curate.length) return { eroare: "Alege materia (sau bifează materiile) pe care o pui în categorie." };
  const pr = await db.prepare(`SELECT id, denumire, unitate_masura FROM produse WHERE id IN (${curate.join(",")}) AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL`).all();
  if (!pr.length) return { eroare: "Materiile alese nu mai există." };
  // Aceeași unitate în toată categoria: altfel cantitatea din rețetă n-ar însemna același lucru la fiecare.
  const um = (x) => String(x || "").trim().toLowerCase().replace(/\.$/, "");
  const inEa = await db.prepare("SELECT id, denumire, unitate_masura FROM produse WHERE LOWER(TRIM(COALESCE(categorie_materie, ''))) = ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL").all(cheie(e.nume)).catch(() => []);
  const unitati = [...new Set(inEa.concat(pr).map((x) => um(x.unitate_masura)).filter(Boolean))];
  if (unitati.length > 1) return { eroare: `Nu pot pune în „${e.nume}” materii ținute în unități diferite (${unitati.join(", ")}): cantitatea din rețetă n-ar mai însemna același lucru.` };
  for (const p of pr) await db.prepare("UPDATE produse SET categorie_materie = ? WHERE id = ?").run(e.nume, p.id);
  console.log(`[categorii-materii] ${pr.length} materii puse în „${e.nume}” de ${(user && user.nume) || "?"}: ${pr.map((p) => "#" + p.id).join(", ")}`);
  return { ok: true, nume: e.nume, puse: pr.length };
}
// Scoate materia din categoria ei. Dacă era chiar produsul scris pe un rând de rețetă al categoriei, rândul trece pe altă materie din ea.
async function scoateMaterie(id, user) {
  const p = await db.prepare("SELECT id, denumire, categorie_materie FROM produse WHERE id = ?").get(Number(id) || 0);
  if (!p || !curat(p.categorie_materie)) return { eroare: "Materia nu e în nicio categorie." };
  const cat = curat(p.categorie_materie);
  const randuri = await db.prepare("SELECT id, produs_id FROM retete_componente WHERE componenta_id = ? AND LOWER(TRIM(COALESCE(categorie, ''))) = ?").all(p.id, cheie(cat)).catch(() => []);
  if (randuri.length) {
    const alta = await db.prepare("SELECT id FROM produse WHERE LOWER(TRIM(COALESCE(categorie_materie, ''))) = ? AND id <> ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL ORDER BY id LIMIT 1").get(cheie(cat), p.id).catch(() => null);
    if (!alta) return { eroare: `„${p.denumire}” e singura materie din „${cat}”, iar categoria e pusă în ${randuri.length} ${randuri.length === 1 ? "rețetă" : "rețete"}. Pune întâi altă materie în categorie sau scoate categoria din rețete.` };
    for (const r of randuri) {
      const dubla = await db.prepare("SELECT id FROM retete_componente WHERE produs_id = ? AND componenta_id = ?").get(r.produs_id, alta.id).catch(() => null);
      if (!dubla && Number(r.produs_id) !== Number(alta.id)) await db.prepare("UPDATE retete_componente SET componenta_id = ? WHERE id = ?").run(alta.id, r.id);
    }
  }
  await db.prepare("UPDATE produse SET categorie_materie = NULL WHERE id = ?").run(p.id);
  console.log(`[categorii-materii] „${p.denumire}” (#${p.id}) scoasă din „${cat}” de ${(user && user.nume) || "?"}`);
  return { ok: true, nume: p.denumire, categorie: cat };
}

// Categoriile, cu materiile lor și dacă se pot pune într-o rețetă.
function peCategorii(materii, definiteDeOm) {
  const MG = require("./materie-generica");
  return (definiteDeOm || []).map((d) => {
    const ale = materii.filter((m) => cheie(m.grup) === cheie(d.nume));
    const v = ale.length ? MG.verificaCategoria(d.nume, ale.map((p) => ({ id: p.id, denumire: p.denumire, unitate_masura: p.um })), 0) : { eroare: "încă nicio materie în ea" };
    return { categorie: d.nume, materii: ale, stoc: ale.reduce((s, m) => s + m.stoc, 0), um: ale[0] ? ale[0].um : "", bun: Boolean(v.ok), motiv: v.ok ? "" : v.eroare, goala: !ale.length };
  });
}

module.exports = { propune, lista, definite, adauga, scoate, pune, scoateMaterie, peCategorii };
