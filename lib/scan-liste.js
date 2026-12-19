"use strict";
// LISTELE DE PE SCANER
//
// Vali, 19.12.2026: „Orice variantă se apasă, se începe scanarea: fiecare scanare ia codul, iar imediat
// după cere cantitatea, și ai buton de finalizează […]; dacă se continuă scanarea se adaugă încă un
// rând la recepție / livrare." Și, tot atunci: „Cu stocul iese și intră ca până acum, prin metode
// clasice; scannerul doar pregătește lista cu ce să fie băgat / scos din stoc. E încă o metodă pe
// lângă cea deja implementată."
//
// Deci o listă NU mișcă stocul. E o hârtie făcută cu scanerul: drumul mărfii (ruta), rândurile
// scanate (cod, marfă, cantitate) și cine a făcut-o. După „Finalizează" apare la Depozit → Liste de
// pe scaner și la „De tipărit"; cine operează stocul o face cu metodele de până acum (ieșire,
// intrare, recepție) și bifează lista ca operată.
const db = require("./db");

const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const nr = (v) => Number(v) || 0;
const RE_PALET = /^CT\d{6}-\d{1,9}$/;
const RE_LOC = /^R\d{1,3}-\d{2,3}-\d{1,2}-\d{1,2}$/;

// Drumurile mărfii. `clasic` = pagina care mișcă stocul pe același drum, cu metoda de până acum.
const RUTE = {
  "productie-depozit": { fel: "livrare", text: "Producție → Depozit", clasic: "/stocuri/ct-park/scaner/intrare?sursa=productie" },
  "depozit-productie": { fel: "livrare", text: "Depozit → Producție", clasic: "/stocuri/ct-park/scaner/iesire?destinatie=productie" },
  "depozit-fulfillment": { fel: "livrare", text: "Depozit → Fulfillment", clasic: "/stocuri/ct-park/scaner/iesire?destinatie=fulfillment" },
  "fulfillment-depozit": { fel: "livrare", text: "Fulfillment → Depozit", clasic: "/stocuri/ct-park/scaner/intrare?sursa=retur" },
  "depozit-client": { fel: "livrare", text: "Depozit → Client", clasic: "/stocuri/ct-park/scaner/iesire?destinatie=comanda" },
  "retur-client": { fel: "livrare", text: "Retur de la client", clasic: "/stocuri/ct-park/scaner/intrare?sursa=retur" },
  "receptie-furnizor": { fel: "receptie", text: "Recepție de la furnizor", clasic: "/stocuri/ct-park/scaner/intrare?sursa=furnizor" },
  "receptie-productie": { fel: "receptie", text: "Recepție din producție", clasic: "/stocuri/ct-park/scaner/intrare?sursa=productie" },
  "receptie-retur": { fel: "receptie", text: "Recepție retururi", clasic: "/stocuri/ct-park/scaner/intrare?sursa=retur" },
};
const eRuta = (r) => Object.prototype.hasOwnProperty.call(RUTE, String(r || ""));
const curat = (v) => String(v == null ? "" : v).replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);

// „12,5", „1.250,5", „400" → număr; altceva → NaN.
function cantitate(v) {
  let t = String(v == null ? "" : v).replace(/\s/g, "");
  if (!t) return NaN;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

// Ce e codul scanat: palet, loc (paletul de pe el), produs sau lot. Necunoscut = se poate trece oricum, însemnat.
async function gaseste(cod) {
  const c = curat(cod);
  if (!c) return { eroare: "N-am primit niciun cod." };
  const sus = c.toUpperCase();
  const dinPalet = async (unde, param) => {
    const p = await db
      .prepare(
        `SELECT p.id, p.cod, p.cantitate, p.um, p.lot, p.produs_id, COALESCE(pr.denumire, p.produs_text, 'marfă') AS denumire, p.data_iesire,
                (SELECT string_agg(l.adresa, ' + ' ORDER BY l.adresa) FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS loc
           FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id WHERE ${unde} ORDER BY p.data_iesire NULLS FIRST, p.data_intrare, p.id LIMIT 1`
      )
      .get(param)
      .catch(() => null);
    if (!p) return null;
    return { cod: c, fel: "palet", palet_id: Number(p.id), palet_cod: p.cod, produs_id: p.produs_id ? Number(p.produs_id) : null, denumire: p.denumire, um: p.um || "", propus: nr(p.cantitate), lot: p.lot || "", unde: p.loc || "", iesit: !!p.data_iesire };
  };
  if (RE_PALET.test(sus)) return (await dinPalet("UPPER(p.cod) = ?", sus)) || { cod: c, fel: "necunoscut", denumire: `palet necunoscut ${sus}`, um: "", necunoscut: true };
  if (RE_LOC.test(sus)) {
    const p = await dinPalet("p.data_iesire IS NULL AND p.id IN (SELECT o.palet_id FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE l.adresa = ?)", sus);
    return p ? Object.assign(p, { cod: c }) : { eroare: `Pe locul ${sus} nu e niciun palet.` };
  }
  const m = sus.match(/^P-(\d{1,9})$/);
  const pr = await db
    .prepare(
      `SELECT id, denumire, unitate_masura FROM produse
        WHERE COALESCE(activ, 1) = 1 AND (${m ? "id = ?" : "UPPER(TRIM(COALESCE(cod, ''))) = ? OR UPPER(COALESCE(cod_generat, '')) = ?"}) ORDER BY id LIMIT 1`
    )
    .get(...(m ? [Number(m[1])] : [sus, sus]))
    .catch(() => null);
  if (pr) return { cod: c, fel: "produs", palet_id: null, produs_id: Number(pr.id), denumire: pr.denumire, um: pr.unitate_masura || "", propus: 0 };
  const lot = await dinPalet("p.data_iesire IS NULL AND UPPER(COALESCE(p.lot, '')) = ?", sus);
  if (lot) return Object.assign(lot, { cod: c, fel: "lot" });
  return { cod: c, fel: "necunoscut", palet_id: null, produs_id: null, denumire: `cod necunoscut ${c}`, um: "", propus: 0, necunoscut: true };
}

async function randuri(listaId) {
  return db.prepare("SELECT * FROM scan_liste_randuri WHERE lista_id = ? ORDER BY id").all(Number(listaId)).catch(() => []);
}
async function lista(id) {
  const l = await db.prepare("SELECT * FROM scan_liste WHERE id = ?").get(Number(id) || 0).catch(() => null);
  if (!l) return null;
  l.randuri = await randuri(l.id);
  l.ruta_text = (RUTE[l.ruta] || {}).text || l.ruta;
  return l;
}
// Lista deschisă a omului pe drumul ăsta (una singură: scanările lui se adună în ea până la „Finalizează").
async function deschisa(user, ruta) {
  const l = await db.prepare("SELECT id FROM scan_liste WHERE stare = 'deschisa' AND ruta = ? AND creat_de = ? ORDER BY id DESC LIMIT 1").get(String(ruta), nr(user && user.id)).catch(() => null);
  return l ? lista(l.id) : null;
}

async function adauga(user, ruta, { cod, cant }) {
  if (!eRuta(ruta)) return { eroare: "Alege drumul mărfii de la Livrări sau Recepții." };
  const g = await gaseste(cod);
  if (g.eroare) return g;
  const q = cantitate(cant);
  if (!(q > 0)) return { eroare: "Scrie cantitatea (un număr mai mare ca zero).", gasit: g };
  let l = await deschisa(user, ruta);
  if (!l) {
    const r = await db
      .prepare("INSERT INTO scan_liste (fel, ruta, stare, creat_de, creat_de_nume, creat_la) VALUES (?, ?, 'deschisa', ?, ?, ?) RETURNING id")
      .run(RUTE[ruta].fel, String(ruta), nr(user && user.id), (user && user.nume) || null, acum());
    l = await lista(r.lastInsertRowid);
  }
  await db
    .prepare("INSERT INTO scan_liste_randuri (lista_id, cod, fel, palet_id, produs_id, denumire, cantitate, um, lot, unde, scanat_la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(l.id, g.cod, g.fel, g.palet_id || null, g.produs_id || null, String(g.denumire || "").slice(0, 300), q, g.um || null, g.lot || null, g.unde || null, acum());
  return { ok: true, lista: await lista(l.id), rand: g, cantitate: q };
}

async function scoateRand(user, randId) {
  const r = await db.prepare("SELECT r.id, r.lista_id, l.stare, l.creat_de FROM scan_liste_randuri r JOIN scan_liste l ON l.id = r.lista_id WHERE r.id = ?").get(Number(randId) || 0).catch(() => null);
  if (!r) return { eroare: "Rândul nu mai există." };
  if (r.stare !== "deschisa") return { eroare: "Lista e finalizată; rândurile ei nu se mai schimbă." };
  if (nr(r.creat_de) !== nr(user && user.id) && !(user && user.rol === "admin")) return { eroare: "Rândul e pe lista altcuiva." };
  await db.prepare("DELETE FROM scan_liste_randuri WHERE id = ?").run(r.id);
  return { ok: true, lista_id: Number(r.lista_id) };
}

async function finalizeaza(user, listaId, observatii) {
  const l = await lista(listaId);
  if (!l) return { eroare: "Lista nu există." };
  if (l.stare !== "deschisa") return { eroare: "Lista e deja finalizată." };
  if (nr(l.creat_de) !== nr(user && user.id) && !(user && user.rol === "admin")) return { eroare: "Lista e a altcuiva." };
  if (!l.randuri.length) return { eroare: "Lista n-are niciun rând. Scanează întâi ceva." };
  await db.prepare("UPDATE scan_liste SET stare = 'finalizata', finalizat_la = ?, observatii = ? WHERE id = ?").run(acum(), String(observatii || "").trim().slice(0, 300) || null, l.id);
  console.log(`[scan-liste] lista #${l.id} (${l.ruta}) finalizată de ${(user && user.nume) || "?"}: ${l.randuri.length} rânduri`);
  return { ok: true, lista: await lista(l.id) };
}

// Bifată de cine a mișcat stocul cu metodele clasice.
async function operata(user, listaId) {
  const l = await lista(listaId);
  if (!l) return { eroare: "Lista nu există." };
  if (l.stare !== "finalizata") return { eroare: l.stare === "deschisa" ? "Lista e încă deschisă pe scaner." : "Lista e deja bifată ca operată." };
  await db.prepare("UPDATE scan_liste SET stare = 'operata', operata_la = ?, operata_de = ? WHERE id = ?").run(acum(), (user && user.nume) || null, l.id);
  return { ok: true, lista: await lista(l.id) };
}

async function toate({ stare, limita } = {}) {
  const cu = ["finalizata", "operata", "deschisa"].includes(String(stare || "")) ? String(stare) : "";
  return db
    .prepare(
      `SELECT l.*, (SELECT COUNT(*) FROM scan_liste_randuri r WHERE r.lista_id = l.id) AS nr_randuri
         FROM scan_liste l ${cu ? "WHERE l.stare = ?" : ""} ORDER BY CASE l.stare WHEN 'finalizata' THEN 0 WHEN 'deschisa' THEN 1 ELSE 2 END, l.id DESC LIMIT ?`
    )
    .all(...(cu ? [cu] : []), Math.max(1, Math.min(500, Number(limita) || 100)))
    .catch(() => []);
}
async function cateDeOperat() {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM scan_liste WHERE stare = 'finalizata'").get().catch(() => null);
  return Number((r && r.n) || 0);
}

module.exports = { RUTE, eRuta, cantitate, gaseste, lista, deschisa, adauga, scoateRand, finalizeaza, operata, toate, cateDeOperat };
