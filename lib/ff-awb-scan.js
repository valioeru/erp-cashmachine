"use strict";
// AWB-URILE SCANATE LA PLECAREA DIN FULFILLMENT
//
// Vali, 19.12.2026: „La fulfillment livrări se scanează AWB-urile și se asociază cu cele sosite de la
// Sameday, astfel încât să știm ce s-a făcut și ce nu în orice moment."
//
// CE SE SCANEAZĂ. Codul de pe etichetă e AWB-ul coletului: expediția + trei cifre, numărul coletului
// (lib/db.js, la consumabile_awb). Expedițiile venite de la Sameday sunt ținute fără cele trei cifre,
// cu „colete" = din câte bucăți e făcută. Deci un cod scanat se leagă de expediția lui tăind ultimele
// trei cifre, iar expediția e „făcută" când i s-au scanat toate coletele. Un cod scanat a doua oară
// nu se numără de două ori.
//
// CE SCHIMBĂ. Fiecare scanare e un rând în ff_awb_scanari. Când expediția e completă, starea ei din
// fulfillment (ff_stare) trece pe „pregatita" — „ambalată și scanată, gata de curier" — cu ora și omul.
// O expediție deja livrată sau anulată nu e dată înapoi. Stocul nu se atinge de aici.
const db = require("./db");

const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const curat = (v) => String(v == null ? "" : v).replace(/\s+/g, "").toUpperCase().slice(0, 60);

// Expediția unui cod scanat: codul întreg (expediție scanată fără numărul coletului) sau fără ultimele trei cifre.
async function expeditia(cod) {
  const c = curat(cod);
  if (c.length < 6) return null;
  const scurt = c.length > 3 ? c.slice(0, -3) : c;
  const r = await db
    .prepare(
      `SELECT a.id, a.awb, a.colete, a.fisier, z.data AS zi, COALESCE(cl.nume, '') AS client, COALESCE(cl.oras, '') AS oras
         FROM consumabile_awb a JOIN consumabile_zile z ON z.id = a.zi_id LEFT JOIN consumabile_clienti cl ON cl.id = a.client_id
        WHERE UPPER(a.awb) IN (?, ?) ORDER BY CASE WHEN UPPER(a.awb) = ? THEN 0 ELSE 1 END LIMIT 1`
    )
    .get(scurt, c, scurt)
    .catch(() => null);
  if (!r) return null;
  const intreg = String(r.awb).toUpperCase() === c;
  return { id: Number(r.id), awb: r.awb, colete: Math.max(1, Number(r.colete) || 1), zi: String(r.zi || "").slice(0, 10), client: r.client, oras: r.oras, fisier: r.fisier || "", colet: intreg ? "tot" : c.slice(-3) };
}

async function scanate(awb) {
  const r = await db.prepare("SELECT colet, scanat_la FROM ff_awb_scanari WHERE awb = ? ORDER BY scanat_la").all(String(awb)).catch(() => []);
  return r;
}
// Câte colete sunt făcute: eticheta expediției scanată întreagă („tot") le acoperă pe toate.
const cateFacute = (rand, colete) => (rand.some((x) => x.colet === "tot") ? colete : Math.min(colete, rand.filter((x) => x.colet !== "tot").length));

// O scanare. Întoarce { ok, mesaj, complet } sau { eroare }.
async function scaneaza(cod, user) {
  const c = curat(cod);
  if (!c) return { eroare: "N-am primit niciun AWB." };
  const e = await expeditia(c);
  if (!e) {
    // AWB necunoscut încă: ziua lui poate fi importată doar din comenzile Sameday (CMD-…), fără etichete.
    // Scanarea se ține minte pe expediția ei; când se importă etichetele, se leagă singură (aceeași cheie).
    if (!/^[A-Z0-9]{10,40}$/.test(c)) return { eroare: `„${c}” nu arată a AWB. Scanează codul de bare de pe eticheta coletului.` };
    const cuColet = c.length > 11 && /\d{3}$/.test(c);
    const exp = cuColet ? c.slice(0, -3) : c;
    const r = await db
      .prepare("INSERT INTO ff_awb_scanari (awb, colet, cod, scanat_la, scanat_de, scanat_de_nume) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (awb, colet) DO NOTHING RETURNING id")
      .run(exp, cuColet ? c.slice(-3) : "tot", c, acum(), (user && Number(user.id)) || null, (user && user.nume) || null);
    const nou = Boolean(r && r.lastInsertRowid);
    return { ok: true, repetat: !nou, nelegat: true, mesaj: nou ? `AWB ${c} scanat și ținut minte, dar încă nelegat de o comandă: etichetele zilei lui nu sunt importate.` : `${c} era deja scanat (nelegat de o comandă).` };
  }
  const inainte = await scanate(e.awb);
  const deja = inainte.find((x) => x.colet === e.colet);
  if (deja) return { ok: true, repetat: true, expeditie: e, facute: cateFacute(inainte, e.colete), mesaj: `${c} era deja scanat (${String(deja.scanat_la).slice(11, 16)} UTC). ${e.client || "Expediția"}: ${cateFacute(inainte, e.colete)} din ${e.colete} colete.` };
  await db
    .prepare("INSERT INTO ff_awb_scanari (awb, colet, cod, scanat_la, scanat_de, scanat_de_nume) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (awb, colet) DO NOTHING")
    .run(e.awb, e.colet, c, acum(), (user && Number(user.id)) || null, (user && user.nume) || null);
  const dupa = await scanate(e.awb);
  const facute = cateFacute(dupa, e.colete);
  const complet = facute >= e.colete;
  if (complet) {
    // Starea din fulfillment. Dacă omul nu mai e în tabelul de utilizatori (cont șters), starea se scrie fără el.
    const cine = (user && Number(user.id)) || null;
    const scrie = async (uid) => {
      const s = await db.prepare("SELECT stare FROM ff_stare WHERE awb = ?").get(e.awb);
      if (!s) await db.prepare("INSERT INTO ff_stare (awb, zi, stare, scanat_la, scanat_de, actualizat_la) VALUES (?, ?, 'pregatita', ?, ?, ?)").run(e.awb, e.zi || acum().slice(0, 10), acum(), uid, acum());
      else if (!["livrata", "anulata"].includes(String(s.stare))) await db.prepare("UPDATE ff_stare SET stare = 'pregatita', scanat_la = ?, scanat_de = ?, actualizat_la = ? WHERE awb = ?").run(acum(), uid, acum(), e.awb);
    };
    await scrie(cine).catch(() => scrie(null)).catch((er) => console.error("[ff-awb] starea expediției " + e.awb + ":", er.message));
  }
  return { ok: true, expeditie: e, facute, complet, mesaj: `${e.client || "AWB " + e.awb}${e.oras ? " (" + e.oras + ")" : ""}: colet ${facute} din ${e.colete}${complet ? " — expediția e completă." : `, mai ${e.colete - facute === 1 ? "e unul" : "sunt " + (e.colete - facute)}.`}` };
}

// Ziua de lucru: expedițiile ei, cu ce s-a scanat din fiecare. `zi` gol = ultima zi importată.
async function ziua(zi) {
  let z = /^\d{4}-\d{2}-\d{2}$/.test(String(zi || "")) ? String(zi) : "";
  if (!z) {
    const u = await db.prepare("SELECT MAX(z.data) AS d FROM consumabile_zile z WHERE EXISTS (SELECT 1 FROM consumabile_awb a WHERE a.zi_id = z.id)").get().catch(() => null);
    z = u && u.d ? String(u.d).slice(0, 10) : "";
  }
  if (!z) return { zi: "", expeditii: [], zile: [] };
  const r = await db
    .prepare(
      `SELECT a.awb, a.colete, a.fisier, COALESCE(cl.nume, '') AS client, COALESCE(cl.oras, '') AS oras, s.stare,
              (SELECT COUNT(*) FROM ff_awb_scanari x WHERE x.awb = a.awb AND x.colet <> 'tot') AS scanate,
              (SELECT COUNT(*) FROM ff_awb_scanari x WHERE x.awb = a.awb AND x.colet = 'tot') AS intreg,
              (SELECT MAX(x.scanat_la) FROM ff_awb_scanari x WHERE x.awb = a.awb) AS ultima
         FROM consumabile_awb a JOIN consumabile_zile z ON z.id = a.zi_id
         LEFT JOIN consumabile_clienti cl ON cl.id = a.client_id LEFT JOIN ff_stare s ON s.awb = a.awb
        WHERE SUBSTR(z.data, 1, 10) = ? ORDER BY cl.nume, a.awb`
    )
    .all(z)
    .catch(() => []);
  const expeditii = r.map((x) => {
    const colete = Math.max(1, Number(x.colete) || 1);
    const facute = Number(x.intreg) > 0 ? colete : Math.min(colete, Number(x.scanate) || 0);
    return { awb: x.awb, colete, facute, complet: facute >= colete, client: x.client, oras: x.oras, fisier: x.fisier || "", stare: x.stare || "", ultima: x.ultima || "" };
  });
  const zile = (await db.prepare("SELECT DISTINCT SUBSTR(z.data, 1, 10) AS d FROM consumabile_zile z WHERE EXISTS (SELECT 1 FROM consumabile_awb a WHERE a.zi_id = z.id) ORDER BY 1 DESC LIMIT 7").all().catch(() => [])).map((x) => x.d);
  return { zi: z, expeditii, zile };
}

// Scanările de azi care nu se leagă (încă) de nicio expediție importată.
async function nelegate() {
  return db
    .prepare(
      `SELECT x.awb, x.colet, x.cod, x.scanat_la, x.scanat_de_nume FROM ff_awb_scanari x
        WHERE SUBSTR(x.scanat_la, 1, 10) >= ? AND NOT EXISTS (SELECT 1 FROM consumabile_awb a WHERE UPPER(a.awb) = UPPER(x.awb))
        ORDER BY x.scanat_la DESC LIMIT 200`
    )
    .all(new Date(Date.now() - 36 * 3600000).toISOString().slice(0, 10))
    .catch(() => []);
}

// O scanare greșită se poate scoate (expediția redevine nefăcută; starea „pregatita" pusă de scanare se ia înapoi).
async function scoate(awb, user) {
  const a = String(awb || "");
  const n = await db.prepare("DELETE FROM ff_awb_scanari WHERE awb = ?").run(a).catch(() => ({ changes: 0 }));
  await db.prepare("UPDATE ff_stare SET stare = 'noua', scanat_la = NULL, scanat_de = NULL, actualizat_la = ? WHERE awb = ? AND stare = 'pregatita'").run(acum(), a).catch(() => null);
  console.log(`[ff-awb] scanările expediției ${a} scoase de ${(user && user.nume) || "?"} (${n.changes || 0})`);
  return { ok: true, scoase: n.changes || 0 };
}

module.exports = { curat, expeditia, scaneaza, ziua, scoate, cateFacute, nelegate };
