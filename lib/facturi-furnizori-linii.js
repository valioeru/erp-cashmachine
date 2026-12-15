"use strict";
// Rândurile pe produse ale facturilor de la furnizori.
//
// Vali, 15.12.2026, cu poza unei facturi COPATRANS pe care scria doar „Conform
// document … (import SmartBill, fără detaliu pe produse)": „Vreau și aici
// detalii produse."
//
// Facturile de la furnizori vin în ERP din raportul „Documente furnizori" al
// SmartBill, care dă doar totalurile documentului. Rândurile stau pe pagina
// fiecărui document (ce a venit prin e-Factura din SPV sau ce a scris omul
// acolo): denumire, cantitate, valoare fără TVA, TVA. Scriptul din browser
// (punte/sincronizare.js, S.furnizori) le citește și le pune pe rândul
// documentului, în același lot. Aici ele înlocuiesc rândul „Conform document".
//
// Reguli, ca o factură să nu iasă stricată:
//   • se înlocuiește DOAR rândul generic pus de import. O factură care are deja
//     rânduri adevărate (scrise de om, sau aduse la o sincronizare de dinainte)
//     nu se atinge;
//   • suma rândurilor trebuie să dea valoarea fără TVA a facturii din ERP, la
//     5 bani. Altfel (factură în valută, document schimbat între timp) nu se
//     scrie nimic și se spune în rezultatul lotului;
//   • TVA-ul rămâne cel din SmartBill, la ban: cota fiecărui rând e TVA / net.
//     Se rotunjește la cota obișnuită (21, 19, 11, 9, 5, 0) doar când asta nu
//     schimbă TVA-ul rândului;
//   • factura se caută pe firma lotului, după numărul documentului și CUI-ul
//     furnizorului. Două facturi care se potrivesc la fel: nu se scrie nimic.
const db = require("./db");

const GENERIC = /^Conform document .*fără detaliu pe produse\)$/i;
const COTE = [21, 19, 11, 9, 5, 0];
const nr = (v) => {
  const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const curat = (s) => String(s == null ? "" : s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const cifre = (s) => String(s == null ? "" : s).replace(/[^0-9]/g, "");
const rot = (v, z) => Math.round(nr(v) * 10 ** z) / 10 ** z;

// Rândurile de scris pentru un document, din ce a citit browserul.
//   linii — [{ denumire, cantitate, net, tva }]
function pregateste(linii) {
  const out = [];
  for (const l of Array.isArray(linii) ? linii : []) {
    const denumire = String((l && l.denumire) || "").replace(/\s+/g, " ").trim().slice(0, 300);
    const net = rot(l && l.net, 2);
    const tva = rot(l && l.tva, 2);
    if (!denumire || Math.abs(net) < 0.005) continue;
    let cant = nr(l && l.cantitate);
    if (!(Math.abs(cant) > 0)) cant = 1;
    // Discountul vine cu valoare negativă: cantitatea rămâne pozitivă, prețul poartă semnul.
    cant = Math.abs(cant);
    let cota = rot((tva / net) * 100, 4);
    const obisnuita = COTE.find((c) => Math.abs(c - cota) < 0.6 && Math.abs(rot((net * c) / 100, 2) - tva) < 0.006);
    if (obisnuita !== undefined) cota = obisnuita;
    out.push({ denumire, cantitate: rot(cant, 4), pret_unitar: rot(net / cant, 6), cota_tva: cota, net, tva });
  }
  return out;
}

// Factura din ERP a unui document din lot.
async function gasesteFactura(firmaId, document, cif, furnizor) {
  const cheie = curat(document);
  if (!cheie || cheie.length < 3) return { motiv: "fără număr de document" };
  const cand = await db
    .prepare(
      `SELECT f.id, f.document_extern, f.serie, f.numar, p.cui, p.nume FROM facturi f LEFT JOIN parteneri p ON p.id = f.partener_id
        WHERE f.activ = 1 AND f.directie = 'achizitie' AND COALESCE(f.firma_id, 0) = ?
          AND LOWER(REGEXP_REPLACE(COALESCE(f.document_extern, ''), '[^A-Za-z0-9]', '', 'g')) = ?`
    )
    .all(Number(firmaId) || 0, cheie)
    .catch(() => []);
  const aiLui = cand.filter((f) => (cifre(cif) && cifre(f.cui) === cifre(cif)) || (!cifre(f.cui) && curat(f.nume) && curat(f.nume) === curat(furnizor)));
  if (!aiLui.length) return { motiv: "negăsită în ERP" };
  if (aiLui.length > 1) return { motiv: "mai multe facturi cu același număr la același furnizor" };
  return { factura: aiLui[0] };
}

// Aplică rândurile din lot. `randuri` sunt cele din lotul facturi_furnizori:
// { antet, celule, firma, linii, categorie }. Întoarce un rezumat.
async function aplica(randuri, firmaId) {
  const rez = { documente_cu_linii: 0, facturi_completate: 0, linii_scrise: 0, aveau_deja_detaliu: 0, negasite: 0, alta_suma: 0, de_vazut: [] };
  const cuLinii = (Array.isArray(randuri) ? randuri : []).filter((r) => r && Array.isArray(r.linii) && r.linii.length && Array.isArray(r.celule) && Array.isArray(r.antet));
  for (const r of cuLinii) {
    const col = (titlu) => { const i = r.antet.indexOf(titlu); return i === -1 ? "" : String(r.celule[i] == null ? "" : r.celule[i]).trim(); };
    const document = col("Document");
    const linii = pregateste(r.linii);
    if (!linii.length) continue;
    rez.documente_cu_linii++;
    const g = await gasesteFactura(firmaId, document, col("CIF"), col("Furnizor"));
    if (!g.factura) { rez.negasite++; if (g.motiv !== "negăsită în ERP" && rez.de_vazut.length < 20) rez.de_vazut.push(`${document}: ${g.motiv}`); continue; }
    const acum = await db.prepare("SELECT id, denumire, cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(g.factura.id);
    if (acum.length !== 1 || !GENERIC.test(String(acum[0].denumire || ""))) { rez.aveau_deja_detaliu++; continue; }
    const netErp = rot(nr(acum[0].cantitate) * nr(acum[0].pret_unitar), 2);
    const netLinii = rot(linii.reduce((t, l) => t + l.net, 0), 2);
    if (Math.abs(netErp - netLinii) > 0.05) {
      rez.alta_suma++;
      if (rez.de_vazut.length < 20) rez.de_vazut.push(`${document}: rândurile dau ${netLinii.toFixed(2)}, factura din ERP are ${netErp.toFixed(2)} fără TVA`);
      continue;
    }
    // Întâi rândurile noi, apoi dispare cel generic: factura nu rămâne niciun moment fără rânduri.
    for (const l of linii) {
      await db.prepare("INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (?, NULL, ?, ?, ?, ?)").run(g.factura.id, l.denumire, l.cantitate, l.pret_unitar, l.cota_tva);
    }
    await db.prepare("DELETE FROM facturi_linii WHERE id = ?").run(acum[0].id);
    rez.facturi_completate++;
    rez.linii_scrise += linii.length;
  }
  if (rez.facturi_completate) console.log(`[facturi-furnizori-linii] ${rez.facturi_completate} facturi au primit ${rez.linii_scrise} rânduri pe produse`);
  return rez;
}

module.exports = { GENERIC, pregateste, gasesteFactura, aplica };
