"use strict";
// Partea de rute a punții. Ține separat de logica de ingest (punte.js) doar
// ca fișierul să rămână citibil.
// Numerele curente din SmartBill, primite de la sincronizare: se țin minte
// (ca paginile să le poată arăta) și, unde SmartBill e mai departe pe aceeași
// serie, contorul ERP-ului urcă până acolo. Întoarce ce a făcut, pe tipuri.
async function aplicaSerii(randuri, db) {
  const SS = require("../lib/serii-smartbill");
  const curate = SS.curata(randuri);
  const la = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16);
  const pune = "INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?) ON CONFLICT (cheie) DO UPDATE SET valoare = EXCLUDED.valoare, actualizat_la = EXCLUDED.actualizat_la";
  const out = { citite: curate.length, urcate: {}, neatinse: {} };
  for (const tip of Object.keys(SS.TIPURI)) {
    const t = SS.TIPURI[tip];
    const erpRanduri = await db.prepare("SELECT cheie, valoare FROM setari_app WHERE cheie IN (?, ?)").all(t.serie, t.urmator);
    const erp = { serie: (erpRanduri.find((x) => x.cheie === t.serie) || {}).valoare, urmator: (erpRanduri.find((x) => x.cheie === t.urmator) || {}).valoare };
    // Doar seria ERP-ului. O altă serie e a altei firme din SmartBill ori una
    // nefolosită de ERP: nu se ține minte și nu atinge nimic.
    const aleTipului = curate.filter((x) => x.tip === tip);
    if (!aleTipului.length) continue;
    const sb = aleTipului.find((x) => x.serie === SS.cheieSerie(erp.serie));
    if (!sb) {
      out.neatinse[tip] = "altă serie decât în ERP";
      continue;
    }
    await db.prepare(pune).run(`smartbill_${tip}_vazut`, JSON.stringify({ serie: sb.serie, urmator: sb.urmator, la }), la.slice(0, 10));
    const h = SS.hotaraste(erp, sb);
    if (h.urca !== null) {
      // Doar în sus, și doar dacă între timp nu l-a urcat altcineva mai mult.
      await db
        .prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ? AND CAST(valoare AS INTEGER) < ?")
        .run(String(h.urca), la.slice(0, 10), t.urmator, h.urca);
      out.urcate[tip] = { serie: sb.serie, de_la: Number(erp.urmator), la: h.urca };
      console.log(`[punte] serii: ${tip} ${sb.serie} urcat de la ${erp.urmator} la ${h.urca} (SmartBill)`);
    } else {
      out.neatinse[tip] = h.motiv;
    }
  }
  return out;
}

// Ce a văzut ultima sincronizare la seria unui tip: { serie, urmator, la } sau null.
async function seriaVazuta(db, tip) {
  try {
    const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(`smartbill_${tip}_vazut`);
    return r && r.valoare ? JSON.parse(r.valoare) : null;
  } catch (e) {
    return null;
  }
}

module.exports = function registerRute(router, deps) {
  const { db, esc, layout, table, send, redirect, HANDLERE, acum, MAX_OCTETI, MAX_RANDURI, MAX_LOTURI_PASTRATE } = deps;
  // punte.js nu pasează money în deps, iar rapoartele de aici au nevoie de el
  const { money, pretLei } = require("../lib/render");
  const cost = require("../lib/cost");

  const STARI_SYNC = {
    ok: '<span class="badge verde">a importat</span>',
    "nimic-nou": '<span class="badge gri">nimic nou</span>',
    partial: '<span class="badge galben">parțial</span>',
    "sesiune-expirata": '<span class="badge galben">sesiune SmartBill expirată</span>',
    eroare: '<span class="badge rosu">eroare</span>',
  };

  const TIPURI_ETICHETE = {
    parteneri: "Clienți și furnizori (lista din SmartBill)",
    produse: "Produse / servicii",
    categorii_produse: "Categorii și gestiuni pe articole",
    stoc: "Stoc la zi",
    productie: "Rapoarte de producție (dau rețetele)",
    consum: "Bonuri de consum",
    profit_produs: "Profit pe produs (marja reală)",
    registru_comenzi: "Registrul de comenzi (Excel)",
  };

  // Marja pe produs, cu costul real al bunurilor vândute.
  router.get("/rapoarte/profit-produs", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const randuri = await db
      .prepare("SELECT * FROM profit_produs ORDER BY profit DESC")
      .all();
    if (!randuri.length) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Profit pe produs",
          active: "/rapoarte",
          body: `<p style="color:var(--text-muted)">Încă n-avem datele. Se aduc din SmartBill Gestiune → Rapoarte → „Profit pe produs", prin puntea de import.</p><a class="btn secondary" href="/rapoarte">Înapoi la rapoarte</a>`,
        })
      );
    }
    const bani = (v) => Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " lei";
    const acop = await cost.acoperire();
    const rataAcum = await cost.rataFirma();
    const totalNet = randuri.reduce((s, r) => s + Number(r.vanzari_nete), 0);
    const totalCost = randuri.reduce((s, r) => s + Number(r.cost), 0);
    const totalProfit = totalNet - totalCost;
    const inPierdere = randuri.filter((r) => Number(r.profit) < 0);

    const body = `
      <div class="cards">
        <div class="card"><div class="label">Vânzări nete</div><div class="value">${bani(totalNet)}</div></div>
        <div class="card"><div class="label">Costul bunurilor vândute</div><div class="value">${bani(totalCost)}</div></div>
        <div class="card"><div class="label">Profit</div><div class="value" style="color:${totalProfit >= 0 ? "var(--success)" : "var(--danger)"}">${bani(totalProfit)}</div></div>
        <div class="card"><div class="label">Marjă medie</div>
          <div class="value">${totalNet > 0 ? ((totalProfit / totalNet) * 100).toFixed(1) + "%" : "—"}</div>
          <div class="mic">${totalNet > 0 ? `${bani(totalProfit)} din ${bani(totalNet)}` : ""}</div></div>
        <div class="card"><div class="label">Produse în pierdere</div><div class="value" style="color:${inPierdere.length ? "var(--danger)" : "inherit"}">${inPierdere.length}</div></div>
      </div>
      ${
        inPierdere.length
          ? `<h2 style="color:var(--danger)">Produse vândute în pierdere</h2>
             ${table(
               ["Produs", "Vânzări nete", "Cost", "Pierdere", "Marjă %"],
               inPierdere.map((r) => [
                 esc(r.denumire),
                 bani(r.vanzari_nete),
                 bani(r.cost),
                 `<strong style="color:var(--danger)">${bani(r.profit)}</strong>`,
                 Number(r.marja_pct).toFixed(2) + "%",
               ])
             )}`
          : ""
      }
      <h2>Toate produsele (${randuri.length})</h2>
      ${table(
        ["Produs", "Gestiune", "Vânzări nete", "Cost", "Profit", "Marjă %"],
        randuri.map((r) => [
          r.produs_id ? `<a href="/produse/${r.produs_id}">${esc(r.denumire)}</a>` : esc(r.denumire),
          esc(r.gestiune || "—"),
          bani(r.vanzari_nete),
          bani(r.cost),
          `<strong style="color:${Number(r.profit) >= 0 ? "var(--success)" : "var(--danger)"}">${bani(r.profit)}</strong>`,
          Number(r.marja_pct).toFixed(2) + "%",
        ]),
        { total: ["TOTAL", "", bani(totalNet), bani(totalCost), bani(totalProfit), totalNet > 0 ? ((totalProfit / totalNet) * 100).toFixed(1) + "%" : "—"] }
      )}
      <p style="font-size:12px;color:var(--text-muted);max-width:820px">
        Cifrele vin din SmartBill Gestiune, cu costul real al bunurilor vândute — nu sunt estimate de noi.
        Acoperă produsele ținute pe gestiune; serviciile și refacturările nu apar aici.
      </p>

      <h2>Costul ăsta stă la baza marjei din tot ERP-ul</h2>
      <p class="explic" style="max-width:820px">
        Din raportul de mai sus iese, pentru fiecare produs, <strong>rata lui de cost</strong>: cât din fiecare leu
        vândut a fost marfă. Rata e mai bună decât un preț de achiziție scris de mână, fiindcă nu depinde de unitatea
        de măsură și nici de prețul la care s-a vândut unui client sau altuia. Unde produsul nu apare în raport se
        folosește prețul lui de achiziție; unde nu există nici acela, se estimează cu <strong>rata firmei</strong>
        (${rataAcum ? (rataAcum * 100).toFixed(1) + "%" : "necalculată încă"}) — ca să nu mai intre nicio vânzare în
        calcul cu marjă 100%, cum se întâmpla înainte.
      </p>
      <div class="cards">
        <div class="card"><div class="label">Produse cu cost real</div><div class="value">${acop.cu_rata}</div>
          <div class="mic">din ${acop.total} produse din catalog</div></div>
        <div class="card"><div class="label">Produse cu preț de achiziție</div><div class="value">${acop.cu_pret}</div>
          <div class="mic">treapta a doua, când lipsește costul real</div></div>
        <div class="card"><div class="label">Rata de cost a firmei</div><div class="value">${rataAcum ? (rataAcum * 100).toFixed(1) + "%" : "—"}</div>
          <div class="mic">ultima plasă de siguranță</div></div>
      </div>
      ${
        ctx.user.rol === "admin"
          ? `<div class="toolbar" style="margin-top:10px">
               <form method="post" action="/rapoarte/profit-produs/recalculeaza" class="inline-form">
                 <button class="btn" type="submit">Recalculează costurile din raportul ăsta</button>
               </form>
               <form method="post" action="/rapoarte/profit-produs/sterge-rate" class="inline-form"
                     onsubmit="return confirm('Șterge ratele de cost? Marja se întoarce la prețurile de achiziție, iar liniile fără preț ies din nou cu marjă 100%.')">
                 <button class="link-btn danger" type="submit">Renunță la costurile astea</button>
               </form>
             </div>
             <p style="font-size:12px;color:var(--text-muted);max-width:820px">
               Recalculul se face singur la fiecare import al raportului. Butonul e aici ca să-l poți da din nou,
               fără reimport, și ca să știi că se poate da înapoi dintr-un click — nu se atinge nimic altceva din date.
             </p>`
          : ""
      }
      ${ctx.query.recalculat !== undefined ? `<div class="flash">Costuri recalculate: <b>${esc(String(ctx.query.produse || 0))}</b> produse au acum rată reală, rata firmei e <b>${esc(String(ctx.query.rata || "—"))}</b>.</div>` : ""}
      ${ctx.query.sterse !== undefined ? `<div class="flash">Ratele de cost au fost șterse de pe <b>${esc(String(ctx.query.sterse))}</b> produse. Marja s-a întors la prețurile de achiziție.</div>` : ""}
      <a class="btn secondary" href="/rapoarte">Înapoi la rapoarte</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Profit pe produs", active: "/rapoarte", body }));
  });

  // Recalculul ratelor de cost, la cerere. Se face oricum automat la fiecare
  // import al raportului — butonul e pentru cazul în care vrei să-l dai din
  // nou peste un catalog de produse schimbat între timp.
  router.post("/rapoarte/profit-produs/recalculeaza", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    const r = await cost.recalculeazaRate();
    return redirect(
      ctx.res,
      "/rapoarte/profit-produs?" +
        new URLSearchParams({ recalculat: "1", produse: String(r.produse), rata: r.rata_firma ? (r.rata_firma * 100).toFixed(1) + "%" : "—" }).toString()
    );
  });

  router.post("/rapoarte/profit-produs/sterge-rate", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    const r = await cost.stergeRate();
    return redirect(ctx.res, "/rapoarte/profit-produs?sterse=" + encodeURIComponent(String(r.sterse)));
  });

  // Cutia poștală: ce a sosit din browser și așteaptă aprobarea ta.
  // Jurnalul rulărilor automate de noapte. Sincronizarea nu poate rula din cloud
  // (SmartBill n-are API care să listeze documente pe perioadă), deci rulează în
  // browserul lui Vali, noaptea. Până acum, o rulare care n-a găsit nimic arăta
  // în loguri exact ca una care a picat pentru că expirase sesiunea SmartBill.
  // De-aia fiecare rulare scrie aici o linie, chiar și când nu are ce importa.
  router.post("/import/punte/raport", async (ctx) => {
    const raspunde = (cod, obj) => {
      ctx.res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8" });
      ctx.res.end(JSON.stringify(obj));
    };
    if (!ctx.user || ctx.user.rol !== "admin") return raspunde(403, { ok: false, eroare: "doar administrator" });
    const b = ctx.body || {};
    const stariOk = ["ok", "nimic-nou", "sesiune-expirata", "eroare", "partial"];
    const stare = stariOk.includes(String(b.stare)) ? String(b.stare) : "eroare";
    const gasit = Math.max(0, Math.min(1000000, parseInt(b.gasit, 10) || 0));
    const importat = Math.max(0, Math.min(1000000, parseInt(b.importat, 10) || 0));
    const nota = String(b.nota || "").slice(0, 600) || null;
    const sursa = String(b.sursa || "sincronizare-noapte").slice(0, 80);
    const ins = await db
      .prepare("INSERT INTO sync_rulari (stare, sursa, gasit, importat, nota) VALUES (?, ?, ?, ?, ?) RETURNING id")
      .run(stare, sursa, gasit, importat, nota);
    // păstrăm jurnalul mic — ne interesează ultimele luni, nu tot istoricul
    await db.prepare("DELETE FROM sync_rulari WHERE id NOT IN (SELECT id FROM sync_rulari ORDER BY id DESC LIMIT 200)").run();
    raspunde(200, { ok: true, rulare: ins.lastInsertRowid, stare });
  });

  router.get("/import/punte", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    const loturi = await db
      .prepare("SELECT id, tip, randuri, octeti, sursa, primit_la, aplicat_la, rezultat FROM punte_staging ORDER BY id DESC LIMIT 60")
      .all();

    const rulari = await db
      .prepare("SELECT id, pornit_la, stare, sursa, gasit, importat, nota FROM sync_rulari ORDER BY id DESC LIMIT 20")
      .all()
      .catch(() => []);

    const inAsteptare = loturi.filter((l) => !l.aplicat_la);
    const randuriTabel = (lista) =>
      lista.map((l) => [
        String(l.id),
        esc(TIPURI_ETICHETE[l.tip] || l.tip),
        Number(l.randuri).toLocaleString("ro-RO"),
        `${Math.round(Number(l.octeti) / 1024)} KB`,
        esc(String(l.primit_la || "").slice(0, 19)),
        l.aplicat_la ? `<span class="badge verde">aplicat</span> ${esc(String(l.rezultat || "").slice(0, 120))}` : `<span class="badge gri">în așteptare</span>`,
        l.aplicat_la
          ? ""
          : `<div class="actions">
               <a class="link-btn" href="/import/punte/${l.id}">vezi</a>
               <form method="post" action="/import/punte/${l.id}/aplica" class="inline-form"><button class="link-btn" type="submit">aplică</button></form>
               <form method="post" action="/import/punte/${l.id}/sterge" class="inline-form" onsubmit="return confirm('Ștergi lotul?')"><button class="link-btn danger" type="submit">șterge</button></form>
             </div>`,
      ]);

    // Dacă ultima rulare e mai veche de 36 de ore, ceva s-a oprit — poate
    // calculatorul a fost închis peste noapte, poate task-ul a picat.
    let avertismentSync = "";
    const ultima = rulari[0];
    if (ultima) {
      const t = Date.parse(String(ultima.pornit_la).replace(" ", "T") + "Z");
      const ore = isFinite(t) ? (Date.now() - t) / 3600000 : 0;
      if (ore > 36) {
        avertismentSync = `<div class="flash warn">Ultima sincronizare raportată a fost acum ${Math.round(ore / 24)} zile.
          Ori calculatorul a fost închis, ori task-ul de noapte nu mai pornește.</div>`;
      } else if (ultima.stare === "sesiune-expirata") {
        avertismentSync = `<div class="flash warn">Ultima rulare n-a putut intra în SmartBill — sesiunea expirase.
          Deschide o dată SmartBill și lasă fila logată peste noapte.</div>`;
      }
    }

    const body = `
      <div class="detail-box">
        <p style="margin-top:0">
          O parte din datele SmartBill nu se pot exporta deloc — rețeta unui raport de producție sau
          liniile unui bon de consum se văd doar dacă intri în document. Puntea rezolvă asta:
          browserul citește paginile (are sesiunea ta) și trimite rândurile aici.
        </p>
        <p style="font-size:13px;color:var(--text-muted);margin-bottom:0">
          Nimic nu intră în datele firmei singur. Ce sosește stă în lista de mai jos până
          apeși <strong>aplică</strong>. Ce nu recunoști, ștergi.
        </p>
      </div>

      <h2>În așteptare (${inAsteptare.length})</h2>
      ${
        inAsteptare.length
          ? table(["#", "Tip", "Rânduri", "Mărime", "Primit", "Stare", "Acțiuni"], randuriTabel(inAsteptare)) +
            `<form method="post" action="/import/punte/aplica-tot" style="margin-top:10px">
               <button class="btn" type="submit">Aplică toate loturile în așteptare</button>
             </form>`
          : `<p style="color:var(--text-muted)">Nimic în așteptare.</p>`
      }

      <h2>Istoric</h2>
      ${table(["#", "Tip", "Rânduri", "Mărime", "Primit", "Stare", "Acțiuni"], randuriTabel(loturi.filter((l) => l.aplicat_la)))}

      <h2>Sincronizarea automată de noapte</h2>
      <p class="mic" style="margin:0 0 8px;max-width:900px">
        Rulează la 02:30, în browserul de pe calculatorul care rămâne pornit. SmartBill nu are un API
        care să listeze documentele pe o perioadă, deci sincronizarea nu poate rula din cloud — are
        nevoie de sesiunea ta deschisă. Fiecare rulare scrie o linie aici, <b>chiar și când n-are ce importa</b>,
        ca să se vadă diferența dintre „n-a fost nimic nou” și „n-a mers”.
      </p>
      ${avertismentSync}
      ${
        rulari.length
          ? table(
              ["Când", "Stare", "Documente găsite", "Importate", "Notă"],
              rulari.map((r) => [
                esc(String(r.pornit_la || "").slice(0, 16)),
                STARI_SYNC[r.stare] || esc(String(r.stare)),
                Number(r.gasit).toLocaleString("ro-RO"),
                Number(r.importat).toLocaleString("ro-RO"),
                `<span class="cel-lung" title="${esc(String(r.nota || ""))}">${esc(String(r.nota || "—"))}</span>`,
              ])
            )
          : `<p style="color:var(--text-muted)">Nicio rulare raportată încă.</p>`
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Punte de import din browser", active: "/import", body }));
  });

  // Previzualizarea unui lot — ca să vezi ce aplici.
  router.get("/import/punte/:id", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    const l = await db.prepare("SELECT * FROM punte_staging WHERE id = ?").get(ctx.params.id);
    if (!l) return redirect(ctx.res, "/import/punte");
    let randuri = [];
    try {
      randuri = JSON.parse(l.continut) || [];
    } catch (e) {
      randuri = [];
    }
    // Previzualizarea arăta primele 25 de rânduri și atât. Când un lot e
    // aplicat doar pe jumătate — încasări care n-au găsit factura, sau care
    // au căzut pe facturi închise ca istoric — restul rândurilor sunt exact
    // ce trebuie citit ca să știi ce s-a pierdut, iar ele nu se vedeau
    // nicăieri. „?tot=1" le arată pe toate.
    const totul = String(ctx.query.tot || "") === "1";
    const PLAFON = 2000;
    const primele = randuri.slice(0, totul ? PLAFON : 25);
    const chei = [...new Set(primele.flatMap((r) => Object.keys(r || {})))].slice(0, 12);
    const body = `
      <div class="detail-box"><div class="detail-grid">
        <div><div class="k">Tip</div>${esc(TIPURI_ETICHETE[l.tip] || l.tip)}</div>
        <div><div class="k">Rânduri</div>${Number(l.randuri).toLocaleString("ro-RO")}</div>
        <div><div class="k">Primit</div>${esc(String(l.primit_la || "").slice(0, 19))}</div>
        <div><div class="k">Stare</div>${l.aplicat_la ? `aplicat la ${esc(String(l.aplicat_la).slice(0, 19))}` : "în așteptare"}</div>
      </div></div>
      <h2>${totul ? `Toate cele ${primele.length} rânduri` : `Primele ${primele.length} rânduri`}
        ${
          randuri.length > primele.length
            ? `<a class="link-btn" style="font-size:13px;font-weight:400" href="/import/punte/${l.id}?tot=1">arată-le pe toate (${randuri.length})</a>`
            : ""
        }
      </h2>
      ${
        chei.length
          ? table(
              chei,
              primele.map((r) =>
                chei.map((k) => {
                  const v = r ? r[k] : "";
                  if (Array.isArray(v)) return `${v.length} linii`;
                  return esc(String(v === undefined || v === null ? "" : v)).slice(0, 80);
                })
              )
            )
          : `<p style="color:var(--text-muted)">Lot gol sau ilizibil.</p>`
      }
      <div class="toolbar">
        ${
          l.aplicat_la
            ? // Re-aplicarea unui lot deja aplicat: nu e o scăpare, e nevoia
              // care apare de fiecare dată când se repară un handler. Lotul
              // e tot acolo, cu rândurile lui; fără butonul ăsta singura cale
              // era să se recitească tot din SmartBill. Dublurile sunt oprite
              // de amprentele din handler, deci re-aplicarea aduce doar ce
              // lipsea.
              `<form method="post" action="/import/punte/${l.id}/aplica" class="inline-form"
                     onsubmit="return confirm('Lotul a fost deja aplicat. Îl mai treci o dată? Rândurile care au intrat deja se sar — intră doar ce lipsește.')">
                 <button class="btn secondary" type="submit">Aplică din nou</button>
               </form>`
            : `<form method="post" action="/import/punte/${l.id}/aplica" class="inline-form"><button class="btn" type="submit">Aplică lotul</button></form>
               <form method="post" action="/import/punte/${l.id}/sterge" class="inline-form" onsubmit="return confirm('Ștergi lotul?')"><button class="btn secondary" type="submit">Șterge</button></form>`
        }
        <a class="btn secondary" href="/import/punte">Înapoi</a>
      </div>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Lot #${l.id}`, active: "/import", body }));
  });

  // Aplicarea propriu-zisă stă în lib/punte-aplica.js, fiindcă o folosește și
  // butonul „Actualizează din SmartBill" de la facturare. Un singur cod, ca
  // ordinea de aplicare să nu poată diferi între cele două locuri.
  const aplicare = require("../lib/punte-aplica");
  const aplicaLot = (l) => aplicare.aplicaLot(HANDLERE, l);

  router.post("/import/punte/:id/aplica", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    const l = await db.prepare("SELECT * FROM punte_staging WHERE id = ?").get(ctx.params.id);
    if (!l) return redirect(ctx.res, "/import/punte");
    const rez = await aplicaLot(l);
    // Acelasi pas ca la „aplica tot": daca au intrat incasari, statusul
    // facturilor trebuie sa urce, altfel raman pe „emisa" desi sunt platite.
    const statusuri = await require("../lib/statusuri").recalculeazaStatusFacturi();
    const body = `
      <div class="detail-box"><div class="detail-grid">
        ${Object.entries(rez)
          .map(([k, v]) => `<div><div class="k">${esc(k)}</div>${esc(String(v))}</div>`)
          .join("")}
        <div><div class="k">Statusuri urcate</div>${Number(statusuri.trecute_pe_incasat)} pe încasată, ${Number(statusuri.trecute_pe_partial)} pe parțial</div>
      </div></div>
      <a class="btn secondary" href="/import/punte">Înapoi la punte</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Lot #${l.id} aplicat`, active: "/import", body }));
  });

  router.post("/import/punte/aplica-tot", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    // Ordinea de aplicare stă în lib/punte-aplica.js — vezi comentariul de
    // acolo: partenerii înaintea facturilor, facturile înaintea încasărilor.
    // Tot acolo se recalculează și statusul facturilor, la final.
    const { rezultate, statusuri } = await aplicare.aplicaTot(HANDLERE);
    const body = `
      <h2>Loturi aplicate: ${rezultate.length}</h2>
      <p class="mic">Statusuri recalculate: ${Number(statusuri.trecute_pe_incasat)} facturi trecute pe „încasată",
         ${Number(statusuri.trecute_pe_partial)} pe „încasată parțial".</p>
      ${table(
        ["#", "Tip", "Rezultat"],
        rezultate.map((r) => [String(r.id), esc(TIPURI_ETICHETE[r.tip] || r.tip), esc(JSON.stringify(r.rez)).slice(0, 200)])
      )}
      <a class="btn secondary" href="/import/punte">Înapoi la punte</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Punte — aplicare", active: "/import", body }));
  });

  router.post("/import/punte/:id/sterge", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    await db.prepare("DELETE FROM punte_staging WHERE id = ?").run(ctx.params.id);
    redirect(ctx.res, "/import/punte");
  });

  // Legarea liniilor de factură de produse ----------------------------------
  // Facturile importate din SmartBill au denumirea produsului ca text liber,
  // fără legătură cu nomenclatorul. Atâta timp cât linia n-are produs,
  // ERP-ul nu știe costul mărfii, deci marja iese 100% — fals.
  // Rutina de mai jos potrivește denumirile cu produsele și completează
  // legătura. Nu inventează nimic: ce nu se potrivește rămâne nelegat și
  // apare în raport, ca să știi cât din marjă e încă necunoscut.
  // Costul produselor, luat din evaluarea stocului SmartBill.
  //
  // Marja pe factură vrea un cost cât mai aproape de realitate. Prima sursă e
  // raportul „Profit pe produs" (vezi lib/cost.js); a doua, prețul de achiziție
  // de pe produs. Pe ăsta nu-l inventăm:
  // raportul „Stoc la zi" din SmartBill dă valoarea stocului, iar
  // valoare/cantitate e chiar costul unitar cu care e evaluată marfa. E cea
  // mai bună sursă pe care o avem și e a lor, nu a noastră.
  //
  // Nu atingem produsele care au deja un preț de achiziție pus de om.
  // Produsele care se vând, dar n-au cost — ordonate după cât s-a vândut.
  //
  // Marja pe factură nu poate exista fără preț de achiziție. Nu toate
  // produsele îl pot primi automat: cele care nu apar în evaluarea stocului
  // și n-au rețetă rămân fără. Lista asta spune exact pe care merită să pui
  // costul de mână — sunt câteva care fac aproape toată cifra.
  router.get("/rapoarte/produse-fara-cost", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const de = String(ctx.query.de || new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10));

    const randuri = await db
      .prepare(
        `SELECT p.id, p.cod, p.denumire, p.pret_vanzare,
                SUM(fl.cantitate) AS cantitate,
                SUM(fl.cantitate * fl.pret_unitar) AS vanzari
           FROM facturi_linii fl
           JOIN produse p ON p.id = fl.produs_id
           JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = fl.factura_id
          WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna')
            AND COALESCE(f.intercompany,0) = 0 AND f.data_emiterii >= ?
            AND COALESCE(p.pret_achizitie, 0) <= 0 AND COALESCE(p.cost_rata, 0) <= 0
          GROUP BY p.id, p.cod, p.denumire, p.pret_vanzare
          ORDER BY vanzari DESC
          LIMIT 100`
      )
      .all(de);

    const totalFaraCost = randuri.reduce((s, r) => s + Number(r.vanzari || 0), 0);

    const body = `
      <h1>Produse care se vând, dar n-au cost măsurat</h1>
      <p style="max-width:820px;color:var(--text-muted)">
        Produsele astea n-au nici cost real în raportul „Profit pe produs" al contabilității, nici preț de achiziție
        scris pe ele. Marja lor nu mai iese 100%, ca înainte — se <strong>estimează cu rata de cost a firmei</strong> —
        dar o estimare rămâne o estimare. Pune prețul de achiziție pe primele câteva; de obicei cinci-șase produse
        acoperă aproape toată cifra, și marja devine măsurată peste tot unde apar.
      </p>
      <div class="cards">
        <div class="card"><div class="label">Produse fără cost măsurat, cu vânzări</div><div class="value">${randuri.length}</div></div>
        <div class="card"><div class="label">Vânzări cu marja estimată</div><div class="value">${money(totalFaraCost)}</div>
          <div class="mic">costul lor se ia cu rata firmei, nu din gestiune</div></div>
      </div>
      ${
        randuri.length
          ? table(
              ["#", "Cod", "Produs", "Cantitate", "Vânzări 12 luni", "Preț vânzare", ""],
              randuri.map((r, i) => [
                String(i + 1),
                esc(r.cod || "—"),
                esc(r.denumire),
                Number(r.cantitate).toLocaleString("ro-RO"),
                money(r.vanzari),
                pretLei(r.pret_vanzare),
                `<a class="link-btn" href="/produse/${r.id}/editare">pune costul</a>`,
              ])
            )
          : `<p style="color:var(--text-muted)">Toate produsele vândute au cost. Marja e completă.</p>`
      }
      <div class="toolbar"><a class="btn secondary" href="/rapoarte">Înapoi la rapoarte</a></div>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Produse fără cost", active: "/rapoarte", body }));
  });

  router.post("/import/cost-din-stoc", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");

    const candidati = await db
      .prepare(
        `SELECT m.produs_id, AVG(m.pret_unitar) AS pret
           FROM miscari_stoc m
          WHERE m.tip = 'inventar' AND m.observatii = 'stoc la zi din SmartBill'
            AND m.pret_unitar > 0
          GROUP BY m.produs_id`
      )
      .all();

    let scrise = 0, sarite = 0;
    for (const c of candidati) {
      const p = await db.prepare("SELECT id, pret_achizitie FROM produse WHERE id = ?").get(c.produs_id);
      if (!p) continue;
      if (Number(p.pret_achizitie) > 0) { sarite++; continue; }
      await db.prepare("UPDATE produse SET pret_achizitie = ? WHERE id = ?").run(Number(c.pret) || 0, p.id);
      scrise++;
    }

    const acoperire = await db
      .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN pret_achizitie > 0 THEN 1 ELSE 0 END) AS cu_cost FROM produse")
      .get();

    const body = `
      <h1>Cost din evaluarea stocului</h1>
      <p style="max-width:680px">
        Am pus preț de achiziție la <strong>${scrise}</strong> produse, din valoarea cu care SmartBill își
        evaluează stocul. Am lăsat neatinse ${sarite} produse care aveau deja un preț.
      </p>
      <p style="max-width:680px;color:var(--text-muted)">
        Acum ${Number(acoperire.cu_cost || 0)} din ${Number(acoperire.total || 0)} de produse au cost, deci marja
        se poate calcula pe ele. Produsele fără stoc n-au de unde primi cost pe drumul ăsta — pentru ele marja
        rămâne necunoscută până când intră o recepție cu preț.
      </p>
      <a class="btn secondary" href="/import/punte">Înapoi la punte</a>
      <a class="btn secondary" href="/crm/birou">Vezi marja</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Cost din stoc", active: "/import", body }));
  });

  // Costul produselor FABRICATE, calculat din rețetă.
  //
  // Un produs pe care îl producem noi n-are preț de achiziție — nu l-am
  // cumpărat de nicăieri. Costul lui e suma componentelor din rețeta adusă
  // din rapoartele de producție: cantitate × costul componentei.
  //
  // Rulează DUPĂ „preia costul din stoc", ca materiile prime să aibă preț.
  // Componentele fără cost fac rezultatul incomplet, așa că spunem pe față
  // câte produse au ieșit cu rețeta acoperită integral și câte doar parțial.
  router.post("/import/cost-din-reteta", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");

    const retete = await db
      .prepare(
        `SELECT r.produs_id, r.cantitate, COALESCE(c.pret_achizitie, 0) AS cost_comp, c.denumire AS comp
           FROM retete_componente r
           JOIN produse c ON c.id = r.componenta_id`
      )
      .all();

    const peProdus = new Map();
    for (const r of retete) {
      if (!peProdus.has(r.produs_id)) peProdus.set(r.produs_id, { cost: 0, lipsa: 0, total: 0 });
      const p = peProdus.get(r.produs_id);
      p.total++;
      if (Number(r.cost_comp) > 0) p.cost += Number(r.cantitate) * Number(r.cost_comp);
      else p.lipsa++;
    }

    let complete = 0, partiale = 0, faraNimic = 0, sarite = 0;
    for (const [produsId, p] of peProdus) {
      const prod = await db.prepare("SELECT id, pret_achizitie FROM produse WHERE id = ?").get(produsId);
      if (!prod) continue;
      if (Number(prod.pret_achizitie) > 0) { sarite++; continue; }
      if (p.cost <= 0) { faraNimic++; continue; }
      await db.prepare("UPDATE produse SET pret_achizitie = ? WHERE id = ?").run(p.cost, prod.id);
      if (p.lipsa === 0) complete++; else partiale++;
    }

    const acoperire = await db
      .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN pret_achizitie > 0 THEN 1 ELSE 0 END) AS cu_cost FROM produse")
      .get();

    const body = `
      <h1>Cost din rețetă</h1>
      <p style="max-width:700px">
        Am calculat costul pentru <strong>${complete + partiale}</strong> produse fabricate, din componentele rețetei:
        <strong>${complete}</strong> cu rețeta acoperită integral și <strong>${partiale}</strong> cu componente
        care încă n-au cost — pentru alea costul iese <em>mai mic decât realitatea</em>, deci marja arată mai bine
        decât e. ${faraNimic} produse au rețetă dar nicio componentă cu preț, așa că le-am lăsat în pace.
        ${sarite} aveau deja un preț și nu le-am atins.
      </p>
      <p style="max-width:700px;color:var(--text-muted)">
        Acum ${Number(acoperire.cu_cost || 0)} din ${Number(acoperire.total || 0)} de produse au cost.
      </p>
      <a class="btn secondary" href="/import">Înapoi la import</a>
      <a class="btn secondary" href="/crm/birou">Vezi marja</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Cost din rețetă", active: "/import", body }));
  });

  router.post("/import/leaga-produse", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");

    const norm = (v) =>
      String(v || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]/g, "");

    // „(cod) Denumire" sau „cod - Denumire" — formele în care SmartBill
    // scrie produsul pe linia de factură.
    const variante = (text) => {
      const t = String(text || "").trim();
      const out = [t];
      const mPar = t.match(/^\(([^)]+)\)\s*(.+)$/);
      if (mPar) { out.push(mPar[2]); out.push(mPar[1]); }
      const mLin = t.match(/^([\w.\-\/]{2,20})\s+-\s+(.+)$/);
      if (mLin) { out.push(mLin[2]); out.push(mLin[1]); }
      return out.filter(Boolean);
    };

    const produse = await db.prepare("SELECT COALESCE(fuzionat_in, id) AS id, cod, denumire FROM produse").all();
    const dupaNume = new Map();
    const dupaCod = new Map();
    for (const p of produse) {
      const n = norm(p.denumire);
      if (n && !dupaNume.has(n)) dupaNume.set(n, p.id);
      const c = norm(p.cod);
      if (c && !dupaCod.has(c)) dupaCod.set(c, p.id);
    }

    const linii = await db.prepare("SELECT id, denumire FROM facturi_linii WHERE produs_id IS NULL").all();
    let legate = 0;
    const nepotrivite = new Map();
    for (const l of linii) {
      let id = null;
      for (const v of variante(l.denumire)) {
        const n = norm(v);
        if (!n) continue;
        id = dupaNume.get(n) || dupaCod.get(n) || null;
        if (id) break;
      }
      if (!id) {
        const cheie = String(l.denumire || "").slice(0, 60);
        nepotrivite.set(cheie, (nepotrivite.get(cheie) || 0) + 1);
        continue;
      }
      await db.prepare("UPDATE facturi_linii SET produs_id = ? WHERE id = ?").run(id, l.id);
      legate++;
    }

    const topNepotrivite = [...nepotrivite.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
    const total = await db.prepare("SELECT COUNT(*) AS n FROM facturi_linii").get();
    const cuProdus = await db.prepare("SELECT COUNT(*) AS n FROM facturi_linii WHERE produs_id IS NOT NULL").get();
    const cuCost = await db
      .prepare("SELECT COUNT(*) AS n FROM facturi_linii fl JOIN produse p ON p.id = fl.produs_id WHERE COALESCE(p.pret_achizitie,0) > 0")
      .get();

    const body = `
      <div class="detail-box"><div class="detail-grid">
        <div><div class="k">Linii legate acum</div><strong>${legate}</strong></div>
        <div><div class="k">Linii cu produs</div>${Number(cuProdus.n).toLocaleString("ro-RO")} din ${Number(total.n).toLocaleString("ro-RO")}</div>
        <div><div class="k">Linii cu cost cunoscut</div>${Number(cuCost.n).toLocaleString("ro-RO")}</div>
        <div><div class="k">Denumiri nepotrivite</div>${nepotrivite.size}</div>
      </div></div>
      <p style="font-size:13px;color:var(--text-muted);max-width:820px">
        Marja se calculează doar pe liniile cu produs identificat <em>și</em> preț de achiziție.
        Ce a rămas nelegat mai jos e, de obicei, text scris liber pe factură (servicii, transport,
        denumiri prescurtate). Se rezolvă fie adăugând produsul în nomenclator cu denumirea exactă,
        fie emițând facturile din ERP, unde produsul se alege din listă.
      </p>
      ${
        topNepotrivite.length
          ? `<h2>Cele mai frecvente denumiri nepotrivite</h2>
             ${table(["Denumire pe factură", "Apariții"], topNepotrivite.map(([d, n]) => [esc(d), String(n)]))}`
          : ""
      }
      <a class="btn secondary" href="/import">Înapoi la Import</a>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Legare linii de factură cu produse", active: "/import", body }));
  });

  // --- ruta de primire ------------------------------------------------------
  // Ce facturi n-au încă detaliul pe produse.
  //
  // Atenție la capcană: importul inițial din SmartBill a pus pe fiecare
  // factură o singură linie de rezumat, „Conform document CSHM…". Tehnic
  // factura ARE linii, practic nu știi ce s-a vândut. Așa că numărăm doar
  // liniile adevărate — cele care nu sunt rezumatul ăla.
  //
  // Puntea din browser își construiește coada de aici, ca să nu recitească din
  // SmartBill ce e deja adus. Cere sesiune de admin — e lista facturilor
  // firmei, nu ceva public.
  router.options("/api/facturi-fara-linii", async (ctx) => {
    const ORIGINI = ["https://cloud.smartbill.ro", "https://conta.smartbill.ro"];
    const origine = String((ctx.req && ctx.req.headers && ctx.req.headers.origin) || "");
    const antet = { "Access-Control-Max-Age": "600", Vary: "Origin" };
    if (ORIGINI.includes(origine)) {
      antet["Access-Control-Allow-Origin"] = origine;
      antet["Access-Control-Allow-Credentials"] = "true";
      antet["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    }
    ctx.res.writeHead(204, antet);
    ctx.res.end();
  });

  router.get("/api/facturi-fara-linii", async (ctx) => {
    // Puntea rulează în pagina SmartBill, deci cererea vine de pe alt origin.
    // Deschidem CORS DOAR pentru originile SmartBill și doar cu sesiunea
    // adminului — nu e o listă publică, e lista lui, citită din alt tab.
    const ORIGINI = ["https://cloud.smartbill.ro", "https://conta.smartbill.ro"];
    const origine = String((ctx.req && ctx.req.headers && ctx.req.headers.origin) || "");
    const antet = { "Content-Type": "application/json; charset=utf-8" };
    if (ORIGINI.includes(origine)) {
      antet["Access-Control-Allow-Origin"] = origine;
      antet["Access-Control-Allow-Credentials"] = "true";
      antet["Vary"] = "Origin";
    }
    const raspunde = (cod, obj) => {
      ctx.res.writeHead(cod, antet);
      ctx.res.end(JSON.stringify(obj));
    };
    if (!ctx.user || ctx.user.rol !== "admin") return raspunde(403, { ok: false, eroare: "doar administrator" });
    const an = String((ctx.query && ctx.query.an) || "").match(/^\d{4}$/) ? String(ctx.query.an) : null;
    const randuri = await db
      .prepare(
        `SELECT f.id, f.serie, f.numar, f.document_extern, f.data_emiterii
           FROM (SELECT * FROM facturi WHERE activ = 1) f
          WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna')
            AND NOT EXISTS (
              SELECT 1 FROM facturi_linii fl
               WHERE fl.factura_id = f.id AND COALESCE(fl.denumire, '') NOT LIKE 'Conform document%'
            )
            ${an ? "AND SUBSTR(f.data_emiterii, 1, 4) = ?" : ""}
          ORDER BY f.data_emiterii DESC, f.id DESC
          LIMIT 2000`
      )
      .all(...(an ? [an] : []));
    const total = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM (SELECT * FROM facturi WHERE activ = 1) f
          WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna')
            ${an ? "AND SUBSTR(f.data_emiterii, 1, 4) = ?" : ""}`
      )
      .get(...(an ? [an] : []));
    raspunde(200, {
      ok: true,
      an,
      total_facturi: Number(total.n || 0),
      fara_linii: randuri.length,
      facturi: randuri.map((f) => ({
        id: f.id,
        cheie: f.document_extern || `${f.serie || ""}${f.numar || ""}`,
        data: f.data_emiterii ? String(f.data_emiterii).slice(0, 10) : null,
      })),
    });
  });

  router.options("/api/ingest", async (ctx) => {
    ctx.res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "600",
    });
    ctx.res.end();
  });

  // Scriptul punții, servit ca fișier. Ca să-l pornești dintr-o filă SmartBill
  // deschisă, în consolă:
  //   fetch("https://erp-cashmachine-app.onrender.com/punte/facturi-linii.js").then(r=>r.text()).then(eval)
  // Nu conține nimic secret — doar cod care citește pagina de față și trimite
  // liniile în /api/ingest, unde tot stau până le aprobi din ERP.
  router.get("/punte/facturi-linii.js", async (ctx) => {
    const fs = require("fs");
    const path = require("path");
    try {
      const cod = fs.readFileSync(path.join(__dirname, "..", "punte", "facturi-linii.js"), "utf8");
      ctx.res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      ctx.res.end(cod);
    } catch (e) {
      ctx.res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      ctx.res.end("scriptul punții nu a fost găsit");
    }
  });

  // Puntea pentru lista de clienți și furnizori. Se rulează în tab-ul
  // SmartBill al firmei de la care iei lista — inclusiv al altei firme, cum e
  // Warehouse All, care are cont separat și de la care nu se poate lua nimic
  // de la distanță.
  router.get("/punte/parteneri.js", async (ctx) => {
    const fs = require("fs");
    const path = require("path");
    try {
      const cod = fs.readFileSync(path.join(__dirname, "..", "punte", "parteneri.js"), "utf8");
      ctx.res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      ctx.res.end(cod);
    } catch (e) {
      ctx.res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      ctx.res.end("scriptul de parteneri nu a fost găsit");
    }
  });

  // Scriptul de sincronizare zilnica, servit la fel ca punte-a de linii.
  router.get("/punte/sincronizare.js", async (ctx) => {
    const fs = require("fs");
    const path = require("path");
    try {
      const cod = fs.readFileSync(path.join(__dirname, "..", "punte", "sincronizare.js"), "utf8");
      ctx.res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      ctx.res.end(cod);
    } catch (e) {
      ctx.res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      ctx.res.end("scriptul de sincronizare nu a fost găsit");
    }
  });

  // Parserul de etichete AWB Sameday, servit ca text ca sa-l poata lua jobul
  // de noapte si sa-l ruleze ca atare. Parsarea era scrisa de la zero la
  // fiecare rulare, din reguli dintr-un prompt, si de noua ori s-a dovedit
  // prea ingusta — de fiecare data marfa disparea in tacere, niciodata cu
  // eroare. Un fisier care se corecteaza o data nu poate regresa la o
  // versiune mai veche a regulilor.
  router.get("/punte/awb-sameday.py", async (ctx) => {
    const fs = require("fs");
    const path = require("path");
    try {
      const cod = fs.readFileSync(path.join(__dirname, "..", "punte", "awb-sameday.py"), "utf8");
      ctx.res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      });
      ctx.res.end(cod);
    } catch (e) {
      ctx.res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      ctx.res.end("parserul de AWB-uri nu a fost găsit");
    }
  });

  router.post("/api/ingest", async (ctx) => {
    const raspunde = (cod, obj) => {
      ctx.res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" });
      ctx.res.end(JSON.stringify(obj));
    };
    const b = ctx.body || {};
    const tip = String(b.tip || "");
    // Numerele curente ale seriilor din SmartBill (proforme, avize): nu stau în
    // așteptare ca un lot, se aplică pe loc — nu fac decât să urce contorul
    // ERP-ului, cu salt mărginit. Vezi lib/serii-smartbill.js.
    if (tip === "serii") {
      try {
        return raspunde(200, Object.assign({ ok: true, tip }, await aplicaSerii(b.randuri, db)));
      } catch (e) {
        console.error("[punte] serii:", e.message);
        return raspunde(500, { ok: false, eroare: "seriile nu s-au putut scrie" });
      }
    }
    // Indexurile de încărcare SPV ale facturilor emise (lib/index-spv.js): ca seriile, se scriu pe loc — doar pe
    // facturi care există deja și n-au index, doar cifre; un index scris nu se înlocuiește.
    if (tip === "index_spv") {
      try {
        const r0 = Array.isArray(b.randuri) ? b.randuri : [];
        return raspunde(200, Object.assign({ ok: true, tip }, await require("../lib/index-spv").scrie(r0.slice(0, 200), String(b.firma || (r0[0] && r0[0].firma) || ""), "SmartBill (punte)")));
      } catch (e) {
        console.error("[punte] index_spv:", e.message);
        return raspunde(500, { ok: false, eroare: "indexurile SPV nu s-au putut scrie" });
      }
    }
    if (!HANDLERE[tip]) return raspunde(400, { ok: false, eroare: `tip necunoscut: ${tip}`, tipuri: Object.keys(HANDLERE) });
    const randuri = Array.isArray(b.randuri) ? b.randuri : [];
    if (!randuri.length) return raspunde(400, { ok: false, eroare: "randuri lipsă" });
    if (randuri.length > MAX_RANDURI) return raspunde(400, { ok: false, eroare: `prea multe rânduri (max ${MAX_RANDURI})` });
    const continut = JSON.stringify(randuri);
    if (continut.length > MAX_OCTETI) return raspunde(400, { ok: false, eroare: "lot prea mare" });

    const ins = await db
      .prepare("INSERT INTO punte_staging (tip, randuri, octeti, continut, sursa) VALUES (?, ?, ?, ?, ?) RETURNING id")
      .run(tip, randuri.length, continut.length, continut, String(b.sursa || "").slice(0, 120) || null);

    // păstrăm cutia poștală mică
    await db
      .prepare(
        `DELETE FROM punte_staging WHERE id NOT IN (SELECT id FROM punte_staging ORDER BY id DESC LIMIT ${MAX_LOTURI_PASTRATE})`
      )
      .run();

    raspunde(200, { ok: true, tip, primite: randuri.length, lot: ins.lastInsertRowid, nota: "în așteptarea aprobării din ERP" });
  });
};
module.exports.aplicaSerii = aplicaSerii;
module.exports.seriaVazuta = seriaVazuta;
