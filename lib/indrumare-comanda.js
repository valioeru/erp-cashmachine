"use strict";
// De unde se livrează o comandă: din depozit sau din producție.
//
// CEREREA LUI VALI, 03.12.2026: „Pune lista de comenzi noi, simplificată, la
// secțiunea Depozit, să ia marfa din depozit pentru livrare. Decizia de unde
// se livrează, depozit sau producție, o ia un admin și setează dacă comanda
// se duce spre depozit sau spre producție. Depozitul doar ia marfa și o
// scoate spre livrare, generează aviz etc."
//
// Până acum comanda ateriza la depozit, iar operatorul hotăra singur, linie cu
// linie, dacă cere marfa din producție sau de la un furnizor. Acum hotărârea
// e a administratorului și se scrie pe comandă (`comenzi.indrumare`):
//   • „depozit"   — marfa se ia de pe raft; comanda apare în lista depozitului;
//   • „productie" — tot ce a rămas de livrat se cere producției (o cerere pe
//                   fiecare linie, ca și cum ar fi făcut-o depozitul). Comanda
//                   ajunge în lista depozitului când marfa a intrat în stoc;
//   • „mixt"      — ce e pe stoc se ia din depozit, restul se cere producției.
// Nimic din drumul vechi nu dispare: pagina „Comenzi deschise" rămâne, iar
// cererile făcute de aici sunt aceleași cereri ca până acum.

const VARIANTE = {
  depozit: { text: "spre depozit", clasa: "verde", ce: "se livrează din depozit" },
  productie: { text: "spre producție", clasa: "albastru", ce: "se face în producție" },
  mixt: { text: "depozit + producție", clasa: "galben", ce: "ce e pe stoc din depozit, restul din producție" },
  // Doar pentru comanda Sameday (Vali, 18.12.2026; lib/ff-comenzi.js): marfa pleacă din stocul
  // de fulfilment, cu avizul făcut acolo; ce lipsește îl cere fulfilmentul depozitului.
  fulfillment: { text: "spre fulfilment", clasa: "negru", ce: "se livrează din fulfilment", doarSameday: true },
};
const eSameday = (c) => String((c && c.sursa) || "") === "sameday";
const INCHISE = ["anulata", "livrata", "ciorna"];
const CERERI_DESCHISE = ["ceruta", "confirmata", "gata"];
const EPS = 0.0001;

const db = () => require("./db");
const esc = (s) => require("./render").esc(s);
const nr = (v) => Number(v) || 0;
const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const azi = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
const cant = (v) => nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });

function varianta(v) {
  const k = String(v == null ? "" : v).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(VARIANTE, k) ? k : "";
}
const eAdmin = (u) => Boolean(u && u.rol === "admin");

function eticheta(c) {
  const k = varianta(c && c.indrumare);
  if (!k) return '<span class="badge gri" data-indrumare="">neîndrumată</span>';
  return `<span class="badge ${VARIANTE[k].clasa}" data-indrumare="${k}">${VARIANTE[k].text}</span>`;
}

// Ce se cere producției pentru fiecare linie. Curat, fără bază de date:
//   linii   — [{ id, produs_id, cantitate, um, iesit, disponibil }]
//   cereri  — cererile deschise ale comenzii: [{ linie_id, produs_id, cantitate }]
// La „productie" se cere tot ce n-a ieșit încă; la „mixt", doar ce nu se
// acoperă din stoc. Ce e deja cerut (și neînchis) se scade, ca a doua apăsare
// să nu ceară marfa de două ori.
function deCerut(var_, linii, cereri) {
  const k = varianta(var_);
  if (k !== "productie" && k !== "mixt") return [];
  const cerutPeLinie = new Map();
  for (const c of cereri || []) cerutPeLinie.set(nr(c.linie_id), (cerutPeLinie.get(nr(c.linie_id)) || 0) + nr(c.cantitate));
  const out = [];
  for (const l of linii || []) {
    const ramas = Math.max(0, nr(l.cantitate) - nr(l.iesit));
    const dinStoc = k === "mixt" ? Math.max(0, Math.min(ramas, nr(l.disponibil))) : 0;
    const lipsa = Math.round((ramas - dinStoc - (cerutPeLinie.get(nr(l.id)) || 0)) * 1e6) / 1e6;
    if (lipsa > EPS) out.push({ linie_id: nr(l.id), produs_id: nr(l.produs_id), cantitate: lipsa, um: l.um || "" });
  }
  return out;
}

// Liniile comenzii, cu cât a ieșit deja din depozit și cât e disponibil pe stoc.
async function liniiCuStoc(comandaId) {
  const IC = require("./iesit-comanda");
  const W = require("../modules/warehouse");
  const s = await IC.stare(comandaId);
  if (!s) return [];
  const iesit = new Map(s.linii.map((l) => [nr(l.id), nr(l.iesit)]));
  const p = await W.potrivire(comandaId);
  return p.linii.map((l) => ({
    id: nr(l.id), produs_id: nr(l.produs_id), denumire: l.denumire, cantitate: nr(l.cantitate),
    um: String(l.um || "").trim() || l.unitate_masura || "", iesit: iesit.get(nr(l.id)) || 0, disponibil: Math.max(0, nr(l.disponibil)),
  }));
}

// Scrie hotărârea pe comandă și, dacă e cazul, cere producției marfa.
// Întoarce { ok, eroare, cerute } — `cerute` = câte cereri s-au făcut acum.
async function seteaza(comandaId, var_, user, opt) {
  const id = nr(comandaId);
  const k = varianta(var_);
  const o = opt || {};
  if (!eAdmin(user)) return { ok: false, eroare: "Doar un administrator hotărăște de unde se livrează comanda." };
  if (!k) return { ok: false, eroare: "Alege: spre depozit, spre producție sau amândouă." };
  const c = await db().prepare("SELECT * FROM comenzi WHERE id = ?").get(id);
  if (!c) return { ok: false, eroare: "Comanda nu există." };
  if (INCHISE.includes(String(c.status))) return { ok: false, eroare: "Comanda e închisă (anulată, livrată sau încă ciornă)." };
  if (VARIANTE[k].doarSameday && !eSameday(c)) return { ok: false, eroare: "Spre fulfilment se trimite doar comanda Sameday." };

  let cerute = [];
  if (k === "productie" || k === "mixt") {
    const linii = await liniiCuStoc(id);
    const deschise = await db().prepare(
      `SELECT linie_id, produs_id, cantitate FROM aprovizionari WHERE comanda_id = ? AND status IN (${CERERI_DESCHISE.map(() => "?").join(",")})`
    ).all(id, ...CERERI_DESCHISE);
    cerute = deCerut(k, linii, deschise);
    if (cerute.length) {
      const T = require("./termene");
      const termen = T.validareTermenCerut(String(o.termen || "").trim() || c.data_livrare_promisa || c.data_livrare_ceruta || "", { azi: azi() });
      if (termen.eroare) return { ok: false, eroare: termen.eroare + " Producția are nevoie de un termen: scrie-l lângă buton sau pune data de livrare pe comandă." };
      for (const x of cerute) {
        await db().prepare(
          `INSERT INTO aprovizionari (comanda_id, linie_id, produs_id, cantitate, um, sursa, furnizor_id, termen_cerut, status, cerut_de, creata_la)
           VALUES (?, ?, ?, ?, ?, 'productie', NULL, ?, 'ceruta', ?, ?)`
        ).run(id, x.linie_id, x.produs_id, x.cantitate, x.um || null, termen.termen, user.nume || null, acum());
      }
    }
  }
  await db().prepare("UPDATE comenzi SET indrumare = ?, indrumare_de = ?, indrumare_la = ? WHERE id = ?").run(k, user.nume || null, acum(), id);
  await db().prepare(
    "INSERT INTO comenzi_istoric (comanda_id, utilizator_id, utilizator_nume, ce, vechi, nou) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, user.id || null, user.nume || null, "De unde se livrează", varianta(c.indrumare) ? VARIANTE[varianta(c.indrumare)].text : "nehotărât",
    VARIANTE[k].text + (cerute.length ? ` (${cerute.length} ${cerute.length === 1 ? "cerere" : "cereri"} către producție)` : "")).catch((e) => console.error("[indrumare] istoric:", e.message));

  // Anunț: depozitul află că are de scos marfa, producția că are de făcut.
  try {
    const A = require("./anunturi");
    const roluri = k === "depozit" ? ["depozit"] : k === "productie" ? ["productie"] : k === "fulfillment" ? [] : ["depozit", "productie"];
    const oameni = roluri.length ? await db().prepare(`SELECT id FROM utilizatori WHERE activ = 1 AND rol IN (${roluri.map(() => "?").join(",")})`).all(...roluri) : [];
    await A.despreComanda(id, user, { ce: VARIANTE[k].ce, cheie: "indrumare-" + k, siCatre: oameni.map((x) => x.id) });
  } catch (e) {
    console.error("[indrumare] anunț:", e.message);
  }
  const st = await statusDupaIndrumare(id, k, user);
  return { ok: true, cerute: cerute.length, status: st.status };
}

// Statusul comenzii urmează hotărârea (Vali, 03.12.2026, cu poza listei de
// comenzi pline de „nouă": „statusul ăsta să se schimbe și aici, în funcție de
// ce s-a întâmplat cu comanda"). Se mută doar comanda aflată încă la început
// (nouă, confirmată, așteaptă marfă) — ce a pus alt birou nu se dă înapoi:
//   • are cereri deschise la producție  → „în producție";
//   • altfel decide stocul, ca la intrarea mărfii: „în stoc depozit" dacă
//     acoperă comanda, „așteaptă marfă" dacă nu.
const DE_MUTAT = ["noua", "confirmata", "asteapta_marfa"];
async function statusDupaIndrumare(comandaId, var_, user) {
  try {
    const id = nr(comandaId);
    const k = varianta(var_);
    const c = await db().prepare("SELECT * FROM comenzi WHERE id = ?").get(id);
    if (!c || !k || !DE_MUTAT.includes(String(c.status))) return { schimbat: false, status: c ? c.status : null };
    // Spre fulfilment: stocul din depozit nu spune nimic despre comanda asta; statusul îl mută livrarea de acolo.
    if (k === "fulfillment") return { schimbat: false, status: c.status };
    const SC = require("./stadiu-comanda");
    const cine = (user && user.nume) || "administrator";
    if (k !== "depozit") {
      const deschise = await db().prepare(
        `SELECT COUNT(*) AS n FROM aprovizionari WHERE comanda_id = ? AND sursa = 'productie' AND status IN (${CERERI_DESCHISE.map(() => "?").join(",")})`
      ).get(id, ...CERERI_DESCHISE);
      if (nr(deschise && deschise.n) > 0) {
        const schimbat = await SC.mutaComanda(c, "in_productie", { user, motiv: `Trimisă ${VARIANTE[k].text} de ${cine}; marfa e cerută producției.` });
        return { schimbat, status: schimbat ? "in_productie" : c.status };
      }
    }
    const r = await SC.dupaIntrareMarfa(id, { user, motiv: `Trimisă ${VARIANTE[k].text} de ${cine}.`, potrivire: require("../modules/warehouse").potrivire });
    return { schimbat: r.schimbat, status: r.status };
  } catch (e) {
    console.error("[indrumare] status după hotărâre:", e.message);
    return { schimbat: false, status: null };
  }
}

// Comenzile hotărâte înainte de regula de mai sus și rămase pe „nouă" sau
// „confirmată": se aduc la zi o dată, la pornire. Întoarce câte s-au mutat.
async function aduStatusLaZi() {
  let n = 0;
  try {
    const r = await db().prepare("SELECT id, indrumare FROM comenzi WHERE indrumare IS NOT NULL AND indrumare <> '' AND status IN ('noua', 'confirmata')").all();
    for (const c of r) if ((await statusDupaIndrumare(c.id, c.indrumare, null)).schimbat) n++;
  } catch (e) {
    console.error("[indrumare] aducere la zi:", e.message);
  }
  return n;
}

// Formularul de pe comandă și din lista „De îndrumat". Doar adminul îl vede;
// ceilalți văd eticheta.
function formular(c, user, inapoi) {
  const k = varianta(c.indrumare);
  const cine = k && c.indrumare_de ? `<span style="font-size:12px;color:var(--text-muted)"> · ${esc(c.indrumare_de)}, ${esc(String(c.indrumare_la || "").slice(0, 10))}</span>` : "";
  if (!eAdmin(user) || INCHISE.includes(String(c.status))) return eticheta(c) + cine;
  const buton = (v) =>
    `<button type="submit" name="indrumare" value="${v}" class="btn small${k === v ? "" : " secondary"}" data-indrumeaza="${v}" title="${esc(VARIANTE[v].ce)}">${esc(VARIANTE[v].text)}</button>`;
  return `${eticheta(c)}${cine}
    <form method="post" action="/comenzi/${nr(c.id)}/indrumare" class="inline-form" data-form-indrumare style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px">
      <input type="hidden" name="inapoi" value="${esc(inapoi || "")}">
      ${buton("depozit")}${buton("productie")}${buton("mixt")}${eSameday(c) ? buton("fulfillment") : ""}
      <label style="font-size:12px;color:var(--text-muted)">termen pentru producție <input type="date" name="termen" value="${esc(String(c.data_livrare_promisa || c.data_livrare_ceruta || "").slice(0, 10))}" style="font-size:12px"></label>
    </form>`;
}

// ---- lista depozitului ------------------------------------------------------
// Comenzile de unde depozitul are de luat marfă: cele trimise „spre depozit"
// sau „mixt", și cele „spre producție" la care marfa a intrat deja în stoc
// (nicio cerere deschisă, cel puțin una intrată).
async function deLivrat() {
  const IC = require("./iesit-comanda");
  const comenzi = await db().prepare(
    `SELECT c.*, p.nume AS client,
            (SELECT COUNT(*) FROM aprovizionari a WHERE a.comanda_id = c.id AND a.status IN ('ceruta','confirmata','gata')) AS cereri_deschise,
            (SELECT COUNT(*) FROM aprovizionari a WHERE a.comanda_id = c.id AND a.status = 'primita') AS cereri_intrate
       FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
      WHERE c.indrumare IN ('depozit', 'mixt', 'productie') AND c.status NOT IN ('anulata', 'livrata', 'ciorna', 'pe_stoc') AND COALESCE(c.pentru_stoc, 0) = 0
      ORDER BY COALESCE(c.data_livrare_promisa, c.data_livrare_ceruta, '9999-12-31'), c.id`
  ).all();
  const out = [];
  for (const c of comenzi) {
    const dinProductie = varianta(c.indrumare) === "productie";
    // Comanda trimisă spre producție, cu marfa încă nefăcută: apare și ea în
    // listă, marcată „în producție" (Vali, 09.12.2026: „la depozit să apară cele
    // de livrat și în producție, în aceeași listă cu cele pentru livrări, doar
    // că cu altă culoare și marcate pentru producție"). Nu e de scos încă.
    const inProductie = dinProductie && !(nr(c.cereri_deschise) === 0 && nr(c.cereri_intrate) > 0);
    const s = await IC.stare(c.id);
    if (!s) continue;
    const linii = s.linii.filter((l) => l.cere && l.deScos > EPS);
    if (!linii.length) continue;
    out.push({ comanda: c, linii, asteaptaProductia: nr(c.cereri_deschise), inProductie });
  }
  if (!out.length) return out;
  // Unde stă marfa: paleții neieșiți cu produsele cerute, cei mai vechi întâi.
  const ids = [...new Set(out.flatMap((x) => x.linii.map((l) => nr(l.produs_id))))].filter(Boolean);
  const paleti = ids.length
    ? await db().prepare(
        `SELECT pl.produs_id, pl.cantitate, pl.um, p.id AS palet_id, p.cod, p.data_intrare,
                (SELECT STRING_AGG(l.adresa, ', ') FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id WHERE o.palet_id = p.id) AS loc
           FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
          WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND pl.cantitate > 0 AND pl.produs_id IN (${ids.join(",")})
          ORDER BY p.data_intrare, p.id`
      ).all()
    : [];
  const pePr = new Map();
  for (const p of paleti) (pePr.get(nr(p.produs_id)) || pePr.set(nr(p.produs_id), []).get(nr(p.produs_id))).push(p);
  for (const x of out) for (const l of x.linii) {
    l.paleti = (pePr.get(nr(l.produs_id)) || []).slice(0, 4);
    l.peStoc = (pePr.get(nr(l.produs_id)) || []).reduce((s, p) => s + nr(p.cantitate), 0);
  }
  return out;
}

// Comenzile deschise pe care adminul încă n-a hotărât nimic.
async function deIndrumat() {
  return db().prepare(
    `SELECT c.*, p.nume AS client,
            (SELECT STRING_AGG(pr.denumire || ' × ' || TRIM(TO_CHAR(cl.cantitate, 'FM999999990.###')), '; ' ORDER BY cl.id)
               FROM comenzi_linii cl JOIN produse pr ON pr.id = cl.produs_id WHERE cl.comanda_id = c.id) AS produse
       FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
      WHERE COALESCE(c.indrumare, '') = '' AND c.status NOT IN ('anulata', 'livrata', 'ciorna', 'facturata', 'in_livrare', 'pe_stoc')
      ORDER BY c.id DESC LIMIT 200`
  ).all();
}

module.exports = { eSameday, statusDupaIndrumare, aduStatusLaZi, DE_MUTAT, VARIANTE, INCHISE, varianta, eticheta, deCerut, liniiCuStoc, seteaza, formular, deLivrat, deIndrumat, eAdmin, cant };
