"use strict";
// Ajustările de comision făcute de agent pe o factură (Vali, 09.12.2026):
// „Dă posibilitatea unui agent să poată scoate o factură din calcul comision,
//  să o pună doar parțial, alegând ce produse de pe ea intră în calcul comision
//  sau ce valoare, sau să o pună ca încasată pe o altă [dată] dacă urcă un
//  fișier imagine sau pdf care ajunge în Drive cu OP-ul de la client. În acest
//  caz factura devine încasată peste tot în ERP."
//
// Două lucruri diferite:
//
//  1. CÂT din factură intră la comision — tabelul comision_ajustari, o linie
//     activă pe factură, cu un `factor` între 0 și 1. Comisionul vine din
//     încasări (lib/comision-baza.js): fiecare încasare a facturii se înmulțește
//     cu factorul. 0 = scoasă cu totul; 0,4 = intră 40% din valoarea fără TVA.
//     Factorul se socotește o dată, la salvare, din ce a ales omul (produse sau
//     valoare), și rămâne scris lângă alegere, ca să se vadă de unde vine.
//
//  2. ÎNCASATĂ CU OP — o plată adevărată în tabelul `plati`, cu data de pe OP,
//     metoda „OP urcat de agent” și legătura la fișierul din Drive. Fiind plată,
//     factura apare încasată peste tot: solduri, restanțe, birou, comision.
//     Când încasarea reală sosește din SmartBill, puntea o recunoaște și NU o
//     mai scrie a doua oară (modules/punte.js, ingestIncasari): plata agentului
//     rămâne, cu data ei, și primește semnul „confirmată”.
//
// Fără dovadă urcată în Drive nu se scrie nicio plată.

const db = require("./db");

const METODA_OP = "OP urcat de agent";
const MIME_OK = /^(image\/(jpeg|jpg|png|webp|heic|heif|gif)|application\/pdf)$/i;
const MARIME_MAX = 15 * 1024 * 1024;
const EPS = 0.005;
const rot2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const nr = (v) => Number(v || 0);
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
const aziRo = () => acumRo().slice(0, 10);
const text = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n || 300);

// Drive-ul se poate înlocui în teste.
let drive = null;
function cuDrive(d) { drive = d; }
function driveul() { return drive || require("./drive"); }

function numeFactura(f) {
  if (!f) return "";
  if (text(f.smartbill_numar)) return [text(f.smartbill_serie), text(f.smartbill_numar)].filter(Boolean).join(" ");
  return text(f.document_extern) || `${f.serie || ""}${f.numar || ""}`;
}

// Factura cu tot ce trebuie paginii: linii, valori, plăți, ajustarea activă.
async function factura(id) {
  const f = await db
    .prepare(
      `SELECT f.*, p.nume AS client
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         LEFT JOIN parteneri p ON p.id = f.partener_id
        WHERE f.id = ?`
    )
    .get(Number(id));
  if (!f) return null;
  const linii = (await db.prepare("SELECT id, denumire, cantitate, pret_unitar, cota_tva FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(f.id)).map((l) => ({
    id: Number(l.id),
    denumire: l.denumire || "",
    cantitate: nr(l.cantitate),
    pret_unitar: nr(l.pret_unitar),
    cota_tva: nr(l.cota_tva),
    net: rot2(nr(l.cantitate) * nr(l.pret_unitar)),
  }));
  const net = rot2(linii.reduce((s, l) => s + l.net, 0));
  const total = rot2(linii.reduce((s, l) => s + l.net * (1 + l.cota_tva / 100), 0));
  const plati = await db.prepare("SELECT * FROM (SELECT * FROM plati WHERE activ = 1) x WHERE factura_id = ? ORDER BY data, id").all(f.id);
  const platit = rot2(plati.reduce((s, p) => s + nr(p.suma), 0));
  const ajustare = await db
    .prepare(
      `SELECT a.*, u.nume AS pus_de_nume FROM comision_ajustari a LEFT JOIN utilizatori u ON u.id = a.pus_de
        WHERE a.factura_id = ? AND a.activ = 1 ORDER BY a.id DESC LIMIT 1`
    )
    .get(f.id);
  return { ...f, nume: numeFactura(f), linii, net, total, plati, platit, rest: rot2(total - platit), ajustare: ajustare || null };
}

// Cine are voie: administratorul și agenții cărora le revine factura.
async function poate(user, facturaId) {
  if (!user) return false;
  if (user.rol === "admin") return true;
  const { ALOC_FACTURA } = require("../modules/alocari");
  const r = await db.prepare(`SELECT 1 AS da FROM ${ALOC_FACTURA} al WHERE al.factura_id = ? AND al.utilizator_id = ? LIMIT 1`).get(Number(facturaId), Number(user.id));
  return Boolean(r);
}

function numarRo(v) {
  const s = String(v == null ? "" : v).trim().replace(/\s+/g, "");
  if (!s) return NaN;
  // „1.234,56” și „1234.56” — virgula e zecimala când există.
  const n = s.includes(",") ? Number(s.replace(/\./g, "").replace(",", ".")) : Number(s);
  return Number.isFinite(n) ? n : NaN;
}

// Scrie ajustarea. fel: „exclusa” | „produse” | „valoare”.
async function pune({ facturaId, fel, linii, valoare, motiv, user }) {
  const f = await factura(facturaId);
  if (!f) return { ok: false, mesaj: "Factura nu există." };
  if (["anulata", "ciorna"].includes(String(f.status))) return { ok: false, mesaj: "Factura e ciornă sau anulată; nu intră oricum la comision." };
  const manual = await db.prepare("SELECT id FROM comision_manual WHERE factura_id = ? AND activ = 1").get(f.id);
  if (manual) return { ok: false, mesaj: "Factura e pusă cu mâna la comision (adăugată sau luată în avans). Scoate-o întâi de acolo." };
  // Factura cu minus scade comisionul (lib/comision-baza.js, PLATI). S-o scoată din calcul poate doar
  // administratorul: altfel agentul și-ar mări singur comisionul.
  if (f.total < -EPS && !(user && user.rol === "admin"))
    return { ok: false, mesaj: "Factura e cu minus (stornare sau reducere) și scade comisionul. Doar administratorul o poate scoate din calcul." };

  let factor;
  let baza;
  let alese = null;
  if (fel === "exclusa") {
    factor = 0;
    baza = 0;
  } else if (fel === "produse") {
    if (!f.linii.length) return { ok: false, mesaj: "Factura n-are produsele în ERP; alege o valoare." };
    const vrute = new Set((Array.isArray(linii) ? linii : [linii]).map(Number).filter((x) => x > 0));
    const ale = f.linii.filter((l) => vrute.has(l.id));
    if (!ale.length) return { ok: false, mesaj: "Bifează măcar un produs. Dacă nu intră niciunul, scoate factura din calcul." };
    if (ale.length === f.linii.length) return { ok: false, mesaj: "Ai bifat toate produsele: asta e factura întreagă, nu e nimic de ajustat." };
    baza = rot2(ale.reduce((s, l) => s + l.net, 0));
    if (!(Math.abs(f.net) > EPS)) return { ok: false, mesaj: "Factura are valoarea zero." };
    factor = baza / f.net;
    alese = ale.map((l) => l.id);
  } else if (fel === "valoare") {
    baza = rot2(numarRo(valoare));
    if (!Number.isFinite(baza) || baza < 0) return { ok: false, mesaj: "Scrie valoarea fără TVA care intră la comision." };
    // Factura fără produse în ERP: valoarea fără TVA se scoate din total cu cota standard.
    const net = f.net > EPS ? f.net : 0;
    if (!(net > EPS)) return { ok: false, mesaj: "Factura n-are produsele în ERP, deci nu-i știu valoarea fără TVA. Spune-i administratorului." };
    if (baza > net + EPS) return { ok: false, mesaj: `Valoarea nu poate trece de valoarea fără TVA a facturii (${net.toFixed(2)} lei).` };
    if (Math.abs(baza - net) < EPS) return { ok: false, mesaj: "Asta e valoarea întreagă a facturii: nu e nimic de ajustat." };
    factor = baza / net;
  } else {
    return { ok: false, mesaj: "Nu știu ce ajustare vrei." };
  }
  factor = Math.max(0, Math.min(1, Math.round(factor * 1e6) / 1e6));

  await db.prepare("UPDATE comision_ajustari SET activ = 0, scos_de = ?, scos_la = ? WHERE factura_id = ? AND activ = 1").run(user ? user.id : null, acumRo(), f.id);
  await db
    .prepare(
      `INSERT INTO comision_ajustari (factura_id, fel, factor, baza, net_factura, linii, motiv, pus_de, pus_la)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(f.id, fel, factor, baza, f.net, alese ? JSON.stringify(alese) : null, text(motiv, 400) || null, user ? user.id : null, acumRo());
  await anuntaAdminii({
    user,
    titlu: `Comision: ${f.nume} ${fel === "exclusa" ? "scoasă din calcul" : "pusă parțial"}`,
    mesaj: `${(user && user.nume) || "Cineva"} a ${fel === "exclusa" ? "scos din calculul comisionului" : `lăsat la comision doar ${baza.toFixed(2)} lei din ${f.net.toFixed(2)} lei (fără TVA) pe`} factura ${f.nume}${f.client ? " · " + f.client : ""}.${text(motiv) ? " Motiv: " + text(motiv) : ""}`,
    facturaId: f.id,
  });
  return { ok: true, factor, baza, mesaj: fel === "exclusa" ? `Factura ${f.nume} nu mai intră în calculul comisionului.` : `Din factura ${f.nume} intră la comision ${baza.toFixed(2)} lei fără TVA (${(factor * 100).toFixed(1)}%).` };
}

// Factura intră iar întreagă la comision.
async function scoate(facturaId, user) {
  const r = await db.prepare("UPDATE comision_ajustari SET activ = 0, scos_de = ?, scos_la = ? WHERE factura_id = ? AND activ = 1").run(user ? user.id : null, acumRo(), Number(facturaId));
  return { ok: true, schimbate: (r && r.changes) || 0 };
}

async function anuntaAdminii({ user, titlu, mesaj, facturaId }) {
  try {
    const admini = (await db.prepare("SELECT id FROM utilizatori WHERE activ = 1 AND rol = 'admin'").all()).map((x) => Number(x.id));
    await require("./anunturi").anunta({ catre: admini, fara: user && user.id, titlu, mesaj, legatura: `/crm/comision/factura/${facturaId}`, etichetaLegatura: "Vezi factura" });
  } catch (e) {
    console.error("[comision-ajustari] anunțul:", e.message);
  }
}

function extensie(mime, nume) {
  const m = String(mime || "").toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (/jpe?g/.test(m)) return "jpg";
  if (/png/.test(m)) return "png";
  if (/webp/.test(m)) return "webp";
  if (/hei[cf]/.test(m)) return "heic";
  if (/gif/.test(m)) return "gif";
  const e = String(nume || "").split(".").pop();
  return /^[a-z0-9]{2,5}$/i.test(e) ? e.toLowerCase() : "bin";
}

// Statusul facturii după plăți — aceeași socoteală ca în modules/facturi.js.
async function statusDupaPlati(facturaId) {
  const f = await factura(facturaId);
  if (!f || f.status === "anulata" || f.status === "ciorna") return null;
  let status = "emisa";
  if (f.platit >= f.total - EPS && f.total > 0) status = "platita";
  else if (f.platit > 0) status = "platita_partial";
  await db.prepare("UPDATE facturi SET status = ? WHERE id = ?").run(status, f.id);
  return status;
}

// „Încasată cu OP”: fișierul ajunge în Drive, apoi se scrie plata.
// fisier = { filename, contentType, data (Buffer) }, cum îl dă lib/router.js.
async function incaseaza({ facturaId, data, suma, fisier, user }) {
  const f = await factura(facturaId);
  if (!f) return { ok: false, mesaj: "Factura nu există." };
  if (["anulata", "ciorna", "necunoscut"].includes(String(f.status))) return { ok: false, mesaj: "Factura e ciornă sau anulată." };
  if (!f.linii.length) return { ok: false, mesaj: "Factura n-are produsele în ERP, deci nu-i știu totalul. Spune-i administratorului." };
  if (!(f.rest > 0.01)) return { ok: false, mesaj: `Factura ${f.nume} e deja încasată integral.` };

  const zi = String(data || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(zi) || Number.isNaN(Date.parse(zi))) return { ok: false, mesaj: "Alege data de pe OP." };
  if (zi > aziRo()) return { ok: false, mesaj: "Data de pe OP nu poate fi în viitor." };
  const emisa = String(f.data_emiterii || "").slice(0, 10);
  if (emisa && zi < emisa) return { ok: false, mesaj: `Data de pe OP (${zi}) e înaintea facturii (${emisa}).` };

  let cat = String(suma == null ? "" : suma).trim() === "" ? f.rest : rot2(numarRo(suma));
  if (!Number.isFinite(cat) || !(cat > 0)) return { ok: false, mesaj: "Scrie suma de pe OP (cu TVA)." };
  if (cat > f.rest + 0.01) return { ok: false, mesaj: `Suma trece de ce mai e de încasat pe factură (${f.rest.toFixed(2)} lei).` };
  cat = Math.min(cat, f.rest);

  const octeti = fisier && fisier.data;
  if (!octeti || !octeti.length) return { ok: false, mesaj: "Urcă OP-ul clientului: o poză sau un PDF. Fără el factura nu se trece încasată." };
  const mime = String((fisier && fisier.contentType) || "").split(";")[0].trim().toLowerCase();
  const ePdf = octeti.slice(0, 5).toString("latin1") === "%PDF-";
  if (!MIME_OK.test(mime) && !ePdf) return { ok: false, mesaj: "OP-ul trebuie să fie o imagine (JPG, PNG, HEIC) sau un PDF." };
  if (octeti.length > MARIME_MAX) return { ok: false, mesaj: "Fișierul e prea mare (peste 15 MB)." };

  // Drive, întâi. Dacă nu ajunge acolo, nu se scrie nimic.
  let urcat;
  try {
    const radacina = process.env.GOOGLE_DRIVE_FOLDER;
    if (!radacina && !drive) throw new Error("GOOGLE_DRIVE_FOLDER nu e setată în Render");
    const d = driveul();
    const parinte = await d.cale(["OP clienți", zi.slice(0, 7), text(f.client, 80) || "fără client"], radacina);
    const nume = `OP_${f.nume.replace(/[^A-Za-z0-9]+/g, "-")}_${zi}_${cat.toFixed(2)}lei.${extensie(ePdf ? "application/pdf" : mime, fisier.filename)}`;
    urcat = await d.urca({ nume, mime: ePdf ? "application/pdf" : mime, continut: octeti, parinte });
  } catch (e) {
    console.error("[comision-ajustari] Drive:", e.message);
    return { ok: false, mesaj: "OP-ul n-a putut fi urcat în Drive, așa că factura NU a fost trecută încasată. Mai încearcă o dată; dacă se repetă, spune-i administratorului. (" + text(e.message, 120) + ")" };
  }

  // Același OP urcat de două ori pe aceeași factură nu se numără de două ori.
  const dubla = await db.prepare("SELECT id FROM (SELECT * FROM plati WHERE activ = 1) x WHERE factura_id = ? AND dovada_drive_id = ?").get(f.id, urcat.id);
  if (dubla) return { ok: false, mesaj: "OP-ul ăsta e deja urcat pe factura asta." };

  await db
    .prepare(
      `INSERT INTO plati (factura_id, suma, data, metoda, observatii, dovada_link, dovada_drive_id, pusa_de, pusa_la)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(f.id, cat, zi, METODA_OP, `OP urcat de ${(user && user.nume) || "agent"} pe ${aziRo()}`, urcat.link, urcat.id, user ? user.id : null, acumRo());
  const status = await statusDupaPlati(f.id);
  await anuntaAdminii({
    user,
    titlu: `Factura ${f.nume} trecută încasată cu OP`,
    mesaj: `${(user && user.nume) || "Un agent"} a trecut ${cat.toFixed(2)} lei încasați pe ${zi} pe factura ${f.nume}${f.client ? " · " + f.client : ""}, cu OP-ul clientului urcat în Drive.`,
    facturaId: f.id,
  });
  return { ok: true, suma: cat, data: zi, link: urcat.link, status, mesaj: `Factura ${f.nume}: ${cat.toFixed(2)} lei încasați pe ${zi}. OP-ul e în Drive.` };
}

// Plata pusă din greșeală se retrage — doar cât n-a confirmat-o SmartBill.
async function retrage(plataId, user) {
  const p = await db.prepare("SELECT * FROM plati WHERE id = ?").get(Number(plataId));
  if (!p || p.metoda !== METODA_OP || Number(p.activ) !== 1) return { ok: false, mesaj: "Plata nu există." };
  if (p.confirmata_la) return { ok: false, mesaj: "Încasarea a fost confirmată de SmartBill; nu se mai retrage de aici." };
  if (!(user && (user.rol === "admin" || Number(p.pusa_de) === Number(user.id)))) return { ok: false, mesaj: "O poate retrage cine a pus-o sau administratorul." };
  await db.prepare("UPDATE plati SET activ = 0, observatii = ? WHERE id = ?").run(`${p.observatii || ""} · retrasă de ${(user && user.nume) || "?"} pe ${aziRo()}`.slice(0, 500), p.id);
  await statusDupaPlati(p.factura_id);
  return { ok: true, facturaId: Number(p.factura_id), mesaj: "Încasarea cu OP a fost retrasă." };
}

// Eticheta scurtă a unei ajustări, pentru liste.
function eticheta(a) {
  if (!a) return "";
  const f = nr(a.factor);
  if (a.fel === "exclusa" || f <= 0) return "scoasă din comision";
  return `parțial ${(f * 100).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}%`;
}

module.exports = { METODA_OP, factura, poate, pune, scoate, incaseaza, retrage, statusDupaPlati, eticheta, numeFactura, numarRo, cuDrive };
