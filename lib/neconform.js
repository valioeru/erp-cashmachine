"use strict";
// Marfa NECONFORMĂ (Vali, 09.12.2026): „Marfa neconformă poate fi marcată așa;
// apare în stoc ca neconformă și nu poate fi alocată în producție sau pe
// comenzi. Poate fi marcată neconformă și în producție, și atunci iese automat
// înapoi în depozit ca neconformă. Se poate scoate din depozit, se poate genera
// aviz pe ea și returna. La orice neconformitate se adaugă poză și explicație,
// poza opțională."
//
// Marcajul stă pe palet (ct_paleti.neconform = 1, cu motivul, cine, când și
// poza din Drive). Un palet neconform:
//   • nu se numără în stocul din care se vinde sau se produce
//     (lib/stoc-produse.js, lib/indrumare-comanda.js, modules/warehouse.js);
//   • nu poate ieși pe comandă, în producție, în fulfillment sau pe consum
//     (modules/ct-park.js refuză ieșirea);
//   • iese doar ca RETUR, cu aviz către furnizor (retur, mai jos).
// Din producție: din marfa scoasă spre producție se întoarce în depozit
// cantitatea neconformă, pe un palet nou, marcat, fără loc — apare în Intrare
// marfă, la paleții de pus pe raft.
const db = require("./db");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const aziRo = () => acumRo().slice(0, 10);
const curat = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n || 300);
const rot = (n) => Math.round(nr(n) * 1000) / 1000;

// În SQL: paletul `a` e marfă bună.
const BUN = (a) => `COALESCE(${a}.neconform, 0) = 0`;
const REFUZ_IESIRE = "e marcat NECONFORM: nu poate ieși pe comandă, în producție, în fulfillment sau pe consum. Se scoate doar ca retur, din Depozit → Marfă neconformă.";

// Drive-ul se poate înlocui în teste.
let drive = null;
function cuDrive(d) { drive = d; }
const MIME_OK = /^image\/(jpeg|jpg|png|webp|heic|heif|gif)$/;

// Poza e opțională: dacă nu ajunge în Drive, neconformitatea se scrie oricum,
// iar omului i se spune că poza n-a urcat.
async function urcaPoza(fisier, nume) {
  const octeti = fisier && fisier.data;
  if (!octeti || !octeti.length) return { link: null };
  const mime = String(fisier.contentType || "").split(";")[0].trim().toLowerCase();
  if (!MIME_OK.test(mime)) return { link: null, nota: "Poza n-a fost urcată: trebuie să fie o imagine (JPG, PNG, HEIC)." };
  if (octeti.length > 15 * 1024 * 1024) return { link: null, nota: "Poza n-a fost urcată: e peste 15 MB." };
  try {
    const radacina = process.env.GOOGLE_DRIVE_FOLDER;
    if (!radacina && !drive) throw new Error("GOOGLE_DRIVE_FOLDER nu e setată");
    const d = drive || require("./drive");
    const parinte = await d.cale(["Neconformități", aziRo().slice(0, 7)], radacina);
    const ext = (String(fisier.filename || "").match(/\.([A-Za-z0-9]{2,5})$/) || [])[1] || mime.split("/")[1] || "jpg";
    const urcat = await d.urca({ nume: `${nume}_${acumRo().replace(/[: ]/g, "-")}.${ext.toLowerCase()}`, mime, continut: octeti, parinte });
    return { link: urcat.link || null };
  } catch (e) {
    console.error("[neconform] Drive:", e.message);
    return { link: null, nota: "Poza n-a putut fi urcată în Drive; neconformitatea a fost scrisă fără ea." };
  }
}

const palet = (id) =>
  db
    .prepare(
      `SELECT p.*, COALESCE(pr.denumire, NULLIF(p.produs_text, ''), 'marfă') AS denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod
         FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id WHERE p.id = ?`
    )
    .get(Number(id) || 0)
    .catch(() => null);

async function paletDupaCod(cod) {
  const c = curat(cod, 80).toUpperCase();
  if (!c) return null;
  const r = await db.prepare("SELECT id FROM ct_paleti WHERE UPPER(cod) = ? AND data_iesire IS NULL ORDER BY id DESC LIMIT 1").get(c).catch(() => null);
  return r ? palet(r.id) : null;
}

// În depozit: paletul întreg devine neconform.
async function marcheaza(paletId, { motiv, fisier, user } = {}) {
  const p = await palet(paletId);
  if (!p) return { ok: false, eroare: "Paletul nu a fost găsit." };
  if (p.data_iesire) return { ok: false, eroare: `Paletul ${p.cod} a ieșit deja din depozit.` };
  if (Number(p.neconform) === 1) return { ok: false, eroare: `Paletul ${p.cod} e deja marcat neconform.` };
  const m = curat(motiv, 400);
  if (m.length < 3) return { ok: false, eroare: "Scrie ce are marfa: explicația e obligatorie." };
  const poza = await urcaPoza(fisier, `neconform_${p.cod}`);
  await db
    .prepare("UPDATE ct_paleti SET neconform = 1, neconform_motiv = ?, neconform_la = ?, neconform_de = ?, neconform_poza = ?, neconform_sursa = 'depozit' WHERE id = ?")
    .run(m, acumRo(), (user && user.nume) || null, poza.link, p.id);
  // Rezervările făcute pe marfa asta nu mai au pe ce sta: stocul bun se recalculează singur.
  console.log(`[neconform] paletul ${p.cod} marcat de ${(user && user.nume) || "?"}: ${m}`);
  return { ok: true, palet: p, nota: poza.nota || "" };
}

// Marcaj pus din greșeală: îl scoate doar administratorul.
async function scoateMarcaj(paletId, user) {
  if (!user || user.rol !== "admin") return { ok: false, eroare: "Marcajul de neconform îl scoate doar administratorul." };
  const p = await palet(paletId);
  if (!p || Number(p.neconform) !== 1) return { ok: false, eroare: "Paletul nu e marcat neconform." };
  await db.prepare("UPDATE ct_paleti SET neconform = 0, observatii = TRIM(COALESCE(observatii, '') || ' ' || ?) WHERE id = ?").run(`[a fost neconform: ${p.neconform_motiv || ""}; marcaj scos de ${user.nume} pe ${aziRo()}]`.slice(0, 300), p.id);
  return { ok: true, palet: p };
}

// Ieșirile spre producție din ultimele zile, din care se poate întoarce marfă neconformă.
async function iesiriProductie(zile) {
  const deLa = new Date(Date.now() - (Number(zile) || 45) * 86400000).toISOString().slice(0, 10);
  const r = await db
    .prepare(
      `SELECT i.id, i.data, i.partiala, i.rest_inchis_la, p.id AS palet_id, p.cod, p.um, p.lot, p.produs_id,
              COALESCE(pr.denumire, NULLIF(p.produs_text, ''), 'marfă') AS denumire,
              CASE WHEN i.partiala = 1 THEN COALESCE((SELECT SUM(il.cantitate) FROM ct_iesiri_linii il WHERE il.iesire_id = i.id), 0) ELSE COALESCE(p.cantitate, 0) END AS iesit,
              COALESCE((SELECT SUM(n.cantitate_intrare) FROM ct_paleti n WHERE n.neconform_din_iesire = i.id), 0) AS intors
         FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id LEFT JOIN produse pr ON pr.id = p.produs_id
        WHERE i.destinatie = 'productie' AND i.intoarsa_la IS NULL AND i.data >= ?
        ORDER BY i.id DESC LIMIT 200`
    )
    .all(deLa)
    .catch((e) => { console.error("[neconform] ieșirile spre producție:", e.message); return []; });
  return r.map((x) => Object.assign(x, { ramas: rot(nr(x.iesit) - nr(x.intors)) })).filter((x) => x.ramas > 0.0001);
}

// Din producție: cantitatea neconformă se întoarce în depozit pe un palet nou, marcat.
// Cu `bun: true` se întoarce RESTUL nefolosit, marfă bună (Vali, 10.12.2026:
// producția ia paletul, folosește cât a cerut, „restul va returna"): paletul
// nou nu e marcat neconform și nu cere explicație. Ține același lot și preț,
// iar costul comenzii de producție scade cu el (lib/cost-loturi.js).
async function dinProductie({ iesireId, cantitate, motiv, fisier, user, bun } = {}) {
  const i = (await iesiriProductie(400)).find((x) => Number(x.id) === Number(iesireId));
  if (!i) return { ok: false, eroare: "Alege marfa scoasă spre producție din care întorci." };
  const m = curat(motiv, 400);
  if (!bun && m.length < 3) return { ok: false, eroare: "Scrie ce are marfa: explicația e obligatorie." };
  const c = rot(cantitate);
  if (!(c > 0)) return { ok: false, eroare: bun ? "Scrie cantitatea care se întoarce." : "Scrie cantitatea neconformă." };
  if (c > i.ramas + 0.0001) return { ok: false, eroare: `Din ieșirea asta se mai pot întoarce cel mult ${String(i.ramas).replace(".", ",")} ${i.um || ""}.` };
  const vechi = await db.prepare("SELECT * FROM ct_paleti WHERE id = ?").get(i.palet_id);
  const cate = await db.prepare("SELECT COUNT(*) AS n FROM ct_paleti WHERE neconform_din_iesire = ?").get(i.id).catch(() => ({ n: 0 }));
  const cod = `${bun ? "RT" : "NC"}-${vechi.cod}-${Number((cate && cate.n) || 0) + 1}`.slice(0, 60);
  const poza = bun ? { link: null } : await urcaPoza(fisier, `neconform_${cod}`);
  const nou = await db
    .prepare(
      `INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, lot, categorie, data_intrare, observatii, creat_de, pret_unitar, pret_sursa, furnizor_id, furnizor_text,
                              neconform, neconform_motiv, neconform_la, neconform_de, neconform_poza, neconform_sursa, neconform_din_iesire)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    )
    .get(cod, vechi.produs_id, vechi.produs_text || i.denumire, c, c, vechi.um, vechi.lot, vechi.categorie, aziRo(), bun ? `rest întors din producție (din paletul ${vechi.cod})${m ? ": " + m : ""}`.slice(0, 300) : `neconformă, întoarsă din producție (din paletul ${vechi.cod})`, (user && user.nume) || null,
      vechi.pret_unitar, vechi.pret_sursa, vechi.furnizor_id, vechi.furnizor_text, bun ? 0 : 1, bun ? null : m, bun ? null : acumRo(), bun ? null : (user && user.nume) || null, poza.link, bun ? null : "productie", i.id);
  await db
    .prepare("INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar, pret_sursa) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(nou.id, vechi.produs_id, vechi.produs_text || i.denumire, c, vechi.um, vechi.lot, vechi.pret_unitar, vechi.pret_sursa);
  console.log(`[neconform] ${c} ${vechi.um || ""} întoarse din producție pe paletul ${cod}${bun ? " (rest, marfă bună)" : ""}, de ${(user && user.nume) || "?"}: ${m}`);
  return { ok: true, paletId: Number(nou.id), cod, cantitate: c, um: vechi.um || "", nota: poza.nota || "" };
}

// „0" la „cât se întoarce" (Vali, 18.12.2026: „dacă pun cantitate 0 întoarsă, adică am folosit
// tot, și dau întoarcere, nu dispare din listă"): producția a folosit tot, nu se întoarce nimic.
// Ieșirea se închide pentru rest și iese din listele de întors; nu se mișcă stoc și costul
// comenzii rămâne cel al materiei date. Marfa neconformă se poate întoarce în continuare din ea.
const eZero = (v) => /^\s*0+([.,]0+)?\s*$/.test(String(v == null ? "" : v));
async function inchideRest({ iesireId, user } = {}) {
  const i = (await iesiriProductie(400)).find((x) => Number(x.id) === Number(iesireId));
  if (!i) return { ok: false, eroare: "Alege marfa scoasă spre producție din care întorci." };
  await db.prepare("UPDATE ct_iesiri SET rest_inchis_la = ?, rest_inchis_de = ? WHERE id = ? AND rest_inchis_la IS NULL").run(acumRo(), (user && user.nume) || null, i.id);
  console.log(`[neconform] ieșirea ${i.id} (paletul ${i.cod}) închisă pentru rest: folosit tot, de ${(user && user.nume) || "?"}`);
  return { ok: true, inchis: true, cod: i.cod, denumire: i.denumire, ramas: i.ramas, um: i.um || "" };
}

// Paleții neconformi aflați în depozit.
function lista() {
  return db
    .prepare(
      `SELECT p.id, p.cod, p.cantitate, p.um, p.lot, p.neconform_motiv, p.neconform_la, p.neconform_de, p.neconform_poza, p.neconform_sursa, p.furnizor_id,
              COALESCE(pr.denumire, NULLIF(p.produs_text, ''), 'marfă') AS denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS produs_cod,
              COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), '')) AS furnizor,
              (SELECT STRING_AGG(l.adresa, ' + ' ORDER BY l.adresa) FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS loc
         FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE p.data_iesire IS NULL AND p.neconform = 1
        ORDER BY p.neconform_la DESC, p.id DESC`
    )
    .all()
    .catch((e) => { console.error("[neconform] lista:", e.message); return []; });
}

// Returul: paleții neconformi aleși ies din depozit cu aviz către furnizor.
// `emiteAviz` se poate înlocui în teste.
async function retur({ paletiAlesi, partenerId, observatii, user, emiteAviz } = {}) {
  const vrea = new Set((Array.isArray(paletiAlesi) ? paletiAlesi : String(paletiAlesi || "").split(",")).map((x) => parseInt(x, 10)).filter(Boolean));
  const paleti = (await lista()).filter((p) => vrea.has(Number(p.id)));
  if (!paleti.length) return { ok: false, eroare: "Bifează paleții neconformi care se returnează." };
  const partener = await db.prepare("SELECT id, nume FROM parteneri WHERE id = ?").get(Number(partenerId) || 0).catch(() => null);
  if (!partener) return { ok: false, eroare: "Alege cui se returnează marfa (furnizorul)." };
  const azi = aziRo();
  const cine = (user && user.nume) || null;
  const obs = curat(observatii, 300);
  const iesiri = [];
  const linii = [];
  for (const p of paleti) {
    const adresa = p.loc || null;
    await db.prepare("UPDATE ct_paleti SET data_iesire = ? WHERE id = ?").run(azi, p.id);
    await db.prepare("DELETE FROM ct_ocupari WHERE palet_id = ?").run(p.id);
    const i = await db
      .prepare("INSERT INTO ct_iesiri (palet_id, destinatie, client, adresa, data, observatii, creat_de) VALUES (?, 'retur', ?, ?, ?, ?, ?) RETURNING id")
      .get(p.id, partener.nume, adresa, azi, `retur marfă neconformă: ${p.neconform_motiv || ""}${obs ? " · " + obs : ""}`.slice(0, 400), cine);
    iesiri.push(Number(i.id));
    const pl = await db.prepare("SELECT pl.produs_id, pl.cantitate, pl.um, COALESCE(pr.denumire, NULLIF(pl.produs_text, '')) AS denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod FROM ct_palet_linii pl LEFT JOIN produse pr ON pr.id = pl.produs_id WHERE pl.palet_id = ? AND pl.cantitate > 0").all(p.id).catch(() => []);
    if (pl.length) for (const l of pl) linii.push({ produs_id: l.produs_id, denumire: l.denumire || p.denumire, cod: l.cod, cantitate: l.cantitate, um: l.um, palet: p.cod });
    else linii.push({ produs_id: null, denumire: p.denumire, cod: p.produs_cod, cantitate: p.cantitate, um: p.um, palet: p.cod });
  }
  let aviz = null, avizEroare = "";
  try {
    const emite = emiteAviz || require("../modules/avize").emite;
    aviz = await emite({ partenerId: partener.id, linii, creatDe: cine, creatDeId: user ? user.id : null, sursa: "depozit", observatii: `Retur marfă neconformă${obs ? " · " + obs : ""}` });
    if (aviz && aviz.id) await db.prepare(`UPDATE ct_iesiri SET aviz_id = ? WHERE id IN (${iesiri.map(() => "?").join(",")})`).run(aviz.id, ...iesiri);
  } catch (e) {
    console.error("[neconform] avizul de retur:", e.message);
    avizEroare = e.message;
  }
  return { ok: true, paleti: paleti.length, partener, aviz, avizEroare };
}

module.exports = { BUN, REFUZ_IESIRE, cuDrive, palet, paletDupaCod, marcheaza, scoateMarcaj, iesiriProductie, dinProductie, eZero, inchideRest, lista, retur };
