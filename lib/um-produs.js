"use strict";
// Unitatea de măsură vine din fișa produsului (Vali, 23.12.2026: „unitatea de
// măsură de la Produse trebuie să apară by default la comenzi clienți, comenzi
// către furnizori, stoc. Dacă se dorește schimbarea unității de măsură, să se
// poată face doar din Produse").
//
// REGULA, aceeași peste tot:
//   • linia are produs din nomenclator, iar produsul are unitate → unitatea
//     liniei e a produsului, orice ar veni din formular;
//   • linia EXISTA deja pe document cu același produs → își păstrează unitatea
//     cu care a fost scrisă (cantitatea ei a fost gândită în unitatea aceea;
//     schimbarea unității pe produs nu rescrie documentele vechi);
//   • marfă scrisă liber, fără produs, sau produs fără unitate în fișă →
//     rămâne ce a scris omul.
const db = () => require("./db");
const text = (v) => String(v == null ? "" : v).trim();
const nr = (v) => Number(v) || 0;

async function aleProduselor(ids) {
  const curate = [...new Set((ids || []).map(nr).filter((x) => x > 0))];
  const m = new Map();
  if (!curate.length) return m;
  const r = await db().prepare(`SELECT id, unitate_masura FROM produse WHERE id IN (${curate.map(() => "?").join(",")})`).all(...curate).catch(() => []);
  for (const p of r) if (text(p.unitate_masura)) m.set(Number(p.id), text(p.unitate_masura));
  return m;
}
async function aProdusului(id) {
  return (await aleProduselor([id])).get(nr(id)) || "";
}

// Liste paralele din formular (produs_id[], um[]). `pastrate` = Map(produs_id →
// unitatea cu care produsul e deja scris pe documentul ăsta).
async function peListe(produsIds, postate, pastrate) {
  const ale = await aleProduselor(produsIds);
  return (produsIds || []).map((id, i) => {
    const p = nr(id);
    const veche = pastrate && p ? text(pastrate.get(p)) : "";
    return veche || ale.get(p) || text((postate || [])[i]);
  });
}

// Linii ca obiecte { id?, produs_id, um }. `vechi` = Map(id linie → { produs_id, um }).
async function peLinii(linii, vechi) {
  const ale = await aleProduselor((linii || []).map((l) => l.produs_id));
  for (const l of linii || []) {
    const p = nr(l.produs_id);
    if (!p) continue;
    const v = vechi && l.id ? vechi.get(Number(l.id)) : null;
    if (v && nr(v.produs_id) === p && text(v.um)) { l.um = text(v.um); continue; }
    if (ale.get(p)) l.um = ale.get(p);
  }
  return linii;
}

module.exports = { aleProduselor, aProdusului, peListe, peLinii };
