"use strict";
// Unitatea de măsură scrisă la fel peste tot, și o recepție scrisă în tone în loc de kilograme.
//
// 1. „kg" MEREU CU LITERE MICI (Vali, 18.12.2026: „adu tu la aceeași unitate de măsură, dar cu kg mereu, nu KG;
//    dacă bagă așa, să modifice automat"). „KG", „Kg" și „kg" sunt aceeași unitate, dar scrise diferit apar ca
//    trei unități în stocuri, în filtre și în rapoarte. Regula nu stă în formulare (sunt zeci de locuri în care
//    se scrie o unitate), ci în bază: orice rând care intră sau se schimbă cu „KG"/„Kg"/„ kg " se salvează „kg".
//    paza() pune regula pe fiecare tabel care are coloana `um` (și pe produse.unitate_masura) și îndreaptă ce e
//    deja scris altfel. Se poate rula la fiecare pornire.
//
// 2. RECEPȚIA SCRISĂ ÎN TONE (Vali, 18.12.2026, cu poza notei de 10.161.016 lei: „recepția e făcută pe tone în
//    loc de kg, de aici suma foarte mare, corectează tu"). REC-20261217-336, AFCO, LDPE: comanda CF-2026-0066
//    scria 2.750 „tonă" × 1.380 EUR/tonă; au venit 2.750 kg. Paletul rămas pe raft a fost corectat din pagină;
//    cel plecat în producție nu se mai poate corecta de acolo. receptieDinToneInKg() mută pe kg tot ce ține de
//    recepție și e încă pe tonă: cantitatea rămâne (e chiar numărul de kilograme), prețul pe unitate se împarte
//    la 1.000, iar costul ținut pe ieșirea paletului la fel. Ce are deja prețul pe kilogram primește doar unitatea.
const text = (v) => String(v == null ? "" : v).trim();

// Unitatea cum se salvează. Doar kilogramul are o singură scriere; restul rămân cum le-a scris omul.
function umCurata(um) {
  const t = text(um);
  return t.toLowerCase() === "kg" ? "kg" : t;
}

const SQL_PAZA = `
CREATE OR REPLACE FUNCTION um_kg_mic() RETURNS trigger AS $um$
BEGIN
  IF NEW.um IS NOT NULL AND NEW.um <> 'kg' AND LOWER(BTRIM(NEW.um)) = 'kg' THEN NEW.um := 'kg'; END IF;
  RETURN NEW;
END $um$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION unitate_masura_kg_mic() RETURNS trigger AS $um$
BEGIN
  IF NEW.unitate_masura IS NOT NULL AND NEW.unitate_masura <> 'kg' AND LOWER(BTRIM(NEW.unitate_masura)) = 'kg' THEN NEW.unitate_masura := 'kg'; END IF;
  RETURN NEW;
END $um$ LANGUAGE plpgsql;
DO $paza$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'public' AND c.data_type = 'text'
       AND (c.column_name = 'um' OR (c.table_name = 'produse' AND c.column_name = 'unitate_masura'))
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_class k ON k.oid = g.tgrelid JOIN pg_namespace n ON n.oid = k.relnamespace
                    WHERE g.tgname = 'kg_mic' AND k.relname = r.table_name AND n.nspname = 'public') THEN
      EXECUTE format('CREATE TRIGGER kg_mic BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE PROCEDURE %I()',
                     r.table_name, CASE WHEN r.column_name = 'um' THEN 'um_kg_mic' ELSE 'unitate_masura_kg_mic' END);
    END IF;
    EXECUTE format('UPDATE %I SET %I = ''kg'' WHERE %I <> ''kg'' AND LOWER(BTRIM(%I)) = ''kg''', r.table_name, r.column_name, r.column_name, r.column_name);
  END LOOP;
END $paza$;`;

async function paza(exec) {
  await exec(SQL_PAZA);
}

// Tona, cum apare scrisă în bază.
const TONA = (c) => `LOWER(BTRIM(COALESCE(${c}, ''))) IN ('tonă', 'tona', 'tone', 't', 'to')`;
// Prețul pe tonă e de ordinul miilor; pe kilogram, de ordinul unităților. Ce e sub prag are deja prețul pe kg.
const PRET_PE_TONA = 100;

async function receptieDinToneInKg(bd, numar, { cine, motiv } = {}) {
  const r = await bd.prepare("SELECT id FROM receptii WHERE numar = ?").get(text(numar));
  if (!r) return { gasita: false };
  const id = Number(r.id);
  const acum = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 16);
  const n = async (sql, ...p) => { const x = await bd.prepare(sql).run(...p); return Number((x && x.changes) || 0); };
  const rez = { gasita: true, receptie_id: id };
  // Paleții recepției încă pe tonă (pe antet sau pe vreo linie), cum sunt acum — lista se ia o dată, înainte de orice schimbare.
  const paleti = await bd
    .prepare(
      `SELECT p.id, p.um FROM ct_paleti p
        WHERE p.receptie_id = ? AND (${TONA("p.um")} OR EXISTS (SELECT 1 FROM ct_palet_linii l WHERE l.palet_id = p.id AND ${TONA("l.um")}))
        ORDER BY p.id`
    )
    .all(id);
  const ids = paleti.map((p) => Number(p.id)).filter((x) => x > 0);
  if (ids.length) {
    const lista = ids.join(",");
    // Costul ținut pe ieșire: doar al paleților care au încă prețul pe tonă.
    rez.iesiri = await n(`UPDATE ct_iesiri SET cost = cost / 1000.0 WHERE cost IS NOT NULL AND palet_id IN (SELECT id FROM ct_paleti WHERE id IN (${lista}) AND pret_unitar >= ${PRET_PE_TONA})`);
    const iesiri = `SELECT id FROM ct_iesiri WHERE palet_id IN (${lista})`;
    await n(`UPDATE ct_iesiri_linii SET pret_unitar = pret_unitar / 1000.0 WHERE ${TONA("um")} AND pret_unitar >= ${PRET_PE_TONA} AND iesire_id IN (${iesiri})`);
    rez.iesiri_linii = await n(`UPDATE ct_iesiri_linii SET um = 'kg' WHERE ${TONA("um")} AND iesire_id IN (${iesiri})`);
    await n(`UPDATE ct_palet_linii SET pret_unitar = pret_unitar / 1000.0 WHERE ${TONA("um")} AND pret_unitar >= ${PRET_PE_TONA} AND palet_id IN (${lista})`);
    rez.palet_linii = await n(`UPDATE ct_palet_linii SET um = 'kg' WHERE ${TONA("um")} AND palet_id IN (${lista})`);
    await n(`UPDATE ct_paleti SET pret_unitar = pret_unitar / 1000.0 WHERE id IN (${lista}) AND pret_unitar >= ${PRET_PE_TONA}`);
    rez.paleti = await n(`UPDATE ct_paleti SET um = 'kg' WHERE id IN (${lista}) AND ${TONA("um")}`);
  }
  // Comanda la furnizor de pe care a venit recepția (liniile legate), apoi rândurile recepției.
  // Linia comenzii e cea legată de rândul recepției; unde legătura lipsește, linia aceluiași produs de pe comanda recepției.
  const liniiComanda = `SELECT cl.id FROM comenzi_furnizor_linii cl
     WHERE cl.id IN (SELECT comanda_furnizor_linie_id FROM receptii_linii WHERE receptie_id = ${id} AND comanda_furnizor_linie_id IS NOT NULL)
        OR (cl.comanda_id = (SELECT comanda_furnizor_id FROM receptii WHERE id = ${id})
            AND cl.produs_id IN (SELECT produs_id FROM receptii_linii WHERE receptie_id = ${id} AND produs_id IS NOT NULL AND ${TONA("um")}))`;
  const idsComanda = (await bd.prepare(liniiComanda).all()).map((x) => Number(x.id)).filter((x) => x > 0);
  if (idsComanda.length) {
    await n(`UPDATE comenzi_furnizor_linii SET pret_unitar = pret_unitar / 1000.0 WHERE ${TONA("um")} AND pret_unitar >= ${PRET_PE_TONA} AND id IN (${idsComanda.join(",")})`);
    rez.comanda_linii = await n(`UPDATE comenzi_furnizor_linii SET um = 'kg' WHERE ${TONA("um")} AND id IN (${idsComanda.join(",")})`);
  }
  await n(`UPDATE receptii_linii SET pret_unitar = pret_unitar / 1000.0 WHERE receptie_id = ? AND ${TONA("um")} AND pret_unitar >= ${PRET_PE_TONA}`, id);
  rez.receptie_linii = await n(`UPDATE receptii_linii SET um = 'kg' WHERE receptie_id = ? AND ${TONA("um")}`, id);
  // Urma pe paleți: rămâne scris, ca la orice corectare făcută din pagină.
  for (const p of paleti) {
    await bd
      .prepare("INSERT INTO ct_palet_corectii (palet_id, camp, vechi, nou, motiv, creat_de, creat_la) VALUES (?, 'um', ?, 'kg', ?, ?, ?)")
      .run(Number(p.id), text(p.um) || "tonă", text(motiv).slice(0, 300) || "recepția a fost scrisă în tone în loc de kilograme; prețul pe unitate împărțit la 1.000", text(cine) || "ERP", acum)
      .catch(() => null);
  }
  return rez;
}

module.exports = { umCurata, paza, SQL_PAZA, receptieDinToneInKg };
