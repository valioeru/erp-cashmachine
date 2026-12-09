"use strict";
// Ce a ieșit din depozit pentru o comandă — și, de aici, ce se poate factura.
//
// CE A CERUT VALI, 02.12.2026:
//   „Nu se poate factura nimic până nu iese marfa din depozit."
//   „Când marfa e scoasă din depozit pentru o comandă, cantitățile respective
//    sunt facturabile și apar ca gata de livrare."
//   „Orice factură scade stocul din ERP pe produsul respectiv."
//
// CUM SE LEAGĂ. Stocul din ERP e CT-Park: scade când marfa iese de pe palet
// (Depozit CT-Park → Ieșire, sau cu scanerul), nu când se scrie factura. Ca
// „orice factură să scadă stocul" fără să-l scadă de două ori, regula e
// întoarsă: factura se poate face DOAR pentru marfa deja scoasă din depozit
// PE COMANDA EI. Atunci fiecare bucată facturată a ieșit o dată, la ieșire.
//
//   ieșit      = ce s-a scos din CT-Park cu destinația „comandă", pe comanda asta
//   facturat   = comenzi_linii.cantitate_livrata (o mărește facturarea)
//   facturabil = min(comandat, ieșit) − facturat
//
// CE NU CERE IEȘIRE:
//   • produsul care n-a stat niciodată pe un palet în CT-Park (transport,
//     servicii, taxe) — n-are de unde ieși. Atât.
//
// FĂRĂ SCUTIRI (Vali, 04.12.2026: „nu mai lăsa să se factureze marfa nescoasă
// din depozit"). Până atunci treceau fără ieșire două feluri de facturi, iar
// marfa lor rămânea pe paleți în CT-Park deși fusese facturată:
//   • comanda de dinainte de regulă care era deja gata de livrare, plecată
//     sau livrată. Acum cere și ea ieșirea; ca să se poată scrie, comanda
//     livrată și încă nefacturată apare în lista de la ieșire
//     (modules/ct-park.js, comenziDeschise);
//   • factura fără comandă (Facturare → Factură nouă), care se emitea direct.
//     Acum, dacă are pe ea marfă de depozit, nu se emite și nu se validează:
//     marfa se facturează din comanda ei, după ieșire (`deStocFaraComanda`).
//
// UNITĂȚI. Dacă ieșirea e în altă unitate decât linia comenzii (linia în role,
// paletul în kg), cantitățile nu se pot compara: produsul se socotește ieșit
// întreg de îndată ce are o ieșire pe comandă, iar pagina o spune.

const DE_LA = "2026-12-03";           // ziua din care merge regula (rămâne pentru rapoarte; nu mai scutește pe nimeni)
const EPS = 0.0001;

const db = () => require("./db");
const nr = (v) => { const x = Number(v); return isFinite(x) ? x : 0; };
const um = (v) => String(v === null || v === undefined ? "" : v).trim().toLowerCase().replace(/\.$/, "")
  .replace(/^(bucata|bucati|bucată|bucăți|buc)$/, "buc").replace(/^(rola|role|rolă)$/, "rola").replace(/^(kilogram|kilograme|kg)$/, "kg");

// ---------------------------------------------------------------------------
// Partea fără bază de date.
//   linii   — liniile comenzii: { id, produs_id, denumire, cantitate, um, cantitate_livrata }
//   iesiri  — [{ produs_id, cantitate, um }], ce a ieșit pe comandă
//   inStoc  — Set cu produsele care au stat vreodată în CT-Park
// ---------------------------------------------------------------------------
function socoteste({ comanda, linii, iesiri, inStoc }) {
  const pe = new Map();
  for (const i of iesiri || []) {
    const k = Number(i.produs_id);
    if (!k) continue;
    const x = pe.get(k) || { cantitati: new Map() };
    x.cantitati.set(um(i.um), (x.cantitati.get(um(i.um)) || 0) + nr(i.cantitate));
    pe.set(k, x);
  }
  // Nicio comandă nu mai e scutită (04.12.2026). Câmpul rămâne în rezultat,
  // mereu fals, pentru codul care îl citește.
  const scutita = false;
  // Mai multe linii cu același produs își împart ieșirea, în ordinea lor.
  const ramasPeProdus = new Map();
  const out = (linii || []).map((l) => {
    const pid = Number(l.produs_id);
    const comandat = nr(l.cantitate), facturat = nr(l.cantitate_livrata);
    const x = pe.get(pid);
    const cere = !scutita && inStoc.has(pid);          // cere ieșire din depozit
    let iesit = 0, altaUnitate = false;
    if (x) {
      const u = um(l.um);
      if (x.cantitati.has(u) || (x.cantitati.size === 1 && (!u || x.cantitati.has("")))) {
        const cheie = x.cantitati.has(u) ? u : [...x.cantitati.keys()][0];
        const k = pid + ":" + cheie;
        if (!ramasPeProdus.has(k)) ramasPeProdus.set(k, x.cantitati.get(cheie));
        iesit = Math.min(comandat, Math.max(0, ramasPeProdus.get(k)));
        ramasPeProdus.set(k, ramasPeProdus.get(k) - iesit);
      } else {
        // Altă unitate: nu se poate compara. A ieșit ceva → linia e ieșită.
        altaUnitate = true;
        iesit = comandat;
      }
    }
    const acoperit = cere ? iesit : comandat;            // cât din linie se poate factura în total
    return {
      id: l.id, produs_id: pid, denumire: l.denumire || "", um: l.um || "", pret_unitar: l.pret_unitar,
      comandat, facturat, iesit: x ? iesit : 0, cere, altaUnitate,
      facturabil: Math.max(0, Math.round((Math.min(comandat, acoperit) - facturat) * 1e6) / 1e6),
      deScos: cere ? Math.max(0, Math.round((comandat - iesit) * 1e6) / 1e6) : 0,
    };
  });
  // Transportul și serviciile nu pleacă singure pe factură înaintea mărfii:
  // cât comanda are marfă de scos și n-a ieșit nimic din ea, nu e nimic facturabil.
  if (out.some((l) => l.cere) && !out.some((l) => l.cere && l.iesit > EPS)) for (const l of out) l.facturabil = 0;
  const cuRest = out.filter((l) => l.comandat - l.facturat > EPS);
  return {
    linii: out,
    scutita,
    // Totul scos: nu mai e nimic de luat din depozit pentru comanda asta.
    totScos: out.every((l) => l.deScos <= EPS),
    cevaScos: out.some((l) => l.cere && l.iesit > EPS),
    // Se poate factura tot ce a rămas nefacturat?
    totFacturabil: cuRest.length > 0 && cuRest.every((l) => l.facturabil >= l.comandat - l.facturat - EPS),
    cevaFacturabil: out.some((l) => l.facturabil > EPS),
    deScos: out.filter((l) => l.deScos > EPS),
  };
}

const cant = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
// „Folie stretch: mai sunt de scos 40 din 100 buc; Bandă: nimic scos din 12 role"
function ceLipseste(s) {
  return s.deScos.map((l) => `${l.denumire || "produs"}: ${l.iesit > EPS ? `mai sunt de scos ${cant(l.deScos)} din ${cant(l.comandat)}` : `nimic scos din ${cant(l.comandat)}`}${l.um ? " " + l.um : ""}`).join("; ");
}
const MESAJ_REGULA = "Nu se poate factura până nu iese marfa din depozit.";
function refuz(s) {
  return `${MESAJ_REGULA} ${ceLipseste(s)}. Scoate marfa din CT-Park cu destinația „Comandă” (Depozit CT-Park → Ieșire sau cu scanerul), alegând comanda asta, apoi facturează.`;
}

// ---------------------------------------------------------------------------
// Cu baza de date.
// ---------------------------------------------------------------------------
async function iesiri(comandaId) {
  const id = Number(comandaId);
  return db().prepare(
    `SELECT il.produs_id, SUM(il.cantitate) AS cantitate, COALESCE(il.um, '') AS um
       FROM ct_iesiri i JOIN ct_iesiri_linii il ON il.iesire_id = i.id
      WHERE i.comanda_id = ? AND i.intoarsa_la IS NULL AND il.produs_id IS NOT NULL
      GROUP BY il.produs_id, COALESCE(il.um, '')
     UNION ALL
     SELECT pl.produs_id, SUM(pl.cantitate) AS cantitate, COALESCE(pl.um, '') AS um
       FROM ct_iesiri i JOIN ct_palet_linii pl ON pl.palet_id = i.palet_id
      WHERE i.comanda_id = ? AND i.intoarsa_la IS NULL AND pl.produs_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ct_iesiri_linii x WHERE x.iesire_id = i.id)
      GROUP BY pl.produs_id, COALESCE(pl.um, '')
     UNION ALL
     SELECT p.produs_id, SUM(p.cantitate) AS cantitate, COALESCE(p.um, '') AS um
       FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id
      WHERE i.comanda_id = ? AND i.intoarsa_la IS NULL AND p.produs_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ct_iesiri_linii x WHERE x.iesire_id = i.id)
        AND NOT EXISTS (SELECT 1 FROM ct_palet_linii y WHERE y.palet_id = p.id)
      GROUP BY p.produs_id, COALESCE(p.um, '')`
  ).all(id, id, id);
}
async function produseDinStoc(ids) {
  const curate = [...new Set((ids || []).map(Number).filter((x) => x > 0))];
  if (!curate.length) return new Set();
  const semne = curate.map(() => "?").join(",");
  const r = await db().prepare(
    `SELECT DISTINCT produs_id FROM (
       SELECT produs_id FROM ct_palet_linii WHERE produs_id IN (${semne})
       UNION SELECT produs_id FROM ct_paleti WHERE produs_id IN (${semne})
       UNION SELECT produs_id FROM ct_iesiri_linii WHERE produs_id IN (${semne})) t`
  ).all(...curate, ...curate, ...curate);
  return new Set(r.map((x) => Number(x.produs_id)));
}
async function stare(comandaId) {
  const id = Number(comandaId);
  const comanda = await db().prepare("SELECT id, numar, status, data FROM comenzi WHERE id = ?").get(id);
  if (!comanda) return null;
  const linii = await db().prepare(
    `SELECT cl.id, cl.produs_id, cl.cantitate, COALESCE(NULLIF(TRIM(cl.um), ''), p.unitate_masura) AS um, COALESCE(cl.cantitate_livrata, 0) AS cantitate_livrata, cl.pret_unitar, p.denumire
       FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id`
  ).all(id);
  const s = socoteste({ comanda, linii, iesiri: await iesiri(id), inStoc: await produseDinStoc(linii.map((l) => l.produs_id)) });
  s.comanda = comanda;
  return s;
}

// Factura FĂRĂ comandă (Vali, 04.12.2026). Ieșirea din depozit se scrie pe o
// comandă, deci o factură care nu vine dintr-una n-are cum dovedi că marfa ei
// a ieșit. Dacă are pe ea produse care stau în CT-Park, nu se emite.
//   linii — [{ produs_id, denumire, cantitate }]
// Întoarce liniile cu marfă de depozit (gol = factura poate merge: servicii,
// transport, linii libere).
async function deStocFaraComanda(linii) {
  const cu = (linii || []).filter((l) => Number(l.produs_id) > 0 && nr(l.cantitate) > EPS);
  if (!cu.length) return [];
  const inStoc = await produseDinStoc(cu.map((l) => l.produs_id));
  const out = cu.filter((l) => inStoc.has(Number(l.produs_id)));
  const faraNume = out.filter((l) => !String(l.denumire || "").trim()).map((l) => Number(l.produs_id));
  if (faraNume.length) {
    const r = await db().prepare(`SELECT id, denumire FROM produse WHERE id IN (${faraNume.map(() => "?").join(",")})`).all(...faraNume).catch(() => []);
    const nume = new Map(r.map((x) => [Number(x.id), x.denumire]));
    for (const l of out) if (!String(l.denumire || "").trim()) l.denumire = nume.get(Number(l.produs_id)) || "produs #" + l.produs_id;
  }
  return out;
}
function refuzFaraComanda(lista) {
  const ce = (lista || []).map((l) => `${l.denumire || "produs"} (${cant(l.cantitate)})`).join("; ");
  return `${MESAJ_REGULA} Factura asta nu e făcută dintr-o comandă, deci marfa ei n-are cum fi scoasă din depozit: ${ce}. Fă comanda clientului, scoate marfa din CT-Park cu destinația „Comandă” (Depozit CT-Park → Ieșire sau cu scanerul) și facturează din comandă.`;
}

// După o ieșire pe comandă: ce a ieșit apare „gata de livrare" (Vali,
// 02.12.2026). Dacă a ieșit tot, trece comanda; altfel produsele ieșite întregi
// primesc starea pe ele (lib/status-linii.js) și comanda rămâne unde e.
// Nu dă înapoi o comandă deja plecată, facturată sau livrată. Nu aruncă.
const INAINTE_DE_GATA = ["noua", "confirmata", "asteapta_marfa", "in_productie", "productie_finalizata", "in_stoc_depozit"];
async function dupaIesire(comandaId, user) {
  // Comanda de mostre: ieșirea e și bon de consum (lib/comanda-mostre.js).
  await require("./comanda-mostre").bonDeConsum(comandaId).catch((e) => console.error("[iesit-comanda] bonul de consum pentru mostre:", e.message));
  try {
    const s = await stare(comandaId);
    if (!s || !s.cevaScos || !INAINTE_DE_GATA.includes(String(s.comanda.status))) return { schimbat: false, stare: s };
    const cine = (user && (user.nume || user.email)) || "";
    if (s.totScos) {
      const r = await db().prepare(`UPDATE comenzi SET status = 'gata_livrare', gata_livrare_la = ?, gata_livrare_de = ? WHERE id = ? AND status IN (${INAINTE_DE_GATA.map(() => "?").join(",")})`)
        .run(new Date().toISOString().slice(0, 19).replace("T", " "), cine || null, s.comanda.id, ...INAINTE_DE_GATA);
      if (r && r.changes === 0) return { schimbat: false, stare: s };
      await db().prepare("UPDATE comenzi_linii SET status_linie = NULL, status_linie_comanda = NULL, status_linie_la = NULL, status_linie_de = NULL WHERE comanda_id = ?").run(s.comanda.id).catch(() => null);
      const c = await db().prepare("SELECT partener_id FROM comenzi WHERE id = ?").get(s.comanda.id).catch(() => null);
      await db().prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
        .run(c ? c.partener_id : null, `Comanda ${s.comanda.numar || "#" + s.comanda.id}: gata de livrare`, "Toată marfa a ieșit din depozit pe comandă; se poate factura.", (user && user.id) || null).catch(() => null);
      await require("./anunturi").stadiuComanda(s.comanda.id, "gata_livrare", user, "Toată marfa a ieșit din depozit; comanda se poate factura.");
      return { schimbat: true, tot: true, stare: s };
    }
    const cand = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
    const gata = s.linii.filter((l) => l.cere && l.deScos <= EPS && l.iesit > EPS);
    for (const l of gata) {
      await db().prepare("UPDATE comenzi_linii SET status_linie = 'gata_livrare', status_linie_comanda = ?, status_linie_la = ?, status_linie_de = ? WHERE id = ? AND comanda_id = ? AND COALESCE(status_linie, '') NOT IN ('gata_livrare', 'facturata', 'in_livrare', 'livrata')")
        .run(s.comanda.status, cand, cine || null, l.id, s.comanda.id).catch(() => null);
    }
    await require("./anunturi").despreComanda(s.comanda.id, user, { ce: "o parte din marfă a ieșit din depozit", detaliu: "Se poate factura ce a ieșit. " + ceLipseste(s) + "." });
    return { schimbat: gata.length > 0, tot: false, stare: s };
  } catch (e) {
    console.error("[iesit-comanda] după ieșire:", e.message);
    return { schimbat: false, stare: null };
  }
}

// Rezumatul de pe pagina comenzii: ce a ieșit din depozit și ce se poate
// factura acum. Gol pentru comanda scutită sau fără produse de stoc.
function rezumatHtml(s, esc) {
  if (!s || s.scutita || !s.linii.some((l) => l.cere)) return "";
  const rand = (l) => `<tr><td style="padding:2px 12px 2px 0">${esc(l.denumire)}</td>
      <td style="padding:2px 12px;text-align:right;white-space:nowrap">${cant(l.comandat)} ${esc(l.um)}</td>
      <td style="padding:2px 12px;text-align:right;white-space:nowrap">${l.cere ? cant(l.iesit) + (l.altaUnitate ? " *" : "") : "—"}</td>
      <td style="padding:2px 12px;text-align:right;white-space:nowrap">${cant(l.facturat)}</td>
      <td style="padding:2px 0 2px 12px;text-align:right;white-space:nowrap">${l.facturabil > EPS ? `<b style="color:var(--success,#15803d)">${cant(l.facturabil)}</b>` : "0"}</td></tr>`;
  return `<div data-iesit-comanda style="margin:12px 0;font-size:13px">
    <div style="font-weight:600;margin-bottom:4px">Ieșit din depozit și facturabil</div>
    <table style="border-collapse:collapse"><tr style="color:var(--text-muted)"><td style="padding:2px 12px 2px 0">Produs</td><td style="padding:2px 12px;text-align:right">Comandat</td><td style="padding:2px 12px;text-align:right">Ieșit din depozit</td><td style="padding:2px 12px;text-align:right">Facturat</td><td style="padding:2px 0 2px 12px;text-align:right">Facturabil acum</td></tr>
    ${s.linii.map(rand).join("")}</table>
    <div style="color:var(--text-muted);font-size:12px;margin-top:4px">${s.totScos ? "Toată marfa a ieșit din depozit pe comanda asta." : esc(MESAJ_REGULA) + " " + esc(ceLipseste(s)) + "."}${s.linii.some((l) => l.altaUnitate) ? " * ieșirea e în altă unitate decât comanda; produsul e socotit ieșit întreg." : ""}${s.linii.some((l) => !l.cere) ? " „—” = produs care nu stă în CT-Park (nu cere ieșire)." : ""}</div>
  </div>`;
}

module.exports = { deStocFaraComanda, refuzFaraComanda, rezumatHtml, DE_LA, EPS, MESAJ_REGULA, socoteste, ceLipseste, refuz, iesiri, produseDinStoc, stare, dupaIesire, um, INAINTE_DE_GATA };
