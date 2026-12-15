"use strict";
// PREȚUL DE INTRARE, OBLIGATORIU LA RECEPȚIE (Vali, 15.12.2026):
//   „La recepții trebuie să punem și preț, de acum obligatoriu — din comandă
//    sau din factură, dacă a venit cu factură marfa. Dacă se ia automat din
//    comandă, iar pe factură diferă, la înregistrarea facturii respective
//    apare notificare pop-up: prețul de pe factură diferă cu cel din comandă.
//    Iar prețul de intrare va trebui ales, cel de pe comandă sau din factură;
//    se înregistrează data, ora și cine a acceptat prețul respectiv."
//
// Trei lucruri, deci:
//
//   1. LA FINALIZARE (inainteDeFinalizare). Recepția de la furnizor nu se
//      finalizează cu un rând primit fără preț. Prețul vine singur, în ordine:
//      din rândul comenzii la furnizor (în lei, la cursul comenzii — pus deja la
//      facerea recepției), apoi de pe factura furnizorului, dacă documentul
//      recepției e chiar o factură din ERP cu rânduri pe produse. Dacă nu se
//      găsește nicăieri, omul îl scrie pe rând. La recepția din PRODUCȚIE costul
//      se socotește singur (lib/receptie-cost-productie.js); unde nu se poate,
//      marfa intră totuși — hala nu stă după o rețetă — dar rândul rămâne
//      „fără preț", nota contabilă rămâne la verificat și financiarul e anunțat.
//
//   2. URMA. Pe fiecare rând: de unde e prețul (pret_din: comanda / factura /
//      calculat / manual), cine l-a acceptat și când. Cine finalizează recepția
//      acceptă prețurile ei.
//
//   3. FACTURA CU ALT PREȚ (verificaFacturi). Când factura furnizorului ajunge
//      în ERP și rândul ei are alt preț decât cel de pe recepție (peste 1%), se
//      scrie o diferență „de ales" și pleacă un anunț pop-up. Pe pagina
//      Procurement → Preț de intrare cineva alege: rămâne prețul din comandă sau
//      se ia cel de pe factură. Alegerea ține minte cine și când; prețul ales
//      trece pe rândul recepției și pe paleții ei.
const db = require("./db");

const START = "2026-12-01";
const PRAG_PCT = 1;
const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const rot6 = (v) => Math.round(nr(v) * 1e6) / 1e6;
const curat = (s) => String(s == null ? "" : s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const GENERIC = /^Conform document .*fără detaliu pe produse\)$/i;
// Vali, 15.12.2026: „da, și recepțiile automate fără preț din Procurement și
// de pe producție tot... totul să aibă preț; să îi sugereze însă prețul din
// comandă etc., calculat, fără să îl completeze". Deci: prețul e obligatoriu la
// orice recepție de la furnizor sau din producție, oricine ar finaliza-o, iar
// ERP-ul îl pune singur de unde îl știe — comandă, factură, costul comenzii de
// producție, rețetă, ultima intrare a produsului. Omul scrie doar ce nu se
// poate afla de nicăieri.
const SE_CERE = (sursa) => ["furnizor", "productie"].includes(String(sursa || ""));
const dataRo = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || "")); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };

// Rândul facturii care e același lucru cu rândul recepției. Fără bază de date.
//   rl      — rândul recepției: { produs_id, produs, cantitate }
//   linii   — rândurile facturii: [{ id, produs_id, denumire, cantitate, pret_unitar }]
//   cate    — câte rânduri primite are recepția
// Întâi produsul din nomenclator, apoi același nume, apoi aceeași cantitate
// (dacă doar un rând al facturii o are), apoi „un rând aici, un rând acolo".
function randulFacturii(rl, linii, cate) {
  const bune = (linii || []).filter((l) => !GENERIC.test(String(l.denumire || "")) && nr(l.cantitate) > 0 && nr(l.pret_unitar) > 0);
  if (!bune.length) return null;
  if (rl.produs_id) {
    const p = bune.filter((l) => Number(l.produs_id) === Number(rl.produs_id));
    if (p.length === 1) return p[0];
  }
  const nume = curat(rl.produs);
  if (nume) {
    const n = bune.filter((l) => curat(l.denumire) === nume);
    if (n.length === 1) return n[0];
  }
  const q = nr(rl.cantitate);
  if (q > 0) {
    const c = bune.filter((l) => Math.abs(nr(l.cantitate) - q) <= Math.max(0.0005, q * 0.005));
    if (c.length === 1) return c[0];
  }
  if (Number(cate) === 1 && bune.length === 1) return bune[0];
  return null;
}

// Diferă destul cât să conteze?
function difera(pretRec, pretFact) {
  const a = nr(pretRec), b = nr(pretFact);
  if (!(a > 0) || !(b > 0)) return null;
  const pct = ((b - a) / a) * 100;
  return Math.abs(pct) > PRAG_PCT && Math.abs(b - a) > 0.00005 ? Math.round(pct * 100) / 100 : null;
}

// Factura din ERP care e chiar documentul recepției (marfa venită cu factură).
async function facturaDocumentului(r) {
  const doc = curat(r && r.document_extern);
  if (!doc || doc.length < 3 || !r.partener_id) return null;
  const cand = await db
    .prepare("SELECT id, document_extern, serie, numar, moneda, data_emiterii FROM facturi WHERE activ = 1 AND directie = 'achizitie' AND status <> 'anulata' AND partener_id = ?")
    .all(r.partener_id)
    .catch(() => []);
  const fara = (s) => curat(s).replace(/^(fact|factura|fct|bon)/, "");
  const g = cand.filter((f) => curat(f.document_extern) === doc || (fara(f.document_extern).length >= 3 && fara(f.document_extern) === fara(r.document_extern)) || curat(`${f.serie || ""}${f.numar || ""}`) === doc);
  return g.length === 1 ? g[0] : null;
}
const liniiFactura = (id) => db.prepare("SELECT id, produs_id, denumire, cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(id).catch(() => []);
const eInLei = (f) => String((f && f.moneda) || "RON").toUpperCase() === "RON";

async function scriePret(linieId, pret, din, nota, cine) {
  await db
    .prepare("UPDATE receptii_linii SET pret_unitar = ?, pret_din = ?, pret_nota = COALESCE(?, pret_nota), pret_acceptat_de = ?, pret_acceptat_la = ? WHERE id = ?")
    .run(rot6(pret), din, nota || null, cine || null, acumRo(), Number(linieId));
}

// Înainte de finalizare: completează ce se poate și spune ce a rămas fără preț.
// Întoarce { ok } sau { ok: false, eroare }.
async function inainteDeFinalizare(receptieId, user, opt) {
  // Se cere la orice finalizare, și la cea făcută singură de ERP (Procurement, producție).
  const cere = true;
  const r = await db.prepare("SELECT * FROM receptii WHERE id = ?").get(Number(receptieId));
  if (!r) return { ok: true };
  const cine = (user && user.nume) || "?";
  const linii = await db
    .prepare(
      `SELECT l.*, COALESCE(NULLIF(TRIM(l.produs_text), ''), p.denumire) AS produs FROM receptii_linii l LEFT JOIN produse p ON p.id = l.produs_id
        WHERE l.receptie_id = ? AND COALESCE(l.cantitate_primita, 0) > 0 ORDER BY l.id`
    )
    .all(r.id);
  const faraPret = () => linii.filter((l) => !(nr(l.pret_unitar) > 0));
  if (SE_CERE(r.sursa) && faraPret().length) {
    // De pe factură, dacă marfa a venit cu ea și factura e în ERP cu rânduri.
    const f = await facturaDocumentului(r);
    if (f && eInLei(f)) {
      const lf = await liniiFactura(f.id);
      for (const l of faraPret()) {
        const m = randulFacturii({ produs_id: l.produs_id, produs: l.produs, cantitate: l.cantitate_primita }, lf, linii.length);
        if (!m) continue;
        await scriePret(l.id, m.pret_unitar, "factura", `prețul de pe factura ${f.document_extern || f.id}`, cine);
        l.pret_unitar = m.pret_unitar; l.pret_din = "factura"; l.pret_acceptat_de = cine;
      }
    }
    // Din producție: costul real al comenzii sau cel din rețetă, calculat acum.
    if (r.sursa === "productie" && faraPret().length) {
      await require("./receptie-cost-productie").completeaza(r.id, { inainte: true }).catch((e) => console.error("[pret-intrare] costul din producție:", e.message));
      for (const l of linii) {
        const x = await db.prepare("SELECT pret_unitar, pret_nota, pret_din FROM receptii_linii WHERE id = ?").get(l.id).catch(() => null);
        if (x) { l.pret_unitar = x.pret_unitar; l.pret_nota = x.pret_nota; l.pret_din = x.pret_din; }
      }
    }
    // Ultima intrare a aceluiași produs: propunerea când nu e nimic mai bun.
    if (faraPret().some((l) => l.produs_id)) {
      const ultime = await require("./stoc-produse").ultimulPretIntrare().catch(() => new Map());
      for (const l of faraPret()) {
        const u = l.produs_id ? ultime.get(Number(l.produs_id)) : null;
        if (!u || !(u.pret > 0)) continue;
        const motiv = String(l.pret_nota || "").startsWith("fără cost: ") ? "; " + String(l.pret_nota).slice(11) : "";
        const nota = `calculat: ultimul preț de intrare al produsului${u.data ? ", " + dataRo(u.data) : ""}${motiv}`.slice(0, 200);
        await db.prepare("UPDATE receptii_linii SET pret_unitar = ?, pret_din = 'calculat', pret_nota = ?, pret_acceptat_de = 'ERP (propus automat)', pret_acceptat_la = ? WHERE id = ?").run(rot6(u.pret), nota, acumRo(), l.id);
        l.pret_unitar = u.pret; l.pret_din = "calculat"; l.pret_nota = nota;
      }
    }
    const ramase = faraPret();
    if (ramase.length && cere) {
      // Mesajul ajunge în adresa paginii, tăiat la 220 de caractere: scurt.
      const nume = ramase.slice(0, 2).map((l) => `„${String(l.produs || "produs").slice(0, 34)}”`).join(", ") + (ramase.length > 2 ? ` și încă ${ramase.length - 2}` : "");
      return { ok: false, faraPret: ramase.map((l) => Number(l.id)), eroare: `Fără preț de intrare recepția nu se finalizează: ${nume}. ${r.sursa === "productie" ? "ERP-ul n-a găsit cost (comandă de producție, rețetă sau o intrare mai veche). Scrie costul la rând" : "Scrie la rând prețul de pe factură sau aviz"}, apoi finalizează.` };
    }
  }
  // Cine finalizează acceptă prețurile care n-au încă o urmă.
  for (const l of linii) {
    if (!(nr(l.pret_unitar) > 0) || String(l.pret_din || "").trim()) continue;
    const din = Number(l.comanda_furnizor_linie_id) > 0 ? "comanda" : String(l.pret_nota || "").startsWith("calculat:") ? "calculat" : "manual";
    await db.prepare("UPDATE receptii_linii SET pret_din = ?, pret_acceptat_de = ?, pret_acceptat_la = ? WHERE id = ?").run(din, cine, acumRo(), l.id);
  }
  return { ok: true };
}

// După finalizarea unei recepții din producție: urma prețului calculat și
// anunțul către financiar, dacă a rămas vreun rând fără cost.
async function dupaProductie(receptieId, user) {
  const r = await db.prepare("SELECT id, numar, sursa FROM receptii WHERE id = ?").get(Number(receptieId)).catch(() => null);
  if (!r || r.sursa !== "productie") return;
  await db
    .prepare("UPDATE receptii_linii SET pret_din = 'calculat', pret_acceptat_de = 'ERP (calcul automat)', pret_acceptat_la = ? WHERE receptie_id = ? AND COALESCE(pret_unitar, 0) > 0 AND pret_nota LIKE 'calculat:%' AND COALESCE(pret_din, '') IN ('', 'manual')")
    .run(acumRo(), r.id)
    .catch(() => {});
  const fara = await db
    .prepare("SELECT COALESCE(NULLIF(TRIM(l.produs_text), ''), p.denumire) AS produs FROM receptii_linii l LEFT JOIN produse p ON p.id = l.produs_id WHERE l.receptie_id = ? AND COALESCE(l.cantitate_primita, 0) > 0 AND COALESCE(l.pret_unitar, 0) = 0")
    .all(r.id)
    .catch(() => []);
  if (!fara.length) return;
  await anunta({
    titlu: `Recepția din producție ${r.numar || "#" + r.id} a intrat fără cost`,
    mesaj: `${fara.slice(0, 3).map((x) => x.produs).join("; ")}${fara.length > 3 ? ` și încă ${fara.length - 3}` : ""}: nu există cost real al comenzii de producție și nici rețetă cu cost. Nota contabilă rămâne la verificat până are recepția preț.`,
    legatura: `/depozit/receptie/${r.id}`,
    cheie: `receptie-fara-cost-${r.id}`,
    fara: user && user.id,
  });
}

// Cui i se spune: administratorii, financiarul și cine are Procurement.
async function anunta({ titlu, mesaj, legatura, cheie, fara }) {
  try {
    const oameni = await db.prepare("SELECT id, rol, sectiuni, activ FROM utilizatori").all();
    const catre = oameni
      .filter((u) => Number(u.activ === undefined || u.activ === null ? 1 : u.activ) !== 0)
      .filter((u) => ["admin", "financiar", "achizitii"].includes(String(u.rol)) || String(u.sectiuni || "").split(",").map((s) => s.trim()).includes("/procurement"))
      .map((u) => Number(u.id));
    return await require("./anunturi").anunta({ catre, fara, titlu, mesaj, legatura, etichetaLegatura: "Deschide", cheie });
  } catch (e) {
    console.error("[pret-intrare] anunțul:", e.message);
    return 0;
  }
}

// Caută facturile sosite cu alt preț decât cel de pe recepție. Perechea
// recepție–factură e cea ținută de notele contabile (note_contabile.factura_id)
// sau documentul recepției. Întoarce câte diferențe noi a găsit.
async function verificaFacturi() {
  const perechi = new Map();
  const dinNote = await db
    .prepare("SELECT DISTINCT n.sursa_id AS receptie_id, n.factura_id FROM note_contabile n WHERE n.sursa_tip = 'receptie' AND n.factura_id IS NOT NULL")
    .all()
    .catch(() => []);
  for (const x of dinNote) perechi.set(Number(x.receptie_id), Number(x.factura_id));
  const receptii = await db
    .prepare("SELECT * FROM receptii WHERE sursa = 'furnizor' AND stare = 'finalizata' AND SUBSTR(COALESCE(finalizata_la, data, ''), 1, 10) >= ?")
    .all(START)
    .catch(() => []);
  let noi = 0;
  for (const r of receptii) {
    let facturaId = perechi.get(Number(r.id));
    if (!facturaId) { const f = await facturaDocumentului(r); facturaId = f ? Number(f.id) : 0; }
    if (!facturaId) continue;
    const f = await db.prepare("SELECT id, document_extern, serie, numar, moneda FROM facturi WHERE id = ? AND activ = 1").get(facturaId).catch(() => null);
    if (!f || !eInLei(f)) continue;
    const lf = await liniiFactura(f.id);
    if (!lf.some((l) => !GENERIC.test(String(l.denumire || "")))) continue;
    const linii = await db
      .prepare(
        `SELECT l.id, l.produs_id, l.cantitate_primita, l.um, l.pret_unitar, l.pret_din, COALESCE(NULLIF(TRIM(l.produs_text), ''), p.denumire) AS produs
           FROM receptii_linii l LEFT JOIN produse p ON p.id = l.produs_id WHERE l.receptie_id = ? AND COALESCE(l.cantitate_primita, 0) > 0`
      )
      .all(r.id)
      .catch(() => []);
    for (const l of linii) {
      if (String(l.pret_din || "") === "factura") continue; // prețul e deja cel de pe factură
      const m = randulFacturii({ produs_id: l.produs_id, produs: l.produs, cantitate: l.cantitate_primita }, lf, linii.length);
      if (!m) continue;
      const pct = difera(l.pret_unitar, m.pret_unitar);
      if (pct === null) continue;
      const ins = await db
        .prepare(
          `INSERT INTO pret_intrare_diferente (receptie_id, receptie_linie_id, factura_id, factura_linie_id, produs, cantitate, um, pret_receptie, pret_din, pret_factura, stare, gasita_la)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'de_ales', ?) ON CONFLICT (receptie_linie_id, factura_id) DO NOTHING RETURNING id`
        )
        .get(r.id, l.id, f.id, m.id, String(l.produs || "").slice(0, 300), nr(l.cantitate_primita), l.um || null, nr(l.pret_unitar), l.pret_din || null, nr(m.pret_unitar), acumRo())
        .catch((e) => { console.error("[pret-intrare] diferența:", e.message); return null; });
      if (!ins || !ins.id) continue;
      noi++;
      const lei = (v) => nr(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
      await anunta({
        titlu: "Prețul de pe factură diferă de cel din comandă",
        mesaj: `${String(l.produs || "produs").slice(0, 120)} — recepția ${r.numar || "#" + r.id}: ${lei(l.pret_unitar)} lei${l.pret_din === "comanda" ? " din comandă" : " pe recepție"}, ${lei(m.pret_unitar)} lei pe factura ${f.document_extern || f.id} (${pct > 0 ? "+" : ""}${String(pct).replace(".", ",")}%). Alege prețul de intrare.`,
        legatura: "/procurement/pret-intrare",
        cheie: `pret-intrare-dif-${ins.id}`,
      });
    }
  }
  if (noi) console.log(`[pret-intrare] ${noi} diferențe noi între prețul recepției și cel de pe factură`);
  return noi;
}

// Cel mult o dată la `minute` (se cheamă la deschiderea paginilor).
let ultima = 0;
async function dacaETimpul(minute) {
  if (Date.now() - ultima < (Number(minute) || 20) * 60000) return null;
  ultima = Date.now();
  return verificaFacturi();
}

// Alegerea: „comanda" (rămâne prețul recepției) sau „factura".
async function alege(id, ce, user) {
  const d = await db.prepare("SELECT * FROM pret_intrare_diferente WHERE id = ?").get(Number(id)).catch(() => null);
  if (!d) return { ok: false, mesaj: "Diferența nu mai există." };
  if (d.stare !== "de_ales") return { ok: false, mesaj: `Prețul a fost deja ales de ${d.ales_de || "?"} la ${String(d.ales_la || "").slice(0, 16)}.` };
  if (!["comanda", "factura"].includes(ce)) return { ok: false, mesaj: "Alege prețul din comandă sau pe cel de pe factură." };
  const cine = (user && user.nume) || "?";
  const cand = acumRo();
  const l = await db.prepare("SELECT l.*, r.numar AS receptie FROM receptii_linii l JOIN receptii r ON r.id = l.receptie_id WHERE l.id = ?").get(d.receptie_linie_id).catch(() => null);
  if (!l) return { ok: false, mesaj: "Rândul recepției nu mai există." };
  const f = await db.prepare("SELECT document_extern FROM facturi WHERE id = ?").get(d.factura_id).catch(() => null);
  const doc = (f && f.document_extern) || "#" + d.factura_id;
  const pret = ce === "factura" ? nr(d.pret_factura) : nr(l.pret_unitar);
  let paleti = 0;
  if (ce === "factura") {
    const nota = `prețul de pe factura ${doc}, ales de ${cine} la ${cand.slice(0, 16)} (pe comandă era ${String(rot6(d.pret_receptie)).replace(".", ",")})`;
    await db.prepare("UPDATE receptii_linii SET pret_unitar = ?, pret_din = 'factura', pret_nota = ?, pret_acceptat_de = ?, pret_acceptat_la = ? WHERE id = ?").run(rot6(pret), nota.slice(0, 200), cine, cand, l.id);
    await db
      .prepare("INSERT INTO receptii_istoric (receptie_id, linie_id, ce, vechi, nou, motiv, cine, cine_id, cand) VALUES (?, ?, 'preț unitar', ?, ?, ?, ?, ?, ?)")
      .run(l.receptie_id, l.id, String(rot6(d.pret_receptie)).replace(".", ","), String(rot6(pret)).replace(".", ","), `Ales prețul de pe factura ${doc}`, cine, (user && user.id) || null, cand)
      .catch(() => {});
    // Paleții făcuți din rând: cei care poartă prețul recepției sau o estimare. Prețul scris de om pe palet rămâne.
    const sursa = `prețul de pe factura ${doc}, acceptat de ${cine}`;
    const cond = "receptie_id = ? AND produs_id = ? AND (pret_unitar IS NULL OR pret_unitar = 0 OR ABS(pret_unitar - ?) < 0.000001 OR pret_sursa LIKE 'prețul din recepție%' OR pret_sursa LIKE 'estimat:%' OR pret_sursa LIKE 'preț corectat pe recepție%')";
    if (l.produs_id) {
      const lista = await db.prepare(`SELECT id FROM ct_paleti WHERE ${cond}`).all(l.receptie_id, l.produs_id, nr(d.pret_receptie)).catch(() => []);
      for (const p of lista) {
        await db.prepare("UPDATE ct_paleti SET pret_unitar = ?, pret_sursa = ? WHERE id = ?").run(rot6(pret), sursa, p.id);
        await db.prepare("UPDATE ct_palet_linii SET pret_unitar = ?, pret_sursa = ? WHERE palet_id = ? AND produs_id = ?").run(rot6(pret), sursa, p.id, l.produs_id).catch(() => {});
        paleti++;
      }
    }
  } else {
    await db.prepare("UPDATE receptii_linii SET pret_din = COALESCE(NULLIF(pret_din, ''), 'comanda'), pret_acceptat_de = ?, pret_acceptat_la = ? WHERE id = ?").run(cine, cand, l.id);
  }
  await db.prepare("UPDATE pret_intrare_diferente SET stare = 'ales', ales = ?, ales_de = ?, ales_la = ? WHERE id = ?").run(ce, cine, cand, d.id);
  await db.prepare("UPDATE anunturi_utilizator SET vazut_la = COALESCE(vazut_la, ?) WHERE cheie = ?").run(cand, `pret-intrare-dif-${d.id}`).catch(() => {});
  console.log(`[pret-intrare] ${cine}: recepția ${l.receptie || l.receptie_id}, rândul ${l.id} — ales prețul din ${ce} (${pret})`);
  return {
    ok: true,
    mesaj:
      ce === "factura"
        ? `Prețul de intrare e acum cel de pe factura ${doc}: ${String(rot6(pret)).replace(".", ",")} lei${paleti ? `, trecut și pe ${paleti} ${paleti === 1 ? "palet" : "paleți"}` : ""}. Acceptat de ${cine}, ${cand.slice(0, 16)}.`
        : `Rămâne prețul din comandă: ${String(rot6(pret)).replace(".", ",")} lei. Acceptat de ${cine}, ${cand.slice(0, 16)}.`,
  };
}

async function lista() {
  return db
    .prepare(
      `SELECT d.*, r.numar AS receptie, r.data AS receptie_data, p.nume AS furnizor, f.document_extern AS factura
         FROM pret_intrare_diferente d
         LEFT JOIN receptii r ON r.id = d.receptie_id LEFT JOIN parteneri p ON p.id = r.partener_id LEFT JOIN facturi f ON f.id = d.factura_id
        ORDER BY CASE WHEN d.stare = 'de_ales' THEN 0 ELSE 1 END, d.id DESC LIMIT 300`
    )
    .all()
    .catch(() => []);
}

module.exports = { START, PRAG_PCT, SE_CERE, randulFacturii, difera, facturaDocumentului, inainteDeFinalizare, dupaProductie, verificaFacturi, dacaETimpul, alege, lista, acumRo };
