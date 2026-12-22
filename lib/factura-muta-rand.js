"use strict";
// Un rând mutat de pe o factură emisă pe altă factură a aceluiași client (corecție după SmartBill).
//
// Vali, 21.12.2026, despre eMAG: CSHM3492 avea în ERP 35.000 + 60.000 de bucăți, iar în SmartBill doar
// 60.000; cele 35.000 erau facturate pe CSHM3482, emisă direct în SmartBill și venită în ERP fără produse.
// „Refă facturile în ERP conform cu cele din SmartBill; în ERP modifici totul în urmă, stocuri etc."
//
// Mutarea păstrează tot ce ține de rând: produsul, cantitatea, prețul, legătura cu comanda. Pe factura
// care îl primește, rândul „Conform document … (punte SmartBill …)" dispare, dacă valoarea lui e exact
// valoarea rândului adus — altfel totalul n-ar mai ieși ca în SmartBill și mutarea e refuzată. Ieșirea
// din stoc scrisă la validare rămâne aceeași marfă: i se schimbă doar documentul. Fiecare mutare se
// scrie în facturi_corectii.
const db = require("./db");

const nr = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const bani = (v) => Math.round(nr(v) * 100) / 100;
const EMISE = ["emisa", "platita", "platita_partial"];
const ePunte = (l) => !l.produs_id && /^Conform document /i.test(String(l.denumire || ""));
const numeDoc = (f) => String(f.document_extern || "").trim() || `${f.serie || ""}${f.numar == null ? "" : f.numar}`;
const refStoc = (f) => `Factura ${f.serie || ""} ${f.numar}`.trim();

async function factura(id) {
  return db.prepare("SELECT * FROM (SELECT * FROM facturi WHERE activ = 1) facturi WHERE id = ?").get(Number(id) || 0).catch(() => null);
}

// Facturile pe care se poate muta un rând de pe `f`: emise, același client, aceeași firmă, la cel mult 45 de zile.
async function tinte(f) {
  if (!f) return [];
  const toate = await db
    .prepare(
      `SELECT id, serie, numar, document_extern, data_emiterii, firma_id, status,
              (SELECT COALESCE(SUM(l.cantitate * l.pret_unitar), 0) FROM facturi_linii l WHERE l.factura_id = facturi.id) AS net
         FROM (SELECT * FROM facturi WHERE activ = 1) facturi
        WHERE directie = 'vanzare' AND partener_id = ? AND id <> ? AND status IN ('emisa', 'platita', 'platita_partial')
        ORDER BY data_emiterii DESC, id DESC LIMIT 80`
    )
    .all(f.partener_id, f.id)
    .catch(() => []);
  const zi = (d) => Date.parse(String(d || "").slice(0, 10) + "T00:00:00Z");
  return toate.filter((t) => Number(t.firma_id || 0) === Number(f.firma_id || 0) && Math.abs(zi(t.data_emiterii) - zi(f.data_emiterii)) <= 45 * 86400000).map((t) => Object.assign(t, { nume: numeDoc(t) }));
}

async function muta({ facturaId, linieId, tintaId, motiv, user } = {}) {
  const m = String(motiv || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!user || user.rol !== "admin") return { ok: false, eroare: "Doar administratorul mută rânduri între facturi emise." };
  if (!m) return { ok: false, eroare: "Scrie de ce se mută rândul — rămâne în istoric." };
  const s = await factura(facturaId);
  const t = await factura(tintaId);
  if (!s || !t) return { ok: false, eroare: "Nu găsesc una dintre facturi." };
  if (s.directie !== "vanzare" || t.directie !== "vanzare" || !EMISE.includes(String(s.status)) || !EMISE.includes(String(t.status))) return { ok: false, eroare: "Se mută doar între facturi de vânzare emise (nu ciorne, nu anulate)." };
  if (Number(s.id) === Number(t.id)) return { ok: false, eroare: "Alege altă factură decât cea de pe care muți." };
  if (Number(s.partener_id) !== Number(t.partener_id) || Number(s.firma_id || 0) !== Number(t.firma_id || 0)) return { ok: false, eroare: "Cele două facturi trebuie să fie ale aceluiași client și ale aceleiași firme." };
  const liniiS = await db.prepare("SELECT * FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(s.id);
  const l = liniiS.find((x) => Number(x.id) === Number(linieId));
  if (!l) return { ok: false, eroare: "Rândul nu e pe factura asta." };
  if (liniiS.length < 2) return { ok: false, eroare: "Factura ar rămâne fără niciun rând. Dacă toată factura e greșită, se anulează." };
  const liniiT = await db.prepare("SELECT * FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(t.id);
  const punte = liniiT.filter(ePunte);
  const netL = bani(nr(l.cantitate) * nr(l.pret_unitar));
  let scoase = 0;
  if (punte.length) {
    const netP = bani(punte.reduce((a, x) => a + nr(x.cantitate) * nr(x.pret_unitar), 0));
    if (punte.length !== liniiT.length || Math.abs(netP - netL) > 0.05) {
      return { ok: false, eroare: `Factura ${numeDoc(t)} are ${netP.toFixed(2)} lei fără detaliu pe produse, iar rândul mutat face ${netL.toFixed(2)} lei: totalul ei n-ar mai ieși ca în SmartBill. Nu am mutat nimic.` };
    }
    for (const p of punte) await db.prepare("DELETE FROM facturi_linii WHERE id = ? AND factura_id = ?").run(p.id, t.id);
    scoase = punte.length;
  }
  await db.prepare("UPDATE facturi_linii SET factura_id = ? WHERE id = ? AND factura_id = ?").run(t.id, l.id, s.id);
  // Ieșirea din stoc scrisă la validarea facturii de pe care pleacă rândul: aceeași marfă, alt document.
  let stoc = "fără mișcare de stoc de schimbat";
  if (l.produs_id) {
    const mv = await db
      .prepare("SELECT id FROM miscari_stoc WHERE produs_id = ? AND tip = 'iesire' AND document_ref = ? AND ABS(cantitate - ?) < 0.0005 ORDER BY id LIMIT 1")
      .get(l.produs_id, refStoc(s), nr(l.cantitate))
      .catch(() => null);
    if (mv) {
      await db.prepare("UPDATE miscari_stoc SET document_ref = ?, observatii = ? WHERE id = ?").run(refStoc(t), `mutat de pe ${refStoc(s)} (${numeDoc(s)}): ${m}`.slice(0, 300), mv.id);
      stoc = `ieșirea din stoc trecută pe ${refStoc(t)}`;
    } else stoc = "ieșirea din stoc a facturii nu s-a găsit: stocul a rămas neatins";
  }
  const ce = `rândul „${String(l.denumire || "").slice(0, 120)}” (${nr(l.cantitate)} × ${nr(l.pret_unitar)} = ${netL.toFixed(2)} lei fără TVA) mutat de pe ${numeDoc(s)} pe ${numeDoc(t)}${scoase ? "; scos rândul fără detaliu pe produse" : ""}; ${stoc}`;
  for (const f of [s, t]) await db.prepare("INSERT INTO facturi_corectii (factura_id, de, motiv, ce) VALUES (?, ?, ?, ?)").run(f.id, user.nume || "?", m, ce.slice(0, 1000)).catch((e) => console.error("[factura-muta-rand] istoricul:", e.message));
  console.log(`[factura-muta-rand] ${user.nume || "?"}: ${ce}. Motiv: ${m}`);
  return { ok: true, sursa: numeDoc(s), tinta: numeDoc(t), net: netL, scoase, stoc };
}

// Clientul unei facturi emise, schimbat după SmartBill (Vali, 21.12.2026: factura CSHM3502 era în ERP pe
// CARPAT SPORT, iar în SmartBill, corect, pe EUROBIKE UNIVERSAL — „sume, tot, în rest nu modifica").
// Se schimbă doar clientul facturii. Clientul nou se dă prin CUI sau prin numele întreg, ca să nu se
// nimerească altul; comanda, rândurile, sumele, plățile și stocul rămân cum sunt.
async function schimbaClientul({ facturaId, client, motiv, user } = {}) {
  const m = String(motiv || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!user || user.rol !== "admin") return { ok: false, eroare: "Doar administratorul schimbă clientul unei facturi emise." };
  if (!m) return { ok: false, eroare: "Scrie de ce se schimbă clientul — rămâne în istoric." };
  const f = await factura(facturaId);
  if (!f || f.directie !== "vanzare" || !EMISE.includes(String(f.status))) return { ok: false, eroare: "Se schimbă doar pe o factură de vânzare emisă." };
  const t = String(client || "").replace(/\s+/g, " ").trim();
  if (!t) return { ok: false, eroare: "Scrie CUI-ul sau numele întreg al clientului din SmartBill." };
  const cifre = t.replace(/^RO/i, "").replace(/\D/g, "");
  const gasiti = /^(RO)?\s*\d{4,12}$/i.test(t)
    ? await db.prepare("SELECT id, nume, cui FROM parteneri WHERE REGEXP_REPLACE(COALESCE(cui, ''), '[^0-9]', '', 'g') = ? AND tip <> 'furnizor' ORDER BY id").all(cifre)
    : await db.prepare("SELECT id, nume, cui FROM parteneri WHERE LOWER(TRIM(nume)) = LOWER(?) AND tip <> 'furnizor' ORDER BY id").all(t);
  if (!gasiti.length) return { ok: false, eroare: `Nu găsesc niciun client cu „${t.slice(0, 80)}”. Scrie CUI-ul sau numele exact din fișa lui.` };
  if (gasiti.length > 1) return { ok: false, eroare: `Sunt ${gasiti.length} clienți cu „${t.slice(0, 80)}”: scrie CUI-ul.` };
  const nou = gasiti[0];
  if (Number(nou.id) === Number(f.partener_id)) return { ok: false, eroare: "Factura e deja pe clientul ăsta." };
  const vechi = await db.prepare("SELECT id, nume FROM parteneri WHERE id = ?").get(f.partener_id).catch(() => null);
  await db.prepare("UPDATE facturi SET partener_id = ? WHERE id = ?").run(nou.id, f.id);
  const ce = `clientul schimbat din ${(vechi && vechi.nume) || "#" + f.partener_id} în ${nou.nume}${nou.cui ? " (" + nou.cui + ")" : ""}; sumele, rândurile, plățile și stocul au rămas cum erau`;
  await db.prepare("INSERT INTO facturi_corectii (factura_id, de, motiv, ce) VALUES (?, ?, ?, ?)").run(f.id, user.nume || "?", m, ce.slice(0, 1000)).catch((e) => console.error("[factura-muta-rand] istoricul:", e.message));
  console.log(`[factura-client] ${user.nume || "?"}: ${numeDoc(f)} — ${ce}. Motiv: ${m}`);
  return { ok: true, vechi: (vechi && vechi.nume) || "", nou: nou.nume, document: numeDoc(f), comanda: f.comanda_id || null };
}

// În SmartBill prețul unui rând sau scadența au fost schimbate după ce factura
// a plecat din ERP (Vali, 22.12.2026, CSHM3524: „trebuie aliniat și în ERP").
// Se schimbă doar prețul unitar al rândului și, dacă e scrisă, scadența.
// Cantitatea, produsul, stocul și plățile rămân. Doar administratorul.
async function corecteazaPret({ facturaId, linieId, pret, scadenta, motiv, user } = {}) {
  const m = String(motiv || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!user || user.rol !== "admin") return { ok: false, eroare: "Doar administratorul schimbă prețul sau scadența unei facturi emise." };
  if (!m) return { ok: false, eroare: "Scrie de ce se schimbă — rămâne în istoric." };
  const f = await factura(facturaId);
  if (!f || f.directie !== "vanzare" || !EMISE.includes(String(f.status))) return { ok: false, eroare: "Se schimbă doar pe o factură de vânzare emisă." };
  const ce = [];
  let peComanda = null;
  let l = null, pretNou = null;
  if (Number(linieId) > 0 || String(pret == null ? "" : pret).trim()) {
    l = await db.prepare("SELECT * FROM facturi_linii WHERE id = ? AND factura_id = ?").get(Number(linieId) || 0, f.id);
    if (!l) return { ok: false, eroare: "Alege rândul căruia îi schimbi prețul." };
    let t = String(pret == null ? "" : pret).trim().replace(/\s/g, "");
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    pretNou = Number(t);
    if (!t || !Number.isFinite(pretNou) || pretNou < 0) return { ok: false, eroare: "Scrie prețul unitar fără TVA, cel din SmartBill." };
    if (Math.abs(pretNou - Number(l.pret_unitar)) < 0.0000005) { l = null; pretNou = null; }
  }
  const d = String(scadenta || "").trim();
  if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(new Date(d + "T00:00:00Z").getTime()))) return { ok: false, eroare: "Scrie scadența ca dată (zi, lună, an)." };
  const scadentaNoua = d && d !== String(f.data_scadenta || "").slice(0, 10) ? d : "";
  if (!l && !scadentaNoua) return { ok: false, eroare: "Nimic de schimbat: prețul și scadența sunt deja cele scrise." };
  const bani = (v) => Number(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (l) {
    await db.prepare("UPDATE facturi_linii SET pret_unitar = ? WHERE id = ? AND factura_id = ?").run(pretNou, l.id, f.id);
    // „Când repari, fă tot în urmă, de la comandă" (Vali, 22.12.2026): linia comenzii din care vine rândul ia
    // același preț, dacă avea prețul vechi al facturii. Comanda anulată sau cu alt preț rămâne cum e.
    try {
      let cl = l.comanda_linie_id ? await db.prepare("SELECT id, comanda_id, pret_unitar FROM comenzi_linii WHERE id = ?").get(l.comanda_linie_id) : null;
      if (!cl && f.comanda_id && l.produs_id) {
        const cand = await db.prepare("SELECT id, comanda_id, pret_unitar FROM comenzi_linii WHERE comanda_id = ? AND produs_id = ? ORDER BY id").all(f.comanda_id, l.produs_id);
        if (cand.length === 1) cl = cand[0];
      }
      if (cl && Math.abs(Number(cl.pret_unitar) - Number(l.pret_unitar)) < 0.00005) {
        await db.prepare("UPDATE comenzi_linii SET pret_unitar = ? WHERE id = ?").run(pretNou, cl.id);
        peComanda = cl.comanda_id;
        await db.prepare("INSERT INTO comenzi_istoric (comanda_id, utilizator_id, utilizator_nume, ce, vechi, nou) VALUES (?, ?, ?, ?, ?, ?)").run(cl.comanda_id, user.id || null, user.nume || "?", `Preț · ${String(l.denumire || "").slice(0, 120)} (aliniat cu factura ${numeDoc(f)} din SmartBill)`, String(Number(cl.pret_unitar)).replace(".", ","), String(pretNou).replace(".", ",")).catch(() => null);
      }
    } catch (e) { console.error("[factura-pret] linia comenzii:", e.message); }
    ce.push(`rândul „${String(l.denumire || "").slice(0, 120)}”: preț unitar ${String(Number(l.pret_unitar)).replace(".", ",")} → ${String(pretNou).replace(".", ",")} (${String(Number(l.cantitate)).replace(".", ",")} buc.: ${bani(Number(l.cantitate) * Number(l.pret_unitar))} → ${bani(Number(l.cantitate) * pretNou)} lei fără TVA)`);
  }
  if (peComanda) ce.push(`același preț pus și pe linia comenzii #${peComanda}`);
  if (scadentaNoua) {
    await db.prepare("UPDATE facturi SET data_scadenta = ? WHERE id = ?").run(scadentaNoua, f.id);
    ce.push(`scadența ${String(f.data_scadenta || "—").slice(0, 10)} → ${scadentaNoua}`);
  }
  const text = ce.join("; ") + "; cantitățile, stocul și plățile au rămas cum erau";
  await db.prepare("INSERT INTO facturi_corectii (factura_id, de, motiv, ce) VALUES (?, ?, ?, ?)").run(f.id, user.nume || "?", m, text.slice(0, 1000)).catch((e) => console.error("[factura-pret] istoricul:", e.message));
  console.log(`[factura-pret] ${user.nume || "?"}: ${numeDoc(f)} — ${text}. Motiv: ${m}`);
  return { ok: true, document: numeDoc(f), ce: ce.join("; ") };
}

async function istoric(facturaId) {
  return db.prepare("SELECT la, de, motiv, ce FROM facturi_corectii WHERE factura_id = ? ORDER BY id DESC LIMIT 20").all(Number(facturaId) || 0).catch(() => []);
}

module.exports = { muta, tinte, istoric, numeDoc, refStoc, ePunte, schimbaClientul, corecteazaPret };
