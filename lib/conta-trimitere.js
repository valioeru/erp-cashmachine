"use strict";
// „Trimite în Conta" / „Update în Conta": notele contabile din ERP, puse la rând ca
// să fie scrise în SmartBill Conta.
//
// CEREREA LUI VALI, 14.12.2026 (cuvânt cu cuvânt, vezi și documentul din proiect
// „reguli-scriere-in-smartbill-conta"):
//   „fă și buton de scrie în SmartBill Conta luna în curs, iar atunci când e apăsat te
//    conectezi în browser și scrii notele în luna respectivă doar dacă e deschisă în
//    SmartBill Conta; dacă e închisă nu mai scrii și dai mesaj"
//   „butonul scrie ce nu e scris acolo și corectează ce nu e corelat ok […] odată apăsat
//    să apară ceva, un feedback cu cât la sută s-a întâmplat"
//   „nu băga nimic fără valoare în Conta; de asemenea alege și luna în care să verși date,
//    chiar dacă e deschisă în Conta. Și nu poți băga date decât în luna aleasă"
//   „fă tot doar începând cu noiembrie 2026"
//   „nu suprascri decât notele modificate sau pe cele noi; cele vechi le ignori; butonul
//    care trimite în Conta devine «update în Conta» după prima apăsare"
//
// CUM MERGE. API-ul public SmartBill Conta e doar de citire (lib/smartbill-conta.js), deci
// scrierea se face prin aplicația Conta, în browserul conectat la ea — cum a cerut Vali.
// Aici e partea din ERP:
//   1. `deTrimis(firma, luna)` — ce note ar pleca și ce nu, cu motivul fiecărei excluderi;
//   2. `porneste(...)` — face un LOT pe firmă și lună, cu notele lui la rând;
//   3. cine scrie în Conta ia rândul (`coada`), verifică în Conta că luna e deschisă
//      (`lunaInConta`), scrie notă cu notă și raportează fiecare (`raporteaza`);
//   4. `stare(lot)` — procentul, pentru bara de progres din pagină.
// ÎN CONTA PLEACĂ TOTALURI, NU PALEȚI (Vali, 14.12.2026, cu poza a 17 note „Producție în curs"
// identice, câte una pe palet: „în Conta nu am nevoie decât de total, adică o singură notă
// pentru toți paleții, cu suma totală; și la ieșiri la fel"). Notele ERP-ului rămân pe palet
// (acolo se vede de unde vine fiecare leu); la trimitere se STRÂNG pe operațiune + PRODUS +
// pereche de conturi, pe toată luna, iar în Conta ajunge o singură notă cu suma lor. Notele
// fără produs (recepții) și cele scrise de mână pleacă fiecare separat.
// Fiecare GRUPĂ ține minte ce s-a trimis ultima oară (amprenta: zi, conturi, sumă, câte note).
// „Nouă" = netrimisă niciodată; „de corectat" = amprenta de acum diferă de cea trimisă (s-a
// adăugat un palet, s-a schimbat o sumă); „de scos" = a fost trimisă, dar în ERP nu mai e
// nicio notă pe ea. Grupa trimisă și neschimbată nu mai intră în niciun lot.
//
// CE NU PLEACĂ NICIODATĂ: notele fără valoare; cele dinainte de 01.11.2026; cele din afara
// lunii alese; cele cu un cont „de lămurit" (473) — rămân de rezolvat în ERP; operațiunile
// nebifate la trimitere (din oficiu sunt nebifate cele care
// ajung singure în Conta din SmartBill Facturare — facturile emise și cele de la furnizori —
// ca să nu apară de două ori).

const crypto = require("crypto");
const db = require("./db");
const NC = require("./note-contabile");

const nr = (v) => Number(v) || 0;
const text = (v) => String(v == null ? "" : v).trim();
const acum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
const eLuna = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(text(s));
// În Conta se scrie DOAR din decembrie 2026 încolo (Vali, 15.12.2026: „de noiembrie nu ne mai atingem și, dacă se
// redeschide, tot ce facem e de la decembrie încolo"). Notele ERP-ului pornesc din noiembrie, dar noiembrie nu se trimite.
const LUNA_START = NC.START.slice(0, 7) > "2026-12" ? NC.START.slice(0, 7) : "2026-12";

// Facturile emise și cele de la furnizori pleacă și ele din ERP (Vali, 14.12.2026, noaptea: „cele 255 de
// operațiuni din SmartBill le trimiți tu, nu le mai urcăm de acolo, așa că bagă-le și pe acelea la următorul
// update"). Până atunci stăteau pe dinafară, pe ideea că ajung singure în Conta din SmartBill Facturare.
// Lista rămâne (goală) pentru ziua în care o operațiune chiar trebuie ținută pe loc din oficiu.
const VIN_SINGURE = [];
const operatiuniDinOficiu = () => Object.keys(NC.OPERATIUNI).filter((o) => !VIN_SINGURE.includes(o)).concat(["manual"]);

// Grupa în care intră o notă la trimitere (Vali, 14.12.2026, a doua oară: „vreau pe același produs o
// notă, nu pe palet, nu una pe zi; doar valoare la nivel de produs sau ce e, intermediar etc."):
// toate notele lunii cu aceeași operațiune, același PRODUS și aceleași conturi fac o singură notă, cu
// data ultimei mișcări. Nota fără produs (recepție, notă scrisă de mână) pleacă singură, pe documentul ei.
function cheieGrupa(n) {
  if (n.sursa_tip === "manual") return `manual|${n.id}`;
  if (!text(n.produs)) return `nota|${n.id}`;
  return ["produs", n.operatiune, text(n.cont_debit), text(n.cont_credit), text(n.produs)].join("|");
}
const hash = (sir) => crypto.createHash("sha1").update(sir).digest("hex").slice(0, 20);
// Amprenta unei grupe: ce ajunge în Conta. Se schimbă ceva → grupa e „de corectat".
function amprenta(g) {
  return hash([g.data, g.cont_debit, g.cont_credit, (Math.round(nr(g.suma) * 100) / 100).toFixed(2), g.note, text(g.document), text(g.explicatie)].join("|"));
}
// Ce scrie în Conta pe nota strânsă: operațiunea, câte note / paleți și primele denumiri.
function explicatieGrupa(operatiune, note) {
  if (note.length === 1) return text(note[0].explicatie).slice(0, 300);
  const nume = [...new Set(note.map((n) => text(n.explicatie).replace(/^[^:]{0,60}:\s*/, "").split(",")[0].trim()).filter(Boolean))];
  return `${NC.OPERATIUNI[operatiune] || operatiune}: ${note.length} note din ERP${nume.length ? " — " + nume.slice(0, 3).join("; ") + (nume.length > 3 ? ` și încă ${nume.length - 3}` : "") : ""}`.slice(0, 300);
}

// Lunile din care se poate alege: din noiembrie 2026 până în luna curentă.
function luni(azi) {
  const z = /^\d{4}-\d{2}/.test(text(azi)) ? text(azi).slice(0, 7) : acum().slice(0, 7);
  const out = [];
  let [a, l] = LUNA_START.split("-").map(Number);
  for (let i = 0; i < 60; i++) {
    const k = `${a}-${String(l).padStart(2, "0")}`;
    if (k > z) break;
    out.push(k);
    l++; if (l > 12) { l = 1; a++; }
  }
  return out.reverse();
}
const margini = (luna) => { const [a, l] = luna.split("-").map(Number); return { de: `${luna}-01`, la: `${luna}-${String(new Date(Date.UTC(a, l, 0)).getUTCDate()).padStart(2, "0")}` }; };
const cheieOperatiune = (n) => (n.sursa_tip === "manual" ? "manual" : n.operatiune);

// Ce s-ar trimite pentru firma și luna alese:
// { deTrimis: [grupe], sarite: { motiv: câte note }, total: note în lună, grupe: câte grupe are luna }
async function deTrimis({ firma, luna, operatiuni, doarValidate } = {}) {
  const f = nr(firma);
  if (!f) return { eroare: "Alege firma: notele se trimit pe o singură firmă, în contabilitatea ei." };
  if (!eLuna(luna) || luna < LUNA_START) return { eroare: `Alege luna, din ${LUNA_START.split("-").reverse().join(".")} încoace.` };
  const alese = new Set(Array.isArray(operatiuni) && operatiuni.length ? operatiuni : operatiuniDinOficiu());
  const m = margini(luna);
  const note = await db
    .prepare("SELECT n.* FROM note_contabile n WHERE n.firma_id = ? AND n.data >= ? AND n.data <= ? ORDER BY n.data, n.id")
    .all(f, m.de, m.la)
    .catch((e) => { console.error("[conta-trimitere] notele:", e.message); return []; });
  // PLEACĂ TOT CE E ÎN REGULĂ (Vali, 14.12.2026, seara: „dacă nu e tot ok, trimite tot ce e ok, le marchează ca
  // trimise în Conta și le lasă de rezolvat doar pe cele fără preț sau cu alte probleme"). Nota nu mai trebuie
  // validată de om ca să plece. Rămân pe loc, de rezolvat: cele fără valoare și cele cu un cont „de lămurit" (473).
  const sarite = { fara_valoare: 0, de_lamurit: 0, operatiune_nebifata: 0, trimise_neschimbate: 0, suma_mare: 0, fara_pret: 0 };
  if (doarValidate) sarite.nevalidate = 0;
  const faraPret = await NC.receptiiFaraPret();
  const deLamurit = (n) => /^473(\.|$)/.test(text(n.cont_debit)) || /^473(\.|$)/.test(text(n.cont_credit)) || !text(n.cont_debit) || !text(n.cont_credit);
  const grupe = new Map();
  for (const n of note) {
    if (!alese.has(cheieOperatiune(n))) { sarite.operatiune_nebifata++; continue; }
    if (!(Math.abs(nr(n.suma)) >= 0.005)) { sarite.fara_valoare++; continue; }
    if (deLamurit(n)) { sarite.de_lamurit++; continue; }
    if (NC.eFaraPret(n, faraPret)) { sarite.fara_pret++; continue; }
    const k = cheieGrupa(n);
    const g = grupe.get(k) || { cheie: k, data: text(n.data).slice(0, 10), operatiune: n.operatiune, cont_debit: text(n.cont_debit), cont_credit: text(n.cont_credit), suma: 0, randuri: [] };
    g.suma += nr(n.suma); g.randuri.push(n);
    if (text(n.data).slice(0, 10) > g.data) g.data = text(n.data).slice(0, 10); // nota strânsă poartă data ultimei mișcări
    g.produs = text(n.produs);
    grupe.set(k, g);
  }
  const trimise = await db.prepare("SELECT cheie, amprenta, conta_ref, trimisa_la FROM conta_grupe_trimise WHERE firma_id = ? AND luna = ?").all(f, luna).catch(() => []);
  const dejaTrimise = new Map(trimise.map((t) => [t.cheie, t]));
  const out = [];
  for (const g of grupe.values()) {
    g.suma = Math.round(g.suma * 100) / 100;
    g.note = g.randuri.length;
    g.document = g.note === 1 ? text(g.randuri[0].document) : `ERP ${luna.split("-").reverse().join(".")}`;
    g.explicatie = g.note === 1 ? text(g.randuri[0].explicatie).slice(0, 300) : `${NC.OPERATIUNI[g.operatiune] || g.operatiune}: ${g.produs}, ${g.note} mișcări în ${luna.split("-").reverse().join(".")}`.slice(0, 300);
    g.amprenta = amprenta(g);
    const t = dejaTrimise.get(g.cheie);
    if (t && t.amprenta === g.amprenta) { sarite.trimise_neschimbate += g.note; continue; }
    if (!(Math.abs(g.suma) >= 0.005)) continue; // plusuri și minusuri care se anulează: nimic de scris
    // Peste 300.000 lei nimic nu pleacă până n-a verificat un om fiecare notă a grupei (NC.PRAG_MARE).
    if (Math.abs(g.suma) > NC.PRAG_MARE && !g.randuri.every((n) => text(n.mare_verificata_de))) { sarite.suma_mare += g.note; continue; }
    // „Trimite în Conta tot ce e validat" (Vali, 15.12.2026): cu doarValidate pleacă doar nota strânsă
    // ale cărei mișcări sunt toate validate de om; restul rămân pentru trimiterea obișnuită.
    g.toateValidate = g.randuri.every((n) => text(n.stare) === "validata");
    if (doarValidate && !g.toateValidate) { sarite.nevalidate += g.note; continue; }
    out.push(Object.assign(g, { actiune: t ? "corecteaza" : "noua", conta_ref: t ? t.conta_ref : null }));
  }
  // Grupele trimise care nu mai există în ERP (notele lor au alte conturi, altă zi, ori au dispărut): de scos din Conta.
  for (const t of trimise) {
    if (doarValidate) break; // scoaterile nu sunt note validate: rămân pentru trimiterea obișnuită
    if (grupe.has(t.cheie) || t.amprenta === "scoasa") continue;
    const bucati = t.cheie.split("|");
    const [operatiune, d, c] = bucati[0] === "produs" ? bucati.slice(1, 4) : ["", "", ""];
    out.push({ cheie: t.cheie, data: m.la, operatiune: operatiune || "", cont_debit: d || "", cont_credit: c || "", suma: 0, note: 0, document: "", explicatie: "Nota trimisă mai înainte nu mai există în ERP: de scos din Conta.", amprenta: "scoasa", actiune: "scoate", conta_ref: t.conta_ref, randuri: [] });
  }
  out.sort((a, b) => a.data.localeCompare(b.data) || a.cheie.localeCompare(b.cheie));
  return { firma: f, luna, deTrimis: out, sarite, total: note.length, grupe: grupe.size, operatiuni: [...alese] };
}

// A mai fost trimis ceva pe firma și luna asta? De asta depinde numele butonului.
async function aFostTrimis(firma, luna) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM conta_loturi WHERE firma_id = ? AND luna = ?").get(nr(firma), text(luna)).catch(() => null);
  return nr(r && r.n) > 0;
}

// Ce se știe despre lună în Conta (o spune cine scrie acolo, după ce se uită în „Închidere de lună").
// Luna închisă din ERP (`blocata`) se poartă ca una închisă în Conta: `deschisa` iese 0, deci nu se trimite și nu
// se scrie nimic în ea, oricare ar fi ce s-a văzut ultima dată în SmartBill Conta.
async function lunaInConta(firma, luna) {
  const r = await db.prepare("SELECT deschisa, vazuta_la, vazuta_de, COALESCE(blocata, 0) AS blocata, blocata_de, blocata_la, deblocata_de, deblocata_la FROM conta_luni WHERE firma_id = ? AND luna = ?").get(nr(firma), text(luna)).catch(() => null);
  if (r && nr(r.blocata)) { r.deschisa_in_conta = r.deschisa; r.deschisa = 0; }
  return r;
}

// LUNA ÎNCHISĂ DIN ERP (Vali, 22.12.2026). O închide financiarul sau un administrator; o redeschide doar contul
// proprietarului. Contul e recunoscut după amprenta adresei lui, ca adresa să nu stea scrisă în cod.
const PROPRIETAR = "52f5f9252d45796573bde7c65e79e0f501e92446c97feabce09b7e34e9d9ee3e";
const eProprietar = (user) => Boolean(user && user.email) && require("crypto").createHash("sha256").update(text(user.email).toLowerCase()).digest("hex") === PROPRIETAR;
async function inchideLuna(firma, luna, user) {
  if (!nr(firma) || !eLuna(luna)) return { ok: false, eroare: "Firma și luna sunt obligatorii." };
  const cine = (user && user.nume) || "?";
  await db.prepare(
    `INSERT INTO conta_luni (firma_id, luna, deschisa, blocata, blocata_de, blocata_la) VALUES (?, ?, 1, 1, ?, ?)
     ON CONFLICT (firma_id, luna) DO UPDATE SET blocata = 1, blocata_de = EXCLUDED.blocata_de, blocata_la = EXCLUDED.blocata_la`
  ).run(nr(firma), luna, cine, acum());
  await db
    .prepare("UPDATE conta_loturi SET stare = 'oprit', mesaj = ?, terminat_la = ? WHERE firma_id = ? AND luna = ? AND stare IN ('in_asteptare', 'ruleaza')")
    .run(`Luna ${luna.split("-").reverse().join(".")} a fost închisă din ERP de ${cine}: nu se mai scrie nimic în ea.`, acum(), nr(firma), luna).catch(() => null);
  console.log(`[conta] luna ${luna} închisă din ERP pe firma ${nr(firma)} de ${cine}`);
  return { ok: true };
}
async function redeschideLuna(firma, luna, user) {
  if (!eProprietar(user)) return { ok: false, eroare: "Luna închisă o redeschide doar proprietarul, din contul lui." };
  if (!nr(firma) || !eLuna(luna)) return { ok: false, eroare: "Firma și luna sunt obligatorii." };
  await db.prepare("UPDATE conta_luni SET blocata = 0, deblocata_de = ?, deblocata_la = ? WHERE firma_id = ? AND luna = ?").run((user && user.nume) || "?", acum(), nr(firma), luna);
  console.log(`[conta] luna ${luna} redeschisă pe firma ${nr(firma)} de ${(user && user.nume) || "?"}`);
  return { ok: true };
}
// De ce nu se poate umbla la nota `id` (gol = se poate): data ei e într-o lună închisă din ERP.
async function blocajNota(id, firmaId, data) {
  let f = nr(firmaId), d = text(data);
  if (id) { const n = await db.prepare("SELECT firma_id, data FROM note_contabile WHERE id = ?").get(nr(id)).catch(() => null); if (!n) return ""; f = nr(n.firma_id); d = text(n.data); }
  const luna = d.slice(0, 7);
  if (!f || !eLuna(luna)) return "";
  const r = await db.prepare("SELECT blocata_de, blocata_la FROM conta_luni WHERE firma_id = ? AND luna = ? AND COALESCE(blocata, 0) = 1").get(f, luna).catch(() => null);
  return r ? `Luna ${luna.split("-").reverse().join(".")} e închisă (de ${text(r.blocata_de) || "?"}, la ${text(r.blocata_la).slice(0, 16)}): notele ei nu se mai modifică și nu mai pleacă în Conta. O redeschide doar proprietarul.` : "";
}
async function scrieLuna(firma, luna, deschisa, user) {
  if (!nr(firma) || !eLuna(luna)) return { ok: false, eroare: "Firma și luna sunt obligatorii." };
  // Se schimbă doar ce s-a văzut în Conta; închiderea din ERP (blocata) rămâne neatinsă.
  await db.prepare(
    `INSERT INTO conta_luni (firma_id, luna, deschisa, vazuta_la, vazuta_de) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (firma_id, luna) DO UPDATE SET deschisa = EXCLUDED.deschisa, vazuta_la = EXCLUDED.vazuta_la, vazuta_de = EXCLUDED.vazuta_de`
  ).run(nr(firma), luna, deschisa ? 1 : 0, acum(), (user && user.nume) || null);
  // Luna închisă oprește pe loc loturile ei nepornite sau în lucru: nu se scrie nimic într-o lună închisă.
  if (!deschisa) {
    await db
      .prepare("UPDATE conta_loturi SET stare = 'oprit', mesaj = ?, terminat_la = ? WHERE firma_id = ? AND luna = ? AND stare IN ('in_asteptare', 'ruleaza')")
      .run(`Luna ${luna.split("-").reverse().join(".")} e închisă în SmartBill Conta: nu s-a scris nimic în ea.`, acum(), nr(firma), luna);
  }
  return { ok: true };
}

// Pornește un lot. Întoarce { ok, lot } sau { ok: false, eroare }.
async function porneste({ firma, luna, operatiuni, user, doarValidate } = {}) {
  const p = await deTrimis({ firma, luna, operatiuni, doarValidate });
  if (p.eroare) return { ok: false, eroare: p.eroare };
  const st = await lunaInConta(firma, luna);
  if (st && !nr(st.deschisa)) return { ok: false, eroare: `Luna ${luna.split("-").reverse().join(".")} e închisă în SmartBill Conta (văzut la ${text(st.vazuta_la).slice(0, 16)}). Într-o lună închisă nu se scrie nimic.` };
  const inLucru = await db.prepare("SELECT id FROM conta_loturi WHERE firma_id = ? AND luna = ? AND stare IN ('in_asteptare', 'ruleaza') LIMIT 1").get(nr(firma), luna).catch(() => null);
  if (inLucru) return { ok: false, eroare: "E deja o trimitere în lucru pe firma și luna asta. Așteaptă să se termine sau oprește-o.", lot: Number(inLucru.id) };
  if (!p.deTrimis.length) return { ok: false, eroare: doarValidate ? "Nu e nimic validat de trimis: notele validate sunt deja în Conta, neschimbate, sau au încă ceva de rezolvat (fără valoare, cont de lămurit, peste 300.000 lei neverificate)." : "Nu e nimic de trimis: nicio notă cu valoare și conturi lămurite, nouă sau modificată de la ultima trimitere." };
  const lot = await db
    .prepare("INSERT INTO conta_loturi (firma_id, luna, operatiuni, total, facute, erori, stare, pornit_de, pornit_la) VALUES (?, ?, ?, ?, 0, 0, 'in_asteptare', ?, ?) RETURNING id")
    .get(nr(firma), luna, p.operatiuni.join(","), p.deTrimis.length, (user && user.nume) || null, acum());
  for (const g of p.deTrimis) {
    await db
      .prepare("INSERT INTO conta_lot_note (lot_id, cheie, note_nr, note_ids, actiune, amprenta, data, document, cont_debit, cont_credit, suma, explicatie, conta_ref_vechi, stare) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'la_rand')")
      .run(lot.id, g.cheie, g.note, g.randuri.map((n) => n.id).join(",").slice(0, 4000), g.actiune, g.amprenta, g.data, g.document || null, g.cont_debit, g.cont_credit, g.suma, g.explicatie || null, g.conta_ref || null);
  }
  console.log(`[conta-trimitere] lotul #${lot.id}: ${p.deTrimis.length} note de scris în Conta pe firma ${firma}, luna ${luna}, pornit de ${(user && user.nume) || "?"}`);
  return { ok: true, lot: Number(lot.id), total: p.deTrimis.length };
}

async function lotul(id) {
  return db.prepare("SELECT l.*, f.nume AS firma FROM conta_loturi l LEFT JOIN firme f ON f.id = l.firma_id WHERE l.id = ?").get(nr(id)).catch(() => null);
}

// Starea unui lot, pentru bara de progres.
async function stare(id) {
  const l = await lotul(id);
  if (!l) return null;
  const total = nr(l.total), gata = nr(l.facute) + nr(l.erori);
  return {
    lot: Number(l.id), firma: l.firma || "", luna: l.luna, stare: l.stare, total, facute: nr(l.facute), erori: nr(l.erori),
    procent: total ? Math.min(100, Math.round((gata / total) * 100)) : 100, mesaj: l.mesaj || "", pornit_de: l.pornit_de || "", pornit_la: l.pornit_la || "", terminat_la: l.terminat_la || "",
  };
}

// Ultimul lot al firmei și lunii (sau ultimul de oriunde, fără filtre).
async function ultimulLot(firma, luna) {
  const r = nr(firma) && eLuna(luna)
    ? await db.prepare("SELECT id FROM conta_loturi WHERE firma_id = ? AND luna = ? ORDER BY id DESC LIMIT 1").get(nr(firma), luna).catch(() => null)
    : await db.prepare("SELECT id FROM conta_loturi ORDER BY id DESC LIMIT 1").get().catch(() => null);
  return r ? stare(r.id) : null;
}

// Loturile care așteaptă să fie scrise, cu notele lor la rând — pentru cine scrie în Conta.
async function coada(lotId) {
  const loturi = nr(lotId)
    ? [await lotul(lotId)].filter(Boolean)
    : await db.prepare("SELECT l.*, f.nume AS firma FROM conta_loturi l LEFT JOIN firme f ON f.id = l.firma_id WHERE l.stare IN ('in_asteptare', 'ruleaza') ORDER BY l.id").all().catch(() => []);
  const out = [];
  for (const l of loturi) {
    const note = await db.prepare("SELECT id AS rand, actiune, data, document, cont_debit, cont_credit, suma, explicatie, note_nr, note_ids, conta_ref_vechi, stare FROM conta_lot_note WHERE lot_id = ? AND stare = 'la_rand' ORDER BY data, id").all(l.id).catch(() => []);
    // Facturile se scriu în Conta ca DOCUMENTE (vânzare / achiziție), nu ca note diverse, ca să intre în jurnale
    // (Vali, 14.12.2026, noaptea). Pentru asta rândul spune din ce operațiune vine și, când vine dintr-o factură,
    // partenerul, CUI-ul lui și SCADENȚA din ERP („scadența să fie cea din ERP").
    for (const n of note) {
      const prima = nr(text(n.note_ids).split(/[^0-9]+/).filter(Boolean)[0]);
      delete n.note_ids;
      if (!prima) continue;
      const d = await db
        .prepare(
          `SELECT n.operatiune, n.sursa_tip, n.sursa_id, f.id AS factura_id, f.data_scadenta, f.data_emiterii, f.directie, f.index_spv, p.nume AS partener, p.cui
             FROM note_contabile n
             LEFT JOIN facturi f ON n.sursa_tip = 'factura' AND f.id = n.sursa_id
             LEFT JOIN parteneri p ON p.id = COALESCE(f.partener_id, n.partener_id)
            WHERE n.id = ?`
        )
        .get(prima)
        .catch(() => null);
      if (!d) continue;
      n.operatiune = d.operatiune || "";
      n.sursa = `${d.sursa_tip || ""}#${d.sursa_id || ""}`;
      n.partener = d.partener || "";
      n.cui = d.cui || "";
      if (d.factura_id) { n.factura_id = Number(d.factura_id); n.directie = d.directie || ""; n.scadenta = text(d.data_scadenta).slice(0, 10); n.data_factura = text(d.data_emiterii).slice(0, 10); }
      // Indexul de încărcare SPV al facturii emise (Vali, 21.12.2026: „când transmitem facturile din ERP în Conta
      // trebuie și indexul de încărcare SPV"). Formularul de vânzare din Conta n-are câmp pentru el, deci merge în
      // explicația rândului. Se pune aici, la citirea cozii, nu în nota din ERP: altfel sosirea indexului ar schimba
      // amprenta notelor deja trimise și le-ar pune pe toate la corectat.
      if (d.factura_id && d.directie === "vanzare" && /^\d{6,}$/.test(text(d.index_spv))) {
        n.index_spv = text(d.index_spv);
        if (!text(n.explicatie).includes(n.index_spv)) n.explicatie = `${text(n.explicatie)}, index SPV ${n.index_spv}`.slice(0, 300);
      }
    }
    out.push({ lot: Number(l.id), firma_id: Number(l.firma_id), firma: l.firma || "", luna: l.luna, stare: l.stare, total: nr(l.total), facute: nr(l.facute), erori: nr(l.erori), note: note.map((n) => Object.assign(n, { suma: nr(n.suma), note_nr: nr(n.note_nr) })) });
  }
  return out;
}

// Notele ERP-ului care sunt SCRISE în Conta: id-ul notei -> documentul din Conta. Pentru culoarea stării din listă
// (Vali, 15.12.2026: „de verificat" roșu deschis, propuse ca acum, validate albastru deschis, scrise în Conta verde).
async function noteScrise() {
  const r = await db.prepare("SELECT note_ids, conta_ref FROM conta_lot_note WHERE stare = 'scrisa' AND actiune <> 'scoate'").all().catch(() => []);
  const m = new Map();
  for (const x of r) for (const id of text(x.note_ids).split(/[^0-9]+/).filter(Boolean)) m.set(Number(id), text(x.conta_ref));
  return m;
}

// Notele care AȘTEAPTĂ să fie scrise sau la care scrierea a dat greș: id-ul notei -> { stare: "la_rand" | "eroare", mesaj }.
// Contează ultimul rând al fiecărei note; una scrisă între timp nu mai apare aici.
async function noteInLucru() {
  const r = await db
    .prepare("SELECT x.note_ids, x.stare, x.mesaj, l.stare AS lot_stare FROM conta_lot_note x JOIN conta_loturi l ON l.id = x.lot_id WHERE x.stare IN ('la_rand', 'eroare', 'scrisa') ORDER BY x.id")
    .all()
    .catch(() => []);
  const m = new Map();
  for (const x of r) {
    for (const id of text(x.note_ids).split(/[^0-9]+/).filter(Boolean)) {
      if (x.stare === "scrisa") m.delete(Number(id));
      else if (x.stare === "eroare") m.set(Number(id), { stare: "eroare", mesaj: text(x.mesaj) });
      else if (["in_asteptare", "ruleaza"].includes(x.lot_stare)) m.set(Number(id), { stare: "la_rand", mesaj: "" });
    }
  }
  return m;
}

// TRIMITEREA UNEI SINGURE NOTE (Vali, 15.12.2026: „din validate să trimiți la Conta… și individual, cu mesaj dacă nu a
// fost scrisă, iar statusul se schimbă doar dacă chiar a fost scrisă, nu dacă s-a apăsat butonul").
// Butonul doar PUNE nota la rând (cu grupa ei, dacă e strânsă pe produs). „Scrisă în Conta" devine abia când cel
// care scrie în Conta raportează că a scris-o; dacă nu s-a putut, rândul ține mesajul și nota rămâne validată.
async function trimiteUna(notaId, user) {
  const n = await db.prepare("SELECT * FROM note_contabile WHERE id = ?").get(nr(notaId)).catch(() => null);
  if (!n) return { ok: false, eroare: "Nota nu există." };
  if (n.stare !== "validata") return { ok: false, eroare: "Întâi validează nota; în Conta pleacă doar notele validate." };
  const luna = text(n.data).slice(0, 7);
  if (luna < LUNA_START) return { ok: false, eroare: `În Conta se scrie doar din ${LUNA_START.split("-").reverse().join(".")} încoace.` };
  const st = await lunaInConta(n.firma_id, luna);
  if (st && !nr(st.deschisa)) return { ok: false, eroare: `Luna ${luna.split("-").reverse().join(".")} e închisă în SmartBill Conta; într-o lună închisă nu se scrie nimic.` };
  const p = await deTrimis({ firma: n.firma_id, luna });
  if (p.eroare) return { ok: false, eroare: p.eroare };
  const g = p.deTrimis.find((x) => x.randuri.some((y) => nr(y.id) === nr(n.id)));
  if (!g) {
    if (!(Math.abs(nr(n.suma)) >= 0.005)) return { ok: false, eroare: "Nota n-are valoare; nu se trimite nimic fără valoare în Conta." };
    if (/^473(\.|$)/.test(text(n.cont_debit)) || /^473(\.|$)/.test(text(n.cont_credit))) return { ok: false, eroare: "Nota are un cont de lămurit (473); pune contul adevărat și validează." };
    if (NC.eFaraPret(n, await NC.receptiiFaraPret())) return { ok: false, eroare: "Recepția din producție are un rând fără preț: valoarea notei nu e de crezut. Pune prețul pe recepție, apoi trimite." };
    if (p.sarite.suma_mare && !text(n.mare_verificata_de)) return { ok: false, eroare: "Suma trece de 300.000 lei: nota (sau grupa ei pe produs) trebuie întâi verificată și validată de un om, cu „Am verificat, validează”." };
    return { ok: false, eroare: "Nota e deja scrisă în Conta așa cum e acum; nu e nimic de trimis." };
  }
  const pune = (lotId) =>
    db
      .prepare("INSERT INTO conta_lot_note (lot_id, cheie, note_nr, note_ids, actiune, amprenta, data, document, cont_debit, cont_credit, suma, explicatie, conta_ref_vechi, stare) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'la_rand')")
      .run(lotId, g.cheie, g.note, g.randuri.map((x) => x.id).join(",").slice(0, 4000), g.actiune, g.amprenta, g.data, g.document || null, g.cont_debit, g.cont_credit, g.suma, g.explicatie || null, g.conta_ref || null);
  const inLucru = await db.prepare("SELECT id FROM conta_loturi WHERE firma_id = ? AND luna = ? AND stare IN ('in_asteptare', 'ruleaza') ORDER BY id DESC LIMIT 1").get(nr(n.firma_id), luna).catch(() => null);
  if (inLucru) {
    const are = await db.prepare("SELECT id FROM conta_lot_note WHERE lot_id = ? AND cheie = ? AND stare = 'la_rand'").get(inLucru.id, g.cheie).catch(() => null);
    if (are) return { ok: true, lot: Number(inLucru.id), deja: true, note: g.note };
    await pune(inLucru.id);
    await db.prepare("UPDATE conta_loturi SET total = total + 1 WHERE id = ?").run(inLucru.id);
    return { ok: true, lot: Number(inLucru.id), note: g.note };
  }
  const lot = await db
    .prepare("INSERT INTO conta_loturi (firma_id, luna, operatiuni, total, facute, erori, stare, pornit_de, pornit_la) VALUES (?, ?, ?, 1, 0, 0, 'in_asteptare', ?, ?) RETURNING id")
    .get(nr(n.firma_id), luna, "o singura nota", (user && user.nume) || null, acum());
  await pune(lot.id);
  return { ok: true, lot: Number(lot.id), note: g.note };
}

// Nota trecută ca scrisă nu mai e în Conta (a fost ștearsă de acolo): se uită trimiterea ei, ca starea să spună adevărul.
async function nuMaiEInConta(notaId, user) {
  const id = nr(notaId);
  const r = await db.prepare("SELECT x.id, x.note_ids, x.cheie, l.firma_id, l.luna FROM conta_lot_note x JOIN conta_loturi l ON l.id = x.lot_id WHERE x.stare = 'scrisa'").all().catch(() => []);
  let cate = 0;
  for (const x of r) {
    if (!text(x.note_ids).split(/[^0-9]+/).filter(Boolean).map(Number).includes(id)) continue;
    await db.prepare("UPDATE conta_lot_note SET stare = 'renuntat', mesaj = ? WHERE id = ?").run(`Ștearsă din Conta; notat de ${(user && user.nume) || "?"} la ${acum()}`.slice(0, 300), x.id);
    await db.prepare("DELETE FROM conta_grupe_trimise WHERE firma_id = ? AND luna = ? AND cheie = ?").run(x.firma_id, x.luna, x.cheie);
    cate++;
  }
  return { ok: cate > 0, cate };
}

// Rezultatul scrierii unei note în Conta. `ok` + `ref` (numărul notei din Conta) sau eroarea ei.
async function raporteaza({ lot, rand, ok, ref, mesaj, user } = {}) {
  const l = await lotul(lot);
  if (!l) return { ok: false, eroare: "Lotul nu există." };
  if (!["in_asteptare", "ruleaza"].includes(l.stare)) return { ok: false, eroare: `Lotul e ${l.stare}; nu mai primește rezultate.` };
  const r = await db.prepare("SELECT * FROM conta_lot_note WHERE id = ? AND lot_id = ?").get(nr(rand), l.id).catch(() => null);
  if (!r) return { ok: false, eroare: "Rândul nu e din lotul ăsta." };
  if (r.stare !== "la_rand") return { ok: false, eroare: "Rândul a fost deja raportat." };
  await db.prepare("UPDATE conta_lot_note SET stare = ?, conta_ref = ?, mesaj = ?, facut_la = ? WHERE id = ?").run(ok ? "scrisa" : "eroare", ok ? text(ref).slice(0, 80) || null : null, text(mesaj).slice(0, 300) || null, acum(), r.id);
  if (ok) {
    // De acum grupa e „trimisă", cu amprenta a ce s-a scris: nu mai pleacă până nu se schimbă ceva în ea.
    await db.prepare("DELETE FROM conta_grupe_trimise WHERE firma_id = ? AND luna = ? AND cheie = ?").run(l.firma_id, l.luna, r.cheie);
    await db.prepare("INSERT INTO conta_grupe_trimise (firma_id, luna, cheie, amprenta, conta_ref, suma, note_nr, trimisa_la, trimisa_de, lot_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(l.firma_id, l.luna, r.cheie, r.amprenta, r.actiune === "scoate" ? null : text(ref).slice(0, 80) || r.conta_ref_vechi || null, r.suma, r.note_nr, acum(), (user && user.nume) || null, l.id);
  }
  const t = await db.prepare("SELECT SUM(CASE WHEN stare = 'scrisa' THEN 1 ELSE 0 END) AS facute, SUM(CASE WHEN stare = 'eroare' THEN 1 ELSE 0 END) AS erori, SUM(CASE WHEN stare = 'la_rand' THEN 1 ELSE 0 END) AS ramase FROM conta_lot_note WHERE lot_id = ?").get(l.id);
  const gata = nr(t.ramase) === 0;
  await db
    .prepare("UPDATE conta_loturi SET facute = ?, erori = ?, stare = ?, terminat_la = ?, mesaj = ? WHERE id = ?")
    .run(nr(t.facute), nr(t.erori), gata ? "gata" : "ruleaza", gata ? acum() : null, gata ? (nr(t.erori) ? `${nr(t.facute)} note scrise, ${nr(t.erori)} cu eroare — cele cu eroare rămân de trimis la următorul „Update în Conta”.` : `Toate cele ${nr(t.facute)} note au fost scrise în SmartBill Conta.`) : l.mesaj || null, l.id);
  return { ok: true, stare: await stare(l.id) };
}

// Oprește un lot: ce nu s-a scris rămâne nescris (și va intra în următoarea trimitere).
async function opreste(lot, motiv, user) {
  const l = await lotul(lot);
  if (!l) return { ok: false, eroare: "Lotul nu există." };
  if (!["in_asteptare", "ruleaza"].includes(l.stare)) return { ok: false, eroare: "Lotul e deja închis." };
  await db.prepare("UPDATE conta_lot_note SET stare = 'renuntat' WHERE lot_id = ? AND stare = 'la_rand'").run(l.id);
  await db.prepare("UPDATE conta_loturi SET stare = 'oprit', terminat_la = ?, mesaj = ? WHERE id = ?").run(acum(), (text(motiv) || `Oprit de ${(user && user.nume) || "om"}.`).slice(0, 300), l.id);
  return { ok: true, stare: await stare(l.id) };
}

// Notele unui lot, cu ce s-a întâmplat cu fiecare.
async function noteleLotului(lot) {
  return db.prepare("SELECT * FROM conta_lot_note WHERE lot_id = ? ORDER BY data, id").all(nr(lot)).catch(() => []);
}

module.exports = { noteInLucru, trimiteUna, nuMaiEInConta, noteScrise, LUNA_START, VIN_SINGURE, operatiuniDinOficiu, amprenta, cheieGrupa, luni, deTrimis, aFostTrimis, lunaInConta, inchideLuna, redeschideLuna, eProprietar, blocajNota, scrieLuna, porneste, stare, ultimulLot, coada, raporteaza, opreste, noteleLotului };
