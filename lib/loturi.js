"use strict";
// LOTURI (Vali, 10.12.2026): „Identifică fiecare intrare de marfă cu un lot.
// Pentru intrări, ieșiri etc. în producție sau livrări de materii prime
// folosește FIFO și ia prețurile de acolo. […] ține minte ce lot ai folosit la
// ce comandă."
//
// Lotul unei intrări e PALETUL: are data intrării, prețul de intrare și, de
// acum, mereu un număr de lot. Unde omul nu scrie lotul furnizorului, paletul
// primește unul singur: L<AALLZZ>-<id palet>. Fiecare ieșire (ct_iesiri) ține
// paletul, deci lotul și prețul lui, plus unde s-a dus: comanda de client
// (comanda_id) sau comanda de producție (comanda_productie_id).
const db = require("./db");

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const SQL_LOT = "'L' || SUBSTR(REPLACE(COALESCE(data_intrare, ''), '-', ''), 3, 6) || '-' || id";

// Paletul fără lot primește unul; liniile lui fără lot îl iau pe al paletului.
async function asigura(paletId) {
  const id = Number(paletId) || 0;
  if (!id) return null;
  await db.prepare(`UPDATE ct_paleti SET lot = ${SQL_LOT} WHERE id = ? AND (lot IS NULL OR TRIM(lot) = '')`).run(id).catch((e) => console.error("[loturi] paletul:", e.message));
  await db
    .prepare("UPDATE ct_palet_linii SET lot = (SELECT p.lot FROM ct_paleti p WHERE p.id = ct_palet_linii.palet_id) WHERE palet_id = ? AND (lot IS NULL OR TRIM(lot) = '')")
    .run(id)
    .catch((e) => console.error("[loturi] liniile:", e.message));
  const r = await db.prepare("SELECT lot FROM ct_paleti WHERE id = ?").get(id).catch(() => null);
  return r ? r.lot : null;
}

// Toți paleții rămași fără lot, la pornire (lib/db.js). Se poate chema oricând.
async function asiguraToate(bd) {
  const d = bd || db;
  const a = await d.prepare(`UPDATE ct_paleti SET lot = ${SQL_LOT} WHERE lot IS NULL OR TRIM(lot) = ''`).run();
  const b = await d
    .prepare("UPDATE ct_palet_linii SET lot = (SELECT p.lot FROM ct_paleti p WHERE p.id = ct_palet_linii.palet_id) WHERE lot IS NULL OR TRIM(lot) = ''")
    .run();
  return { paleti: (a && a.changes) || 0, linii: (b && b.changes) || 0 };
}

// Comenzile de producție în lucru, pentru ieșirea spre producție.
function productiiDeschise() {
  return db
    .prepare(
      `SELECT cp.id, cp.numar, cp.tip_produs, COALESCE(p.nume, NULLIF(TRIM(cp.client_text), ''), '') AS client
         FROM comenzi_productie cp LEFT JOIN parteneri p ON p.id = cp.partener_id
        WHERE cp.status NOT IN ('anulata', 'finalizata') ORDER BY cp.id DESC LIMIT 200`
    )
    .all()
    .catch(() => []);
}

// Câmpul „pentru ce comandă de producție", de pus în formularele de ieșire.
// Se vede doar când destinația aleasă e „Producție".
async function campProductie(aleasa, clasa) {
  const lista = await productiiDeschise();
  if (!lista.length) return "";
  return `<label class="${esc(clasa || "field")}" data-camp-productie hidden>Pentru comanda de producție
      <select name="comanda_productie_id"><option value="">— alege comanda de producție —</option>
        ${lista.map((c) => `<option value="${c.id}"${Number(aleasa) === Number(c.id) ? " selected" : ""}>${esc(c.numar || "#" + c.id)} · ${esc(String(c.tip_produs || "").slice(0, 70))}${c.client ? " · " + esc(c.client) : ""}</option>`).join("")}
      </select>
      <span class="mic" style="display:block;color:var(--text-muted);font-weight:400">Așa rămâne scris ce lot și la ce preț a intrat în comanda asta, iar costul produsului făcut se calculează din ele.</span></label>
    <script>
      (function () {
        var camp = document.currentScript.previousElementSibling;
        var f = camp && camp.closest("form");
        if (!f) return;
        function vezi() { var r = f.querySelector('input[name="destinatie"]:checked'); camp.hidden = !(r && r.value === "productie"); }
        f.addEventListener("change", vezi); vezi();
      })();
    </script>`;
}

// După o ieșire spre producție: leagă ieșirile de comanda de producție aleasă.
async function leagaDeProductie(iesiri, comandaProductieId) {
  const cp = Number(comandaProductieId) || 0;
  const ids = (iesiri || []).map((x) => Number(x)).filter(Boolean);
  if (!cp || !ids.length) return 0;
  const are = await db.prepare("SELECT id FROM comenzi_productie WHERE id = ?").get(cp).catch(() => null);
  if (!are) return 0;
  const r = await db.prepare(`UPDATE ct_iesiri SET comanda_productie_id = ? WHERE destinatie = 'productie' AND id IN (${ids.map(() => "?").join(",")})`).run(cp, ...ids);
  return (r && r.changes) || 0;
}

module.exports = { SQL_LOT, asigura, asiguraToate, productiiDeschise, campProductie, leagaDeProductie };
