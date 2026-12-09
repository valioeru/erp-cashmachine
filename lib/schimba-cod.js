"use strict";
// Depozit → Schimbă codul mărfii (Vali, 09.12.2026): „Să poți trece marfa din
// depozit de pe cod vechi pe cod nou, pur și simplu, în meniul Depozit."
//
// Mută MARFA, nu produsul: paleții aleși (sau liniile lor cu produsul vechi)
// trec pe produsul nou. Cantitatea, lotul, locul pe raft și prețul de intrare
// rămân. Produsul vechi rămâne în nomenclator, cu comenzile și facturile lui —
// unificarea produselor cu totul e altă pagină (Configurări → Unificare coduri).
// Fiecare mutare se scrie în ct_schimbari_cod.
const db = require("./db");

const nr = (v) => Number(v) || 0;
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const COD = "COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat)";

const produs = (id) =>
  db.prepare(`SELECT pr.id, pr.denumire, ${COD} AS cod, pr.unitate_masura AS um, COALESCE(pr.activ, 1) AS activ, pr.fuzionat_in FROM produse pr WHERE pr.id = ?`).get(nr(id)).catch(() => null);

// Paleții din depozit care au marfă din produsul dat.
async function paleti(produsId) {
  const id = nr(produsId);
  if (!id) return [];
  return db
    .prepare(
      `SELECT p.id, p.cod, p.lot, p.data_intrare,
              COALESCE((SELECT SUM(l.cantitate) FROM ct_palet_linii l WHERE l.palet_id = p.id AND l.produs_id = ?), CASE WHEN p.produs_id = ? THEN p.cantitate END, 0) AS cantitate,
              COALESCE((SELECT MIN(l.um) FROM ct_palet_linii l WHERE l.palet_id = p.id AND l.produs_id = ?), p.um) AS um,
              (SELECT STRING_AGG(lc.adresa, ' + ' ORDER BY lc.adresa) FROM ct_ocupari o JOIN ct_locuri lc ON lc.id = o.loc_id WHERE o.palet_id = p.id) AS loc
         FROM ct_paleti p
        WHERE p.data_iesire IS NULL
          AND (p.produs_id = ? OR EXISTS (SELECT 1 FROM ct_palet_linii l WHERE l.palet_id = p.id AND l.produs_id = ? AND l.cantitate > 0.0001))
        ORDER BY p.data_intrare, p.id`
    )
    .all(id, id, id, id, id)
    .catch((e) => { console.error("[schimba-cod] paleții:", e.message); return []; });
}

// Produsele care au marfă în depozit și se potrivesc cu ce s-a căutat.
async function cuStoc(text) {
  const t = `%${String(text || "").trim()}%`;
  return db
    .prepare(
      `SELECT pr.id, pr.denumire, ${COD} AS cod, pr.unitate_masura AS um, COUNT(DISTINCT p.id) AS paleti
         FROM produse pr
         JOIN ct_paleti p ON p.data_iesire IS NULL AND (p.produs_id = pr.id OR EXISTS (SELECT 1 FROM ct_palet_linii l WHERE l.palet_id = p.id AND l.produs_id = pr.id AND l.cantitate > 0.0001))
        WHERE pr.denumire ILIKE ? OR pr.cod ILIKE ? OR pr.cod_generat ILIKE ?
        GROUP BY pr.id, pr.denumire, pr.cod, pr.cod_generat, pr.unitate_masura
        ORDER BY pr.denumire LIMIT 40`
    )
    .all(t, t, t)
    .catch((e) => { console.error("[schimba-cod] căutarea:", e.message); return []; });
}

// Produsele pe care se poate muta marfa: active, nefuzionate.
async function tinte(text, faraId) {
  const t = `%${String(text || "").trim()}%`;
  return db
    .prepare(
      `SELECT pr.id, pr.denumire, ${COD} AS cod, pr.unitate_masura AS um FROM produse pr
        WHERE COALESCE(pr.activ, 1) = 1 AND pr.fuzionat_in IS NULL AND pr.id <> ? AND (pr.denumire ILIKE ? OR pr.cod ILIKE ? OR pr.cod_generat ILIKE ?)
        ORDER BY pr.denumire LIMIT 40`
    )
    .all(nr(faraId), t, t, t)
    .catch(() => []);
}

// Mută marfa paleților aleși de pe produsul vechi pe cel nou.
async function muta({ vechi, nou, paletiAlesi, user }) {
  const pv = await produs(vechi), pn = await produs(nou);
  if (!pv) return { ok: false, eroare: "Alege produsul vechi." };
  if (!pn) return { ok: false, eroare: "Alege produsul nou, pe care trece marfa." };
  if (Number(pv.id) === Number(pn.id)) return { ok: false, eroare: "Produsul nou e același cu cel vechi." };
  if (Number(pn.activ) !== 1 || pn.fuzionat_in) return { ok: false, eroare: "Produsul nou nu mai e activ; alege altul." };
  const vrea = new Set((Array.isArray(paletiAlesi) ? paletiAlesi : String(paletiAlesi || "").split(",")).map((x) => parseInt(x, 10)).filter(Boolean));
  const lista = (await paleti(pv.id)).filter((p) => vrea.has(Number(p.id)));
  if (!lista.length) return { ok: false, eroare: "Bifează cel puțin un palet." };
  const cine = (user && (user.nume || user.email)) || "";
  const cand = acumRo();
  let total = 0;
  for (const p of lista) {
    const linii = await db.prepare("SELECT COUNT(*) AS n FROM ct_palet_linii WHERE palet_id = ?").get(p.id).catch(() => ({ n: 0 }));
    await db.prepare("UPDATE ct_palet_linii SET produs_id = ?, produs_text = ? WHERE palet_id = ? AND produs_id = ?").run(pn.id, pn.denumire, p.id, pv.id);
    await db.prepare("UPDATE ct_paleti SET produs_id = ?, produs_text = ? WHERE id = ? AND produs_id = ?").run(pn.id, pn.denumire, p.id, pv.id);
    if (nr(linii && linii.n) > 0) {
      // Paletul cu mai multe produse: rezumatul lui se rescrie din linii.
      const CT = require("../modules/ct-park");
      if (typeof CT.rescrieRezumat === "function") await CT.rescrieRezumat(p.id).catch((e) => console.error("[schimba-cod] rezumatul paletului:", e.message));
    }
    await db.prepare("INSERT INTO ct_schimbari_cod (palet_id, din_produs_id, in_produs_id, cantitate, um, cine, cand) VALUES (?, ?, ?, ?, ?, ?, ?)").run(p.id, pv.id, pn.id, nr(p.cantitate), p.um || pv.um || null, cine, cand);
    total += nr(p.cantitate);
  }
  console.log(`[schimba-cod] ${lista.length} paleți, ${total} ${pv.um || ""}: ${pv.cod || pv.id} → ${pn.cod || pn.id}, de ${cine || "?"}`);
  return { ok: true, paleti: lista.length, cantitate: Math.round(total * 1000) / 1000, um: pv.um || "", vechi: pv, nou: pn };
}

function istoric(limita) {
  return db
    .prepare(
      `SELECT s.cand, s.cine, s.cantitate, s.um, p.cod AS palet, p.id AS palet_id,
              v.denumire AS din_denumire, COALESCE(NULLIF(TRIM(v.cod), ''), v.cod_generat) AS din_cod,
              n.denumire AS in_denumire, COALESCE(NULLIF(TRIM(n.cod), ''), n.cod_generat) AS in_cod
         FROM ct_schimbari_cod s LEFT JOIN ct_paleti p ON p.id = s.palet_id LEFT JOIN produse v ON v.id = s.din_produs_id LEFT JOIN produse n ON n.id = s.in_produs_id
        ORDER BY s.id DESC LIMIT ?`
    )
    .all(nr(limita) || 30)
    .catch(() => []);
}

module.exports = { produs, paleti, cuStoc, tinte, muta, istoric };
