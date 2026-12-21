"use strict";
// Avizele de însoțire a mărfii: emiterea, lista, avizul manual, anularea.
//
// CE A CERUT VALI, 03.11.2026 (vezi și lib/aviz.js, foaia tipărită):
//   • la ieșirea din depozit pe o comandă de client se emite aviz, fără
//     prețuri, în locul etichetei (modules/ct-park.js cheamă `emite`);
//   • „Fă și pagină de generare aviz manual din Financiar, tot așa, cu
//     adăugare produse și fără preț; ține minte aceeași numerotare”;
//   • „Gabi Tecuceanu să aibă acces la avize de acolo” — de-aia avizele au
//     bifa lor, „Avize” (lib/auth.js), nu atârnă de Financiar;
//   • numărul comenzii apare pe aviz, iar dacă nu e, nu se pune.
//
// NUMEROTAREA. Un singur contor pentru toate avizele, în setari_app
// (aviz_serie, aviz_urmator), pornit de la CHMA 1389 — continuarea avizului
// CHMA 1388 din SmartBill. Numărul se ia și avizul se scrie în ACEEAȘI
// instrucțiune SQL: două avize emise în aceeași secundă nu pot primi același
// număr, iar un aviz care nu se poate scrie nu „consumă” un număr. Indexul
// unic (serie, numar) e plasa de siguranță dacă cineva dă contorul înapoi.
//
// Un aviz emis nu se șterge și nu se modifică: e un document cu număr. Dacă e
// greșit, adminul îl anulează (numărul rămâne folosit, foaia arată ANULAT) și
// se emite altul.
const db = require("../lib/db");
const AV = require("../lib/aviz");
const LL = require("../lib/livrare-la");
const LP = require("../lib/livrare-partener");
const { esc, layout, table, cautaClient, cautaClientScript, randuriClienti, subnavFinanciar, subnavDepozit, subnavComenzi } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const { poateAccesa, areAvize } = require("../lib/auth");

const SERIE_IMPLICITA = "CHMA";
const URMATORUL_IMPLICIT = 1389;

// Data avizului e ziua din România, nu cea UTC a serverului: la 00:30 noaptea
// ar fi ieșit cu data de ieri.
function aziRo() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
}
const nr = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const eAdmin = (u) => Boolean(u && u.rol === "admin");

// AGENTUL ȘI AVIZELE (Vali, 18.11.2026: „lasă-i să facă și avize de însoțire").
// Cine are bifa „Avize" lucrează pe toți clienții, ca până acum. Agentul fără
// bifă intră pe ușa din lib/auth.js și lucrează doar pe clienții lui: e agentul
// de pe fișa clientului sau are clientul alocat. Vede avizele făcute de el și
// pe cele ale clienților lui; contorul și anularea rămân la administrator.
const SQL_CLIENT_AL_LUI = (p) =>
  `(${p}.agent_id = ? OR EXISTS (SELECT 1 FROM alocari_clienti ac WHERE ac.partener_id = ${p}.id AND ac.utilizator_id = ?))`;
async function eClientulLui(user, partenerId) {
  const id = Number(user && user.id);
  if (!(id > 0) || !nr(partenerId)) return false;
  const r = await db.prepare(`SELECT p.id FROM parteneri p WHERE p.id = ? AND ${SQL_CLIENT_AL_LUI("p")}`).get(nr(partenerId), id, id).catch(() => null);
  return Boolean(r);
}
async function poateVedea(user, aviz) {
  if (areAvize(user)) return true;
  if (!user || !aviz) return false;
  if (Number(aviz.creat_de_id) === Number(user.id)) return true;
  return eClientulLui(user, aviz.partener_id);
}

// Seria și numărul următor ale firmei care emite. Fiecare firmă are șirul ei
// (Vali, 19.11.2026): Cash Machine pe cheile vechi, Warehouse All pe „_wa".
function cheiContor(firma) {
  const f = AV.firmaEmitenta(firma);
  return { f, cSerie: "aviz_serie" + f.sufix, cUrmator: "aviz_urmator" + f.sufix };
}
async function contor(firma) {
  const { f, cSerie, cUrmator } = cheiContor(firma);
  const r = await db.prepare("SELECT cheie, valoare FROM setari_app WHERE cheie IN (?, ?)").all(cSerie, cUrmator);
  const m = {};
  for (const x of r || []) m[x.cheie] = x.valoare;
  return { serie: String(m[cSerie] || f.serieAviz), urmator: Number(m[cUrmator]) || f.urmatorAviz };
}

// Emiterea unui aviz. `linii` = [{ produs_id, denumire, cod, um, cantitate, palet }].
// Întoarce { id, serie, numar }. Aruncă o eroare cu mesaj de om dacă nu se poate.
// `firma` = 'cm' (Cash Machine, și când lipsește) sau 'wa' (Warehouse All).
// `livrare` = { adresa, contact, telefon }, aleasă în formular. Fără ea
// (avizul scos din depozit) se ia livrarea comenzii, iar dacă nu e, cea
// obișnuită a clientului — și se poate schimba de pe foaia avizului.
// Marfa scoasă acum pusă pe un aviz deja emis aceluiași client (Vali, 16.12.2026: „poți combina o parte
// dintr-o comandă cu o parte din alta"). Fiecare rând își ține comanda (avize_linii.comanda_id), deci
// livratul se scade din comanda lui (lib/livrat-aviz.js). Rândul cu același produs, aceeași unitate și
// aceeași comandă se adună la cel existent. Numărul comenzii se adaugă în capul avizului.
async function adaugaPeAviz(avizId, { partenerId, comandaId, comandaNumar, linii }) {
  const a = await db.prepare("SELECT id, serie, numar, partener_id, comanda_id, comanda_numar, COALESCE(anulat, 0) AS anulat FROM avize WHERE id = ?").get(nr(avizId)).catch(() => null);
  if (!a) throw new Error("Avizul ales nu mai există.");
  if (Number(a.anulat) === 1) throw new Error(`Avizul ${a.serie} ${a.numar} e anulat: marfa nu se mai poate pune pe el.`);
  if (Number(a.partener_id) !== nr(partenerId)) throw new Error(`Avizul ${a.serie} ${a.numar} e al altui client.`);
  const curate = AV.agrega((linii || []).map((l) => Object.assign({}, l, { comanda_id: nr(l.comanda_id) || nr(comandaId) || null })));
  if (!curate.length) throw new Error("N-a plecat nimic de pus pe aviz.");
  const avute = await db.prepare("SELECT id, produs_id, denumire, um, comanda_id, cantitate, paleti FROM avize_linii WHERE aviz_id = ?").all(a.id);
  for (const l of curate) {
    const com = nr(l.comanda_id) || null;
    const acelasi = avute.find(
      (x) =>
        (l.produs_id ? Number(x.produs_id) === Number(l.produs_id) : !x.produs_id && String(x.denumire).toLowerCase() === String(l.denumire).toLowerCase()) &&
        String(x.um || "").toLowerCase() === String(l.um || "").toLowerCase() &&
        (nr(x.comanda_id) || nr(a.comanda_id) || null) === com
    );
    if (acelasi) {
      const paleti = [...new Set(String(acelasi.paleti || "").split(",").map((x) => x.trim()).filter(Boolean).concat(l.paleti))].join(", ") || null;
      await db.prepare("UPDATE avize_linii SET cantitate = ?, paleti = ? WHERE id = ?").run(Math.round((Number(acelasi.cantitate) + l.cantitate) * 1000) / 1000, paleti, acelasi.id);
    } else {
      await db
        .prepare("INSERT INTO avize_linii (aviz_id, produs_id, denumire, cod, um, cantitate, paleti, comanda_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(a.id, l.produs_id || null, l.denumire, l.cod || null, l.um || null, l.cantitate, l.paleti.join(", ") || null, com);
    }
  }
  const numar = String(comandaNumar || "").trim();
  const avea = String(a.comanda_numar || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (numar && !avea.includes(numar)) await db.prepare("UPDATE avize SET comanda_numar = ? WHERE id = ?").run(avea.concat([numar]).join(", "), a.id);
  console.log(`[avize] ${a.serie} ${a.numar}: adăugat de pe comanda ${numar || "#" + nr(comandaId)}`);
  return { id: Number(a.id), serie: a.serie, numar: Number(a.numar), adaugat: true };
}

// Avizele de pe care se poate alege la ieșire, ca marfa să plece pe același aviz: ale clientului,
// neanulate, din ultimele 3 zile.
async function deCompletat(partenerId) {
  return db
    .prepare(
      `SELECT id, serie, numar, data, firma, comanda_numar FROM avize
        WHERE partener_id = ? AND COALESCE(anulat, 0) = 0 AND data >= ? ORDER BY id DESC LIMIT 10`
    )
    .all(nr(partenerId), (() => { const d = new Date(aziRo() + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 3); return d.toISOString().slice(0, 10); })())
    .catch(() => []);
}

async function emite({ partenerId, comandaId, comandaNumar, linii, creatDe, creatDeId, sursa, delegat, transport, observatii, firma, livrare, adaugaLa }) {
  if (nr(adaugaLa)) return adaugaPeAviz(adaugaLa, { partenerId, comandaId, comandaNumar, linii });
  const { f: FE, cSerie, cUrmator } = cheiContor(firma);
  const curate = AV.agrega(linii);
  if (!curate.length) throw new Error("Avizul n-are nicio linie cu produs și cantitate.");
  const p = nr(partenerId)
    ? await db.prepare("SELECT id, nume, cui, reg_com, adresa, judet, localitate, tara FROM parteneri WHERE id = ?").get(nr(partenerId))
    : null;
  if (!p) throw new Error("Clientul avizului nu există în ERP.");

  const unRand = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  const liv = livrare
    ? { adresa: unRand(livrare.adresa, 400), contact: unRand(livrare.contact, 120), telefon: unRand(livrare.telefon, 60) }
    : await LP.pentruAviz({ partenerId: p.id, comandaId }).catch(() => ({ adresa: "", contact: "", telefon: "" }));

  const azi = aziRo();
  // Rândurile contorului le pune migrarea; aici e doar plasa, ca o bază fără
  // ele să nu dea „avizul n-a primit număr”.
  await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?) ON CONFLICT (cheie) DO NOTHING").run(cSerie, FE.serieAviz, azi);
  await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?) ON CONFLICT (cheie) DO NOTHING").run(cUrmator, String(FE.urmatorAviz), azi);
  const { serie } = await contor(FE.cheie);

  let rand;
  try {
    rand = await db
      .prepare(
        `WITH nr AS (
           UPDATE setari_app SET valoare = CAST(CAST(valoare AS INTEGER) + 1 AS TEXT), actualizat_la = ?
            WHERE cheie = ?
            RETURNING CAST(valoare AS INTEGER) - 1 AS numar
         )
         INSERT INTO avize (serie, numar, data, partener_id, comanda_id, comanda_numar, client_nume, client_cui, client_regcom, client_adresa,
                            furnizor, firma, sursa, delegat, mijloc_transport, observatii, creat_de, creat_de_id,
                            livrare_adresa, livrare_contact, livrare_telefon, livrare_pusa_la)
         SELECT ?, nr.numar, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM nr
         RETURNING id, serie, numar`
      )
      .get(
        azi,
        cUrmator,
        serie,
        azi,
        p.id,
        nr(comandaId),
        String(comandaNumar || "").trim() || null,
        p.nume,
        p.cui || null,
        String(p.reg_com || "").trim() || null,
        AV.adresaClient(p) || null,
        JSON.stringify(FE.date),
        FE.cheie,
        sursa === "depozit" ? "depozit" : "manual",
        String(delegat || "").trim() || null,
        String(transport || "").trim() || null,
        String(observatii || "").trim() || null,
        creatDe || null,
        nr(creatDeId),
        liv.adresa || null,
        liv.contact || null,
        liv.telefon || null,
        azi
      );
  } catch (e) {
    if (/ux_avize_serie_numar|duplicate key/i.test(String(e.message))) {
      const { urmator } = await contor(FE.cheie).catch(() => ({ urmator: "?" }));
      throw new Error(
        `Numărul ${urmator} din seria ${serie} (${FE.eticheta}) e deja folosit pe alt aviz. Un administrator trebuie să corecteze contorul din Avize.`
      );
    }
    throw e;
  }
  if (!rand || !rand.id) throw new Error("Avizul n-a primit număr: contorul de avize lipsește.");

  const valori = [];
  const semne = curate
    .map((l) => {
      valori.push(rand.id, l.produs_id || null, l.denumire, l.cod || null, l.um || null, l.cantitate, l.paleti.join(", ") || null, nr(l.comanda_id) || nr(comandaId) || null);
      return "(?, ?, ?, ?, ?, ?, ?, ?)";
    })
    .join(", ");
  await db.prepare(`INSERT INTO avize_linii (aviz_id, produs_id, denumire, cod, um, cantitate, paleti, comanda_id) VALUES ${semne}`).run(...valori);
  console.log(`[avize] ${rand.serie} ${rand.numar} (${FE.eticheta}) pentru ${p.nume} (${sursa || "manual"}) de ${creatDe || "?"}`);
  return { id: Number(rand.id), serie: rand.serie, numar: Number(rand.numar) };
}

async function citeste(id) {
  const aviz = await db.prepare("SELECT * FROM avize WHERE id = ?").get(nr(id));
  if (!aviz) return null;
  const linii = await db.prepare("SELECT * FROM avize_linii WHERE aviz_id = ? ORDER BY id").all(aviz.id);
  return { aviz, linii };
}

// AWB-ul transportului care duce marfa de pe aviz, ca să intre pe aviz cu
// codul lui de bare. Întâi cursa născută din ieșirea care a emis avizul — aia
// e sigur a lui. Altfel, cursa comenzii, dar numai dacă e una singură cu AWB:
// la o comandă livrată în tranșe, fiecare tranșă are avizul și AWB-ul ei, și
// a le pune pe toate pe fiecare aviz ar însemna să greșim pe toate.
async function awbAviz(aviz) {
  if (!aviz) return [];
  const alAvizului = await db
    .prepare("SELECT DISTINCT TRIM(awb) AS awb FROM transport_curse WHERE aviz_id = ? AND COALESCE(TRIM(awb), '') <> '' AND stare <> 'anulata'")
    .all(aviz.id)
    .catch(() => []);
  if (alAvizului.length) return alAvizului.map((r) => r.awb);
  const prinIesire = await db
    .prepare(
      `SELECT DISTINCT TRIM(tc.awb) AS awb FROM transport_curse tc
         JOIN ct_iesiri i ON i.id = tc.iesire_id
        WHERE i.aviz_id = ? AND COALESCE(TRIM(tc.awb), '') <> '' AND tc.stare <> 'anulata'`
    )
    .all(aviz.id)
    .catch(() => []);
  if (prinIesire.length) return prinIesire.map((r) => r.awb);
  if (!nr(aviz.comanda_id)) return [];
  const prinComanda = await db
    .prepare(
      `SELECT DISTINCT TRIM(awb) AS awb FROM transport_curse
        WHERE comanda_id = ? AND COALESCE(TRIM(awb), '') <> '' AND stare <> 'anulata'`
    )
    .all(nr(aviz.comanda_id))
    .catch(() => []);
  return prinComanda.length === 1 ? [prinComanda[0].awb] : [];
}

// Subnavigația potrivită omului: Financiar pentru cine îl are, altfel
// Depozit. Cine are doar bifa „Avize” vede pagina fără subnavigație.
function subnav(user, activ) {
  if (poateAccesa(user, "/financiar")) return subnavFinanciar(activ, user);
  if (poateAccesa(user, "/depozit")) return subnavDepozit(activ, user);
  return subnavComenzi(activ, user);
}

function register(router) {
  // ---- Lista ---------------------------------------------------------------
  router.get("/avize", async (ctx) => {
    const tot = areAvize(ctx.user);
    const eu = Number(ctx.user && ctx.user.id) || 0;
    const lista = await db
      .prepare(
        `SELECT a.*, (SELECT COUNT(*) FROM avize_linii l WHERE l.aviz_id = a.id) AS nr_linii
           FROM avize a LEFT JOIN parteneri p ON p.id = a.partener_id
          WHERE ${tot ? "1 = 1" : `(a.creat_de_id = ? OR ${SQL_CLIENT_AL_LUI("p")})`}
          ORDER BY a.serie, a.numar DESC LIMIT 300`
      )
      .all(...(tot ? [] : [eu, eu, eu]));
    const c = await contor();
    const q = ctx.query || {};
    const mesaj = q.ok ? `<div class="flash">${esc(q.ok)}</div>` : "";
    const eroare = q.eroare ? `<p style="color:var(--danger);max-width:760px">${esc(q.eroare)}</p>` : "";

    // Contoarele celorlalte firme care emit (Warehouse All).
    const alte = [];
    for (const f of AV.FIRME_EMITENTE.slice(1)) alte.push({ f, c: await contor(f.cheie) });
    const formContor = eAdmin(ctx.user)
      ? `<details style="margin-top:22px;max-width:760px">
           <summary style="cursor:pointer;font-weight:600">Seria și numărul următor (doar administratorul)</summary>
           ${alte
             .map(
               (x) => `<form method="post" action="/avize/contor" class="form" style="margin-top:10px" data-contor-firma="${x.f.cheie}">
             <input type="hidden" name="firma" value="${x.f.cheie}">
             <div style="display:grid;grid-template-columns:160px 160px 200px auto;gap:12px;align-items:end">
               <div style="font-weight:600;padding-bottom:8px">${esc(x.f.eticheta)}</div>
               <label class="field"><span>Seria</span><input name="serie" value="${esc(x.c.serie)}" maxlength="10" required></label>
               <label class="field"><span>Următorul număr</span><input name="urmator" type="number" min="1" step="1" value="${esc(String(x.c.urmator))}" required></label>
               <div><button class="btn" type="submit">Salvează</button></div>
             </div>
           </form>`
             )
             .join("")}
           <form method="post" action="/avize/contor" class="form" style="margin-top:10px" data-contor-firma="cm">
             <input type="hidden" name="firma" value="cm">
             <div style="display:grid;grid-template-columns:160px 160px 200px auto;gap:12px;align-items:end">
               <div style="font-weight:600;padding-bottom:8px">Cash Machine</div>
               <label class="field"><span>Seria</span><input name="serie" value="${esc(c.serie)}" maxlength="10" required></label>
               <label class="field"><span>Următorul număr</span><input name="urmator" type="number" min="1" step="1" value="${esc(String(c.urmator))}" required></label>
               <div><button class="btn" type="submit">Salvează</button></div>
             </div>
             <p class="ajutor" style="margin-top:8px">
               Fiecare firmă are seria și numerele ei; două firme nu pot avea aceeași serie.
               Numerotarea continuă de la avizele din SmartBill (CHMA 1388). Dacă se mai emit avize pe aceeași serie și din
               SmartBill, numerele se dublează — scoate avizele pe seria asta doar de aici, sau folosește aici altă serie.
               Un număr deja folosit în seria aleasă nu se poate pune.
             </p>
           </form>
         </details>`
      : "";

    // Unde e SmartBill pe aceeași serie (lib/serii-smartbill.js).
    const SS = require("../lib/serii-smartbill");
    const stSb = SS.stare(c, await require("./punte-rute").seriaVazuta(db, "aviz"), "aviz");
    const blocSb = `<p data-smartbill-serie="${stSb.fel}" style="max-width:820px;font-size:13px;${
      stSb.fel === "in-urma" ? "border-left:4px solid var(--warn);padding:8px 12px;background:var(--surface-2,#faf7ef)" : "color:var(--text-muted)"
    }">${esc(stSb.text)}</p>`;
    const body = `
      ${subnav(ctx.user, "/avize")}
      ${mesaj}${eroare}
      ${blocSb}
      <div class="toolbar">
        <a class="btn" href="/avize/nou">+ Aviz nou</a>
        <span style="color:var(--text-muted);font-size:13px;margin-left:8px">Următorul aviz: <strong>${esc(c.serie)} ${esc(String(c.urmator))}</strong>${alte
          .map((x) => ` · ${esc(x.f.eticheta)}: <strong>${esc(x.c.serie)} ${esc(String(x.c.urmator))}</strong>`)
          .join("")}${
          tot ? "" : ` · <span data-doar-ale-mele>vezi avizele tale și ale clienților tăi</span>`
        }</span>
      </div>
      ${
        lista.length
          ? table(
              ["Aviz", "Firma", "Data", "Client", "Comanda", "Linii", "De unde", "Întocmit de", "Stare"],
              lista.map((a) => [
                `<a href="/avize/${a.id}" target="_blank"><strong>${esc(a.serie)} ${esc(String(a.numar))}</strong></a>
                 <a href="/avize/${a.id}?pdf=1" target="_blank" class="btn secondary small" data-pdf="${a.id}" title="Deschide avizul și fereastra de salvare ca PDF" style="margin-left:6px">PDF</a>`,
                esc(AV.firmaEmitenta(a.firma).eticheta),
                esc(AV.dataAviz(a.data)),
                esc(a.client_nume || "—"),
                esc(a.comanda_numar || "—"),
                esc(String(a.nr_linii || 0)),
                a.sursa === "depozit" ? "ieșire din depozit" : "manual",
                esc(a.creat_de || "—"),
                Number(a.anulat) === 1 ? `<span class="badge rosu">anulat</span>` : `<span class="badge verde">emis</span>`,
              ])
            )
          : `<p style="color:var(--text-muted)">Niciun aviz încă. Avizele apar aici când scoți marfă din depozit pe o comandă, sau când faci unul manual.</p>`
      }
      ${formContor}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Avize de însoțire", active: "/avize", body }));
  });

  // ---- Contorul (doar admin) ---------------------------------------------------
  router.post("/avize/contor", async (ctx) => {
    if (!eAdmin(ctx.user)) return redirect(ctx.res, "/avize?eroare=" + encodeURIComponent("Doar administratorul poate schimba seria și numărul."));
    const { f: FE, cSerie, cUrmator } = cheiContor(ctx.body.firma);
    const serie = String(ctx.body.serie || "").trim().toUpperCase();
    const urmator = nr(ctx.body.urmator);
    if (!/^[A-Z0-9-]{1,10}$/.test(serie)) return redirect(ctx.res, "/avize?eroare=" + encodeURIComponent("Seria: litere, cifre sau cratimă, cel mult 10."));
    // Două firme nu pot împărți o serie: numerele s-ar călca între ele.
    for (const alta of AV.FIRME_EMITENTE) {
      if (alta.cheie === FE.cheie) continue;
      if ((await contor(alta.cheie)).serie === serie) {
        return redirect(ctx.res, "/avize?eroare=" + encodeURIComponent(`Seria ${serie} e a firmei ${alta.eticheta}. Alege altă serie pentru ${FE.eticheta}.`));
      }
    }
    if (!urmator) return redirect(ctx.res, "/avize?eroare=" + encodeURIComponent("Următorul număr trebuie să fie un întreg mai mare ca 0."));
    const max = await db.prepare("SELECT MAX(numar) AS m FROM avize WHERE serie = ?").get(serie);
    const ultim = Number((max && max.m) || 0);
    if (urmator <= ultim) {
      return redirect(ctx.res, "/avize?eroare=" + encodeURIComponent(`În seria ${serie} există deja avize până la nr. ${ultim}. Următorul poate fi cel puțin ${ultim + 1}.`));
    }
    const azi = aziRo();
    await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?) ON CONFLICT (cheie) DO UPDATE SET valoare = EXCLUDED.valoare, actualizat_la = EXCLUDED.actualizat_la").run(cSerie, serie, azi);
    await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?) ON CONFLICT (cheie) DO UPDATE SET valoare = EXCLUDED.valoare, actualizat_la = EXCLUDED.actualizat_la").run(cUrmator, String(urmator), azi);
    console.log(`[avize] contor schimbat (${FE.eticheta}): ${serie} ${urmator} de ${ctx.user.nume}`);
    redirect(ctx.res, "/avize?ok=" + encodeURIComponent(`Următorul aviz ${FE.eticheta} va fi ${serie} ${urmator}.`));
  });

  // ---- Avizul manual -----------------------------------------------------------
  async function formular(ctx, { eroare, valori } = {}) {
    const v = valori || {};
    const tot = areAvize(ctx.user);
    const eu = Number(ctx.user && ctx.user.id) || 0;
    const parteneri = await db
      .prepare(`SELECT p.id, p.nume, p.cui, p.agent_id FROM parteneri p WHERE p.tip != 'furnizor' AND ${tot ? "1 = 1" : SQL_CLIENT_AL_LUI("p")} ORDER BY p.nume`)
      .all(...(tot ? [] : [eu, eu]));
    const agenti = await db.prepare("SELECT id, nume FROM utilizatori ORDER BY nume").all();
    const produse = await db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, denumire, unitate_masura FROM produse
          WHERE COALESCE(activ, 1) = 1 ORDER BY denumire`
      )
      .all();
    const comenzi = await db
      .prepare(`SELECT c.numar, p.nume AS client FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.numar IS NOT NULL AND c.numar <> '' AND ${tot ? "1 = 1" : SQL_CLIENT_AL_LUI("p")} ORDER BY c.id DESC LIMIT 300`)
      .all(...(tot ? [] : [eu, eu]))
      .catch(() => []);
    const c = await contor();
    const linii = Array.isArray(v.linii) && v.linii.length ? v.linii : [{}, {}, {}];
    // Produsul se alege dintr-o listă în care scrie „COD — Denumire”. Ce nu e
    // în catalog se poate scrie liber: și asta merge pe aviz.
    const optiuni = produse
      .map((p) => `<option value="${esc((p.cod ? p.cod + " — " : "") + p.denumire)}" data-um="${esc(p.unitate_masura || "")}">`)
      .join("");
    const randLinie = (l) => `<tr class="aviz-rand">
        <td><input name="produs[]" list="aviz-produse" value="${esc(l.produs || "")}" placeholder="caută după cod sau denumire, sau scrie liber" style="width:100%"></td>
        <td><input name="um[]" value="${esc(l.um || "")}" placeholder="buc" style="width:90px"></td>
        <td><input name="cantitate[]" value="${esc(l.cantitate || "")}" inputmode="decimal" placeholder="0" style="width:110px;text-align:right"></td>
        <td><button type="button" class="link-btn danger aviz-scoate" title="Scoate rândul">×</button></td>
      </tr>`;

    const body = `
      ${subnav(ctx.user, "/avize")}
      ${eroare ? `<p class="alerta" style="max-width:820px;color:var(--danger);border:1px solid var(--danger);border-radius:8px;padding:10px 12px">${esc(eroare)}</p>` : ""}
      <h1 style="margin:6px 0 2px">Aviz de însoțire nou</h1>
      <p style="margin:0 0 14px;color:var(--text-muted);font-size:13px;max-width:820px">
        ${tot ? "" : `<span data-doar-clientii-mei>Poți face avize pentru clienții tăi.</span> `}Fără prețuri: clientul, produsele și cantitățile. Primește numărul următor din seria firmei alese
        (la Cash Machine, același șir ca avizele scoase din depozit) și data de azi, ${esc(AV.dataAviz(aziRo()))}.
      </p>
      <form method="post" action="/avize" class="form" style="max-width:980px">
        ${AV.alegeFirma(v.firma)}
        <p class="ajutor" style="margin:-4px 0 12px">${(
          await Promise.all(AV.FIRME_EMITENTE.map(async (f) => `${esc(f.eticheta)}: următorul număr <strong>${esc((await contor(f.cheie)).serie)} ${esc(String((await contor(f.cheie)).urmator))}</strong>`))
        ).join(" · ")}. Pe aviz apar datele firmei alese.</p>
        <label class="field"><span>Client</span>
          ${cautaClient({ nume: "client_cautat", obligatoriu: true, partenerId: v.partener_id, valoare: (parteneri.find((p) => String(p.id) === String(v.partener_id)) || {}).nume })}
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px">
          <label class="field"><span>Nr. comandă (opțional)</span><input name="comanda_numar" list="aviz-comenzi" value="${esc(v.comanda_numar || "")}" placeholder="dacă nu e, nu apare pe aviz"></label>
          <label class="field"><span>Numele delegatului (opțional)</span><input name="delegat" value="${esc(v.delegat || "")}"></label>
          <label class="field"><span>Mijloc de transport (opțional)</span><input name="transport" value="${esc(v.transport || "")}" placeholder="de ex. B 123 ABC"></label>
        </div>
        <style>
          .aviz-livrare [name="livrare_email"] { display: none; }
          .aviz-livrare label:has([name="livrare_email"]), .aviz-livrare [data-livrare-la-tine] { display: none !important; }
        </style>
        <div class="aviz-livrare" data-aviz-livrare>${LL.bloc(v, { completeaza: true })}</div>
        <h2>Produse</h2>
        <table class="table" style="max-width:980px">
          <thead><tr><th>Produs</th><th>U.M.</th><th>Cantitate</th><th></th></tr></thead>
          <tbody id="aviz-linii">${linii.map(randLinie).join("")}</tbody>
        </table>
        <button type="button" class="btn small secondary" id="aviz-adauga" style="margin-top:8px">+ Adaugă produs</button>
        <label class="field" style="margin-top:14px"><span>Observații (opțional, apar pe aviz)</span><textarea name="observatii" rows="2">${esc(v.observatii || "")}</textarea></label>
        <div class="form-actions">
          <button class="btn" type="submit">Emite avizul</button>
          <a class="btn secondary" href="/avize">Renunță</a>
        </div>
      </form>
      <datalist id="aviz-produse">${optiuni}</datalist>
      <datalist id="aviz-comenzi">${comenzi.map((x) => `<option value="${esc(x.numar)}">${esc(x.client || "")}</option>`).join("")}</datalist>
      <template id="aviz-sablon">${randLinie({})}</template>
      ${cautaClientScript(randuriClienti(parteneri, agenti))}
      <script>
      (function () {
        var tb = document.getElementById("aviz-linii");
        var dl = document.getElementById("aviz-produse");
        var um = {};
        dl.querySelectorAll("option").forEach(function (o) { um[o.value] = o.getAttribute("data-um") || ""; });
        document.getElementById("aviz-adauga").addEventListener("click", function () {
          tb.appendChild(document.getElementById("aviz-sablon").content.cloneNode(true));
        });
        tb.addEventListener("click", function (ev) {
          var b = ev.target.closest(".aviz-scoate");
          if (!b) return;
          if (tb.querySelectorAll("tr.aviz-rand").length <= 1) { b.closest("tr").querySelectorAll("input").forEach(function (i) { i.value = ""; }); return; }
          b.closest("tr").remove();
        });
        // U.M.-ul produsului ales din catalog, dacă omul n-a scris altul.
        tb.addEventListener("change", function (ev) {
          if (ev.target.name !== "produs[]") return;
          var u = ev.target.closest("tr").querySelector('[name="um[]"]');
          if (u && !u.value && um[ev.target.value]) u.value = um[ev.target.value];
        });
      })();
      </script>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Aviz nou", active: "/avize", body }));
  }

  // Avizul unei comenzi nu se mai face din comandă (Vali, 16.12.2026: „aviz din comandă să nu se mai
  // scoată, ci doar de la livrare"): se emite la ieșirea din depozit, cu ce pleacă efectiv. Adresa veche
  // /avize/nou?comanda=<id> trimite acolo. Avizul de mână, fără comandă, rămâne în meniul Avize.
  router.get("/avize/nou", async (ctx) => {
    const id = nr(ctx.query && ctx.query.comanda);
    if (id) return redirect(ctx.res, `/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${id}`);
    await formular(ctx);
  });

  // Produsul scris în căsuță: „COD — Denumire” din listă, codul singur, sau
  // denumirea exactă. Ce nu se găsește rămâne text liber, cu U.M.-ul scris.
  async function produsDinText(text) {
    const t = String(text || "").trim();
    if (!t) return null;
    const parti = t.split(" — ");
    const cod = parti.length > 1 ? parti[0].trim() : t;
    const gasit =
      (await db
        .prepare("SELECT id, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, denumire, unitate_masura FROM produse WHERE (TRIM(cod) = ? OR cod_generat = ?) AND COALESCE(activ, 1) = 1 ORDER BY id LIMIT 1")
        .get(cod, cod)) ||
      (await db
        .prepare("SELECT id, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, denumire, unitate_masura FROM produse WHERE LOWER(denumire) = LOWER(?) AND COALESCE(activ, 1) = 1 ORDER BY id LIMIT 1")
        .get(parti.length > 1 ? parti.slice(1).join(" — ").trim() : t));
    return gasit || { id: null, cod: null, denumire: t, unitate_masura: null };
  }

  router.post("/avize", async (ctx) => {
    const b = ctx.body || {};
    const produseScrise = [].concat(b["produs[]"] || b.produs || []);
    const umuri = [].concat(b["um[]"] || b.um || []);
    const cantitati = [].concat(b["cantitate[]"] || b.cantitate || []);
    const valori = {
      firma: AV.firmaEmitenta(b.firma).cheie,
      partener_id: b.partener_id,
      comanda_numar: b.comanda_numar,
      delegat: b.delegat,
      transport: b.transport,
      observatii: b.observatii,
      livrare_adresa: b.livrare_adresa,
      livrare_contact: b.livrare_contact,
      livrare_telefon: b.livrare_telefon,
      linii: produseScrise.map((p, i) => ({ produs: p, um: umuri[i], cantitate: cantitati[i] })),
    };
    const inapoi = (eroare) => formular(ctx, { eroare, valori });

    if (!nr(b.partener_id)) return inapoi("Alege clientul din listă — avizul nu poate pleca fără el.");
    if (!areAvize(ctx.user) && !(await eClientulLui(ctx.user, b.partener_id))) {
      return inapoi("Poți face avize doar pentru clienții tăi. Pentru alt client, vorbește cu agentul lui sau cu cineva care are Avizele.");
    }
    const linii = [];
    for (let i = 0; i < produseScrise.length; i++) {
      const text = String(produseScrise[i] || "").trim();
      const brut = String(cantitati[i] || "").trim();
      if (!text && !brut) continue;
      const cant = Number(brut.replace(/\s/g, "").replace(",", "."));
      if (!text) return inapoi(`Rândul ${i + 1} are cantitate, dar niciun produs.`);
      if (!(Number.isFinite(cant) && cant > 0)) return inapoi(`Rândul ${i + 1} (${text}): scrie o cantitate mai mare ca 0.`);
      const p = await produsDinText(text);
      linii.push({
        produs_id: p.id,
        denumire: p.denumire,
        cod: p.cod,
        um: String(umuri[i] || "").trim() || p.unitate_masura || "",
        cantitate: cant,
      });
    }
    if (!linii.length) return inapoi("Adaugă cel puțin un produs, cu cantitate.");

    // Comanda, dacă numărul scris e al unei comenzi din ERP.
    const numar = String(b.comanda_numar || "").trim();
    const comanda = numar ? await db.prepare("SELECT id, numar FROM comenzi WHERE numar = ? ORDER BY id DESC LIMIT 1").get(numar).catch(() => null) : null;
    try {
      const a = await emite({
        partenerId: b.partener_id,
        comandaId: comanda ? comanda.id : null,
        comandaNumar: numar || null,
        linii,
        creatDe: ctx.user ? ctx.user.nume : null,
        creatDeId: ctx.user ? ctx.user.id : null,
        sursa: "manual",
        firma: valori.firma,
        delegat: b.delegat,
        transport: b.transport,
        observatii: b.observatii,
        // Ce a ales omul în „Livrare la". Formular vechi, fără câmpuri: se ia a comenzii sau a clientului.
        livrare: b.livrare_adresa !== undefined || b.livrare_contact !== undefined ? { adresa: b.livrare_adresa, contact: b.livrare_contact, telefon: b.livrare_telefon } : undefined,
      });
      redirect(ctx.res, `/avize/${a.id}`);
    } catch (e) {
      return inapoi(e.message);
    }
  });

  // ---- Foaia avizului -------------------------------------------------------------
  // Aceeași foaie, de pe două adrese: /avize/:id pentru cine are bifa Avize,
  // /stocuri/ct-park/aviz/:id pentru depozitul care tocmai a scos marfa (el
  // n-are neapărat bifa Avize, dar avizul ieșirii lui trebuie să-l tipărească).
  async function foaie(ctx, inapoi) {
    const r = await citeste(ctx.params.id);
    if (!r) return send(ctx.res, 404, layout({ user: ctx.user, title: "Aviz negăsit", active: "/avize", body: "<p>Avizul nu există.</p>" }));
    const { aviz, linii } = r;
    // Pe ușa agentului (/avize/:id) se văd doar avizele lui și ale clienților
    // lui. Adresa depozitului (/stocuri/ct-park/aviz/:id) are drepturile ei.
    if (inapoi.anulare && !(await poateVedea(ctx.user, aviz))) {
      return send(
        ctx.res,
        403,
        layout({ user: ctx.user, title: "Avizul altui client", active: "/avize", body: `${subnav(ctx.user, "/avize")}<h1>Avizul nu e al unui client de-al tău</h1><p>Poți deschide avizele făcute de tine și pe cele ale clienților tăi.</p><a class="btn secondary" href="/avize">Înapoi la avize</a>` })
      );
    }
    // Avizele de dinainte de 09.12.2026 n-au livrarea scrisă pe ele: foaia o
    // arată pe a comenzii (sau pe cea obișnuită a clientului), fără să scrie
    // nimic. Odată aleasă din „Livrare la", rămâne cea aleasă — și goală, dacă
    // omul a golit-o (semnul e livrare_pusa_la).
    if (!aviz.livrare_pusa_la) {
      const liv = await LP.pentruAviz({ partenerId: aviz.partener_id, comandaId: aviz.comanda_id }).catch(() => null);
      if (liv) Object.assign(aviz, { livrare_adresa: liv.adresa, livrare_contact: liv.contact, livrare_telefon: liv.telefon });
    }
    const modificari = nr((await db.prepare("SELECT COUNT(*) AS n FROM avize_modificari WHERE aviz_id = ?").get(aviz.id).catch(() => null) || {}).n);
    const q = ctx.query || {};
    const paleti = String(q.paleti || "").replace(/[^0-9,]/g, "");
    const bara = [
      `<strong>Aviz ${esc(aviz.serie)} nr. ${esc(String(aviz.numar))}</strong>${Number(aviz.anulat) === 1 ? ' · <span class="eroare">ANULAT</span>' : ""}`,
      `<button onclick="window.print()">Tipărește</button>`,
      // Vali, 19.11.2026: „la facturi, avize, proforme să poți și salva PDF;
      // orice user care le vede poate." Butonul e în bara foii, deci îl are
      // oricine poate deschide avizul.
      `<button onclick="window.print()" title="În fereastra de tipărire alege „Salvează ca PDF”" data-pdf-aviz>Descarcă PDF</button>`,
      `<a href="${esc(inapoi.href)}">${esc(inapoi.text)}</a>`,
      paleti ? `<a href="/stocuri/ct-park/etichete?paleti=${esc(paleti)}" target="_blank">etichetele paleților (A4)</a>` : "",
      Number(aviz.anulat) !== 1 && (await poateVedea(ctx.user, aviz)) ? `<a href="/avize/${aviz.id}/modifica" data-modifica-aviz>Modifică avizul</a>` : "",
      modificari ? `<span data-aviz-modificat title="Vezi ce s-a schimbat pe pagina „Modifică avizul”">modificat de ${modificari} ${modificari === 1 ? "dată" : "ori"}</span>` : "",
      q.mesaj ? `<span>${esc(q.mesaj)}</span>` : "",
      // Anularea (Vali, 21.12.2026: „fă să putem anula avizul, dar să se vadă anulat"): o poate face cine vede
      // avizul, nu doar administratorul. Avizul rămâne în listă și pe foaie, cu „ANULAT" mare și motivul scris.
      Number(aviz.anulat) !== 1 && (await poateVedea(ctx.user, aviz))
        ? `<form method="post" action="/avize/${aviz.id}/anuleaza" style="display:inline" data-anuleaza-aviz onsubmit="return confirm('Anulezi avizul ${esc(aviz.serie)} ${esc(String(aviz.numar))}? Rămâne în listă, marcat ANULAT, iar numărul rămâne folosit. Stocul nu se mișcă de aici.')">
             <input name="motiv" placeholder="motivul anulării" required style="width:180px"> <button type="submit">Anulează</button></form>`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    // Lângă aviz: „Generează AWB Pall-Ex / Sameday", după curierul ales pe comandă (Vali, 16.12.2026).
    const baraAwb = await require("../lib/awb-curier").bara(aviz, inapoi.anulare ? `/avize/${aviz.id}/awb` : `/stocuri/ct-park/aviz/${aviz.id}/awb`).catch(() => "");
    const mesajAwb = q.awb_ok ? ` <span data-awb-ok>AWB pus pe aviz: ${esc(String(q.awb_ok))}</span>` : q.awb_eroare ? ` <span class="eroare">${esc(String(q.awb_eroare))}</span>` : "";
    send(ctx.res, 200, AV.pagina(aviz, linii, { bara: bara + mesajAwb + baraAwb + (await baraLivrare(aviz, inapoi.anulare ? `/avize/${aviz.id}/livrare` : `/stocuri/ct-park/aviz/${aviz.id}/livrare`, q)), awb: await awbAviz(aviz) }));
  }
  // Livrarea de pe aviz, aleasă înainte de tipărire (Vali, 09.12.2026: „dacă
  // sunt mai multe se aleg la generare sau printare aviz, după caz"). Avizul
  // scos din depozit pornește cu livrarea comenzii; aici se alege altă adresă
  // sau altă persoană dintre ale clientului, ori se scrie una. Cutia stă în
  // bara foii, deci nu se tipărește; e deschisă când clientul are de unde alege.
  async function baraLivrare(aviz, actiune, q) {
    if (Number(aviz.anulat) === 1) return "";
    const o = (await LP.optiuni(aviz.partener_id).catch(() => null)) || { adrese: [], contacte: [] };
    const unRand = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
    const acum = { adresa: unRand(aviz.livrare_adresa), contact: unRand(aviz.livrare_contact), telefon: unRand(aviz.livrare_telefon) };
    const multe = o.adrese.length > 1 || o.contacte.length > 1;
    // Vali, 09.12.2026: „dacă sunt deja alocate pe comandă le iei de acolo
    // direct și nu mai întrebi" — atunci cutia stă închisă și doar spune de
    // unde vin; se deschide numai dacă omul vrea să le schimbe.
    const c = nr(aviz.comanda_id) ? await db.prepare("SELECT livrare_adresa, livrare_contact FROM comenzi WHERE id = ?").get(nr(aviz.comanda_id)).catch(() => null) : null;
    const dePeComanda = Boolean(c && (unRand(c.livrare_adresa) || unRand(c.livrare_contact)));
    const intreaba = multe && !dePeComanda && !(q && q.livrare === "ok");
    const pastreaza = ["palet", "paleti"].map((k) => (q && q[k] ? `<input type="hidden" name="${k}" value="${esc(String(q[k]).replace(/[^0-9,]/g, ""))}">` : "")).join("");
    return ` <details data-aviz-livrare-alege style="display:inline-block;vertical-align:top;text-align:left"${intreaba ? " open" : ""} data-de-pe-comanda="${dePeComanda ? "1" : "0"}">
        <summary style="cursor:pointer">${
          intreaba
            ? `Livrare la — clientul are ${o.adrese.length} ${o.adrese.length === 1 ? "adresă" : "adrese"} și ${o.contacte.length} ${o.contacte.length === 1 ? "persoană" : "persoane"} de contact: alege`
            : dePeComanda
              ? "Livrarea e cea de pe comandă — schimbă"
              : "Livrare la — schimbă"
        }</summary>
        <form method="post" action="${esc(actiune)}" style="display:grid;gap:6px;min-width:340px;max-width:560px;padding:8px 0">
          ${pastreaza}
          ${
            o.adrese.length
              ? `<select data-alege-adresa onchange="var a=this.options[this.selectedIndex];if(!a.value)return;this.form.livrare_adresa.value=a.value;if(a.dataset.contact){this.form.livrare_contact.value=a.dataset.contact;this.form.livrare_telefon.value=a.dataset.telefon||'';}">
                   <option value="">alege adresa de livrare…</option>
                   ${o.adrese.map((a) => `<option value="${esc(a.text)}" data-contact="${esc(a.contact || "")}" data-telefon="${esc(a.telefon || "")}"${unRand(a.text) === acum.adresa ? " selected" : ""}>${esc(a.fel + ": " + a.text + (a.contact ? " — " + a.contact : ""))}</option>`).join("")}
                 </select>`
              : ""
          }
          <input name="livrare_adresa" value="${esc(acum.adresa)}" maxlength="400" placeholder="adresa de livrare">
          ${
            o.contacte.length
              ? `<select data-alege-contact onchange="var a=this.options[this.selectedIndex];if(!a.value)return;this.form.livrare_contact.value=a.value;this.form.livrare_telefon.value=a.dataset.telefon||'';">
                   <option value="">alege persoana de contact…</option>
                   ${o.contacte.map((c) => `<option value="${esc(c.nume)}" data-telefon="${esc(c.telefon || "")}"${unRand(c.nume) === acum.contact ? " selected" : ""}>${esc([c.nume, c.telefon, c.fel].filter(Boolean).join(" · "))}</option>`).join("")}
                 </select>`
              : ""
          }
          <span style="display:flex;gap:6px"><input name="livrare_contact" value="${esc(acum.contact)}" maxlength="120" placeholder="persoana de contact" style="flex:2"><input name="livrare_telefon" value="${esc(acum.telefon)}" maxlength="60" placeholder="telefon" style="flex:1"></span>
          <button type="submit" data-salveaza-livrarea>Pune pe aviz</button>
        </form>
      </details>`;
  }
  async function schimbaLivrarea(ctx, inapoi, verificaDreptul) {
    const aviz = await db.prepare("SELECT * FROM avize WHERE id = ?").get(nr(ctx.params.id));
    if (!aviz) return redirect(ctx.res, "/avize");
    if (verificaDreptul && !(await poateVedea(ctx.user, aviz))) return redirect(ctx.res, "/avize");
    const b = ctx.body || {};
    const unRand = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
    if (Number(aviz.anulat) !== 1) {
      await db
        .prepare("UPDATE avize SET livrare_adresa = ?, livrare_contact = ?, livrare_telefon = ?, livrare_pusa_la = ? WHERE id = ?")
        .run(unRand(b.livrare_adresa, 400) || null, unRand(b.livrare_contact, 120) || null, unRand(b.livrare_telefon, 60) || null, aziRo(), aviz.id);
      console.log(`[avize] livrarea de pe ${aviz.serie} ${aviz.numar} schimbată de ${(ctx.user && ctx.user.nume) || "?"}`);
    }
    const coada = ["palet", "paleti"].map((k) => (b[k] ? `&${k}=${encodeURIComponent(String(b[k]).replace(/[^0-9,]/g, ""))}` : "")).join("");
    redirect(ctx.res, `${inapoi}/${aviz.id}?livrare=ok${coada}`);
  }
  router.post("/avize/:id/livrare", async (ctx) => schimbaLivrarea(ctx, "/avize", true));
  // AWB-ul curierului (lib/awb-curier.js).
  async function puneAwb(ctx, inapoi, verificaDreptul) {
    const aviz = await db.prepare("SELECT * FROM avize WHERE id = ?").get(nr(ctx.params.id));
    if (!aviz) return redirect(ctx.res, "/avize");
    if (verificaDreptul && !(await poateVedea(ctx.user, aviz))) return redirect(ctx.res, "/avize");
    const r = await require("../lib/awb-curier").salveaza(aviz, (ctx.body || {}).awb, ctx.user);
    if (r.ok) console.log(`[avize] AWB ${r.curier} ${r.awb} pe ${aviz.serie} ${aviz.numar}, de ${(ctx.user && ctx.user.nume) || "?"}`);
    redirect(ctx.res, `${inapoi}/${aviz.id}?${r.ok ? "awb_ok=" + encodeURIComponent(r.awb) : "awb_eroare=" + encodeURIComponent(r.eroare)}`);
  }
  router.post("/avize/:id/awb", async (ctx) => puneAwb(ctx, "/avize", true));
  router.post("/stocuri/ct-park/aviz/:id/awb", async (ctx) => puneAwb(ctx, "/stocuri/ct-park/aviz", false));
  router.post("/stocuri/ct-park/aviz/:id/livrare", async (ctx) => schimbaLivrarea(ctx, "/stocuri/ct-park/aviz", false));

  router.get("/avize/:id", async (ctx) => {
    await foaie(ctx, { href: "/avize", text: "toate avizele", anulare: true });
  });
  router.get("/stocuri/ct-park/aviz/:id", async (ctx) => {
    const q = ctx.query || {};
    const palet = nr(q.palet);
    await foaie(ctx, palet ? { href: `/stocuri/ct-park/palet/${palet}`, text: "înapoi la palet" } : { href: "/stocuri/ct-park", text: "înapoi la depozit" });
  });

  // ---- Modificarea avizului după ce a fost creat (Vali, 21.12.2026) ----------------
  //
  // Se schimbă ce e scris pe foaie: data, delegatul, mijlocul de transport, observațiile și rândurile
  // (denumire, U.M., cantitate; rânduri noi sau scoase). Seria, numărul, clientul și firma rămân. Avizul e
  // un document: stocul nu se mișcă de aici — ce a ieșit din depozit rămâne ieșit. Fiecare schimbare se
  // scrie în avize_modificari. Poate modifica cine poate vedea avizul; cel anulat nu se mai atinge.
  const cifra = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s+/g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
  const cant = (v) => String(Math.round((Number(v) || 0) * 1000) / 1000).replace(".", ",");
  async function paginaModifica(ctx, eroare, scrise) {
    const r = await citeste(ctx.params.id);
    if (!r) return redirect(ctx.res, "/avize");
    const { aviz, linii } = r;
    if (!(await poateVedea(ctx.user, aviz))) return redirect(ctx.res, "/avize");
    if (Number(aviz.anulat) === 1) return redirect(ctx.res, `/avize/${aviz.id}?mesaj=` + encodeURIComponent("Avizul e anulat: nu se mai modifică."));
    const v = scrise || {};
    const istoric = await db.prepare("SELECT la, de, ce FROM avize_modificari WHERE aviz_id = ? ORDER BY id DESC LIMIT 30").all(aviz.id).catch(() => []);
    const rand = (l, i) => `<tr>
        <td><input type="hidden" name="linie_id[]" value="${l.id || ""}"><input name="denumire[]" value="${esc(l.denumire || "")}" maxlength="300" style="width:100%" ${l.id ? "" : 'placeholder="rând nou: denumirea"'}>${l.cod ? `<div class="mic" style="color:var(--text-muted)">${esc(l.cod)}</div>` : ""}</td>
        <td><input name="um[]" value="${esc(l.um || "")}" maxlength="20" style="width:70px"></td>
        <td><input name="cantitate[]" value="${l.cantitate == null || l.cantitate === "" ? "" : esc(typeof l.cantitate === "number" ? cant(l.cantitate) : String(l.cantitate))}" inputmode="decimal" autocomplete="off" style="width:110px"></td>
        <td>${l.id ? `<label style="white-space:nowrap"><input type="checkbox" name="scoate_${l.id}" value="1"${v["scoate_" + l.id] ? " checked" : ""}> scoate rândul</label>` : ""}</td>
      </tr>`;
    const randuri = scrise && scrise.__linii ? scrise.__linii : linii.concat([{}, {}, {}]);
    const body = `${subnav(ctx.user, "/avize")}
      <p style="margin:0 0 8px"><a href="/avize/${aviz.id}">← Avizul ${esc(aviz.serie)} ${esc(String(aviz.numar))}</a></p>
      <h1 style="margin-top:0">Modifică avizul ${esc(aviz.serie)} nr. ${esc(String(aviz.numar))}</h1>
      <p style="max-width:820px;color:var(--text-muted);font-size:13px">Client: <strong>${esc(aviz.client_nume || "")}</strong>. Se schimbă ce scrie pe foaie. Seria, numărul și clientul rămân; stocul nu se mișcă de aici — ce a ieșit din depozit rămâne ieșit. Dacă avizul a fost deja tipărit sau dat clientului, tipărește-l din nou după modificare.</p>
      ${eroare ? `<div class="flash" role="alert" style="border-color:var(--danger);color:var(--danger)">${esc(eroare)}</div>` : ""}
      <form method="post" action="/avize/${aviz.id}/modifica" class="form" style="max-width:980px" data-form-modifica-aviz>
        <div style="display:flex;gap:12px;flex-wrap:wrap">
          <label class="field"><span>Data avizului</span><input type="date" name="data" value="${esc(String(v.data || aviz.data || "").slice(0, 10))}" required></label>
          <label class="field"><span>Delegat</span><input name="delegat" value="${esc(v.delegat !== undefined ? v.delegat : aviz.delegat || "")}" maxlength="120"></label>
          <label class="field"><span>Mijloc de transport</span><input name="transport" value="${esc(v.transport !== undefined ? v.transport : aviz.mijloc_transport || "")}" maxlength="120"></label>
        </div>
        <label class="field"><span>Observații</span><textarea name="observatii" rows="2" maxlength="1000">${esc(v.observatii !== undefined ? v.observatii : aviz.observatii || "")}</textarea></label>
        <div style="overflow-x:auto"><table class="table"><thead><tr><th>Denumire</th><th>U.M.</th><th>Cantitate</th><th></th></tr></thead><tbody>${randuri.map(rand).join("")}</tbody></table></div>
        <label class="field"><span>De ce se modifică (rămâne în istoric)</span><input name="motiv" value="${esc(v.motiv || "")}" maxlength="200" required placeholder="ex. clientul a luat mai puțin, greșeală de tastare"></label>
        <button class="btn" type="submit" data-salveaza-aviz>Salvează modificările</button>
        <a class="btn secondary" href="/avize/${aviz.id}">Renunță</a>
      </form>
      ${istoric.length ? `<h2>Ce s-a schimbat până acum</h2>${table(["Când", "Cine", "Ce"], istoric.map((h) => [esc(String(h.la || "").slice(0, 16)), esc(h.de || ""), `<span style="white-space:normal">${esc(h.ce)}</span>`]))}` : ""}`;
    send(ctx.res, eroare ? 400 : 200, layout({ user: ctx.user, title: `Modifică avizul ${aviz.serie} ${aviz.numar}`, active: "/avize", body }));
  }
  router.get("/avize/:id/modifica", async (ctx) => paginaModifica(ctx));
  router.post("/avize/:id/modifica", async (ctx) => {
    const r = await citeste(ctx.params.id);
    if (!r) return redirect(ctx.res, "/avize");
    const { aviz, linii } = r;
    if (!(await poateVedea(ctx.user, aviz))) return redirect(ctx.res, "/avize");
    if (Number(aviz.anulat) === 1) return redirect(ctx.res, `/avize/${aviz.id}?mesaj=` + encodeURIComponent("Avizul e anulat: nu se mai modifică."));
    const b = ctx.body || {};
    const lista = (k) => [].concat(b[k + "[]"] || b[k] || []);
    const ids = lista("linie_id"), den = lista("denumire"), um = lista("um"), cnt = lista("cantitate");
    const unRand = (x, n) => String(x == null ? "" : x).replace(/\s+/g, " ").trim().slice(0, n);
    const scrise = { data: unRand(b.data, 10), delegat: unRand(b.delegat, 120), transport: unRand(b.transport, 120), observatii: String(b.observatii == null ? "" : b.observatii).trim().slice(0, 1000), motiv: unRand(b.motiv, 200) };
    scrise.__linii = den.map((d, i) => ({ id: nr(ids[i]) || null, denumire: d, um: um[i], cantitate: cnt[i], cod: (linii.find((l) => Number(l.id) === nr(ids[i])) || {}).cod }));
    for (const k of Object.keys(b)) if (/^scoate_\d+$/.test(k)) scrise[k] = 1;
    const inapoi = (m) => paginaModifica(ctx, m, scrise);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(scrise.data) || Number.isNaN(new Date(scrise.data + "T00:00:00Z").getTime())) return inapoi("Scrie data avizului (zi, lună, an).");
    if (!scrise.motiv) return inapoi("Scrie de ce se modifică avizul — rămâne în istoric.");
    const ce = [];
    const deScris = [], deScos = [], noi = [];
    const vazute = new Set();
    for (let i = 0; i < den.length; i++) {
      const id = nr(ids[i]);
      const d = unRand(den[i], 300), u = unRand(um[i], 20), c = cifra(cnt[i]);
      if (id) {
        const l = linii.find((x) => Number(x.id) === id);
        if (!l || vazute.has(id)) continue;
        vazute.add(id);
        if (scrise["scoate_" + id]) { deScos.push(l); continue; }
        if (!d) return inapoi("Un rând a rămas fără denumire. Dacă nu mai trebuie, bifează „scoate rândul”.");
        if (!(c > 0) || c > 1e9) return inapoi(`Cantitatea de la „${d.slice(0, 60)}” trebuie să fie un număr mai mare ca zero. Dacă rândul nu mai trebuie, bifează „scoate rândul”.`);
        const s = [];
        if (d !== unRand(l.denumire, 300)) s.push(`denumirea „${unRand(l.denumire, 80)}” → „${d.slice(0, 80)}”`);
        if (u !== unRand(l.um, 20)) s.push(`U.M. ${unRand(l.um, 20) || "—"} → ${u || "—"}`);
        if (Math.abs(c - (Number(l.cantitate) || 0)) > 1e-9) s.push(`cantitatea ${cant(l.cantitate)} → ${cant(c)}`);
        if (s.length) { deScris.push({ id, d, u, c }); ce.push(`${unRand(l.denumire, 60)}: ${s.join(", ")}`); }
      } else if (d || String(cnt[i] || "").trim()) {
        if (!d) return inapoi("Un rând nou are cantitate, dar nu are denumire.");
        if (!(c > 0) || c > 1e9) return inapoi(`Rândul nou „${d.slice(0, 60)}” n-are cantitate.`);
        noi.push({ d, u, c });
      }
    }
    if (linii.length - deScos.length + noi.length < 1) return inapoi("Avizul trebuie să rămână cu cel puțin un rând. Dacă nu mai e bun deloc, îl anulează un administrator.");
    const cap = [];
    if (scrise.data !== String(aviz.data || "").slice(0, 10)) cap.push(`data ${AV.dataAviz(aviz.data)} → ${AV.dataAviz(scrise.data)}`);
    if (scrise.delegat !== unRand(aviz.delegat, 120)) cap.push(`delegat „${unRand(aviz.delegat, 60)}” → „${scrise.delegat.slice(0, 60)}”`);
    if (scrise.transport !== unRand(aviz.mijloc_transport, 120)) cap.push(`transport „${unRand(aviz.mijloc_transport, 60)}” → „${scrise.transport.slice(0, 60)}”`);
    if (scrise.observatii !== String(aviz.observatii || "").trim()) cap.push("observațiile");
    for (const l of deScos) ce.push(`scos rândul ${unRand(l.denumire, 60)} (${cant(l.cantitate)} ${unRand(l.um, 20)})`);
    for (const n of noi) ce.push(`rând nou ${n.d.slice(0, 60)} (${cant(n.c)} ${n.u})`);
    const tot = cap.concat(ce);
    if (!tot.length) return redirect(ctx.res, `/avize/${aviz.id}?mesaj=` + encodeURIComponent("Nimic de schimbat: avizul a rămas la fel."));
    if (cap.length) await db.prepare("UPDATE avize SET data = ?, delegat = ?, mijloc_transport = ?, observatii = ? WHERE id = ?").run(scrise.data, scrise.delegat || null, scrise.transport || null, scrise.observatii || null, aviz.id);
    for (const x of deScris) await db.prepare("UPDATE avize_linii SET denumire = ?, um = ?, cantitate = ? WHERE id = ? AND aviz_id = ?").run(x.d, x.u || null, x.c, x.id, aviz.id);
    for (const l of deScos) await db.prepare("DELETE FROM avize_linii WHERE id = ? AND aviz_id = ?").run(l.id, aviz.id);
    for (const n of noi) {
      const p = await produsDinText(n.d);
      await db.prepare("INSERT INTO avize_linii (aviz_id, produs_id, denumire, cod, um, cantitate) VALUES (?, ?, ?, ?, ?, ?)").run(aviz.id, (p && p.id) || null, (p && p.id && p.denumire) || n.d, (p && p.cod) || null, n.u || (p && p.unitate_masura) || null, n.c);
    }
    await db.prepare("INSERT INTO avize_modificari (aviz_id, de, ce) VALUES (?, ?, ?)").run(aviz.id, (ctx.user && ctx.user.nume) || "?", `${tot.join("; ")}. Motiv: ${scrise.motiv}`.slice(0, 2000));
    console.log(`[avize] ${aviz.serie} ${aviz.numar} modificat de ${(ctx.user && ctx.user.nume) || "?"}: ${tot.join("; ").slice(0, 300)}`);
    redirect(ctx.res, `/avize/${aviz.id}?mesaj=` + encodeURIComponent("Aviz modificat. Tipărește-l din nou dacă a fost deja dat."));
  });

  // ---- Anularea (doar admin) ------------------------------------------------------
  router.post("/avize/:id/anuleaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const motiv = String((ctx.body && ctx.body.motiv) || "").replace(/\s+/g, " ").trim().slice(0, 200);
    const aviz = await db.prepare("SELECT * FROM avize WHERE id = ?").get(nr(ctx.params.id));
    if (!aviz) return redirect(ctx.res, "/avize");
    if (!(await poateVedea(ctx.user, aviz))) return redirect(ctx.res, "/avize?eroare=" + encodeURIComponent("Poți anula doar avizele făcute de tine sau ale clienților tăi."));
    const foaia = (m) => redirect(ctx.res, `/avize/${aviz.id}?mesaj=` + encodeURIComponent(m));
    if (Number(aviz.anulat) === 1) return foaia("Avizul e deja anulat.");
    if (!motiv) return foaia("Scrie motivul anulării.");
    await db.prepare("UPDATE avize SET anulat = 1, motiv_anulare = ? WHERE id = ? AND COALESCE(anulat, 0) = 0").run(`${motiv} (${ctx.user.nume}, ${AV.dataAviz(aziRo())})`, aviz.id);
    await db.prepare("INSERT INTO avize_modificari (aviz_id, de, ce) VALUES (?, ?, ?)").run(aviz.id, ctx.user.nume || "?", `aviz anulat. Motiv: ${motiv}`).catch(() => {});
    console.log(`[avize] anulat ${aviz.serie} ${aviz.numar} de ${ctx.user.nume}: ${motiv}`);
    foaia(`Avizul ${aviz.serie} ${aviz.numar} e anulat. Rămâne în listă, marcat ANULAT; numărul rămâne folosit.`);
  });

}

module.exports = { register, emite, deCompletat, citeste, contor, aziRo, awbAviz, eClientulLui, poateVedea };
