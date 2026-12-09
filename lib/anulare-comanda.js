"use strict";
// Anularea unei comenzi a cărei marfă a ieșit deja din depozit, dar n-a ajuns
// la client (Vali, 09.12.2026):
//   „Comenzile gata de livrare care nu sunt livrate să se poată anula, iar
//    marfa revine toată în stoc automat." · „Cele livrate parțial, dacă se
//    anulează după o livrare parțială, diferența revine direct în stoc."
//
// CE SE ÎNTOARCE. Ieșirile din CT-Park făcute pe comandă care n-au plecat:
// cele fără cursă de transport pornită sau livrată. Pe fiecare produs nu se
// întoarce mai mult decât „ieșit minus facturat": ce e pe o factură rămâne
// plecat. O ieșire se întoarce întreagă sau deloc — cea care ar trece de
// limită rămâne cum e și apare în mesaj, de reintrodus de mână.
//
// CUM. Ieșirea întoarsă e ca și cum n-ar fi fost: paletul scos întreg revine
// în depozit (pe locul lui, dacă mai e liber; altfel fără loc, de pus pe
// raft), cantitatea scoasă parțial revine pe palet. Rândul ieșirii rămâne, cu
// cine și când a întors-o, dar nu mai e numărat nicăieri (comandă, stoc,
// mișcări). Avizele ieșirilor întoarse se anulează (numărul rămâne folosit).
//
// CUM SE ÎNCHIDE COMANDA.
//   • nimic livrat și nimic facturat → „anulată";
//   • ceva livrat sau facturat       → „livrată", cu restul anulat
//     (`comenzi.rest_anulat_la`): ce a plecat rămâne plecat și facturat.
const db = require("./db");

const EPS = 0.0005;
const SE_POATE = ["in_stoc_depozit", "gata_livrare", "livrata_partial", "facturata"];
const nr = (v) => Number(v || 0);
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
const cant = (v) => nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });

// Ieșirile comenzii încă neîntoarse, cu ce au scos, cele mai noi întâi.
async function iesirile(comandaId) {
  const ies = await db
    .prepare(
      `SELECT i.*, p.cod AS palet_cod, p.data_iesire AS palet_iesit,
              (SELECT COUNT(*) FROM transport_curse tc WHERE tc.iesire_id = i.id AND tc.stare IN ('in_curs', 'livrata')) AS plecate
         FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id
        WHERE i.comanda_id = ? AND i.destinatie = 'comanda' AND i.intoarsa_la IS NULL
        ORDER BY i.id DESC`
    )
    .all(Number(comandaId));
  for (const i of ies) {
    const linii = await db.prepare("SELECT * FROM ct_iesiri_linii WHERE iesire_id = ? ORDER BY id").all(i.id);
    if (linii.length) {
      i.partiala_cu_linii = true;
      i.marfa = linii.map((l) => ({ produs_id: l.produs_id ? Number(l.produs_id) : null, cantitate: nr(l.cantitate), um: l.um || "", text: l.produs_text || "", palet_linie_id: l.palet_linie_id ? Number(l.palet_linie_id) : null }));
    } else {
      const pl = await db.prepare("SELECT id, produs_id, produs_text, cantitate, um FROM ct_palet_linii WHERE palet_id = ? AND cantitate > 0 ORDER BY id").all(i.palet_id).catch(() => []);
      const p = pl.length ? null : await db.prepare("SELECT produs_id, produs_text, cantitate, um FROM ct_paleti WHERE id = ?").get(i.palet_id);
      i.partiala_cu_linii = false;
      i.marfa = (pl.length ? pl : p ? [p] : []).map((l) => ({ produs_id: l.produs_id ? Number(l.produs_id) : null, cantitate: nr(l.cantitate), um: l.um || "", text: l.produs_text || "" }));
    }
  }
  return ies;
}

// Ce s-ar întoarce și ce nu, fără să scrie nimic.
async function plan(comandaId) {
  const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(Number(comandaId));
  if (!c) return null;
  const linii = await db.prepare("SELECT produs_id, cantitate, cantitate_livrata FROM comenzi_linii WHERE comanda_id = ?").all(c.id);
  const facturat = new Map();
  for (const l of linii) facturat.set(Number(l.produs_id), (facturat.get(Number(l.produs_id)) || 0) + nr(l.cantitate_livrata));
  const ies = await iesirile(c.id);
  const iesit = new Map();
  for (const i of ies) for (const m of i.marfa) if (m.produs_id) iesit.set(m.produs_id, (iesit.get(m.produs_id) || 0) + m.cantitate);
  // Cât se mai poate întoarce pe produs: ieșit minus facturat.
  const voie = new Map();
  for (const [pid, q] of iesit) voie.set(pid, Math.max(0, q - (facturat.get(pid) || 0)));
  const deIntors = [];
  const raman = [];
  for (const i of ies) {
    if (nr(i.plecate) > 0) { raman.push({ iesire: i, motiv: "a plecat cu transportul" }); continue; }
    const incape = i.marfa.every((m) => !m.produs_id || m.cantitate <= (voie.get(m.produs_id) || 0) + EPS);
    if (!incape) { raman.push({ iesire: i, motiv: "e pe factură" }); continue; }
    for (const m of i.marfa) if (m.produs_id) voie.set(m.produs_id, (voie.get(m.produs_id) || 0) - m.cantitate);
    deIntors.push(i);
  }
  const cevaFacturat = [...facturat.values()].some((v) => v > EPS);
  const cevaPlecat = raman.length > 0;
  const facturaVie = c.factura_id
    ? await db.prepare("SELECT id, status, smartbill_numar FROM facturi WHERE id = ? AND COALESCE(activ, 1) = 1").get(c.factura_id).catch(() => null)
    : null;
  return { comanda: c, deIntors, raman, cevaFacturat, cevaPlecat, facturaVie };
}

// Se poate anula așa? Întoarce { ok } sau { ok: false, mesaj }.
function sePoate(p) {
  if (!p) return { ok: false, mesaj: "Comanda nu există." };
  const s = String(p.comanda.status);
  if (s === "anulata") return { ok: false, mesaj: "Comanda e deja anulată." };
  if (p.comanda.rest_anulat_la) return { ok: false, mesaj: "Restul comenzii a fost deja anulat." };
  if (s === "in_livrare") return { ok: false, mesaj: "Comanda e pe drum. Se poate anula după ce se întoarce marfa sau se închide cursa." };
  if (s === "livrata") return { ok: false, mesaj: "Comanda e livrată; nu mai e nimic de întors în stoc." };
  if (!SE_POATE.includes(s)) return { ok: false, mesaj: "Comanda n-are marfă ieșită din depozit; se anulează din starea comenzii, ca până acum." };
  // Factura întreagă, încă în picioare, pe o comandă din care nu s-a livrat nimic:
  // întâi se anulează factura, altfel rămâne o factură fără marfă.
  if (!p.cevaPlecat && p.facturaVie && !["anulata"].includes(String(p.facturaVie.status)) && s !== "livrata_partial") {
    return { ok: false, mesaj: "Comanda are factură. Anulează întâi factura (din pagina ei), apoi comanda." };
  }
  return { ok: true };
}

// Întoarce o ieșire în stoc. Întoarce textul a ce s-a întâmplat.
async function intoarce(i, { user, motiv }) {
  const CT = require("../modules/ct-park");
  const cand = acumRo();
  let unde = "";
  if (i.partiala_cu_linii) {
    for (const m of i.marfa) {
      if (!m.palet_linie_id) continue;
      await db.prepare("UPDATE ct_palet_linii SET cantitate = COALESCE(cantitate, 0) + ? WHERE id = ? AND palet_id = ?").run(m.cantitate, m.palet_linie_id, i.palet_id);
    }
  }
  const p = await db.prepare("SELECT id, cod, data_iesire FROM ct_paleti WHERE id = ?").get(i.palet_id);
  if (p && p.data_iesire) {
    // Paletul plecase cu totul: revine. Pe locul lui, dacă mai e liber.
    await db.prepare("UPDATE ct_paleti SET data_iesire = NULL WHERE id = ?").run(p.id);
    const adrese = String(i.adresa || "").split("+").map((x) => x.trim()).filter(Boolean);
    const puse = [];
    for (const a of adrese) {
      const loc = await db
        .prepare("SELECT l.id FROM ct_locuri l WHERE l.adresa = ? AND NOT EXISTS (SELECT 1 FROM ct_ocupari o WHERE o.loc_id = l.id) LIMIT 1")
        .get(a)
        .catch(() => null);
      if (loc) { await db.prepare("INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (?, ?)").run(p.id, loc.id); puse.push(a); }
    }
    unde = puse.length === adrese.length && puse.length ? `pe locul lui, ${puse.join(" + ")}` : "fără loc — de pus pe raft";
  } else {
    unde = "pe paletul lui";
  }
  if (i.partiala_cu_linii && typeof CT.rescrieRezumat === "function") await CT.rescrieRezumat(i.palet_id).catch((e) => console.error("[anulare] rezumatul paletului:", e.message));
  await db.prepare("UPDATE ct_iesiri SET intoarsa_la = ?, intoarsa_de = ?, intoarsa_motiv = ? WHERE id = ?").run(cand, (user && user.nume) || null, String(motiv || "").slice(0, 300) || null, i.id);
  return `${i.marfa.map((m) => `${cant(m.cantitate)} ${m.um} ${m.text}`.replace(/\s+/g, " ").trim()).join("; ")} — paletul ${i.palet_cod || "#" + i.palet_id}, ${unde}`;
}

// Anulează comanda și întoarce în stoc marfa ieșită și neplecată.
async function anuleaza(comandaId, { user, motiv } = {}) {
  const p = await plan(comandaId);
  const voie = sePoate(p);
  if (!voie.ok) return voie;
  const c = p.comanda;
  const m = String(motiv || "").replace(/\s+/g, " ").trim();
  if (m.length < 3) return { ok: false, mesaj: "Scrie de ce se anulează comanda." };

  const intoarse = [];
  for (const i of p.deIntors) intoarse.push(await intoarce(i, { user, motiv: m }));

  // Avizele care au rămas fără nicio ieșire în picioare se anulează.
  const avize = [...new Set(p.deIntors.map((i) => Number(i.aviz_id)).filter(Boolean))];
  const avizeAnulate = [];
  for (const a of avize) {
    const vii = await db.prepare("SELECT COUNT(*) AS n FROM ct_iesiri WHERE aviz_id = ? AND intoarsa_la IS NULL").get(a);
    if (nr(vii && vii.n) > 0) continue;
    const r = await db
      .prepare("UPDATE avize SET anulat = 1, motiv_anulare = ? WHERE id = ? AND COALESCE(anulat, 0) = 0")
      .run(`comanda anulată, marfa întoarsă în stoc: ${m}`.slice(0, 300), a)
      .catch((e) => { console.error("[anulare] avizul:", e.message); return null; });
    if (r && r.changes !== 0) {
      const av = await db.prepare("SELECT serie, numar FROM avize WHERE id = ?").get(a).catch(() => null);
      if (av) avizeAnulate.push(`${av.serie} ${av.numar}`);
    }
  }

  const partial = p.cevaPlecat || p.cevaFacturat;
  const stareNoua = partial ? "livrata" : "anulata";
  await db.prepare("UPDATE comenzi SET status = ?, anulare_motiv = ?, rest_anulat_la = ?, rest_anulat_de = ? WHERE id = ?").run(stareNoua, m.slice(0, 300), partial ? acumRo() : null, partial ? (user && user.nume) || null : null, c.id);
  // Liniile nu mai sunt „gata de livrare".
  await db.prepare("UPDATE comenzi_linii SET status_linie = NULL WHERE comanda_id = ? AND status_linie = 'gata_livrare' AND COALESCE(cantitate_livrata, 0) < 0.0001").run(c.id).catch(() => null);
  await db.prepare("UPDATE rezervari_stoc SET stare = 'eliberata' WHERE comanda_id = ? AND stare = 'activa'").run(c.id).catch(() => null);
  const nume = c.numar || "#" + c.id;
  const rezumat =
    (partial ? `Restul comenzii ${nume} a fost anulat; ce s-a livrat rămâne livrat.` : `Comanda ${nume} a fost anulată.`) +
    (intoarse.length ? ` Întors în stoc: ${intoarse.join(" · ")}.` : " Nu era marfă de întors în stoc.") +
    (avizeAnulate.length ? ` Avize anulate: ${avizeAnulate.join(", ")}.` : "") +
    (p.raman.length ? ` Neîntors (${p.raman.map((x) => `${x.iesire.palet_cod || "palet"}: ${x.motiv}`).join("; ")}).` : "");
  try {
    await db
      .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(c.partener_id || null, `Comanda ${nume}: ${partial ? "restul anulat" : "anulată"}`, `${m}. ${rezumat}`.slice(0, 1500), (user && user.id) || null);
  } catch (e) {
    console.error("[anulare] istoricul:", e.message);
  }
  await require("./anunturi").stadiuComanda(c, stareNoua, user, partial ? "restul comenzii a fost anulat: " + m : "motiv: " + m).catch(() => null);
  console.log(`[anulare] ${nume} ${stareNoua} de ${(user && user.nume) || "?"}; întoarse ${intoarse.length} ieșiri`);
  return { ok: true, stare: stareNoua, partial, intoarse: intoarse.length, avizeAnulate, raman: p.raman.length, mesaj: rezumat };
}

module.exports = { SE_POATE, iesirile, plan, sePoate, anuleaza };
