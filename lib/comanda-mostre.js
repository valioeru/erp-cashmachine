"use strict";
// Comenzile de MOSTRE (Vali, 09.12.2026): „Comenzile de mostre nu se
// facturează; să poată fi scoase pe bon de consum automat, fără factură, dar cu
// aviz." · „Ce trimitem și iese pe aviz iese din stoc normal."
//
// E de mostre comanda cu `comenzi.mostre = 1` (bifa de pe formular). Pentru ea:
//   • nu se facturează și nu primește proformă;
//   • marfa iese din depozit ca la orice comandă — de pe paleți, cu aviz de
//     însoțire —, deci stocul scade normal;
//   • ieșirea se scrie singură și ca bon de consum (ct_iesiri.consum_motiv /
//     consum_solicitant): „Mostre pentru <client> — comanda <nr>", cerute de
//     agentul comenzii. Apare în Depozit → Consum intern, lângă celelalte;
//   • după livrare nu apare „nefacturată", ci „mostre".
const db = require("./db");

const REFUZ = "Comanda e de mostre: nu se facturează și nu primește proformă. Marfa iese din depozit cu aviz, pe bon de consum.";

function eMostre(c) {
  return Boolean(c && Number(c.mostre) === 1);
}

// După salvarea comenzii. Fără câmpul bifei (pagină veche, comandă făcută de
// ERP) nu se atinge nimic. O comandă deja facturată nu devine de mostre.
async function marcheaza(comandaId, corp) {
  const b = corp || {};
  if (b.mostre_camp === undefined) return null;
  const id = Number(comandaId) || 0;
  const c = id ? await db.prepare("SELECT id, factura_id, facturata_la FROM comenzi WHERE id = ?").get(id).catch(() => null) : null;
  if (!c) return null;
  const vrea = String(b.mostre || "") === "1";
  if (vrea && (c.factura_id || c.facturata_la)) return false;
  await db.prepare("UPDATE comenzi SET mostre = ? WHERE id = ?").run(vrea ? 1 : 0, id);
  return vrea;
}

// Ieșirile din depozit făcute pe o comandă de mostre devin bonuri de consum.
// Se cheamă după fiecare ieșire pe comandă (lib/iesit-comanda.js, dupaIesire).
async function bonDeConsum(comandaId) {
  const c = await db
    .prepare(
      `SELECT c.id, c.numar, c.mostre, p.nume AS client, u.nume AS agent
         FROM comenzi c LEFT JOIN parteneri p ON p.id = c.partener_id LEFT JOIN utilizatori u ON u.id = c.agent_id
        WHERE c.id = ?`
    )
    .get(Number(comandaId))
    .catch(() => null);
  if (!eMostre(c)) return 0;
  const motiv = `Mostre pentru ${c.client || "client"} — comanda ${c.numar || "#" + c.id}`.slice(0, 300);
  const r = await db
    .prepare("UPDATE ct_iesiri SET consum_motiv = ?, consum_solicitant = ? WHERE comanda_id = ? AND destinatie = 'comanda' AND consum_motiv IS NULL")
    .run(motiv, String(c.agent || "vânzări").slice(0, 120), c.id);
  return (r && r.changes) || 0;
}

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function bloc(valori) {
  const bifat = String((valori || {}).mostre || "") === "1";
  return `<fieldset class="field" data-comanda-mostre style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
      <legend style="font-size:13px;padding:0 4px">Comandă de mostre</legend>
      <input type="hidden" name="mostre_camp" value="1">
      <label style="display:flex;align-items:center;gap:8px;font-weight:400">
        <input type="checkbox" name="mostre" value="1"${bifat ? " checked" : ""} style="width:auto">
        Sunt mostre: nu se facturează. Marfa iese din depozit cu aviz, pe bon de consum.
      </label>
    </fieldset>`;
}

function banner(c) {
  if (!eMostre(c)) return "";
  return `<div class="flash" data-comanda-de-mostre style="margin:10px 0"><strong>Comandă de mostre.</strong> Nu se facturează. Marfa iese din depozit ca la orice comandă, cu aviz de însoțire, iar ieșirea se scrie ca bon de consum.</div>`;
}

module.exports = { REFUZ, eMostre, marcheaza, bonDeConsum, bloc, banner };
