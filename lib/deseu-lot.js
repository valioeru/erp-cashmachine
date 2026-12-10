"use strict";
// DEȘEUL (scrap) CA LOT (Vali, 10.12.2026): „Scrap-ul rezultat la fiecare
// utilaj: să se ceară preț pe el și să ia și el număr de lot, cu preț cu tot,
// și apoi să intre în noi rețete cu acel lot/preț, tot FIFO."
//
// La închiderea unei etape cu deșeu, omul scrie cât a rezultat, în ce unitate
// și la ce preț. Deșeul intră în depozit ca un palet nou — lot D<AALLZZ>-<comanda
// de producție>-<etapa>-<tura> —, cu prețul scris, categoria „materie primă" și
// fără loc pe raft (apare la Intrare marfă, la paleții de așezat). De acolo se
// scoate ca orice materie, FIFO, cu lotul și prețul lui. Valoarea deșeului
// recuperat se scade din costul lotului rezultat (lib/cost-loturi.js).
const db = require("./db");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const aziRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 10);
const UM = ["kg", "buc", "m", "rola", "t"];

// Produsele sub care poate intra deșeul: cele numite deșeu/scrap/regranulat/
// măcinătură/reciclat, plus materia primă a comenzii.
async function produse(cp) {
  const r = await db
    .prepare(
      `SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, unitate_masura AS um FROM produse
        WHERE COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL
          AND (denumire ILIKE '%deșeu%' OR denumire ILIKE '%deseu%' OR denumire ILIKE '%scrap%' OR denumire ILIKE '%regranul%' OR denumire ILIKE '%măcin%' OR denumire ILIKE '%macinat%' OR denumire ILIKE '%reciclat%' OR id = ?)
        ORDER BY denumire LIMIT 60`
    )
    .all(Number(cp && cp.materie_produs_id) || 0)
    .catch(() => []);
  return r;
}

// Câmpurile din formularul de închidere a etapei (grupul „cu evenimente").
async function campuri(cp) {
  const lista = await produse(cp);
  return `<div class="et-rand" data-deseu-lot>
      <label class="et-camp">Unitatea deșeului<select name="deseu_um" style="width:120px">${UM.map((u) => `<option value="${u}">${u}</option>`).join("")}</select></label>
      <label class="et-camp">Prețul deșeului (lei pe unitate)<input name="deseu_pret" inputmode="decimal" autocomplete="off" style="width:180px" placeholder="obligatoriu dacă e deșeu"></label>
      ${lista.length ? `<label class="et-camp">Intră în stoc ca<select name="deseu_produs_id" style="max-width:320px"><option value="">— deșeu, fără produs din nomenclator —</option>${lista.map((p) => `<option value="${p.id}">${esc(p.cod ? p.cod + " · " : "")}${esc(p.denumire)}</option>`).join("")}</select></label>` : ""}
    </div>
    <p class="mic" style="margin:0 0 6px">Deșeul intră în depozit ca lot nou, cu prețul scris aici, și se poate folosi mai departe ca materie. Ca să intre într-o rețetă, alege-i produsul.</p>`;
}

// Verifică ce s-a scris despre deșeu. { ok, pret, um, produsId } sau { ok:false, eroare }.
async function citeste(corp, cantitate) {
  if (!(cantitate > 0)) return { ok: true, pret: null, um: null, produsId: null };
  const b = corp || {};
  const pret = nr(b.deseu_pret);
  if (String(b.deseu_pret == null ? "" : b.deseu_pret).trim() === "" || Number.isNaN(pret) || pret < 0) return { ok: false, eroare: "Scrie prețul deșeului (lei pe unitate). Dacă nu valorează nimic, scrie 0." };
  if (pret > 100000) return { ok: false, eroare: "Prețul deșeului e prea mare; verifică-l." };
  const um = UM.includes(String(b.deseu_um || "")) ? String(b.deseu_um) : "kg";
  let produsId = Number(b.deseu_produs_id) || null;
  if (produsId && !(await db.prepare("SELECT id FROM produse WHERE id = ?").get(produsId).catch(() => null))) produsId = null;
  return { ok: true, pret, um, produsId };
}

// Face paletul-lot al deșeului și îl leagă de tura închisă.
async function creeaza({ cp, etapa, turaId, cantitate, deseu, user }) {
  if (!(cantitate > 0) || !deseu || deseu.pret === null) return null;
  const azi = aziRo();
  const pr = deseu.produsId ? await db.prepare("SELECT denumire FROM produse WHERE id = ?").get(deseu.produsId).catch(() => null) : null;
  const text = pr ? pr.denumire : `Deșeu ${etapa.operatie || "etapa " + etapa.pas_nr} — ${cp.tip_produs || cp.numar || ""}`.replace(/\s+/g, " ").trim().slice(0, 200);
  const lot = `D${azi.replace(/-/g, "").slice(2)}-${cp.id}-${etapa.pas_nr}-${turaId}`;
  const sursa = `deșeu din producție, comanda ${cp.numar || "#" + cp.id}, etapa ${etapa.pas_nr} (preț scris la închidere)`;
  const r = await db
    .prepare(
      `INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, lot, categorie, data_intrare, observatii, creat_de, pret_unitar, pret_sursa)
       VALUES ('', ?, ?, ?, ?, ?, ?, 'materie primă', ?, ?, ?, ?, ?) RETURNING id`
    )
    .get(deseu.produsId, text, cantitate, cantitate, deseu.um, lot, azi, `deșeu de la ${etapa.operatie || "etapa " + etapa.pas_nr}${etapa.utilaj ? ", " + etapa.utilaj : ""}, comanda de producție ${cp.numar || "#" + cp.id}`.slice(0, 300), (user && user.nume) || null, deseu.pret, sursa);
  const id = Number(r.id);
  await db.prepare("UPDATE ct_paleti SET cod = ? WHERE id = ?").run(`CT${azi.replace(/-/g, "").slice(2)}-${String(id).padStart(4, "0")}`, id);
  await db.prepare("INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar, pret_sursa) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, deseu.produsId, text, cantitate, deseu.um, lot, deseu.pret, sursa);
  await db.prepare("UPDATE productie_etape_lucru SET deseu_pret = ?, deseu_um = ?, deseu_produs_id = ?, deseu_palet_id = ? WHERE id = ?").run(deseu.pret, deseu.um, deseu.produsId, id, turaId);
  console.log(`[deseu-lot] ${cantitate} ${deseu.um} la ${deseu.pret} lei, lot ${lot}, comanda de producție ${cp.numar || cp.id}`);
  return { paletId: id, lot };
}

// Valoarea deșeului recuperat dintr-o comandă de producție (se scade din costul lotului rezultat).
async function valoare(cpId) {
  const r = await db
    .prepare(
      `SELECT t.id, t.pas_nr, t.operatie, t.cantitate_deseu, t.deseu_pret, t.deseu_um, t.deseu_palet_id, p.cod AS palet, p.lot
         FROM productie_etape_lucru t LEFT JOIN ct_paleti p ON p.id = t.deseu_palet_id
        WHERE t.comanda_productie_id = ? AND t.deseu_palet_id IS NOT NULL AND COALESCE(t.cantitate_deseu, 0) > 0 ORDER BY t.id`
    )
    .all(Number(cpId) || 0)
    .catch(() => []);
  const randuri = r.map((x) => ({ pas_nr: Number(x.pas_nr), operatie: x.operatie, cantitate: Number(x.cantitate_deseu) || 0, um: x.deseu_um || "", pret: Number(x.deseu_pret) || 0, palet_id: Number(x.deseu_palet_id), palet: x.palet, lot: x.lot, valoare: Math.round((Number(x.cantitate_deseu) || 0) * (Number(x.deseu_pret) || 0) * 100) / 100 }));
  return { randuri, total: Math.round(randuri.reduce((s, x) => s + x.valoare, 0) * 100) / 100 };
}

module.exports = { UM, produse, campuri, citeste, creeaza, valoare };
