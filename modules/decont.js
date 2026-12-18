"use strict";
// Decontul lunar al agentului de vânzări.
//
// Regula, așa cum a dat-o Vali (din august 2026 încolo):
//
//   1. Salariul brut vine din statele de plată din Drive — diferă de la lună
//      la lună și ARE deja comisionul în el. De-aia comisionul nu se mai scade
//      încă o dată din marjă: ar fi numărat de două ori.
//   2. Din încasările aduse de agent se scoate costul mărfii → asta e marja.
//   3. Mașina și carburantul ies tot din marjă. Cost total = brut + CAM +
//      mașină + carburant + alte.
//   4. Ce rămâne din marjă după costul lui se împarte: cât ia firma, cât ia el
//      — în lei și în procente.
//   5. Comisionul câștigat în lună:
//        • vânzări încasate (fără TVA) peste prag  → cel mai mare dintre
//          10% din marjă și 2% din vânzările încasate;
//        • sub prag                                 → 10% din marjă.
//      Dacă marja lunii e negativă, se reportează MARJA ÎNTREAGĂ, nu 10% din
//      ea, și se scade din comisioanele lunilor următoare până se acoperă.
//   6. Baza e ce s-a ÎNCASAT în lună, indiferent în ce lună s-a emis factura
//      — dar din anul curent. Iar o factură neîncasată 12 luni e pierdută
//      pentru agent: nu mai intră nici în bază, nici în marjă.
//
// Reportul nu se ține într-un tabel, ci se recalculează de fiecare dată din
// luna de start încoace. Așa, dacă se corectează o factură veche, tot lanțul
// se îndreaptă singur — nu rămâne un sold greșit înghețat undeva.
const db = require("../lib/db");
// Plățile plus facturile cu minus (de la 01.12.2026) — lib/comision-baza.js.
const cb = require("../lib/comision-baza");

// Costul unei linii se ia în calcul doar dacă e credibil. O linie cu preț de
// achiziție de peste cinci ori mai mare decât ce s-a încasat pe ea (plus 100
// de lei, ca să nu se agațe de fleacuri) nu e marjă proastă, e o greșeală de
// date: fie prețul produsului e luat în altă unitate, fie cantitatea de pe
// factură a fost importată strâmb — 1.720 bucăți la 1 leu în loc de o rolă la
// 1.720 de lei. Astfel de linii se numără la „fără cost", exact ca cele fără
// produs identificat, iar rapoartele spun pe față că marja e o estimare în
// plus. Praguri identice cu verificarea „cost de marfă aberant" din
// modules/verificari.js, ca cele două să arate aceleași rânduri.
const cost = require("../lib/cost");
const { esc, money, layout, table, subnavFinanciar } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const costuri = require("./costuri");
// Regula propusă pe 09.11.2026, pusă doar alături de cea de acum.
const CC = require("../lib/comision-comparativ");

// Comparativul e doar al lui Vali — „dă-mi mie doar comparativ". Se cer și
// rolul, și contul lui: un alt admin nu-l vede până nu hotărăște el.
const DOAR_VALI = "valentin.oeru@cashmachine.ro";
const eVali = (u) => Boolean(u && u.rol === "admin" && String(u.email || "").trim().toLowerCase() === DOAR_VALI);

// Parametrii regulii. Se pot schimba din pagină — nu sunt bătuți în cod,
// fiindcă un prag și un procent se schimbă mai des decât o aplicație.
const IMPLICITE = {
  decont_de_la: "2026-08",
  decont_prag: "250000",
  decont_pct_marja: "10",
  decont_pct_vanzari: "2",
};

async function setare(cheie) {
  try {
    const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(cheie);
    if (r && r.valoare !== null && r.valoare !== undefined && r.valoare !== "") return r.valoare;
  } catch (e) {
    /* tabelul poate lipsi la prima pornire */
  }
  return IMPLICITE[cheie];
}

async function scrieSetare(cheie, valoare) {
  const t = new Date().toISOString().slice(0, 19).replace("T", " ");
  const exista = await db.prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(cheie);
  if (exista) await db.prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(valoare, t, cheie);
  else await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(cheie, valoare, t);
}

function lunaCurenta() {
  return new Date().toISOString().slice(0, 7);
}

function sfarsitLuna(luna) {
  const [a, l] = luna.split("-").map(Number);
  const d = new Date(Date.UTC(a, l, 0));
  return d.toISOString().slice(0, 10);
}

function lunaUrmatoare(luna) {
  const [a, l] = luna.split("-").map(Number);
  const d = new Date(Date.UTC(a, l, 1));
  return d.toISOString().slice(0, 7);
}

function luniIntre(de, pana) {
  const out = [];
  let l = de;
  for (let i = 0; i < 120 && l <= pana; i++) {
    out.push(l);
    l = lunaUrmatoare(l);
  }
  return out;
}

// Încasările lunii, pe agent, aduse la valoare FĂRĂ TVA.
//
// Plățile se fac pe total factură, cu TVA. Ca să știm cât din ele e bază de
// comision, fiecare plată se împarte în proporția netului din brutul facturii
// ei. La fel se face și cu costul mărfii: dacă s-a încasat jumătate din
// factură, intră jumătate din costul mărfii de pe ea.
async function incasariPeAgent(luna) {
  const de = `${luna}-01`;
  const pana = sfarsitLuna(luna);
  const COST_LINIE = cost.costLinie(await cost.rataFirma());
  const randuri = await db
    .prepare(
      `SELECT p.agent_id AS agent_id,
              f.id AS factura_id,
              f.data_emiterii AS emisa,
              pl.data AS platita,
              pl.storno AS storno,
              COALESCE(pl.suma, 0) AS platit,
              COALESCE(n.net, 0) AS net,
              COALESCE(b.brut, 0) AS brut,
              COALESCE(c.cost, 0) AS cost_marfa,
              COALESCE(c.venit_cu_cost, 0) AS venit_cu_cost
         FROM ${cb.PLATI} pl
         JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = pl.factura_id
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n
              ON n.factura_id = f.id
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva,0)/100.0)) AS brut FROM facturi_linii GROUP BY factura_id) b
              ON b.factura_id = f.id
         LEFT JOIN (SELECT fl.factura_id, SUM(${COST_LINIE}) AS cost,
                            SUM(${cost.VENIT_CU_COST_REAL}) AS venit_cu_cost
                      FROM facturi_linii fl LEFT JOIN produse pr ON pr.id = fl.produs_id
                     GROUP BY fl.factura_id) c
              ON c.factura_id = f.id
        WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND COALESCE(f.intercompany,0) = 0
          AND p.agent_id IS NOT NULL AND pl.data >= ? AND pl.data <= ?`
    )
    .all(de, pana);

  const anul = luna.slice(0, 4);
  const peAgent = new Map();
  // Doua motive pentru care o incasare nu intra in decont, numarate separat ca
  // sa se vada care cat taie: factura e dintr-un an trecut, sau a stat neincasata
  // mai mult de 12 luni. Practic se suprapun (in acelasi an calendaristic nu poti
  // depasi 12 luni), de-aia le aratam pe amandoua, nu una singura.
  let pierduteTermen = 0;
  let pierduteAnVechi = 0;
  for (const r of randuri) {
    const emisa = String(r.emisa || "").slice(0, 10);
    const platita = String(r.platita || "").slice(0, 10);
    const platit0 = Number(r.platit) || 0;
    const intarziere = emisa && platita ? luniIntre12(emisa, platita) : 0;

    // Regula celor 12 luni: o factura care n-a fost incasata un an e pierduta
    // pentru agent - nu mai intra nici in baza, nici in marja.
    if (intarziere > 12) {
      pierduteTermen += platit0;
      continue;
    }

    // Factura trebuie sa fie din anul curent. Ce s-a incasat pe facturi din
    // anii trecuti nu mai e baza nimanui.
    if (emisa.slice(0, 4) !== anul) {
      pierduteAnVechi += platit0;
      continue;
    }

    const brut = Number(r.brut) || 0;
    const net = Number(r.net) || 0;
    const platit = Number(r.platit) || 0;
    // cât din factură s-a încasat în luna asta
    //
    // Factura cu minus (Vali, 18.12.2026: „ia în calcul și facturile cu
    // minus… ia-le oricum atunci când apar"): rândul ei din cb.PLATI are suma
    // egală cu totalul ei, deci partea e 1 și intră întreagă, cu minus — și
    // netul, și costul mărfii de pe ea. O plată veche pusă pe un storno de
    // dinainte de 01.12.2026 rămâne pe dinafară, ca până acum.
    const eStorno = Number(r.storno) === 1 && brut < 0;
    const parte = eStorno ? Math.min(1, platit / brut) : brut > 0 ? Math.min(1, platit / brut) : net > 0 ? Math.min(1, platit / net) : 0;
    const incasatNet = net * parte;
    const costMarfa = (Number(r.cost_marfa) || 0) * parte;
    const a = peAgent.get(r.agent_id) || { incasat_net: 0, cost_marfa: 0, facturi: new Set(), fara_cost: 0 };
    a.incasat_net += incasatNet;
    a.cost_marfa += costMarfa;
    a.facturi.add(r.factura_id);
    // „Fără cost" înseamnă acum „cost estimat cu rata firmei", nu „cost zero" —
    // de când costul nu mai rămâne niciodată gol, singura întrebare onestă e cât
    // din el e măsurat. Partea neacoperită de venit_cu_cost e cea estimată.
    // La factura cu minus totul e cu semn schimbat: partea cu cost estimat
    // scade din „fără cost", altfel acoperirea ar ieși mai proastă decât e.
    if (eStorno) {
      const netCuCostS = Math.max(net, Math.min(0, Number(r.venit_cu_cost) || 0));
      a.fara_cost += Math.min(0, (net - netCuCostS) * parte);
      peAgent.set(r.agent_id, a);
      continue;
    }
    const netCuCost = Math.min(net, Number(r.venit_cu_cost) || 0);
    a.fara_cost += Math.max(0, (net - netCuCost) * parte);
    peAgent.set(r.agent_id, a);
  }
  peAgent.pierduteTermen = pierduteTermen;
  peAgent.pierduteAnVechi = pierduteAnVechi;
  return peAgent;
}

// Ce a FACTURAT agentul în lună, fără TVA, cu costul mărfii de pe facturi —
// baza regulii propuse pe 09.11.2026 (lib/comision-comparativ.js). Agentul e
// cel al clientului, ca în tot decontul. `pana` = ziua până la care se ia,
// pentru „la zi".
async function facturatCuMarja(luna, pana) {
  const COST_LINIE = cost.costLinie(await cost.rataFirma());
  const randuri = await db
    .prepare(
      `SELECT p.agent_id AS agent_id, f.id AS factura_id, f.serie, f.numar, f.data_emiterii AS emisa,
              p.nume AS client,
              COALESCE(n.net, 0) AS net,
              COALESCE(c.cost, 0) AS cost_marfa,
              COALESCE(c.venit_cu_cost, 0) AS venit_cu_cost
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n
              ON n.factura_id = f.id
         LEFT JOIN (SELECT fl.factura_id, SUM(${COST_LINIE}) AS cost,
                            SUM(${cost.VENIT_CU_COST_REAL}) AS venit_cu_cost
                      FROM facturi_linii fl LEFT JOIN produse pr ON pr.id = fl.produs_id
                     GROUP BY fl.factura_id) c
              ON c.factura_id = f.id
        WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND COALESCE(f.intercompany,0) = 0
          AND p.agent_id IS NOT NULL AND f.data_emiterii >= ? AND f.data_emiterii <= ?
        ORDER BY f.data_emiterii, f.id`
    )
    .all(`${luna}-01`, pana || sfarsitLuna(luna));
  const peAgent = new Map();
  for (const r of randuri) {
    const k = Number(r.agent_id);
    const a = peAgent.get(k) || { net: 0, cost: 0, fara_cost: 0, facturi: [] };
    const net = Number(r.net) || 0;
    a.net += net;
    a.cost += Number(r.cost_marfa) || 0;
    a.fara_cost += Math.max(0, net - Math.min(net, Number(r.venit_cu_cost) || 0));
    a.facturi.push({
      id: Number(r.factura_id),
      document: [r.serie, r.numar].filter(Boolean).join(" ") || "#" + r.factura_id,
      emisa: String(r.emisa || "").slice(0, 10),
      client: r.client,
      net,
      cost: Number(r.cost_marfa) || 0,
    });
    peAgent.set(k, a);
  }
  return peAgent;
}

// Câte luni au trecut între emitere și încasare.
function luniIntre12(emisa, platita) {
  const a = new Date(emisa + "T00:00:00Z");
  const b = new Date(platita + "T00:00:00Z");
  if (isNaN(a) || isNaN(b)) return 0;
  return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + (b.getUTCDate() >= a.getUTCDate() ? 0 : -1);
}

// Ce a facturat agentul în lună — nu intră în comision, dar e bun de văzut
// alături de încasări: diferența dintre ele e ce a vândut și n-a încasat.
async function facturatPeAgent(luna) {
  const randuri = await db
    .prepare(
      `SELECT p.agent_id AS agent_id, COALESCE(SUM(n.net), 0) AS net
         FROM (SELECT * FROM facturi WHERE activ = 1) f JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n
              ON n.factura_id = f.id
        WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND COALESCE(f.intercompany,0) = 0
          AND p.agent_id IS NOT NULL AND f.data_emiterii >= ? AND f.data_emiterii <= ?
        GROUP BY p.agent_id`
    )
    .all(`${luna}-01`, sfarsitLuna(luna));
  return new Map(randuri.map((r) => [r.agent_id, Number(r.net) || 0]));
}

// Comisionul câștigat într-o lună, după regula lui Vali.
function comisionLunar(marja, incasatNet, reguli) {
  const dinMarja = (marja * reguli.pctMarja) / 100;
  // Marja negativă se duce mai departe ÎNTREAGĂ, nu 10% din ea: luna pierdută
  // se acoperă din comisioanele următoare, până se stinge.
  if (marja < 0) return { valoare: marja, dupa: "marjă negativă, se reportează întreagă" };
  if (incasatNet > reguli.prag) {
    const dinVanzari = (incasatNet * reguli.pctVanzari) / 100;
    return dinVanzari > dinMarja
      ? { valoare: dinVanzari, dupa: `${reguli.pctVanzari}% din încasări` }
      : { valoare: dinMarja, dupa: `${reguli.pctMarja}% din marjă` };
  }
  return { valoare: dinMarja, dupa: `${reguli.pctMarja}% din marjă` };
}

// Decontul complet, lună cu lună, de la data de start până la luna cerută.
// Reportul negativ se plimbă de la o lună la alta.
async function calculeaza(panaLaLuna) {
  const deLa = await setare("decont_de_la");
  const reguli = {
    prag: Number(await setare("decont_prag")) || 0,
    pctMarja: Number(await setare("decont_pct_marja")) || 0,
    pctVanzari: Number(await setare("decont_pct_vanzari")) || 0,
    deLa,
  };
  const agenti = await db.prepare("SELECT id, nume, rol FROM utilizatori WHERE activ = 1 ORDER BY nume").all();
  const luni = luniIntre(deLa, panaLaLuna);
  const report = new Map(); // agent_id -> report negativ purtat mai departe
  let ultima = null;

  for (const luna of luni) {
    const incasari = await incasariPeAgent(luna);
    const facturat = await facturatPeAgent(luna);
    const costuriLuna = new Map();
    for (const c of await costuri.costuriPeLuna(luna)) costuriLuna.set(c.utilizator.id, c);

    const randuri = [];
    for (const a of agenti) {
      const inc = incasari.get(a.id) || { incasat_net: 0, cost_marfa: 0, facturi: new Set(), fara_cost: 0 };
      const c = costuriLuna.get(a.id);
      const sume = c ? c.sume : null;
      const costTotal = sume ? sume.total : 0;
      const marja = inc.incasat_net - inc.cost_marfa;
      const marjaNeta = marja - costTotal;
      const castigat = comisionLunar(marja, inc.incasat_net, reguli);
      const reportVechi = report.get(a.id) || 0;
      const cuReport = castigat.valoare + reportVechi;
      const dePlata = Math.max(0, cuReport);
      const reportNou = Math.min(0, cuReport);
      report.set(a.id, reportNou);

      randuri.push({
        agent: a,
        facturat: facturat.get(a.id) || 0,
        incasat_net: inc.incasat_net,
        cost_marfa: inc.cost_marfa,
        fara_cost: inc.fara_cost,
        nr_facturi: inc.facturi.size,
        marja,
        cost: sume,
        cost_total: costTotal,
        marja_neta: marjaNeta,
        castigat: castigat.valoare,
        dupa: castigat.dupa,
        report_vechi: reportVechi,
        de_plata: dePlata,
        report_nou: reportNou,
        // cât din marja adusă rămâne firmei și cât se duce în costul agentului
        cota_agent: marja > 0 ? (costTotal / marja) * 100 : null,
        cota_firma: marja > 0 ? (marjaNeta / marja) * 100 : null,
        // cât din încasări vin de pe facturi la care ȘTIM costul mărfii
        acoperire: inc.incasat_net > 0 ? ((inc.incasat_net - inc.fara_cost) / inc.incasat_net) * 100 : null,
      });
    }
    ultima = {
      luna,
      randuri,
      pierdute_termen: incasari.pierduteTermen || 0,
      pierdute_an_vechi: incasari.pierduteAnVechi || 0,
    };
  }

  return { reguli, luni, ultima: ultima || { luna: panaLaLuna, randuri: [], pierdute_termen: 0, pierdute_an_vechi: 0 } };
}

function procent(v) {
  return v === null || !Number.isFinite(v) ? "—" : `${v.toFixed(1)}%`;
}

function register(router) {
  router.get("/costuri/decont", async (ctx) => {
    if (!ctx.user || !["admin", "financiar"].includes(ctx.user.rol)) return redirect(ctx.res, "/");
    const luna = /^\d{4}-\d{2}$/.test(String(ctx.query.luna || "")) ? String(ctx.query.luna) : lunaCurenta();
    const { reguli, ultima } = await calculeaza(luna);
    const pierdute = Number(ultima.pierdute_termen) || 0;
    const anVechi = Number(ultima.pierdute_an_vechi) || 0;
    // Și agentul care are luna doar pe minus (numai stornări) trebuie să se vadă.
    const randuri = ultima.randuri.filter((r) => Math.abs(r.incasat_net) > 0.005 || r.cost_total > 0 || r.report_vechi < 0);

    const totalMarja = randuri.reduce((s, r) => s + r.marja, 0);
    const totalCost = randuri.reduce((s, r) => s + r.cost_total, 0);
    const totalComision = randuri.reduce((s, r) => s + r.de_plata, 0);
    const faraCost = randuri.reduce((s, r) => s + r.fara_cost, 0);
    const totalIncasat = randuri.reduce((s, r) => s + r.incasat_net, 0);
    const acoperireTotala = totalIncasat > 0 ? ((totalIncasat - faraCost) / totalIncasat) * 100 : null;

    const body = `
      ${subnavFinanciar("/costuri", ctx.user)}
      <div class="toolbar" style="gap:10px;flex-wrap:wrap">
        <form method="get" action="/costuri/decont" class="inline-form">
          <label class="field" style="margin:0"><span style="font-size:12px">Luna</span>
            <input type="month" name="luna" value="${esc(luna)}" onchange="this.form.submit()">
          </label>
        </form>
        <a class="btn secondary" href="/costuri">Cost company</a>
        ${eVali(ctx.user) ? `<a class="btn secondary" href="/costuri/decont/comparativ">Comparativ: regula nouă (${money(CC.PRAG)} facturat)</a>` : ""}
      </div>

      <p style="max-width:820px;color:var(--text-muted)">
        Din încasările aduse de agent se scade costul mărfii — asta e marja. Din marjă ies mașina, carburantul și
        salariul lui. Salariul brut vine din statele de plată și are deja comisionul în el, de-aia comisionul nu se
        mai scade încă o dată. Comisionul din tabel e cel <strong>câștigat în luna asta</strong> — el se plătește
        mai departe, prin salariul unei luni următoare.
      </p>
      <p style="max-width:820px;color:var(--text-muted);font-size:13px">
        Se numără <strong>ce s-a încasat în lună</strong>, indiferent când a fost făcută factura, atâta timp cât e din
        anul curent. O factură rămasă neîncasată peste 12 luni nu mai aduce comision — nici procentul din marjă, nici
        cel din încasări nu se mai aplică pe ea. Dacă marja unei luni iese negativă, se reportează
        <strong>întreagă</strong> și se stinge din comisioanele lunilor următoare.
      </p>

      ${
        acoperireTotala !== null && acoperireTotala < 95
          ? `<div class="detail-box" style="border-left:4px solid var(--warn);margin-bottom:14px">
               <strong>O parte din costul de mai jos e estimat, nu măsurat.</strong>
               ${money(faraCost)} din ${money(totalIncasat)} încasați vin de pe facturi fără detaliu pe produse
               (cost măsurat pe ${acoperireTotala.toFixed(0)}% din încasări). Pentru ele costul se ia cu rata de cost a
               firmei, deci marja poate ieși cu câteva puncte peste sau sub realitate — dar nu mai iese egală cu
               încasarea, cum se întâmpla când costul lipsea de tot. Se îmbunătățește pe măsură ce facturile capătă
               detaliu pe produse — vezi <a href="/rapoarte/produse-fara-cost">produsele fără cost</a>.
             </div>`
          : ""
      }
      ${
        pierdute > 0 || anVechi > 0
          ? `<div class="detail-box" style="border-left:4px solid #8a6d1f;margin-bottom:14px">
               <strong>${money(pierdute + anVechi)}</strong> încasați în ${esc(luna)} nu intră în decont.
               ${pierdute > 0 ? `${money(pierdute)} sunt facturi plătite la peste 12 luni de la emitere — acolo agentul pierde comisionul. ` : ""}
               ${anVechi > 0 ? `${money(anVechi)} sunt facturi din anii trecuți, care nu mai fac baza nimănui. ` : ""}
               Nu intră nici în bază, nici în marjă.
             </div>`
          : ""
      }
      <div class="cards">
        <div class="card"><div class="label">Marjă adusă în ${esc(luna)}</div><div class="value">${money(totalMarja)}</div>
          ${acoperireTotala !== null && acoperireTotala < 95 ? `<div style="font-size:12px;color:var(--text-muted)">cost măsurat pe ${acoperireTotala.toFixed(0)}% din încasări, restul estimat cu rata firmei</div>` : ""}</div>
        <div class="card"><div class="label">Cost cu agenții</div><div class="value">${money(totalCost)}</div>
          <div style="font-size:12px;color:var(--text-muted)">brut + CAM + mașină + carburant</div></div>
        <div class="card"><div class="label">Rămâne firmei</div>
          <div class="value" style="color:${totalMarja - totalCost >= 0 ? "var(--success)" : "var(--danger)"}">${money(totalMarja - totalCost)}</div></div>
        <div class="card"><div class="label">Comision câștigat</div><div class="value">${money(totalComision)}</div>
          <div style="font-size:12px;color:var(--text-muted)">peste ${money(reguli.prag)}: max(${reguli.pctMarja}% marjă, ${reguli.pctVanzari}% încasări)</div></div>
      </div>

      ${table(
        ["Agent", "Facturat", "Încasat (fără TVA)", "Cost marfă", "Marjă", "Cost agent", "Rămâne firmei", "Firma / agentul", "Comision câștigat", "Report", "De plată"],
        randuri.map((r) => [
          `${esc(r.agent.nume)}<br><span style="font-size:12px;color:var(--text-muted)">${esc(r.agent.rol === "vanzari" ? "agent vânzări" : r.agent.rol)}</span>`,
          money(r.facturat),
          `${money(r.incasat_net)}<br><span style="font-size:12px;color:var(--text-muted)">${r.nr_facturi} facturi</span>`,
          `${money(r.cost_marfa)}${
            r.acoperire !== null && r.acoperire < 95
              ? `<br><span style="font-size:12px;color:var(--text-muted)">măsurat pe ${r.acoperire.toFixed(0)}%</span>`
              : ""
          }`,
          `<strong>${money(r.marja)}</strong>${r.acoperire !== null && r.acoperire < 95 ? '<br><span style="font-size:12px;color:#b3261e">estimare</span>' : ""}`,
          `${money(r.cost_total)}${r.cost ? `<br><span style="font-size:12px;color:var(--text-muted)">brut ${money(r.cost.brut)} · mașină ${money(r.cost.masina)} · carburant ${money(r.cost.carburant)}</span>` : '<br><span class="badge gri">fără cost definit</span>'}`,
          `<span style="color:${r.marja_neta >= 0 ? "var(--success)" : "var(--danger)"}">${money(r.marja_neta)}</span>`,
          `${procent(r.cota_firma)} / ${procent(r.cota_agent)}`,
          `${money(r.castigat)}<br><span style="font-size:12px;color:var(--text-muted)">${esc(r.dupa)}</span>`,
          r.report_vechi < 0 ? `<span style="color:var(--danger)">${money(r.report_vechi)}</span>` : "—",
          `<strong${r.acoperire !== null && r.acoperire < 95 ? ' style="color:#b3261e"' : ""}>${money(r.de_plata)}</strong>${
            r.report_nou < 0 ? `<br><span style="font-size:12px;color:var(--danger)">rămâne ${money(r.report_nou)} pentru luna viitoare</span>` : ""
          }`,
        ])
      )}

      ${
        ctx.user.rol === "admin"
          ? `<details style="margin-top:16px">
               <summary style="cursor:pointer;color:var(--text-muted)">Regula de comision</summary>
               <form method="post" action="/costuri/decont/reguli" class="form" style="max-width:640px;margin-top:10px">
                 <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
                   <label class="field"><span>Se aplică din luna</span><input type="month" name="decont_de_la" value="${esc(reguli.deLa)}"></label>
                   <label class="field"><span>Prag vânzări încasate / lună (lei, fără TVA)</span><input type="number" step="1" name="decont_prag" value="${esc(String(reguli.prag))}"></label>
                 </div>
                 <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
                   <label class="field"><span>Procent din marjă</span><input type="number" step="0.1" name="decont_pct_marja" value="${esc(String(reguli.pctMarja))}"></label>
                   <label class="field"><span>Procent din încasări, peste prag</span><input type="number" step="0.1" name="decont_pct_vanzari" value="${esc(String(reguli.pctVanzari))}"></label>
                 </div>
                 <div class="form-actions"><button class="btn" type="submit">Salvează regula</button></div>
               </form>
             </details>`
          : ""
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Decont agenți — ${luna}`, active: "/costuri", body }));
  });

  // ---- Comparativul: regula propusă lângă cea de acum, luna în curs ---------
  //
  // Se calculează la fiecare deschidere din facturile și încasările din ERP,
  // deci se mișcă singur cum intră facturile; pagina se mai reîncarcă singură
  // la 5 minute, ca să poată sta deschisă.
  router.get("/costuri/decont/comparativ", async (ctx) => {
    if (!eVali(ctx.user)) return redirect(ctx.res, "/costuri/decont");
    const azi = new Date().toISOString().slice(0, 10);
    const luna = /^\d{4}-\d{2}$/.test(String(ctx.query.luna || "")) ? String(ctx.query.luna) : lunaCurenta();
    const pana = luna === azi.slice(0, 7) ? azi : sfarsitLuna(luna);
    const { reguli, ultima } = await calculeaza(luna);
    const facturat = await facturatCuMarja(luna, pana);
    const agenti = await db.prepare("SELECT id, nume, rol FROM utilizatori ORDER BY nume").all();
    const rs = CC.randuri(agenti, facturat, ultima.randuri);
    const t = CC.totaluri(rs);
    let ultimaFactura = null;
    for (const f of facturat.values()) for (const x of f.facturi) if (!ultimaFactura || x.emisa > ultimaFactura.emisa || (x.emisa === ultimaFactura.emisa && x.id > ultimaFactura.id)) ultimaFactura = x;
    const semn = (v) => `<span style="color:${v > 0.005 ? "var(--success)" : v < -0.005 ? "var(--danger)" : "inherit"}">${v > 0.005 ? "+" : ""}${money(v)}</span>`;
    const mic = (s) => `<br><span style="font-size:12px;color:var(--text-muted)">${s}</span>`;
    const ora = new Date().toLocaleTimeString("ro-RO", { timeZone: "Europe/Bucharest", hour: "2-digit", minute: "2-digit" });

    const body = `
      ${subnavFinanciar("/costuri", ctx.user)}
      <div class="toolbar" style="gap:10px;flex-wrap:wrap">
        <form method="get" action="/costuri/decont/comparativ" class="inline-form">
          <label class="field" style="margin:0"><span style="font-size:12px">Luna</span>
            <input type="month" name="luna" value="${esc(luna)}" onchange="this.form.submit()">
          </label>
        </form>
        <a class="btn secondary" href="/costuri/decont?luna=${esc(luna)}">Decontul pe regula de acum</a>
      </div>
      <h1 style="margin:6px 0 4px">Comision: regula nouă lângă cea de acum — ${esc(luna)}${pana < sfarsitLuna(luna) ? `, la zi (${esc(pana)})` : ""}</h1>
      <p style="max-width:900px;color:var(--text-muted);margin:0 0 6px">
        Doar pentru tine. Nu schimbă nimic din comisionul calculat: decontul merge pe regula de acum.
        Actualizat la ${esc(ora)}${ultimaFactura ? `, ultima factură inclusă: ${esc(ultimaFactura.document)} din ${esc(ultimaFactura.emisa)}` : ""};
        pagina se reîncarcă singură la 5 minute.
      </p>
      <p style="max-width:900px;color:var(--text-muted);font-size:13px">
        <strong>Regula nouă:</strong> dacă tot ce a facturat agentul în lună, fără TVA, e sub ${money(CC.PRAG)},
        comisionul e ${CC.PCT_MARJA}% din marja facturilor lunii (venit fără TVA minus costul mărfii de pe ele).
        La ${money(CC.PRAG)} și peste rămâne regula de acum. Marja negativă se reportează întreagă, ca acum.<br>
        <strong>Regula de acum:</strong> din ce s-a încasat în lună — peste ${money(reguli.prag)} încasați,
        cel mai mare dintre ${reguli.pctMarja}% din marjă și ${reguli.pctVanzari}% din încasări; sub prag, ${reguli.pctMarja}% din marjă.
      </p>
      <div class="cards">
        <div class="card"><div class="label">Facturat în lună (fără TVA)</div><div class="value">${money(t.facturat)}</div></div>
        <div class="card"><div class="label">Comision, regula nouă</div><div class="value">${money(t.nou)}</div></div>
        <div class="card"><div class="label">Comision, regula de acum</div><div class="value">${money(t.actual)}</div></div>
        <div class="card"><div class="label">Diferența</div><div class="value">${semn(t.diferenta)}</div>
          <div style="font-size:12px;color:var(--text-muted)">regula nouă minus cea de acum</div></div>
      </div>
      ${table(
        ["Agent", "Facturat (fără TVA)", `Până la ${money(CC.PRAG)}`, "Marjă pe facturat", "Regula nouă", "Încasat (fără TVA)", "Marjă pe încasat", "Regula de acum", "Diferența"],
        rs.map((r) => [
          `${esc(r.agent.nume)}${mic(`${r.nr_facturi} ${r.nr_facturi === 1 ? "factură" : "facturi"}`)}${
            r.facturi.length
              ? `<details style="margin-top:4px"><summary style="cursor:pointer;font-size:12px;color:var(--text-muted)">facturile</summary>
                   <div style="font-size:12px;line-height:1.5">${r.facturi
                     .map((f) => `<a href="/facturi/${f.id}">${esc(f.document)}</a> · ${esc(f.emisa)} · ${esc(f.client || "")} · ${money(f.net)} · marjă ${money(f.net - f.cost)}`)
                     .join("<br>")}</div></details>`
              : ""
          }`,
          `<strong>${money(r.facturat)}</strong>`,
          r.sub_prag ? money(r.pana_la_prag) : '<span class="badge verde">peste prag</span>',
          `${money(r.marja_facturata)}${r.acoperire !== null && r.acoperire < 95 ? mic(`cost măsurat pe ${r.acoperire.toFixed(0)}%, restul estimat`) : ""}`,
          `<strong>${money(r.nou)}</strong>${mic(esc(r.dupa_nou))}`,
          money(r.incasat),
          money(r.marja_incasata),
          `<strong>${money(r.actual)}</strong>${r.dupa_actual ? mic(esc(r.dupa_actual)) : ""}`,
          `<strong>${semn(r.diferenta)}</strong>`,
        ])
      )}
      <p style="max-width:900px;color:var(--text-muted);font-size:13px">
        Agentul e cel al clientului de pe factură, ca în decont. Facturile anulate, ciornele și cele între firmele
        grupului nu intră. Costul mărfii se ia ca peste tot în ERP: rata din contabilitate, rețeta sau prețul de
        achiziție; unde lipsesc, se estimează cu rata firmei și scrie sub marjă cât e măsurat.
      </p>
      <script>setTimeout(function () { location.reload(); }, 5 * 60 * 1000);</script>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Comision comparativ — ${luna}`, active: "/costuri", body }));
  });

  router.post("/costuri/decont/reguli", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/costuri/decont");
    const b = ctx.body || {};
    if (/^\d{4}-\d{2}$/.test(String(b.decont_de_la || ""))) await scrieSetare("decont_de_la", String(b.decont_de_la));
    for (const k of ["decont_prag", "decont_pct_marja", "decont_pct_vanzari"]) {
      const v = Number(String(b[k] ?? "").replace(",", "."));
      if (Number.isFinite(v)) await scrieSetare(k, String(v));
    }
    redirect(ctx.res, "/costuri/decont");
  });
}

module.exports = { register, calculeaza, comisionLunar, facturatCuMarja, eVali };
