"use strict";
// REGISTRUL DE ALOCĂRI DE LA BRD FACTORING (Vali, 23.12.2026).
//
// Când un client cesionat plătește, banii intră la bancă, în contul de factoring, nu în contul nostru. BRD trimite
// seara pe email „BRD_RegistruAlocari" (Excel): câte un rând pentru fiecare factură stinsă de încasare — debitorul,
// numărul facturii, valoarea ei, ce sold i-a rămas, referința încasării și suma alocată. În contul curent apare apoi
// doar ce rămâne după ce banca își oprește finanțarea dată: „INCASARE DELIVERY 402081.11LEI", cu o sumă mai mică.
//
// Ce face fișierul ăsta cu un registru:
//   1. găsește factura fiecărui rând (număr + valoare, la ban) și o stinge: o plată „factoring BRD" pe ziua încasării;
//   2. face nota contabilă a încasării, ca în SmartBill Conta: la factoringul cu regres 5191.BRD cu regres = 4111.client.
//      La cel fără regres practica din Conta nu e una singură, deci nota rămâne „de verificat";
//   3. caută în extrasul BRD rândul „INCASARE …" al zilei și îl leagă de facturile stinse. Dacă extrasul nu e urcat
//      încă, legătura se face singură la următoarea urcare de extras sau la următorul registru.
//
// NU SE GHICEȘTE: un rând fără factură găsită sigur, cu alt fel de document decât „Incasare" sau de la altă firmă
// rămâne „de verificat" și nu scrie nimic. Același rând urcat a doua oară nu se mai aplică (cheia lui e unică).
//
// Comisioanele și dobânda oprite de bancă NU se notează de aici: BRD le facturează o dată pe lună (Vali, 23.12.2026).

const text = (v) => String(v == null ? "" : v).trim();
const nr = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const rot = (v) => Math.round(nr(v) * 100) / 100;
const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const fara = (s) => text(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
let dbCache = null;
const DB = () => dbCache || (dbCache = require("./db")); // leneș: citirea registrului se poate proba fără bază

// Contul de factoring din antet („0001318 / 001 / RON / CASH MACHINE SRL") → felul contractului.
const FEL_CONT = { "001": "regres", "002": "fara_regres" };
const CONT_REGRES = "5191.BRD cu regres";
const FIRMA = "CASH MACHINE";

class RegistruNecitit extends Error {}

function zi(v) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const t = text(v);
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})[./](\d{2})[./](\d{4})/.exec(t);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
}

// Rândurile foii (cum le dă lib/xls-biff.js) → { cont, valuta, titular, randuri: [...] }.
function citeste(tabel, nume) {
  const randuri = (tabel || []).map((r) => (r || []).map((c) => (c instanceof Date ? c : typeof c === "number" ? c : text(c))));
  const iCap = randuri.findIndex((r) => r.some((c) => c === "DataOperare") && r.some((c) => c === "NrFact") && r.some((c) => c === "ValoareAlocata"));
  if (iCap === -1) throw new RegistruNecitit(`${nume || "Fișierul"} nu e un „Registru alocari” de la BRD Factoring (lipsește capul de tabel).`);
  let antet = null;
  for (const r of randuri.slice(0, iCap)) for (const c of r) { const m = /^(\d{5,})\s*\/\s*(\d{3})\s*\/\s*([A-Z]{3})\s*\/\s*(.+)$/.exec(text(c)); if (m) antet = { client: m[1], cont: m[2], valuta: m[3], titular: text(m[4]) }; }
  if (!antet) throw new RegistruNecitit(`${nume || "Fișierul"}: n-am găsit rândul cu numărul de client, contul de factoring și firma.`);
  const cap = randuri[iCap];
  const col = (t) => cap.indexOf(t);
  const c = { data: col("DataOperare"), debitor: col("Debitor"), nr: col("NrFact"), val: col("ValoareFactura"), sold: col("SoldFactura"), tip: col("TipDocAlocat"), ref: col("Ref. DocAlocat"), dataDoc: col("DataDocAlocat"), suma: col("ValoareAlocata") };
  const out = [];
  for (const r of randuri.slice(iCap + 1)) {
    if (!text(r[c.nr]) && !text(r[c.debitor])) continue;
    out.push({
      cont: antet.cont, valuta: antet.valuta, titular: antet.titular,
      data: zi(r[c.data]), debitor: text(r[c.debitor]), nr_fact: text(r[c.nr]), valoare_factura: rot(r[c.val]), sold_factura: rot(r[c.sold]),
      tip: text(r[c.tip]), ref: text(r[c.ref]).replace(/\s+/g, " "), data_doc: zi(r[c.dataDoc]) || zi(r[c.data]), suma: rot(r[c.suma]),
    });
  }
  return Object.assign({ randuri: out, fisier: text(nume) }, antet);
}

const cheie = (r) => [r.cont, r.nr_fact, r.ref, r.data_doc, rot(r.suma).toFixed(2)].join("|");

// Primul cuvânt adevărat din numele firmei („DELIVERY SOLUTIONS SA" → DELIVERY), pentru potrivirea cu partenerul.
function cuvantFirma(nume) {
  return fara(nume).replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !/^(SRL|SA|SC|ROMANIA|THE|S\.?R\.?L)$/.test(w))[0] || "";
}

// Factura rândului: același număr (oricare serie), valoarea la ban, firma noastră. Una singură, altfel nu se alege.
async function facturaPentru(r) {
  const n = String(parseInt(text(r.nr_fact).replace(/\D/g, ""), 10) || "");
  if (!n) return { motiv: "rândul n-are număr de factură" };
  const cand = await DB().prepare(
    `SELECT f.id, f.serie, f.numar, f.document_extern, f.smartbill_serie, f.smartbill_numar, f.status, f.partener_id, f.firma_id, f.data_emiterii, p.nume AS partener,
            COALESCE((SELECT SUM(l.cantitate * l.pret_unitar * (1 + COALESCE(l.cota_tva, 0) / 100.0)) FROM facturi_linii l WHERE l.factura_id = f.id), 0) AS total,
            COALESCE((SELECT SUM(pl.suma) FROM plati pl WHERE pl.factura_id = f.id AND COALESCE(pl.activ, 1) = 1), 0) AS platit
       FROM facturi f JOIN parteneri p ON p.id = f.partener_id
      WHERE COALESCE(f.activ, 1) = 1 AND f.directie = 'vanzare' AND f.status <> 'anulata' AND f.status <> 'ciorna'
        AND (CAST(f.numar AS TEXT) = ? OR regexp_replace(COALESCE(f.smartbill_numar, ''), '^0+', '') = ? OR regexp_replace(COALESCE(f.document_extern, ''), '^.*[^0-9]0*([0-9]+)$', '\\1') = ?)`
  ).all(n, n, n);
  // Zece bani îngăduiți: factura cu prețuri pe patru zecimale iese în ERP cu câțiva bani altfel decât în SmartBill (CSHM3365: 92,93 față de 92,88).
  const laBan = cand.filter((f) => Math.abs(rot(f.total) - rot(r.valoare_factura)) <= 0.101);
  if (!laBan.length) return { motiv: cand.length ? `factura nr. ${n} există în ERP, dar cu altă valoare (${cand.map((f) => rot(f.total).toFixed(2)).slice(0, 3).join(", ")}) decât în registru (${rot(r.valoare_factura).toFixed(2)})` : `nicio factură emisă cu numărul ${n}` };
  const w = cuvantFirma(r.debitor);
  const aiLui = laBan.filter((f) => w && fara(f.partener).includes(w));
  if (aiLui.length === 1) return { factura: aiLui[0] };
  if (aiLui.length > 1) return { motiv: `${aiLui.length} facturi cu numărul ${n} și aceeași valoare` };
  return { motiv: `factura nr. ${n} cu valoarea din registru e pe alt client (${text(laBan[0].partener)}) decât debitorul (${r.debitor})` };
}

const numeFactura = (f) => text(f.smartbill_numar) ? `${text(f.smartbill_serie)}${text(f.smartbill_numar)}` : text(f.document_extern) || `${text(f.serie) || "FCT"}-${f.numar || f.id}`;

async function starePlata(facturaId) {
  const f = await DB().prepare("SELECT id, status FROM facturi WHERE id = ?").get(facturaId);
  if (!f || f.status === "anulata") return;
  const t = await DB().prepare("SELECT COALESCE(SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva, 0) / 100.0)), 0) AS s FROM facturi_linii WHERE factura_id = ?").get(facturaId);
  const p = await DB().prepare("SELECT COALESCE(SUM(suma), 0) AS s FROM plati WHERE factura_id = ? AND COALESCE(activ, 1) = 1").get(facturaId);
  const total = rot(t.s), platit = rot(p.s);
  const status = platit >= total - 0.005 && total > 0 ? "platita" : platit > 0 ? "platita_partial" : "emisa";
  await DB().prepare("UPDATE facturi SET status = ? WHERE id = ?").run(status, facturaId);
}

// Nota încasării. Întoarce { id } sau { motiv } (de ce nu s-a făcut).
async function nota(r, f, firmaId, user) {
  const NC = require("./note-contabile");
  if (r.data_doc < NC.START) return { motiv: "înainte de data de la care se fac note" };
  const blocaj = await require("./conta-trimitere").blocajNota(0, firmaId, r.data_doc).catch(() => "");
  if (blocaj) return { motiv: "luna e închisă în ERP: nota nu s-a mai făcut" };
  // Analiticul clientului din planul firmei (conta_conturi), după CUI — ERP-ul nu inventează analitice.
  const cif = (v) => text(v).replace(/\D/g, "");
  const fr = await DB().prepare("SELECT cui FROM firme WHERE id = ?").get(firmaId).catch(() => null);
  const pr = await DB().prepare("SELECT cui FROM parteneri WHERE id = ?").get(f.partener_id).catch(() => null);
  const an = fr && pr && cif(pr.cui) ? await DB().prepare("SELECT simbol FROM conta_conturi WHERE firma_cif = ? AND partener_cif = ? AND simbol LIKE '4111.%' ORDER BY simbol LIMIT 1").get(cif(fr.cui), cif(pr.cui)).catch(() => null) : null;
  const c4111 = an ? an.simbol : "";
  if (!c4111) return { motiv: "clientul n-are analitic 4111 în SmartBill Conta" };
  const fel = FEL_CONT[r.cont];
  let debit = "", explicatie = "";
  const doc = numeFactura(f);
  if (fel === "regres") { debit = CONT_REGRES; explicatie = `Factoring BRD cu regres: incasare ${r.debitor}, cv ${doc} (${r.ref})`; }
  else if (fel === "fara_regres") {
    // În Conta încasările fără regres apar și ca 461.client = 4111.client, și direct prin bancă: o hotărăște contabila.
    const c461 = await DB().prepare("SELECT simbol FROM conta_conturi WHERE firma_cif = ? AND simbol = ? LIMIT 1").get(cif(fr.cui), "461." + c4111.split(".")[1]).catch(() => null);
    debit = c461 ? c461.simbol : "461";
    explicatie = `de verificat — factoring BRD fara regres: incasare ${r.debitor}, cv ${doc} (${r.ref})`;
  } else return { motiv: `contul de factoring ${r.cont} nu e cunoscut (cu sau fără regres)` };
  const cine = (user && user.nume) || "ERP factoring";
  const x = await DB()
    .prepare("INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, factura_id, stare, generat_la, modificat_de, modificat_la) VALUES (?, ?, 'manual', 'manual', 0, '', ?, ?, ?, ?, ?, ?, ?, 'propusa', ?, ?, ?) RETURNING id")
    .get(firmaId, r.data_doc, `Factoring BRD ${r.ref}`.slice(0, 80), debit, c4111, Math.abs(rot(r.suma)), explicatie.slice(0, 300), f.partener_id || null, f.id, acum(), cine, acum());
  return { id: x.id, de_verificat: fel !== "regres" };
}

// Aplică rândurile unui registru. `uscat` = doar spune ce ar face.
async function aplica(registru, { user, uscat } = {}) {
  const rez = { fisier: registru.fisier, cont: registru.cont, total: registru.randuri.length, aplicate: 0, deja: 0, de_verificat: 0, plati: 0, note: 0, randuri: [] };
  if (!fara(registru.titular).includes(FIRMA)) throw new RegistruNecitit(`Registrul e al firmei „${registru.titular}”, nu al Cash Machine: nu s-a aplicat nimic.`);
  const firma = await DB().prepare("SELECT id FROM firme WHERE upper(nume) LIKE ? ORDER BY id LIMIT 1").get(`%${FIRMA}%`).catch(() => null);
  const firmaId = firma ? Number(firma.id) : (await require("./note-contabile").firmaImplicita().catch(() => null)) || 1;
  for (const r of registru.randuri) {
    const k = cheie(r);
    const vechi = await DB().prepare("SELECT id, stare FROM factoring_alocari WHERE cheie = ?").get(k);
    const linie = { nr_fact: r.nr_fact, debitor: r.debitor, data: r.data_doc, suma: Math.abs(r.suma), ref: r.ref };
    if (vechi && vechi.stare !== "de_verificat") { rez.deja++; rez.randuri.push(Object.assign(linie, { stare: "deja urcat" })); continue; }
    let stare = "aplicata", motiv = "", f = null;
    if (!/^incasare$/i.test(r.tip) || !(r.suma < 0)) { stare = "de_verificat"; motiv = `alt fel de document decât o încasare (${r.tip || "?"}, ${rot(r.suma).toFixed(2)})`; }
    else if (!r.data_doc) { stare = "de_verificat"; motiv = "rândul n-are dată"; }
    else { const g = await facturaPentru(r); if (g.factura) f = g.factura; else { stare = "de_verificat"; motiv = g.motiv; } }
    const suma = Math.abs(rot(r.suma));
    let plataId = null, notaId = null, notaMotiv = "";
    const rest = f ? rot(rot(f.total) - rot(f.platit)) : 0;
    const dejaStinsa = !!f && rest < suma - 0.05;
    if (f) Object.assign(linie, { factura: numeFactura(f), factura_id: f.id, client: text(f.partener) });
    if (!uscat) {
      if (f && !dejaStinsa) {
        const p = await DB().prepare("INSERT INTO plati (factura_id, suma, data, metoda, observatii, amprenta) VALUES (?, ?, ?, 'factoring BRD', ?, ?) RETURNING id")
          .get(f.id, suma, `${r.data_doc} 12:00:00`, `Registru alocari BRD, incasare ${r.ref}`.slice(0, 200), "factoring:" + k);
        plataId = p.id; rez.plati++;
        await starePlata(f.id);
      }
      if (f) { const n = await nota(r, f, firmaId, user); if (n.id) { notaId = n.id; rez.note++; } else notaMotiv = n.motiv; }
      const camp = [stare, [motiv, dejaStinsa ? "factura era deja stinsă în ERP: nu s-a mai pus o plată" : "", notaMotiv ? "fără notă: " + notaMotiv : ""].filter(Boolean).join("; ") || null, f ? f.id : null, plataId, notaId];
      if (vechi) await DB().prepare("UPDATE factoring_alocari SET stare = ?, motiv = ?, factura_id = ?, plata_id = ?, nota_id = ?, fisier = ? WHERE id = ?").run(...camp, registru.fisier || null, vechi.id);
      else await DB().prepare("INSERT INTO factoring_alocari (cheie, cont, data, debitor, nr_fact, valoare_factura, sold_factura, tip, ref, data_doc, suma, stare, motiv, factura_id, plata_id, nota_id, fisier, creat_de) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(k, r.cont, r.data || r.data_doc, r.debitor, r.nr_fact, r.valoare_factura, r.sold_factura, r.tip, r.ref, r.data_doc, suma, ...camp, registru.fisier || null, (user && user.nume) || "ERP");
    }
    if (stare === "aplicata") rez.aplicate++; else rez.de_verificat++;
    rez.randuri.push(Object.assign(linie, { stare: stare === "aplicata" ? (dejaStinsa ? "factura era deja stinsă" : "factura se stinge") : "de verificat", motiv: [motiv, notaMotiv ? "fără notă: " + notaMotiv : ""].filter(Boolean).join("; ") }));
  }
  if (!uscat) rez.legate = await leagaExtras().catch((e) => ({ eroare: e.message }));
  return rez;
}

// Suma scrisă de bancă în descrierea rândului din extras: „402081.11LEI", „8,960.29R ON", „-26, 453.03".
function sumaDinDescriere(descriere) {
  const t = text(descriere).split(" — ")[0].replace(/\s+/g, "");
  const m = /(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)/.exec(t);
  return m ? rot(m[1].replace(/,/g, "")) : null;
}

// Leagă alocările de rândul „INCASARE …" din extrasul BRD (de la BRD DIRECTIA FACTORING), pe debitor și zi.
async function leagaExtras() {
  const libere = await DB().prepare("SELECT * FROM factoring_alocari WHERE stare = 'aplicata' AND tranzactie_id IS NULL ORDER BY data_doc, id").all().catch(() => []);
  if (!libere.length) return { legate: 0, in_asteptare: 0 };
  const grupe = new Map();
  for (const a of libere) { const k = `${a.cont}|${a.data}|${a.debitor}`; if (!grupe.has(k)) grupe.set(k, []); grupe.get(k).push(a); }
  const zile = libere.map((a) => a.data).sort();
  const tr = await DB().prepare(
    `SELECT t.id, t.data, t.suma, t.descriere, t.status FROM tranzactii_banca t
      WHERE t.suma > 0 AND t.data >= ? AND (upper(COALESCE(t.partener_nume, '')) LIKE '%FACTORING%' OR upper(t.descriere) LIKE '%DIRECTIA FACTORING%')
        AND upper(t.descriere) LIKE '%INCAS%' AND NOT EXISTS (SELECT 1 FROM factoring_alocari a WHERE a.tranzactie_id = t.id) ORDER BY t.data, t.id`
  ).all(zile[0]).catch(() => []);
  const luate = new Set();
  let legate = 0;
  const plus = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  for (const [, g] of grupe) {
    const total = rot(g.reduce((s, a) => s + nr(a.suma), 0));
    const w = cuvantFirma(g[0].debitor);
    const inZile = tr.filter((t) => !luate.has(t.id) && text(t.data).slice(0, 10) >= g[0].data && text(t.data).slice(0, 10) <= plus(g[0].data, 4));
    // 1) suma încasării scrisă în descriere, la ban; 2) numele debitorului în descriere și suma virată cel mult cât încasarea;
    // 3) „INCASARI DEBITORI", fără nume: un singur rând în zi, cu cel mult 2% mai puțin decât încasarea.
    let t = inZile.find((x) => { const s = sumaDinDescriere(x.descriere); return s != null && Math.abs(s - total) <= 0.01; });
    if (!t) { const c = inZile.filter((x) => sumaDinDescriere(x.descriere) == null && w && fara(x.descriere).replace(/\s+/g, "").includes(w) && nr(x.suma) <= total + 0.01); if (c.length === 1) t = c[0]; }
    if (!t) { const c = inZile.filter((x) => sumaDinDescriere(x.descriere) == null && /INCASARI\s*DEBITORI/i.test(x.descriere) && nr(x.suma) <= total + 0.01 && nr(x.suma) >= total * 0.98); if (c.length === 1) t = c[0]; }
    if (!t) continue;
    luate.add(t.id);
    for (const a of g) await DB().prepare("UPDATE factoring_alocari SET tranzactie_id = ?, legat_la = ? WHERE id = ?").run(t.id, acum(), a.id);
    const facturi = [];
    for (const a of g) { const f = a.factura_id ? await DB().prepare("SELECT serie, numar, document_extern, smartbill_serie, smartbill_numar, id FROM facturi WHERE id = ?").get(a.factura_id) : null; if (f) facturi.push(numeFactura(f)); }
    const oprit = rot(total - nr(t.suma));
    if (["nepotrivita", "potrivita"].includes(text(t.status)))
      await DB().prepare("UPDATE tranzactii_banca SET potrivire_motiv = ? WHERE id = ? AND factura_id IS NULL")
        .run(`Factoring BRD: din încasarea de ${total.toFixed(2)} (${g[0].debitor}), care stinge ${facturi.join(", ")}; banca a oprit ${oprit.toFixed(2)}`.slice(0, 300), t.id).catch(() => null);
    legate += g.length;
  }
  return { legate, in_asteptare: libere.length - legate };
}

async function lista({ limita } = {}) {
  return DB().prepare(
    `SELECT a.*, f.serie, f.numar, f.document_extern, f.smartbill_serie, f.smartbill_numar, p.nume AS client, n.stare AS nota_stare, n.cont_debit, n.cont_credit,
            t.data AS tr_data, t.suma AS tr_suma, t.descriere AS tr_descriere
       FROM factoring_alocari a LEFT JOIN facturi f ON f.id = a.factura_id LEFT JOIN parteneri p ON p.id = f.partener_id
       LEFT JOIN note_contabile n ON n.id = a.nota_id LEFT JOIN tranzactii_banca t ON t.id = a.tranzactie_id
      ORDER BY a.data_doc DESC, a.id DESC LIMIT ${Math.min(1000, Math.max(1, nr(limita) || 300))}`
  ).all().catch(() => []);
}

module.exports = { citeste, aplica, leagaExtras, lista, cheie, sumaDinDescriere, cuvantFirma, numeFactura, zi, RegistruNecitit, FEL_CONT, CONT_REGRES };
