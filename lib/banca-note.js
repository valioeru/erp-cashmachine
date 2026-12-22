"use strict";
// NOTELE CONTABILE DE BANCĂ, făcute din extras (Vali, 15.12.2026):
//   „Extrasele urcate, odată potrivite, generează notele direct aici pentru bancă. La cele care se leagă manual nu
//    apare «ignoră» niciodată, apare «generează nota contabilă», și atunci te lasă să treci tu conturile și apoi să
//    validezi direct din bancă. Odată validate de aici intră automat în note contabile deja validate și se scriu
//    imediat așa cum sunt în Conta."
//
// CE PROPUNE, pe fiecare tranzacție din extras:
//   • comision / taxă de bancă            627 = 5121
//   • încasare legată de o factură emisă  5121 = 4111.<analiticul clientului din SmartBill Conta>
//   • plată legată de o factură primită   401.<analiticul furnizorului> = 5121
//   • transfer între conturile firmei     581 = 5121 (iese) / 5121 = 581 (intră)
//   • partener recunoscut după CUI, fără factură: aceleași conturi, dar rămâne de văzut de om
//   • restul (card, buget, necunoscut):   doar contul de bancă; cealaltă parte o scrie omul
// Contul de bancă e 5121 la lei și 5124 la valută, cu analiticul din Conta când se poate ști care e (după numele
// băncii, sau după ce a scris omul ultima oară pentru contul ăla — se ține minte pe IBAN).
//
// „SIGUR" înseamnă că nota se poate face fără om: se știu amândouă conturile și nu e nimic de ghicit (comision,
// ori factură potrivită cu analitic găsit). Doar notele sigure se generează singure; restul așteaptă validarea.
//
// Nota stă în note_contabile cu sursa „banca" și id-ul tranzacției, direct VALIDATĂ. De acolo pleacă în SmartBill
// Conta cu restul notelor, la prima trimitere pe luna ei. Sunt propuneri de conturi: le vede contabila.
const db = require("./db");
const NC = require("./note-contabile");
const BI = require("./banca-invatate");

const text = (v) => String(v == null ? "" : v).trim();
const cifre = (v) => String(v == null ? "" : v).replace(/\D/g, "");
const acum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
const cheieNume = (s) => text(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "").replace(/(srl|sa)$/, "");

const OPERATIUNI = { banca_incasare: "Încasare prin bancă", banca_plata: "Plată prin bancă", banca_comision: "Comision bancar", banca_alta: "Altă operațiune de bancă" };
const BANCI = { BRD: /BRD|SOCIETE/i, BCR: /BCR|COMERCIALA/i, BT: /TRANSILVANIA|\bBT\b/i, ING: /\bING\b/i, RAIFFEISEN: /RAIFFEISEN/i };

// Tot ce trebuie ca să propunem conturi, citit o singură dată pe pagină.
async function context() {
  const firme = await db.prepare("SELECT id, nume, cui FROM firme").all().catch(() => []);
  const conturi = await db.prepare("SELECT firma_cif, simbol, denumire, partener_cif FROM conta_conturi").all().catch(() => []);
  const parteneri = await db.prepare("SELECT id, nume, cui FROM parteneri WHERE COALESCE(TRIM(nume), '') <> ''").all().catch(() => []);
  // După nume se ia doar partenerul al cărui nume e unic (fără SRL / SA, fără semne): două firme cu același nume = niciuna.
  const dupaNume = new Map();
  for (const p of parteneri) { const k = cheieNume(p.nume); if (k.length < 5) continue; dupaNume.set(k, dupaNume.has(k) ? null : p); }
  const extrase = await db.prepare("SELECT DISTINCT cont, banca, valuta FROM extrase_banca WHERE cont IS NOT NULL").all().catch(() => []);
  const invatate = await db.prepare("SELECT iban, simbol FROM banca_conturi_conta").all().catch(() => []);
  const implicita = await NC.firmaImplicita().catch(() => null);
  const invatateNote = await BI.incarca();
  const analitice = new Map();
  const banca = new Map(); // firma_cif -> [{simbol, denumire}] pentru 5121.* și 5124.*
  for (const c of conturi) {
    if (c.partener_cif && /^(401|4111)\./.test(c.simbol)) analitice.set(`${c.firma_cif}|${c.simbol.split(".")[0]}|${cifre(c.partener_cif)}`, c.simbol);
    if (/^512[14](\.|$)/.test(c.simbol)) { if (!banca.has(c.firma_cif)) banca.set(c.firma_cif, []); banca.get(c.firma_cif).push(c); }
  }
  return {
    implicita,
    firme: new Map(firme.map((f) => [Number(f.id), f])),
    parteneriCui: new Map(parteneri.filter((p) => cifre(p.cui)).map((p) => [cifre(p.cui), p])),
    parteneriNume: dupaNume,
    extrase: new Map(extrase.map((e) => [e.cont, e])),
    invatate: new Map(invatate.map((i) => [i.iban, i.simbol])),
    invatateNote,
    parteneriId: new Map(parteneri.map((p) => [Number(p.id), p])),
    analitice,
    banca,
  };
}

// Contul de bancă din Conta pentru tranzacția asta; "" dacă nu se poate ști care analitic e.
function contBanca(t, C) {
  if (t.cont && C.invatate.has(t.cont)) return C.invatate.get(t.cont);
  // În SmartBill Conta analiticul de bancă poartă de obicei IBAN-ul în denumire: atunci nu e nimic de ghicit.
  const fara = (x) => String(x || "").replace(/\s/g, "").toUpperCase();
  const firmaT = C.firme.get(Number(t.firma_id || C.implicita));
  if (t.cont && firmaT) {
    const dupaIban = (C.banca.get(cifre(firmaT.cui)) || []).filter((c) => c.simbol.includes(".") && fara(c.denumire).includes(fara(t.cont)));
    if (dupaIban.length === 1) return dupaIban[0].simbol;
  }
  const e = t.cont ? C.extrase.get(t.cont) : null;
  const baza = e && e.valuta && e.valuta !== "RON" ? "5124" : "5121";
  const firma = C.firme.get(Number(t.firma_id || C.implicita));
  const lista = ((firma && C.banca.get(cifre(firma.cui))) || []).filter((c) => c.simbol.startsWith(baza));
  const analitice = lista.filter((c) => c.simbol.includes("."));
  if (!analitice.length) return baza;
  const re = e && e.banca ? BANCI[String(e.banca).toUpperCase()] : null;
  const potrivite = re ? analitice.filter((c) => re.test(c.denumire || "") || re.test(c.simbol)) : [];
  if (potrivite.length === 1) return potrivite[0].simbol;
  return analitice.length === 1 ? analitice[0].simbol : "";
}

// Conturile de bancă (5121.x, 5124.x) din Conta ale firmei — din ele alege omul când ERP-ul nu poate ști care e.
function conturiBanca(C, firmaId) {
  const firma = C.firme.get(Number(firmaId || C.implicita));
  return ((firma && C.banca.get(cifre(firma.cui))) || []).slice().sort((a, b) => a.simbol.localeCompare(b.simbol));
}

// Omul spune ce cont din Conta ține de IBAN-ul ăsta.
async function tineMinte(iban, simbol, user) {
  if (!text(iban) || !/^512[14](\.|$)/.test(text(simbol)) || !NC.eCont(text(simbol))) return { ok: false, eroare: "Alege un cont de bancă (5121 sau 5124, cu analiticul lui)." };
  await db.prepare("INSERT INTO banca_conturi_conta (iban, simbol, pus_de, pus_la) VALUES (?, ?, ?, ?) ON CONFLICT (iban) DO UPDATE SET simbol = EXCLUDED.simbol, pus_de = EXCLUDED.pus_de, pus_la = EXCLUDED.pus_la").run(text(iban), text(simbol), (user && user.nume) || "ERP", acum());
  return { ok: true };
}

// IBAN-urile din extrase pentru care nu se știe contul din Conta.
async function conturiNelamurite(C) {
  const r = await db.prepare("SELECT cont, MAX(firma_id) AS firma_id, COUNT(*) AS n FROM tranzactii_banca WHERE cont IS NOT NULL AND status <> 'ignorata' GROUP BY cont").all().catch(() => []);
  return r.filter((x) => contBanca({ cont: x.cont, firma_id: x.firma_id }, C) === "").map((x) => ({ cont: x.cont, firma_id: Number(x.firma_id) || null, tranzactii: Number(x.n), alegeri: conturiBanca(C, x.firma_id) }));
}

// Propunerea de notă pentru o tranzacție. `factura` = rândul facturii legate (cu directie, partener_id, cui), dacă e.
function propune(t, C, factura) {
  const suma = Math.abs(Number(t.suma) || 0);
  const intra = Number(t.suma) > 0;
  const b = contBanca(t, C);
  const firmaId = Number(t.firma_id || C.implicita) || null;
  const firma = C.firme.get(firmaId);
  const cifFirma = firma ? cifre(firma.cui) : "";
  const zi = text(t.data).slice(0, 10);
  const cine = text(t.partener_nume);
  const baza = { firma_id: firmaId, data: zi, suma, partener_id: null, sigur: false, debit: intra ? b : "", credit: intra ? "" : b, operatiune: intra ? "banca_incasare" : "banca_plata", explicatie: text(t.descriere).slice(0, 280) };
  const analitic = (cont, cui) => C.analitice.get(`${cifFirma}|${cont}|${cifre(cui)}`) || "";

  // Peste 300.000 lei nicio notă nu se face singură (NC.PRAG_MARE): o validează omul din Bancă.
  const mica = suma <= NC.PRAG_MARE;
  if (/^comis/i.test(text(t.tip)) || /^(comision|comisadm|taxa)\b/i.test(text(t.descriere)))
    return Object.assign(baza, { operatiune: "banca_comision", debit: "627", credit: b, sigur: mica && !!b && !intra, explicatie: `Comision bancar: ${text(t.descriere).slice(0, 240)}` });

  if (factura) {
    const vanzare = factura.directie === "vanzare";
    const an = analitic(vanzare ? "4111" : "401", factura.cui);
    const doc = text(factura.document_extern) || `${text(factura.serie)}${factura.numar || ""}`;
    return Object.assign(baza, {
      operatiune: vanzare ? "banca_incasare" : "banca_plata", partener_id: factura.partener_id || null,
      debit: vanzare ? b : an || "401", credit: vanzare ? an || "4111" : b, sigur: mica && !!b && !!an && vanzare === intra,
      explicatie: `${vanzare ? "Încasare" : "Plată"} factura ${doc} — ${text(factura.partener_nume) || cine}`.slice(0, 280),
    });
  }

  // Ce a validat omul la o tranzacție la fel (lib/banca-invatate.js) bate ce ghicește ERP-ul mai jos.
  const inv = BI.notaPentru(t, C.invatateNote, firmaId, b);
  if (inv && inv.debit && inv.credit)
    return Object.assign(baza, { operatiune: inv.operatiune || baza.operatiune, partener_id: inv.partener_id, debit: inv.debit, credit: inv.credit, sigur: mica && !!b, invatat: true,
      explicatie: text(t.descriere).slice(0, 280) });

  // Transfer între conturile firmei: plătitorul / beneficiarul e chiar firma.
  // Sigur doar când e fără dubiu firma (CUI-ul ei sau numele întreg); „CASH" scris pe scurt rămâne propunere.
  const cheieFirma = firma ? cheieNume(firma.nume) : "";
  const eFirma = (t.partener_cui && cifre(t.partener_cui) === cifFirma) || (cine && cheieFirma && cheieNume(cine) === cheieFirma);
  const pareFirma = !eFirma && cine && cheieFirma && cheieNume(cine).length >= 4 && cheieFirma.startsWith(cheieNume(cine));
  if (eFirma || pareFirma)
    return Object.assign(baza, { operatiune: "banca_alta", debit: intra ? b : "581", credit: intra ? "581" : b, sigur: mica && !!b && !!eFirma, explicatie: `Transfer între conturile firmei: ${text(t.descriere).slice(0, 220)}` });

  // Partenerul: după CUI-ul din extras; fără CUI (BCR îl dă rar), după numele lui, dacă e unic printre parteneri.
  // …sau partenerul cu care omul a legat de mână o tranzacție de la același plătitor / către același beneficiar.
  const pInv = BI.partenerPentru(t, C.invatateNote, firmaId);
  const p = (t.partener_cui ? C.parteneriCui.get(cifre(t.partener_cui)) : null) || (cine ? C.parteneriNume.get(cheieNume(cine)) : null) || (pInv && C.parteneriId ? C.parteneriId.get(pInv) : null) || null;
  if (p) {
    // Banii de la un client cunoscut îi sting creanța, iar plata către un furnizor cunoscut îi stinge datoria, oricare
    // ar fi factura: cu analiticul găsit, nota e sigură și fără factură potrivită (Vali, 15.12.2026: „generează notele").
    const an = analitic(intra ? "4111" : "401", p.cui);
    return Object.assign(baza, { partener_id: Number(p.id), debit: intra ? b : an, credit: intra ? an : b, sigur: mica && !!b && !!an, explicatie: `${intra ? "Încasare de la" : "Plată către"} ${p.nume}: ${text(t.descriere).slice(0, 200)}` });
  }
  return baza;
}

// Scrie (sau rescrie) nota tranzacției, validată. Întoarce { ok, id } sau { ok:false, eroare }.
async function scrie(t, n, user) {
  const debit = text(n.debit), credit = text(n.credit);
  if (!NC.eCont(debit) || !NC.eCont(credit)) return { ok: false, eroare: "Scrie amândouă conturile, cu cifre și analitic după punct dacă e cazul (ex. 5121 și 4111.00012)." };
  if (/^473(\.|$)/.test(debit) || /^473(\.|$)/.test(credit)) return { ok: false, eroare: "473 e cont de lămurit; nota de bancă se validează cu conturile ei adevărate." };
  const suma = Math.abs(Number(t.suma) || 0);
  if (!(suma >= 0.005)) return { ok: false, eroare: "Tranzacția n-are valoare." };
  const intra = Number(t.suma) > 0;
  const operatiune = OPERATIUNI[n.operatiune] ? n.operatiune : intra ? "banca_incasare" : "banca_plata";
  const zi = text(t.data).slice(0, 10);
  const firma = Number(n.firma_id || t.firma_id) || (await NC.firmaImplicita().catch(() => null)) || null;
  const cine = (user && user.nume) || "ERP";
  const document = `Extras ${zi.split("-").reverse().join(".")}${t.referinta ? " " + text(t.referinta).slice(0, 40) : ""}`;
  const explicatie = text(n.explicatie || t.descriere).slice(0, 300);
  const vechi = await db.prepare("SELECT id FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ? AND rol = ''").get(t.id);
  let id;
  if (vechi) {
    await db
      .prepare("UPDATE note_contabile SET firma_id = ?, data = ?, operatiune = ?, document = ?, cont_debit = ?, cont_credit = ?, suma = ?, explicatie = ?, partener_id = ?, factura_id = ?, stare = 'validata', modificat_de = ?, modificat_la = ? WHERE id = ?")
      .run(firma, zi, operatiune, document, debit, credit, suma, explicatie, n.partener_id || null, t.factura_id || null, cine, acum(), vechi.id);
    id = vechi.id;
  } else {
    const r = await db
      .prepare("INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, factura_id, stare, generat_la, modificat_de, modificat_la) VALUES (?, ?, ?, 'banca', ?, '', ?, ?, ?, ?, ?, ?, ?, 'validata', ?, ?, ?) RETURNING id")
      .get(firma, zi, operatiune, t.id, document, debit, credit, suma, explicatie, n.partener_id || null, t.factura_id || null, acum(), cine, acum());
    id = r.id;
  }
  // Nota mare scrisă de aici a fost văzută de om (cele mari nu se fac niciodată singure).
  if (suma > NC.PRAG_MARE) await db.prepare("UPDATE note_contabile SET mare_verificata_de = ? WHERE id = ?").run(cine, id).catch(() => null);
  // Ținem minte ce cont de bancă a fost folosit pentru IBAN-ul ăsta: următoarele tranzacții îl propun singure.
  const cont512 = [debit, credit].find((c) => /^512[14](\.|$)/.test(c));
  if (t.cont && cont512)
    await db.prepare("INSERT INTO banca_conturi_conta (iban, simbol, pus_de, pus_la) VALUES (?, ?, ?, ?) ON CONFLICT (iban) DO UPDATE SET simbol = EXCLUDED.simbol, pus_de = EXCLUDED.pus_de, pus_la = EXCLUDED.pus_la").run(t.cont, cont512, cine, acum()).catch(() => null);
  if (t.status === "nepotrivita") await db.prepare("UPDATE tranzactii_banca SET status = 'nota' WHERE id = ?").run(t.id);
  // Nota validată de om se ține minte pentru tranzacțiile la fel; cea pe o factură anume nu (are partenerul ei).
  if (n.deOm && !t.factura_id) await BI.invataNota(t, { debit, credit, operatiune, partener_id: n.partener_id, firma_id: firma }, user);
  return { ok: true, id };
}

const SQL_FACTURA = "SELECT f.id, f.directie, f.serie, f.numar, f.document_extern, f.partener_id, p.nume AS partener_nume, p.cui FROM facturi f LEFT JOIN parteneri p ON p.id = f.partener_id WHERE f.id = ?";
const facturaTranzactiei = (t) => (t && t.factura_id ? db.prepare(SQL_FACTURA).get(t.factura_id).catch(() => null) : Promise.resolve(null));

// Face nota singur, dacă e sigură. Întoarce true dacă a scris-o.
async function dacaESigura(t, C, user) {
  if (!t || t.status === "ignorata") return false;
  const are = await db.prepare("SELECT 1 AS x FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ?").get(t.id).catch(() => null);
  if (are) return false;
  const p = propune(t, C || (await context()), await facturaTranzactiei(t));
  if (!p.sigur) return false;
  return (await scrie(t, p, user)).ok;
}

// Toate notele sigure care încă nu există: comisioanele și plățile / încasările confirmate pe o factură.
async function genereazaSigure(user) {
  const C = await context();
  const fara = await db
    .prepare("SELECT t.* FROM tranzactii_banca t LEFT JOIN note_contabile n ON n.sursa_tip = 'banca' AND n.sursa_id = t.id WHERE n.id IS NULL AND t.status IN ('nepotrivita', 'confirmata') ORDER BY t.data, t.id")
    .all();
  let facute = 0;
  for (const t of fara) {
    if (t.status === "nepotrivita" && t.factura_id) continue;
    if (await dacaESigura(t, C, user)) facute++;
  }
  return { facute, ramase: fara.length - facute };
}

// Pe fiecare cont din extrase: câte tranzacții n-au notă și de când — „până la ce dată sunt notele la zi".
async function stareaPeConturi() {
  const r = await db
    .prepare(
      `SELECT COALESCE(t.cont, '') AS cont, COUNT(*) AS tranzactii,
              SUM(CASE WHEN n.id IS NULL THEN 1 ELSE 0 END) AS fara_nota,
              MIN(CASE WHEN n.id IS NULL THEN SUBSTRING(t.data, 1, 10) END) AS prima_fara,
              MAX(CASE WHEN n.id IS NOT NULL THEN SUBSTRING(t.data, 1, 10) END) AS ultima_cu
         FROM tranzactii_banca t LEFT JOIN note_contabile n ON n.sursa_tip = 'banca' AND n.sursa_id = t.id
        WHERE t.status <> 'ignorata' GROUP BY COALESCE(t.cont, '')`
    )
    .all()
    .catch(() => []);
  return new Map(r.map((x) => [x.cont, { tranzactii: Number(x.tranzactii), fara_nota: Number(x.fara_nota), prima_fara: x.prima_fara, ultima_cu: x.ultima_cu }]));
}

module.exports = { conturiBanca, tineMinte, conturiNelamurite, OPERATIUNI, context, contBanca, propune, scrie, dacaESigura, genereazaSigure, stareaPeConturi, facturaTranzactiei };
