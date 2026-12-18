"use strict";
// Comanda Sameday trimisă „spre fulfilment" (Vali, 18.12.2026).
//
// CE S-A CERUT: „la plasare comenzi, să facem cumva legătura cu fulfilment: să repartizez
// către fulfilment și de acolo să cerem în depozit". Hotărât cu Vali în aceeași zi:
//   • „spre fulfilment" e o variantă de îndrumare doar pentru comanda Sameday
//     (comenzi.sursa = 'sameday', comanda zilnică de consumabile);
//   • cererea către depozit o face OMUL din fulfilment, pe produs, cu cantitatea scrisă de el
//     (ERP-ul propune lipsa, nu cere singur);
//   • marfa se livrează din STOCUL DE FULFILMENT, iar avizul îl face fulfilmentul.
//
// CUM SE LEAGĂ DE RESTUL:
//   • livrarea scrie în ff_miscari câte un rând „consum_comanda" (cantitate negativă), cu
//     comanda și avizul pe el — până acum stocul de fulfilment doar creștea;
//   • ce a plecat așa se numără ca marfă ieșită pe comandă (lib/iesit-comanda.js, iesiri),
//     deci comanda devine „gata de livrare" și se poate factura, ca la ieșirea din depozit;
//   • cererea către depozit stă în ff_cereri_depozit și apare la Depozit → De livrat; se
//     închide singură când marfa intră în fulfilment (Fulfillment → Intrare din depozit).
const db = () => require("./db");
const nr = (v) => { const x = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return isFinite(x) ? x : 0; };
const rot = (v) => Math.round(nr(v) * 1000) / 1000;
const EPS = 0.0005;
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const aziRo = () => acumRo().slice(0, 10);
const INCHISE = ["anulata", "livrata", "ciorna"];

// ---- partea fără bază de date ----------------------------------------------
//   linii   — [{ id, produs_id, cantitate }]           liniile comenzii
//   livrat  — Map produs → cât a plecat deja din fulfilment pe comanda asta
//   stoc    — Map produs → stocul de fulfilment acum
//   cerut   — Map linie → cât e cerut depozitului și încă n-a venit
// Mai multe linii cu același produs își împart, în ordinea lor, și ce a plecat, și stocul.
function socoteste(linii, { livrat, stoc, cerut } = {}) {
  const ramasLivrat = new Map(livrat || []);
  const ramasStoc = new Map(stoc || []);
  return (linii || []).map((l) => {
    const pid = Number(l.produs_id);
    const comandat = rot(l.cantitate);
    const dejaLivrat = rot(Math.min(comandat, Math.max(0, ramasLivrat.get(pid) || 0)));
    ramasLivrat.set(pid, (ramasLivrat.get(pid) || 0) - dejaLivrat);
    const deLivrat = rot(comandat - dejaLivrat);
    const peStoc = rot(Math.max(0, ramasStoc.get(pid) || 0));
    const pleaca = rot(Math.min(deLivrat, peStoc));
    ramasStoc.set(pid, (ramasStoc.get(pid) || 0) - pleaca);
    const cerutDeschis = rot((cerut && cerut.get(Number(l.id))) || 0);
    const lipsa = rot(deLivrat - pleaca);
    return Object.assign({}, l, { comandat, livrat: dejaLivrat, deLivrat, peStoc, pleaca, lipsa, cerut: cerutDeschis, deCerut: rot(Math.max(0, lipsa - cerutDeschis)) });
  });
}

// ---- citiri ------------------------------------------------------------------
async function stocFulfilment() {
  const r = await db().prepare("SELECT produs_id, SUM(cantitate) AS cantitate FROM ff_miscari WHERE COALESCE(test, 0) = 0 GROUP BY produs_id").all().catch(() => []);
  return new Map(r.map((x) => [Number(x.produs_id), nr(x.cantitate)]));
}

async function liniiComanda(comandaId) {
  return db().prepare(
    `SELECT cl.id, cl.produs_id, cl.cantitate, COALESCE(NULLIF(TRIM(cl.um), ''), p.unitate_masura, '') AS um, p.denumire,
            COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
       FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id`
  ).all(Number(comandaId));
}

async function stareComanda(comanda, stoc) {
  const id = Number(comanda.id);
  const linii = await liniiComanda(id);
  const liv = await db().prepare("SELECT produs_id, -SUM(cantitate) AS cantitate FROM ff_miscari WHERE comanda_id = ? AND fel = 'consum_comanda' AND COALESCE(test, 0) = 0 GROUP BY produs_id").all(id).catch(() => []);
  const cer = await db().prepare("SELECT id, linie_id, produs_id, cantitate, adus, um, cerut_de, creata_la FROM ff_cereri_depozit WHERE comanda_id = ? AND status = 'ceruta' ORDER BY id").all(id).catch(() => []);
  const cerut = new Map();
  for (const c of cer) cerut.set(Number(c.linie_id), (cerut.get(Number(c.linie_id)) || 0) + Math.max(0, nr(c.cantitate) - nr(c.adus)));
  const socotite = socoteste(linii, { livrat: new Map(liv.map((x) => [Number(x.produs_id), nr(x.cantitate)])), stoc: stoc || (await stocFulfilment()), cerut });
  return {
    comanda, linii: socotite, cereri: cer,
    deLivrat: socotite.some((l) => l.deLivrat > EPS),
    poatePleca: socotite.some((l) => l.pleaca > EPS),
    totPeStoc: socotite.every((l) => l.lipsa <= EPS),
  };
}

// Comenzile trimise spre fulfilment și încă nelivrate de acolo, cele mai vechi întâi.
// Stocul se împarte între ele în ordinea asta, ca două comenzi să nu numere aceeași marfă.
async function comenzi() {
  const r = await db().prepare(
    `SELECT c.*, p.nume AS client FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
      WHERE c.indrumare = 'fulfillment' AND c.status NOT IN (${INCHISE.map(() => "?").join(",")})
      ORDER BY COALESCE(c.data_livrare_promisa, c.data_livrare_ceruta, '9999-12-31'), c.id`
  ).all(...INCHISE);
  const stoc = await stocFulfilment();
  const out = [];
  for (const c of r) {
    const s = await stareComanda(c, stoc);
    for (const l of s.linii) if (l.pleaca > 0) stoc.set(Number(l.produs_id), (stoc.get(Number(l.produs_id)) || 0) - l.pleaca);
    if (s.deLivrat || s.cereri.length) out.push(s);
  }
  return out;
}

async function comandaDeFulfilment(comandaId) {
  const c = await db().prepare("SELECT c.*, p.nume AS client FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?").get(Number(comandaId)).catch(() => null);
  if (!c) return { eroare: "Comanda nu există." };
  if (String(c.indrumare || "") !== "fulfillment") return { eroare: "Comanda nu e trimisă spre fulfilment." };
  if (INCHISE.includes(String(c.status))) return { eroare: "Comanda e închisă (anulată, livrată sau încă ciornă)." };
  return { comanda: c };
}

// ---- cererea către depozit ---------------------------------------------------
async function cere({ comandaId, linieId, cantitate, user } = {}) {
  const x = await comandaDeFulfilment(comandaId);
  if (x.eroare) return { ok: false, eroare: x.eroare };
  const s = await stareComanda(x.comanda);
  const l = s.linii.find((y) => Number(y.id) === Number(linieId));
  if (!l) return { ok: false, eroare: "Produsul nu e pe comanda asta." };
  const c = rot(cantitate);
  if (!(c > 0)) return { ok: false, eroare: "Scrie cât ceri din depozit." };
  const r = await db().prepare(
    `INSERT INTO ff_cereri_depozit (comanda_id, linie_id, produs_id, cantitate, um, status, cerut_de, cerut_de_id, creata_la)
     VALUES (?, ?, ?, ?, ?, 'ceruta', ?, ?, ?) RETURNING id`
  ).get(Number(x.comanda.id), Number(l.id), Number(l.produs_id), c, l.um || null, (user && user.nume) || null, (user && user.id) || null, acumRo());
  // Depozitul află că are de dat marfă în fulfilment.
  try {
    const oameni = await db().prepare("SELECT id FROM utilizatori WHERE activ = 1 AND rol = 'depozit'").all();
    await require("./anunturi").despreComanda(x.comanda.id, user, { ce: "fulfilmentul cere marfă din depozit", detaliu: `${c} ${l.um || ""} ${l.denumire}`.replace(/\s+/g, " "), cheie: "ff-cerere-" + r.id, siCatre: oameni.map((o) => o.id) });
  } catch (e) {
    console.error("[ff-comenzi] anunțul cererii:", e.message);
  }
  return { ok: true, id: Number(r.id), cantitate: c, um: l.um || "", denumire: l.denumire };
}

// Cererea se închide de mână: de cine a făcut-o (s-a răzgândit) sau de depozit (nu are marfa).
async function inchideCerere(id, user) {
  const r = await db().prepare("UPDATE ff_cereri_depozit SET status = 'anulata', inchisa_la = ?, inchisa_de = ? WHERE id = ? AND status = 'ceruta'").run(acumRo(), (user && user.nume) || null, Number(id));
  return { ok: Boolean(r && r.changes), eroare: r && r.changes ? "" : "Cererea nu mai e deschisă." };
}

// La intrarea mărfii în fulfilment: cantitatea se scade din cererile deschise ale produsului,
// cele mai vechi întâi. Cererea acoperită se închide singură. Întoarce câte s-au închis.
async function laIntrare(produsId, cantitate, user) {
  let ramas = rot(cantitate), inchise = 0;
  if (!(ramas > 0)) return 0;
  const deschise = await db().prepare("SELECT id, cantitate, adus FROM ff_cereri_depozit WHERE produs_id = ? AND status = 'ceruta' ORDER BY id").all(Number(produsId)).catch(() => []);
  for (const c of deschise) {
    if (!(ramas > EPS)) break;
    const lipsa = rot(nr(c.cantitate) - nr(c.adus));
    const pus = Math.min(lipsa, ramas);
    ramas = rot(ramas - pus);
    const gata = pus >= lipsa - EPS;
    await db().prepare("UPDATE ff_cereri_depozit SET adus = ?, status = ?, inchisa_la = ?, inchisa_de = ? WHERE id = ?")
      .run(rot(nr(c.adus) + pus), gata ? "adusa" : "ceruta", gata ? acumRo() : null, gata ? (user && user.nume) || null : null, c.id);
    if (gata) inchise++;
  }
  return inchise;
}

// Cererile deschise, pentru lista depozitului: ce se cere, pentru ce comandă și de pe ce
// paleți se ia (cei mai vechi întâi, marfă bună, cu loc pe raft).
async function cereriDeschise() {
  const r = await db().prepare(
    `SELECT f.id, f.comanda_id, f.produs_id, f.cantitate, f.adus, f.um, f.cerut_de, f.creata_la,
            c.numar AS comanda_numar, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
       FROM ff_cereri_depozit f JOIN produse p ON p.id = f.produs_id LEFT JOIN comenzi c ON c.id = f.comanda_id
      WHERE f.status = 'ceruta' ORDER BY f.id`
  ).all().catch((e) => { console.error("[ff-comenzi] cererile deschise:", e.message); return []; });
  if (!r.length) return [];
  const ids = [...new Set(r.map((x) => Number(x.produs_id)))];
  const paleti = await db().prepare(
    `SELECT p.id AS palet_id, p.cod, p.produs_id, p.cantitate, p.um, p.lot, p.data_intrare,
            (SELECT STRING_AGG(l.adresa, ', ' ORDER BY l.adresa) FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS loc
       FROM ct_paleti p
      WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND p.cantitate > 0 AND p.produs_id IN (${ids.join(",")})
        AND EXISTS (SELECT 1 FROM ct_ocupari o WHERE o.palet_id = p.id)
      ORDER BY p.data_intrare, p.id`
  ).all().catch(() => []);
  return r.map((x) => Object.assign(x, {
    cantitate: rot(x.cantitate), adus: rot(x.adus), ramas: rot(nr(x.cantitate) - nr(x.adus)),
    paleti: paleti.filter((p) => Number(p.produs_id) === Number(x.produs_id)).slice(0, 4),
  }));
}

// ---- livrarea din fulfilment -------------------------------------------------
// Pleacă tot ce e pe stoc din ce a rămas de livrat (o parte, dacă nu e tot): stocul de
// fulfilment scade, se face avizul, iar comanda află că marfa a ieșit. `emiteAviz` și
// `dupaIesire` se pot înlocui în teste.
async function livreaza({ comandaId, user, firma, emiteAviz, dupaIesire } = {}) {
  const x = await comandaDeFulfilment(comandaId);
  if (x.eroare) return { ok: false, eroare: x.eroare };
  const c = x.comanda;
  const s = await stareComanda(c);
  const pleaca = s.linii.filter((l) => l.pleaca > EPS);
  if (!s.deLivrat) return { ok: false, eroare: "De pe comanda asta a plecat deja tot." };
  if (!pleaca.length) return { ok: false, eroare: "Nimic din comandă nu e pe stocul de fulfilment. Cere marfa din depozit." };
  const cine = (user && user.nume) || null;
  const ids = [];
  for (const l of pleaca) {
    const r = await db().prepare(
      `INSERT INTO ff_miscari (produs_id, cantitate, fel, referinta, comanda_id, data, creat_de, observatii)
       VALUES (?, ?, 'consum_comanda', ?, ?, ?, ?, ?) RETURNING id`
    ).get(Number(l.produs_id), -l.pleaca, `comanda ${c.numar || "#" + c.id}`, Number(c.id), aziRo(), (user && user.id) || null, `livrat din fulfilment pe comanda ${c.numar || "#" + c.id}`);
    ids.push(Number(r.id));
  }
  let aviz = null, avizEroare = "";
  try {
    const emite = emiteAviz || require("../modules/avize").emite;
    aviz = await emite({
      partenerId: c.partener_id, comandaId: c.id, comandaNumar: c.numar || null,
      linii: pleaca.map((l) => ({ produs_id: l.produs_id, denumire: l.denumire, cod: l.cod, um: l.um, cantitate: l.pleaca })),
      creatDe: cine, creatDeId: user ? user.id : null, sursa: "depozit", observatii: "livrat din fulfilment",
      firma: require("./aviz").firmaEmitenta(firma).cheie,
    });
    if (aviz && aviz.id) await db().prepare(`UPDATE ff_miscari SET aviz_id = ? WHERE id IN (${ids.join(",")})`).run(Number(aviz.id));
  } catch (e) {
    console.error("[ff-comenzi] avizul livrării din fulfilment:", e.message);
    avizEroare = e.message;
  }
  // Ce a plecat e de acum facturabil, iar comanda trece pe „gata de livrare" când a plecat tot.
  await (dupaIesire || require("./iesit-comanda").dupaIesire)(c.id, user).catch((e) => console.error("[ff-comenzi] după ieșire:", e.message));
  console.log(`[ff-comenzi] ${c.numar || "#" + c.id}: ${pleaca.length} ${pleaca.length === 1 ? "produs livrat" : "produse livrate"} din fulfilment de ${cine || "?"}${aviz ? `, aviz ${aviz.serie} ${aviz.numar}` : ""}`);
  return { ok: true, aviz, avizEroare, linii: pleaca.map((l) => ({ denumire: l.denumire, cantitate: l.pleaca, um: l.um })), totul: s.linii.every((l) => l.lipsa <= EPS) };
}

module.exports = { socoteste, stocFulfilment, stareComanda, comenzi, cere, inchideCerere, laIntrare, cereriDeschise, livreaza, EPS };
