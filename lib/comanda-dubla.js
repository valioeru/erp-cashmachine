"use strict";
// Aceeași comandă introdusă de două ori (Vali, 21.12.2026): înainte de salvare se caută o comandă
// a aceluiași client, cu exact aceleași produse și cantități, neanulată, din ultimele ZILE zile.
// Dacă există, omul e întrebat într-un pop-up — i se spune când și de cine a fost introdusă —
// și comanda nouă se salvează doar după ce confirmă.
const db = require("./db");
const ZILE = 30;

// „12:5|40:100" — produsele cu cantitatea adunată, în ordinea id-ului.
function amprenta(linii) {
  const pe = new Map();
  for (const l of linii || []) {
    const id = parseInt(l.produs_id, 10);
    const c = Number(String(l.cantitate == null ? "" : l.cantitate).replace(",", "."));
    if (!id || !(c > 0)) continue;
    pe.set(id, (pe.get(id) || 0) + c);
  }
  return [...pe.entries()].sort((a, b) => a[0] - b[0]).map(([id, c]) => `${id}:${Math.round(c * 1000) / 1000}`).join("|");
}

async function gaseste(partenerId, linii) {
  const a = amprenta(linii);
  const id = parseInt(partenerId, 10);
  if (!a || !id) return null;
  const de = new Date(Date.now() - ZILE * 86400000).toISOString().slice(0, 10);
  const comenzi = await db
    .prepare(
      `SELECT c.id, c.numar, c.data, c.status,
              COALESCE(u.nume, a.nume, '') AS de
         FROM comenzi c
         LEFT JOIN utilizatori u ON u.id = c.creata_de
         LEFT JOIN utilizatori a ON a.id = c.agent_id
        WHERE c.partener_id = ? AND c.status <> 'anulata' AND c.data >= ?
        ORDER BY c.id DESC LIMIT 60`
    )
    .all(id, de);
  for (const c of comenzi) {
    const l = await db.prepare("SELECT produs_id, cantitate FROM comenzi_linii WHERE comanda_id = ?").all(c.id);
    if (amprenta(l) === a) return { id: Number(c.id), numar: c.numar || "", data: String(c.data || ""), de: c.de || "", status: c.status };
  }
  return null;
}

module.exports = { gaseste, amprenta, ZILE };
