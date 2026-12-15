"use strict";
// Istoricul extraselor de cont urcate: ce perioade sunt acoperite pe fiecare cont și ce mai lipsește.
//
// CE A CERUT VALI, 15.12.2026: „După ce urc extrase să rămână un istoric pe conturi cu ce e urcat și ce mai trebuie
// urcat; extrasele pune-le în Drive automat odată urcate, ca orice alt fișier ce se urcă în ERP."
//
// Un rând pe extras (cont + perioadă). Același extras urcat a doua oară își înlocuiește rândul, nu face altul.
// Fișierul ajunge în Drive, în  Extrase bancă / <firma> / <contul> / <anul>;  dacă Drive nu răspunde, importul
// tot se face și rândul ține minte motivul, ca să se vadă pe pagină că fișierul nu e sus.
//
// „Ce lipsește" se socotește din perioadele urcate: zilele dintre începutul urmăririi și ieri care nu sunt în
// niciun extras al contului. Se mai verifică lanțul de solduri: soldul final al unui extras trebuie să fie soldul
// inițial al următorului — dacă nu e, între ele lipsesc tranzacții chiar dacă zilele par acoperite.
const db = require("./db");

// De aici urmărim golurile: contabilitatea din ERP începe cu decembrie 2026.
const START = "2026-12-01";

const acumRo = () => new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 19).replace("T", " ");
const aziRo = () => acumRo().slice(0, 10);

function ziPlus(zi, n) {
  const d = new Date(zi + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Perioadele neacoperite între `start` și `pana` (inclusiv), pentru extrasele unui cont.
function goluri(extrase, start, pana) {
  const perioade = extrase
    .filter((e) => e.de_la && e.pana_la)
    .map((e) => [String(e.de_la).slice(0, 10), String(e.pana_la).slice(0, 10)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const lipsa = [];
  let cursor = start;
  for (const [de, la] of perioade) {
    if (la < cursor) continue;
    if (de > cursor) lipsa.push({ de_la: cursor, pana_la: ziPlus(de, -1) < pana ? ziPlus(de, -1) : pana });
    if (ziPlus(la, 1) > cursor) cursor = ziPlus(la, 1);
    if (cursor > pana) break;
  }
  if (cursor <= pana) lipsa.push({ de_la: cursor, pana_la: pana });
  return lipsa.filter((g) => g.de_la <= g.pana_la);
}

// Rupturile din lanțul de solduri: extrase consecutive unde soldul final nu e soldul inițial al următorului.
function rupturi(extrase) {
  const cu = extrase.filter((e) => e.de_la && e.sold_initial != null && e.sold_final != null).sort((a, b) => (a.de_la < b.de_la ? -1 : a.de_la > b.de_la ? 1 : a.pana_la < b.pana_la ? -1 : 1));
  const rez = [];
  for (let i = 1; i < cu.length; i++) {
    const a = cu[i - 1];
    const b = cu[i];
    // Doar extrasele care se continuă zi după zi; cele suprapuse nu se pot compara pe sold.
    if (ziPlus(a.pana_la, 1) !== b.de_la) continue;
    if (Math.abs(Number(a.sold_final) - Number(b.sold_initial)) > 0.005) rez.push({ dupa: a.pana_la, inainte: b.de_la, sold_final: Number(a.sold_final), sold_initial: Number(b.sold_initial) });
  }
  return rez;
}

// Ține minte extrasul urcat. Întoarce id-ul rândului.
async function noteaza({ firma_id, titular, banca, cont, valuta, de_la, pana_la, sold_initial, sold_final, tranzactii, importate, sarite, fisier, user }) {
  const acum = acumRo();
  // Același extras = același cont și aceeași perioadă; la CSV (fără cont) = același fișier și aceeași perioadă.
  const vechiCont = cont
    ? await db.prepare("SELECT id FROM extrase_banca WHERE cont = ? AND de_la = ? AND pana_la = ?").get(cont, de_la, pana_la)
    : await db.prepare("SELECT id FROM extrase_banca WHERE cont IS NULL AND de_la = ? AND pana_la = ? AND COALESCE(fisier, '') = ?").get(de_la, pana_la, fisier || "");
  if (vechiCont) {
    await db
      .prepare("UPDATE extrase_banca SET firma_id = ?, titular = ?, banca = ?, valuta = ?, sold_initial = ?, sold_final = ?, tranzactii = ?, importate = importate + ?, sarite = ?, fisier = ?, urcat_de = ?, urcat_la = ? WHERE id = ?")
      .run(firma_id || null, titular || null, banca || null, valuta || null, sold_initial, sold_final, tranzactii || 0, importate || 0, sarite || 0, fisier || null, user ? user.id : null, acum, vechiCont.id);
    return vechiCont.id;
  }
  const r = await db
    .prepare(
      "INSERT INTO extrase_banca (firma_id, titular, banca, cont, valuta, de_la, pana_la, sold_initial, sold_final, tranzactii, importate, sarite, fisier, urcat_de, urcat_la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id"
    )
    .get(firma_id || null, titular || null, banca || null, cont || null, valuta || null, de_la, pana_la, sold_initial, sold_final, tranzactii || 0, importate || 0, sarite || 0, fisier || null, user ? user.id : null, acum);
  return r.id;
}

// Pune fișierul în Drive și scrie legătura pe rând. Nu aruncă: dacă Drive nu merge, rămâne motivul.
async function inDrive(id, { nume, mime, continut }, drive) {
  const e = await db.prepare("SELECT * FROM extrase_banca WHERE id = ?").get(id);
  if (!e) return { inDrive: false, motiv: "extras negăsit" };
  try {
    const radacina = process.env.GOOGLE_DRIVE_FOLDER;
    if (!radacina) throw new Error("GOOGLE_DRIVE_FOLDER nu e setată în Render");
    const d = drive || require("./drive");
    const firma = e.firma_id ? await db.prepare("SELECT nume FROM firme WHERE id = ?").get(e.firma_id).catch(() => null) : null;
    const dosarCont = e.cont ? [e.banca, e.cont, e.valuta].filter(Boolean).join(" ") : "Fără cont (CSV)";
    const parinte = await d.cale(["Extrase bancă", (firma && firma.nume) || e.titular || "Fără firmă", dosarCont, String(e.pana_la || aziRo()).slice(0, 4)], radacina);
    const ext = (/\.([A-Za-z0-9]{2,5})$/.exec(String(nume || "")) || [, "pdf"])[1].toLowerCase();
    const numeDrive = `Extras ${[e.banca, e.valuta].filter(Boolean).join(" ")} ${e.de_la} - ${e.pana_la}.${ext}`.replace(/\s+/g, " ");
    const urcat = await d.urca({ nume: numeDrive, mime: mime || "application/octet-stream", continut, parinte });
    await db.prepare("UPDATE extrase_banca SET drive_link = ?, drive_id = ?, drive_motiv = NULL WHERE id = ?").run(urcat.link, urcat.id, id);
    return { inDrive: true, link: urcat.link };
  } catch (err) {
    const motiv = String((err && err.message) || err).slice(0, 160);
    await db.prepare("UPDATE extrase_banca SET drive_motiv = ? WHERE id = ?").run(motiv, id);
    return { inDrive: false, motiv };
  }
}

// Istoricul, strâns pe conturi: extrasele fiecăruia, golurile și rupturile de sold.
async function peConturi(azi) {
  const ieri = ziPlus(azi || aziRo(), -1);
  const toate = await db
    .prepare("SELECT e.*, f.nume AS firma, u.nume AS urcat_de_nume FROM extrase_banca e LEFT JOIN firme f ON f.id = e.firma_id LEFT JOIN utilizatori u ON u.id = e.urcat_de ORDER BY e.de_la DESC, e.id DESC")
    .all()
    .catch(() => []);
  const grupe = new Map();
  for (const e of toate) {
    const cheie = e.cont || "";
    if (!grupe.has(cheie)) grupe.set(cheie, { cont: e.cont || null, banca: e.banca || null, valuta: e.valuta || null, firma: e.firma || e.titular || null, extrase: [] });
    grupe.get(cheie).extrase.push(e);
  }
  const rez = [];
  for (const g of grupe.values()) {
    if (g.cont) {
      const prima = g.extrase.reduce((m, e) => (e.de_la < m ? e.de_la : m), START);
      g.goluri = goluri(g.extrase, prima < START ? prima : START, ieri);
      g.rupturi = rupturi(g.extrase);
      const ultim = g.extrase.reduce((m, e) => (!m || e.pana_la > m.pana_la ? e : m), null);
      g.pana_la = ultim ? ultim.pana_la : null;
      g.sold = ultim ? ultim.sold_final : null;
    } else {
      g.goluri = [];
      g.rupturi = [];
    }
    rez.push(g);
  }
  return rez.sort((a, b) => (a.cont ? 0 : 1) - (b.cont ? 0 : 1) || String(a.firma).localeCompare(String(b.firma)));
}

module.exports = { START, goluri, rupturi, noteaza, inDrive, peConturi, ziPlus, aziRo };
