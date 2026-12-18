"use strict";
// CUI-ul partenerului, cu „RO” sau fără, după ce spune ANAF.
//
// CEREREA LUI VALI, 18.12.2026: „La coduri de TVA parteneri caută undeva
// online dacă e cu RO sau nu CUI-ul și dacă e, actualizează tu.”
//
// Regula: „RO” în fața CUI-ului înseamnă înregistrat în scopuri de TVA. ANAF
// spune asta pentru fiecare CUI (câmpul scpTVA din același serviciu din care
// vine Nr. Reg. Com., lib/anaf.js). Plătitor → „RO27244210”; neplătitor →
// „27244210”. Restul ERP-ului compară CUI-urile doar după cifre, deci forma
// nu strică nicio potrivire; ea contează pe ce se tipărește.
//
// Ce NU se atinge: CUI-urile străine sau neobișnuite (nu pleacă la ANAF),
// partenerii pe care ANAF nu-i găsește și cei la care răspunsul nu spune
// limpede da sau nu. Fiecare schimbare se scrie în parteneri_cui_tva, cu
// forma veche, ca să se poată vedea și întoarce.
const db = require("./db");
const ANAF = require("./anaf");

const CHEIE = "cui_tva_anaf_ultima";
const ZILE_INTRE = 7;
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);

// Forma corectă a CUI-ului. null dacă nu e un CUI românesc sau nu știm TVA-ul.
function forma(cui, platitor) {
  const n = ANAF.cuiNumeric(cui);
  if (!n || typeof platitor !== "boolean") return null;
  return platitor ? "RO" + n : String(n);
}

async function actualizeaza({ cine, optiuni } = {}) {
  const toti = await db
    .prepare("SELECT id, nume, cui FROM parteneri WHERE cui IS NOT NULL AND TRIM(cui) <> '' AND COALESCE(ignorat,0) = 0 ORDER BY id")
    .all();
  const deIntrebat = toti.filter((p) => ANAF.cuiNumeric(p.cui));
  const rez = { intrebati: deIntrebat.length, straini: toti.length - deIntrebat.length, schimbati: [], bune: 0, negasiti: 0, neclare: 0 };
  if (!deIntrebat.length) return rez;
  // O cerere căzută aruncă de aici și nu s-a scris nimic.
  const r = await ANAF.cauta(deIntrebat.map((p) => p.cui), optiuni);
  const la = acumRo();
  for (const p of deIntrebat) {
    const g = r.gasite.get(ANAF.cuiNumeric(p.cui));
    if (!g) { rez.negasiti++; continue; }
    const nou = forma(p.cui, g.platitorTva);
    if (!nou) { rez.neclare++; continue; }
    if (String(p.cui) === nou) { rez.bune++; continue; }
    await db.prepare("UPDATE parteneri SET cui = ? WHERE id = ? AND cui = ?").run(nou, p.id, p.cui);
    await db
      .prepare("INSERT INTO parteneri_cui_tva (partener_id, vechi, nou, platitor, la, de) VALUES (?, ?, ?, ?, ?, ?)")
      .run(p.id, p.cui, nou, g.platitorTva ? 1 : 0, la, cine || "automat");
    rez.schimbati.push({ id: p.id, nume: p.nume, vechi: p.cui, nou });
  }
  await noteaza(la);
  return rez;
}

async function noteaza(la) {
  const exista = await db.prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(CHEIE).catch(() => null);
  if (exista) await db.prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(la, la, CHEIE);
  else await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(CHEIE, la, la);
}

async function ultima() {
  const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(CHEIE).catch(() => null);
  return r && r.valoare ? String(r.valoare) : "";
}

// E vremea pentru o verificare automată? O dată la ZILE_INTRE zile.
function eVremea(ultimaData, acum) {
  if (!ultimaData) return true;
  const t = Date.parse(String(ultimaData).slice(0, 10) + "T00:00:00Z");
  const a = Date.parse(String(acum || acumRo()).slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(t) || !Number.isFinite(a)) return true;
  return a - t >= ZILE_INTRE * 86400000;
}

// Verificarea care merge singură: statutul de TVA se schimbă (firme care trec
// plafonul, coduri anulate), deci nu ajunge o singură trecere.
async function automat() {
  if (!eVremea(await ultima())) return null;
  const r = await actualizeaza({ cine: "automat" });
  console.log(`[cui-tva] ANAF: ${r.intrebati} întrebați, ${r.schimbati.length} schimbați, ${r.negasiti} negăsiți, ${r.neclare} neclari, ${r.straini} străini`);
  return r;
}

function porneste() {
  const merge = () => automat().catch((e) => console.error("[cui-tva] verificarea a căzut:", e.message));
  setTimeout(merge, 3 * 60 * 1000).unref();
  setInterval(merge, 24 * 60 * 60 * 1000).unref();
}

async function schimbari(limita) {
  return db
    .prepare(
      `SELECT m.id, m.partener_id, p.nume, m.vechi, m.nou, m.platitor, m.la, m.de
         FROM parteneri_cui_tva m LEFT JOIN parteneri p ON p.id = m.partener_id
        ORDER BY m.id DESC LIMIT ${Math.max(1, Math.min(2000, Number(limita) || 500))}`
    )
    .all();
}

function rezumat(r) {
  const n = r.schimbati.length;
  return (
    (n ? `CUI corectat după ANAF la ${n} ${n === 1 ? "partener" : "parteneri"}.` : "Niciun CUI de schimbat: toate sunt cum spune ANAF.") +
    ` ${r.bune} erau deja bune.` +
    (r.negasiti ? ` ${r.negasiti} nu au fost găsiți la ANAF după CUI.` : "") +
    (r.neclare ? ` La ${r.neclare} ANAF n-a spus limpede dacă sunt plătitori; au rămas neatinși.` : "") +
    (r.straini ? ` ${r.straini} au CUI străin sau neobișnuit și n-au fost întrebați.` : "")
  );
}

module.exports = { CHEIE, ZILE_INTRE, forma, actualizeaza, ultima, eVremea, automat, porneste, schimbari, rezumat };
