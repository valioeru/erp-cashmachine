"use strict";
// Rețetele de fabricație — din ce e făcut fiecare produs pe care îl producem,
// și cât costă o bucată din el.
//
// De ce contează: pentru marfa cumpărată, costul e prețul de pe factura
// furnizorului. Pentru ce facem noi nu există așa ceva — costul se adună din
// componente. Fără rețetă, un produs finit intră în calculul marjei cu o
// estimare, iar marja pe el e o părere. Cu rețetă, costul lui e știut din ziua
// în care s-a definit, nu după ce se închide luna.
//
// Rețetele se pot aduce automat, din rapoartele de producție ale contabilității
// (prin punte), sau se scriu de mână aici. Cantitatea unei componente e
// întotdeauna raportată la O BUCATĂ de produs finit — nu la un lot, nu la o
// șarjă. Rețetele venite din rapoarte se împart la cantitatea produsă, tocmai
// ca să iasă tot pe bucată; când raportul e strâmb, iese un cost aberant, și
// pagina asta îl arată în loc să-l ascundă.

const db = require("../lib/db");
const cost = require("../lib/cost");
const { esc, money, layout, table, pretLei } = require("../lib/render");
const { send, redirect } = require("../lib/router");
// Furnizorul materialului se alege aici, la alocarea materialului — aceeași
// casetă ca pe pagina comenzii de producție (lib/furnizor-comanda.js).
const FC = require("../lib/furnizor-comanda");
// Scrierea rețetelor, cu istoric (Vali, 27.11.2026; lib/retete.js).
const RT = require("../lib/retete");
const RV = require("../lib/retete-variante");

// „#123 · Denumire [COD]" din lista de ales → 123. Fără # nu se ia: un nume
// care începe cu o cifră ar alege alt produs decât cel citit de om.
const idDinAles = (v) => {
  const m = String(v == null ? "" : v).trim().match(/^#\s*(\d+)\b/);
  return m ? Number(m[1]) : 0;
};
const optiuneProdus = (p) => `#${Number(p.id)} · ${p.denumire || ""}${p.cod ? " [" + p.cod + "]" : ""}`;
// Produsele care au deja rețetă: din ele se poate copia.
async function produseCuReteta() {
  return await db
    .prepare(
      `SELECT p.id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod,
              (SELECT COUNT(*) FROM retete_componente rc WHERE rc.produs_id = p.id) AS componente
         FROM produse p
        WHERE COALESCE(p.activ, 1) = 1 AND p.fuzionat_in IS NULL
          AND EXISTS (SELECT 1 FROM retete_componente rc WHERE rc.produs_id = p.id)
        ORDER BY p.denumire LIMIT 3000`
    )
    .all()
    .catch(() => []);
}

// Câte rânduri de ingrediente are formularul „Rețetă nouă" (Vali, 15.12.2026: produsul și ingredientele pe aceeași pagină).
const RANDURI_INGREDIENTE = 10;
const nr = (v) => {
  const n = Number(String(v == null ? "" : v).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

const bani4 = (v) =>
  Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + " lei";

// Unitatea de măsură, dar numai dacă e chiar o unitate. La un import vechi,
// aproape 3.000 de produse au primit în „unitate de măsură" chiar denumirea
// lor („Cutie 400X360X400 CM"). Afișată ca atare, ar face fiecare cantitate de
// pe pagină de necitit. O ascundem aici și o semnalăm la Verificări date, ca
// să se repare la sursă, nu prin ocolire.
function um(p) {
  const u = String((p && p.unitate_masura) || "").trim();
  if (!u) return "";
  if (u.length > 12) return "";
  if (u.toLowerCase() === String((p && p.denumire) || "").trim().toLowerCase()) return "";
  return u;
}

// Judecata „plauzibil / pare pe lot / pare incompletă" stă în lib/cost.js,
// fiindcă o folosește și cardul de cost marfă din Producție: o rețetă pe care
// pagina asta o arată „de verificat" nu are voie să intre acolo în total.
const verdict = cost.verdictReteta;
const preturiReper = cost.preturiReper;

function register(router) {
  // ---- Lista rețetelor --------------------------------------------------
  router.get("/productie/retete", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const cauta = String(ctx.query.q || "").trim();

    const cuReteta = await db
      .prepare(
        `SELECT p.id, p.cod, p.denumire, p.unitate_masura, p.pret_vanzare, p.pret_achizitie,
                p.cost_reteta, p.cost_reteta_lipsa, p.cost_rata,
                (SELECT COUNT(*) FROM retete_componente rc WHERE rc.produs_id = p.id) AS componente
           FROM produse p
          WHERE EXISTS (SELECT 1 FROM retete_componente rc WHERE rc.produs_id = p.id)
          ORDER BY p.denumire
          LIMIT 500`
      )
      .all()
      .catch(() => []);

    // Ce se vinde, dar n-are nici rețetă, nici cost măsurat: exact produsele
    // pentru care marja e o estimare. Ordonate după cât s-a vândut din ele,
    // fiindcă acolo se câștigă cel mai mult din scris o rețetă.
    const faraReteta = await db
      .prepare(
        `SELECT p.id, p.cod, p.denumire, p.unitate_masura, p.pret_vanzare,
                SUM(fl.cantitate * fl.pret_unitar) AS vanzari,
                SUM(fl.cantitate) AS cantitate
           FROM facturi_linii fl
           JOIN produse p ON p.id = fl.produs_id
           JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = fl.factura_id
          WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna')
            AND COALESCE(f.intercompany,0) = 0
            AND NOT EXISTS (SELECT 1 FROM retete_componente rc WHERE rc.produs_id = p.id)
            AND COALESCE(p.cost_rata, 0) <= 0 AND COALESCE(p.pret_achizitie, 0) <= 0
          GROUP BY p.id, p.cod, p.denumire, p.unitate_masura, p.pret_vanzare
          ORDER BY vanzari DESC
          LIMIT 40`
      )
      .all()
      .catch(() => []);

    const reper = await preturiReper();
    const cu = cuReteta.map((p) => {
      const r = reper.get(Number(p.id));
      const pretReper = r && r.mediu > 0 ? r.mediu : Number(p.pret_vanzare) || 0;
      return { ...p, pretReper, sursaReper: r && r.mediu > 0 ? "media facturată" : Number(p.pret_vanzare) > 0 ? "preț de catalog" : "", v: verdict(p.cost_reteta, pretReper) };
    });

    const filtrate = cauta
      ? cu.filter((p) => `${p.denumire} ${p.cod || ""}`.toLowerCase().includes(cauta.toLowerCase()))
      : cu;

    const complete = cu.filter((p) => Number(p.cost_reteta) > 0 && !Number(p.cost_reteta_lipsa)).length;
    const partiale = cu.filter((p) => Number(p.cost_reteta) > 0 && Number(p.cost_reteta_lipsa) > 0).length;
    const faraCost = cu.filter((p) => !(Number(p.cost_reteta) > 0)).length;
    const deVerificat = cu.filter((p) => p.v.cheie === "prea_mare" || p.v.cheie === "prea_mic").length;

    // De verificat primele: sunt cifre care mint acum, nu lipsuri.
    const ordonate = filtrate.slice().sort((a, b) => {
      const scor = (x) => (x.v.cheie === "prea_mare" ? 0 : x.v.cheie === "prea_mic" ? 1 : x.v.cheie === "fara" ? 2 : 3);
      return scor(a) - scor(b) || String(a.denumire).localeCompare(String(b.denumire), "ro");
    });

    const body = `
      <div class="toolbar">
        <a class="btn" href="/productie/retete/noua" data-reteta-noua>+ Rețetă nouă</a>
        <a class="btn secondary" href="/produse">Catalogul de produse</a>
        ${ctx.user.rol === "admin"
          ? `<form method="post" action="/productie/retete/recalculeaza" class="inline-form"><button class="btn secondary" type="submit">Recalculează costurile din rețete</button></form>`
          : ""}
      </div>
      ${ctx.query.recalculat !== undefined
        ? `<div class="flash">Recalculat: <b>${esc(String(ctx.query.cu_cost || 0))}</b> produse au cost din rețetă (${esc(String(ctx.query.complete || 0))} complete, ${esc(String(ctx.query.partiale || 0))} parțiale).</div>`
        : ""}

      <p class="explic">
        Rețeta spune din ce e făcută <strong>o bucată</strong> de produs finit. Din ea iese costul lui, fără să
        aștepte nicio factură și niciun raport de la contabilitate. Costul din rețetă intră direct în marjă:
        e a doua treaptă, după costul real din contabilitate și înaintea prețului de achiziție.
        E costul <strong>mărfii</strong>: salariile, transportul și energia pe care contabilitatea le repartizează
        pe lot în rapoartele de producție rămân scrise în rețetă, dar nu se adună la cost.
      </p>

      <div class="cards">
        <div class="card"><div class="label">Produse cu rețetă</div><div class="value">${cu.length}</div>
          <div class="mic">${complete} cu toate componentele costate, ${partiale} parțial</div></div>
        <div class="card"><div class="label">Rețete de verificat</div>
          <div class="value" style="color:${deVerificat ? "var(--danger)" : "inherit"}">${deVerificat}</div>
          <div class="mic">costul nu se potrivește cu prețul de vânzare</div></div>
        <div class="card"><div class="label">Rețete fără cost</div><div class="value">${faraCost}</div>
          <div class="mic">nicio componentă n-are preț</div></div>
        <div class="card"><div class="label">Se vând fără cost și fără rețetă</div>
          <div class="value" style="color:${faraReteta.length ? "var(--warn)" : "inherit"}">${faraReteta.length}</div>
          <div class="mic">pentru ele marja e estimată cu rata firmei</div></div>
      </div>

      ${
        faraReteta.length
          ? `<h2>Se vând, dar nu știm din ce sunt făcute</h2>
             <p class="explic">
               Produsele astea au vânzări, dar n-au nici rețetă, nici preț de achiziție, nici cost din contabilitate.
               Marja pe ele e estimată cu rata firmei. Sunt puse în ordinea cât s-a vândut din fiecare — scrie rețeta
               la primele câteva și o bună parte din estimare dispare.
             </p>
             ${table(
               ["#", "Cod", "Produs", "Cantitate vândută", "Vânzări", "Preț catalog", ""],
               faraReteta.map((p, i) => [
                 String(i + 1),
                 esc(p.cod || "—"),
                 `<a href="/productie/retete/${p.id}">${esc(p.denumire)}</a>`,
                 `${Number(p.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 2 })} ${esc(um(p))}`,
                 money(p.vanzari),
                 Number(p.pret_vanzare) > 0 ? pretLei(p.pret_vanzare) : "—",
                 `<a class="btn small" href="/productie/retete/${p.id}">Scrie rețeta</a>`,
               ])
             )}`
          : ""
      }

      <p style="margin:10px 0"><a class="btn secondary small" href="/productie/retete/categorii-materii" data-spre-categorii-materii>Categoriile materiilor prime</a>
        <span style="color:var(--text-muted);font-size:13px">— care materii se pot înlocui între ele; ERP-ul propune, tu validezi.</span></p>

      <h2>Produsele cu rețetă (${ordonate.length}${cauta ? ` din ${cu.length}` : ""})</h2>
      <form class="filtre" method="get" action="/productie/retete">
        <input type="search" name="q" value="${esc(cauta)}" placeholder="Caută produsul…" style="min-width:280px">
        <button class="btn small" type="submit">Caută</button>
        ${cauta ? `<a class="btn secondary small" href="/productie/retete">Arată tot</a>` : ""}
      </form>
      ${
        ordonate.length
          ? table(
              ["Produs", "UM", "Componente", "Cost pe bucată", "Preț de referință", "Marjă", "Stare", ""],
              ordonate.map((p) => {
                const c = Number(p.cost_reteta) || 0;
                const pr = Number(p.pretReper) || 0;
                const marja = pr > 0 && c > 0 ? ((pr - c) / pr) * 100 : null;
                return [
                  `<a href="/productie/retete/${p.id}">${esc(p.denumire)}</a>${p.cod ? `<br><span style="color:var(--text-muted);font-size:11px">${esc(p.cod)}</span>` : ""}`,
                  esc(um(p)),
                  `${p.componente}${Number(p.cost_reteta_lipsa) > 0 ? ` <span style="color:var(--warn);font-size:11px">(${p.cost_reteta_lipsa} fără cost)</span>` : ""}`,
                  c > 0 ? bani4(c) : `<span style="color:var(--text-muted)">—</span>`,
                  pr > 0 ? `${money(pr)}<br><span style="color:var(--text-muted);font-size:11px">${esc(p.sursaReper)}</span>` : "—",
                  marja === null ? "—" : `<strong style="color:${marja >= 0 ? "var(--success)" : "var(--danger)"}">${marja.toFixed(1)}%</strong>`,
                  `<span class="badge ${p.v.clasa}">${esc(p.v.text)}</span>`,
                  `<a class="btn small secondary" href="/productie/retete/${p.id}">Deschide</a>`,
                ];
              })
            )
          : `<p style="color:var(--text-muted)">Niciun produs cu rețetă${cauta ? " care să semene cu „" + esc(cauta) + "”" : ""}.</p>`
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Rețete de fabricație", active: "/productie/retete", body }));
  });

  router.post("/productie/retete/recalculeaza", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/");
    const r = await cost.recalculeazaRetete();
    return redirect(
      ctx.res,
      "/productie/retete?" +
        new URLSearchParams({ recalculat: "1", cu_cost: String(r.cu_cost), complete: String(r.complete), partiale: String(r.partiale) }).toString()
    );
  });

  // ---- Rețetă nouă -------------------------------------------------------
  // Vali, 27.11.2026: „să se poată adăuga rețetă nouă […] să se poată alege
  // rețeta la produs nou". Alegi produsul și, dacă vrei, pornești de la rețeta
  // altuia; apoi ajungi pe pagina rețetei, unde o completezi.
  // ---- Categoriile materiilor prime: propuse de ERP, validate de om -----------
  // Vali, 17.12.2026: „le sugerezi tu și noi modificăm / validăm" (lib/categorii-materii.js).
  router.get("/productie/retete/categorii-materii", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const CM = require("../lib/categorii-materii");
    const toate = await CM.lista();
    const cauta = String(ctx.query.q || "").trim().toLowerCase();
    const arata = (m) => !cauta || (m.denumire + " " + m.cod + " " + m.categorie + " " + m.propusa).toLowerCase().includes(cauta);
    const deValidat = toate.filter((m) => !m.validata && arata(m));
    const validate = toate.filter((m) => m.validata && arata(m));
    const definite = await CM.definite();
    const rez = CM.rezumat(toate, definite);
    const cant = (v, um) => (v > 0 ? `${Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 2 })} ${esc(um || "")}` : '<span style="color:var(--text-muted)">—</span>');
    const optiuni = [...new Set(definite.map((d) => d.nume).concat(toate.flatMap((m) => [m.validata ? m.categorie : "", m.propusa])).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ro"));
    const cuPropunere = deValidat.filter((m) => m.propusa).length;
    const body = `
      <div class="toolbar"><a class="btn secondary" href="/productie/retete">← Toate rețetele</a></div>
      <h1>Categoriile materiilor prime</h1>
      <p class="explic" style="max-width:900px">Aici se spune care materii prime <strong>se pot înlocui între ele</strong>. ERP-ul propune o categorie pentru fiecare, citită din denumire (felul, polimerul, MFI-ul sau culoarea, când scriu).
        Tu o lași, o schimbi sau scrii alta și o <strong>validezi</strong>; abia atunci se scrie pe produs. O categorie validată se poate alege apoi în rețetă în locul unui produs („CATEGORIE · …”), iar depozitul dă marfa cea mai veche din ea, de la orice producător.
        Dă <strong>aceeași categorie</strong> doar materiilor care chiar se pot pune una în locul alteia în producție.</p>
      ${ctx.query.ok ? `<div class="flash" role="status" data-categorii-ok>${esc(String(ctx.query.ok))}</div>` : ""}
      ${ctx.query.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(ctx.query.eroare))}</div>` : ""}
      <div class="cards">
        <div class="card"><div class="label">Materii prime</div><div class="value">${toate.length}</div></div>
        <div class="card"><div class="label">De validat</div><div class="value">${toate.filter((m) => !m.validata).length}</div><div class="mic">${cuPropunere} cu propunere</div></div>
        <div class="card"><div class="label">Validate</div><div class="value">${toate.filter((m) => m.validata).length}</div><div class="mic">${rez.length} ${rez.length === 1 ? "categorie" : "categorii"}</div></div>
      </div>
      <form class="filtre" method="get" action="/productie/retete/categorii-materii">
        <input type="search" name="q" value="${esc(String(ctx.query.q || ""))}" placeholder="Caută după denumire, cod sau categorie" style="min-width:300px">
        <button class="btn small" type="submit">Caută</button>
        ${cauta ? `<a class="btn secondary small" href="/productie/retete/categorii-materii">Arată tot</a>` : ""}
      </form>
      <datalist id="categorii-materii-lista">${optiuni.map((o) => `<option value="${esc(o)}">`).join("")}</datalist>

      <div class="detail-box" id="categorie-noua" data-categorie-noua style="max-width:760px;margin:14px 0">
        <h2 style="margin-top:0">Categorie nouă</h2>
        <p style="font-size:13px;color:var(--text-muted);margin:0 0 6px">Definește o categorie înainte să pui produse în ea (de exemplu „Granulă LDPE MFI 0,8”). Apare apoi în lista din care alegi la fiecare materie, mai jos. Poți și să scrii direct un nume nou în căsuța unei materii — se face singură la validare.</p>
        <form method="post" action="/productie/retete/categorii-materii/categorie" class="filtre">
          <input name="nume" maxlength="80" required placeholder="Numele categoriei" style="min-width:300px">
          <button class="btn" type="submit">Adaugă categoria</button>
        </form>
      </div>

      <h2 id="de-validat">De validat (${deValidat.length})</h2>
      ${deValidat.length
        ? `<form method="post" action="/productie/retete/categorii-materii" data-categorii-de-validat>
            <div class="toolbar" style="gap:8px">
              <button class="btn" type="submit">Validează ce e bifat</button>
              <button class="btn secondary small" type="button" onclick="this.closest('form').querySelectorAll('input[data-bifa-propusa]').forEach(function(b){b.checked=true})">Bifează toate cu propunere</button>
              <button class="btn secondary small" type="button" onclick="this.closest('form').querySelectorAll('input[type=checkbox]').forEach(function(b){b.checked=false})">Debifează tot</button>
            </div>
            ${table(
              ["", "Materie primă", "Categoria de acum", "Categoria propusă (o poți schimba)", "Pe stoc", "În rețete"],
              deValidat.map((m) => [
                `<input type="checkbox" name="v_${m.id}" value="1" style="width:auto"${m.propusa ? " data-bifa-propusa" : ""} aria-label="Validează ${esc(m.denumire)}">`,
                `<a href="/produse/${m.id}" target="_blank">${esc(m.denumire)}</a>${m.cod ? ` <span class="badge gri">${esc(m.cod)}</span>` : ""}`,
                m.categorie ? esc(m.categorie) : '<span style="color:var(--text-muted)">—</span>',
                `<input name="c_${m.id}" value="${esc(m.deScris)}" list="categorii-materii-lista" maxlength="80" style="min-width:260px" data-categorie-propusa>${m.propusa ? "" : ' <span style="color:var(--text-muted);font-size:12px">fără propunere: denumirea nu spune destul</span>'}`,
                cant(m.stoc, m.um),
                m.retete ? String(m.retete) : '<span style="color:var(--text-muted)">—</span>',
              ])
            )}
            <div class="toolbar"><button class="btn" type="submit">Validează ce e bifat</button></div>
          </form>`
        : `<p style="color:var(--text-muted)">${cauta ? "Nimic de validat care să semene cu ce ai căutat." : "Toate materiile prime au categoria validată."}</p>`}

      <h2 id="categorii">Categoriile (${rez.length})</h2>
      ${rez.length
        ? table(
            ["Categorie", "Produse", "Pe stoc", "Se poate pune în rețetă", ""],
            rez.map((g) => [
              `<a href="/productie/retete/categorii-materii?q=${encodeURIComponent(g.categorie)}#validate"><strong>${esc(g.categorie)}</strong></a>`,
              String(g.n),
              cant(g.stoc, g.um),
              g.bun ? '<span class="badge verde">da</span>' : g.goala ? `<span style="font-size:12px;color:var(--text-muted)">${esc(g.motiv)}</span>` : `<span class="badge rosu">nu</span> <span style="font-size:12px;color:var(--text-muted)">${esc(g.motiv)}</span>`,
              g.definita && g.goala ? `<form method="post" action="/productie/retete/categorii-materii/categorie/scoate" class="inline-form"><input type="hidden" name="nume" value="${esc(g.categorie)}"><button type="submit" class="link-btn danger" data-scoate-categorie>Scoate</button></form>` : "",
            ])
          )
        : '<p style="color:var(--text-muted)">Încă nicio categorie.</p>'}

      <h2 id="validate">Materiile validate (${validate.length})</h2>
      ${validate.length
        ? table(
            ["Materie primă", "Categorie", "Pe stoc", "Validată", ""],
            validate.map((m) => [
              `<a href="/produse/${m.id}" target="_blank">${esc(m.denumire)}</a>${m.cod ? ` <span class="badge gri">${esc(m.cod)}</span>` : ""}`,
              esc(m.categorie || "—"),
              cant(m.stoc, m.um),
              `<span style="font-size:12px;color:var(--text-muted)">${esc(m.validata_la)}${m.validata_de ? " · " + esc(m.validata_de) : ""}</span>`,
              `<form method="post" action="/productie/retete/categorii-materii/${m.id}/redeschide" class="inline-form"><button type="submit" class="link-btn" data-redeschide>Schimbă</button></form>`,
            ])
          )
        : ""}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Categoriile materiilor prime", active: "/productie/retete", body }));
  });
  router.post("/productie/retete/categorii-materii", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const randuri = Object.keys(b).filter((k) => /^v_\d+$/.test(k) && String(b[k]) === "1").map((k) => ({ id: Number(k.slice(2)), categorie: b["c_" + k.slice(2)] }));
    const inapoi = "/productie/retete/categorii-materii";
    if (!randuri.length) return redirect(ctx.res, `${inapoi}?eroare=${encodeURIComponent("N-ai bifat nicio materie. Bifează rândurile pe care le validezi.")}`);
    const goale = randuri.filter((r) => !String(r.categorie || "").trim()).length;
    const r = await require("../lib/categorii-materii").valideaza(randuri, ctx.user);
    // Categoriile schimbate pot atinge rețetele puse pe categorie: costul se recalculează.
    await cost.recalculeazaRetete().catch(() => null);
    redirect(ctx.res, `${inapoi}?ok=${encodeURIComponent(`${r.scrise} ${r.scrise === 1 ? "materie validată" : "materii validate"} (${r.schimbate} cu categoria schimbată pe produs).${goale ? ` ${goale} bifate fără categorie scrisă au rămas de validat.` : ""}`)}`);
  });
  router.post("/productie/retete/categorii-materii/categorie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const r = await require("../lib/categorii-materii").adauga((ctx.body || {}).nume, ctx.user);
    redirect(ctx.res, "/productie/retete/categorii-materii?" + (r.ok ? "ok=" + encodeURIComponent(`Categoria „${r.nume}” e făcută. O găsești în lista din căsuța fiecărei materii.`) : "eroare=" + encodeURIComponent(r.eroare)) + "#categorii");
  });
  router.post("/productie/retete/categorii-materii/categorie/scoate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const r = await require("../lib/categorii-materii").scoate((ctx.body || {}).nume);
    redirect(ctx.res, "/productie/retete/categorii-materii?" + (r.ok ? "ok=" + encodeURIComponent(`Categoria „${r.nume}” a fost scoasă din listă.`) : "eroare=" + encodeURIComponent(r.eroare)) + "#categorii");
  });
  router.post("/productie/retete/categorii-materii/:pid/redeschide", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    await require("../lib/categorii-materii").devalideaza(ctx.params.pid);
    redirect(ctx.res, "/productie/retete/categorii-materii?ok=" + encodeURIComponent("Materia e din nou la „De validat”. Categoria de pe produs a rămas cum era până o validezi iar.") + "#de-validat");
  });

  router.get("/productie/retete/noua", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const produse = await require("../lib/cod-vechi").pentruAles(
      await db
        .prepare(
          `SELECT p.id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod,
                  EXISTS (SELECT 1 FROM retete_componente rc WHERE rc.produs_id = p.id) AS are
             FROM produse p WHERE COALESCE(p.activ, 1) = 1 AND p.fuzionat_in IS NULL ORDER BY p.denumire LIMIT 6000`
        )
        .all()
    );
    const cuReteta = await produseCuReteta();
    const body = `
      <div class="toolbar"><a class="btn secondary" href="/productie/retete">← Toate rețetele</a></div>
      ${ctx.query.eroare ? `<div class="flash flash-rosu" role="alert">${esc(String(ctx.query.eroare))}</div>` : ""}
      <p class="explic" style="max-width:720px">
        Alege produsul pentru care scrii rețeta. Dacă seamănă cu unul care are deja rețetă, pornește de la a aceluia:
        se copiază toate componentele, iar tu schimbi doar ce diferă. Ingredientele le poți scrie chiar aici, cu cât intră
        din fiecare într-o unitate de produs (o bucată, un kg — unitatea produsului).
      </p>
      <p style="max-width:720px" data-produs-inexistent><a class="btn secondary small" href="/produse/nou-cu-cod" target="_blank" rel="noopener">Produsul sau un ingredient nu există? Creează-l întâi în Produse</a>
        <span class="mic">se deschide alături; după ce îl salvezi, reîncarcă pagina asta și îl găsești în listă.</span></p>
      <form class="form" method="post" action="/productie/retete/noua" style="max-width:720px" data-form-reteta-noua>
        <label class="field"><span>Produsul (cel care se fabrică)</span>
          <input name="produs" list="rn-produse" required autocomplete="off" value="${esc(String(ctx.query.produs || ""))}" placeholder="scrie numele sau codul și alege-l din listă">
          <span class="ajutor">Produsele cu cod nou apar primele. Cele care au deja rețetă sunt marcate.</span>
        </label>
        <label class="field"><span>Pornește de la rețeta produsului (opțional)</span>
          <input name="din" list="rn-retete" autocomplete="off" value="${esc(String(ctx.query.din || ""))}" placeholder="lasă gol ca să pornești de la zero">
        </label>
        <h3 style="margin:14px 0 4px">Ingredientele (materie primă, intermediare, ambalaje)</h3>
        <p class="mic" style="margin:0 0 8px">Alege fiecare ingredient din listă și scrie cantitatea pe o unitate de produs. Rândurile goale se sar; mai adaugi sau schimbi oricând din pagina rețetei.</p>
        <div data-ingrediente-reteta>
        ${Array.from({ length: RANDURI_INGREDIENTE }, (_, i) => i + 1)
          .map(
            (i) => `<div style="display:flex;gap:8px;margin-bottom:6px;flex-wrap:wrap">
              <input name="ing_${i}" list="rn-produse" autocomplete="off" value="${esc(String(ctx.query["ing_" + i] || ""))}" placeholder="ingredientul ${i}: nume sau cod" style="flex:1 1 380px;min-width:240px" aria-label="Ingredientul ${i}">
              <input name="cant_${i}" inputmode="decimal" autocomplete="off" value="${esc(String(ctx.query["cant_" + i] || ""))}" placeholder="cât pe unitate, ex. 0,85" style="width:170px" aria-label="Cantitatea ingredientului ${i}">
              ${require("../lib/reteta-unitate").select({ nume: "um_" + i, ales: ctx.query["um_" + i], esc })}
            </div>`
          )
          .join("")}
        </div>
        <div class="form-actions"><button class="btn" type="submit">Salvează rețeta</button></div>
      </form>
      <datalist id="rn-produse">${produse.map((p) => `<option value="${esc(optiuneProdus(p))}"${p.are ? ' label="are deja rețetă"' : ""}>`).join("")}</datalist>
      <datalist id="rn-retete">${cuReteta.map((p) => `<option value="${esc(optiuneProdus(p))}" label="${Number(p.componente)} componente">`).join("")}</datalist>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Rețetă nouă", active: "/productie/retete", body }));
  });

  router.post("/productie/retete/noua", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    // Ce a scris omul se întoarce în formular la orice eroare: nu se rescrie o rețetă de opt rânduri pentru o greșeală.
    const scrise = {};
    for (let i = 1; i <= RANDURI_INGREDIENTE; i++) for (const k of ["ing_" + i, "cant_" + i, "um_" + i]) if (String(b[k] || "").trim()) scrise[k] = String(b[k]).trim();
    const inapoi = (m) => redirect(ctx.res, "/productie/retete/noua?" + new URLSearchParams(Object.assign({ eroare: m, produs: String(b.produs || ""), din: String(b.din || "") }, scrise)).toString());
    const id = idDinAles(b.produs);
    const p = id ? await db.prepare("SELECT id, denumire FROM produse WHERE id = ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL").get(id) : null;
    if (!p) return inapoi("Alege produsul din lista care apare când scrii — n-am găsit produsul scris. Dacă nu există încă, creează-l întâi în Produse.");
    // Ingredientele scrise pe pagină: se verifică toate înainte să se scrie vreunul.
    const ingrediente = [];
    for (let i = 1; i <= RANDURI_INGREDIENTE; i++) {
      const ce = String(b["ing_" + i] || "").trim();
      if (!ce && !String(b["cant_" + i] || "").trim()) continue;
      const cid = idDinAles(ce);
      const c = cid ? await db.prepare("SELECT id, denumire, unitate_masura FROM produse WHERE id = ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL").get(cid) : null;
      if (!c) return inapoi(`Ingredientul ${i}: alege-l din lista care apare când scrii. Dacă nu există încă, creează-l întâi în Produse.`);
      if (Number(c.id) === Number(p.id)) return inapoi(`Ingredientul ${i}: un produs nu poate intra în propria rețetă.`);
      // Cu virgulă și, dacă e aleasă, în altă unitate înrudită (lib/reteta-unitate.js).
      const scrisI = require("../lib/reteta-unitate").inUnitateaProdusului(b["cant_" + i], b["um_" + i], c.unitate_masura);
      if (!scrisI.ok) return inapoi(`Ingredientul ${i} („${c.denumire}”): ${scrisI.eroare}`);
      const cat = scrisI.cantitate;
      if (ingrediente.some((x) => x.id === Number(c.id))) return inapoi(`Ingredientul ${i} („${c.denumire}”) e scris de două ori; lasă-l o singură dată, cu toată cantitatea.`);
      ingrediente.push({ id: Number(c.id), cantitate: cat, scris: scrisI });
    }
    const scrieIngredientele = async () => {
      for (const x of ingrediente) {
        await RT.pune({ produsId: p.id, componentaId: x.id, cantitate: x.cantitate, sursa: "om", user: ctx.user });
        await require("../lib/reteta-unitate").tineMinte(db, p.id, x.id, x.scris);
      }
      if (ingrediente.length) await cost.recalculeazaRetete();
      return ingrediente.length;
    };
    if (String(b.din || "").trim()) {
      const din = idDinAles(b.din);
      if (!din) return inapoi("Alege din listă produsul de la care se ia rețeta, sau lasă câmpul gol.");
      const r = await RT.copiaza({ dinId: din, inId: p.id, inlocuieste: false, user: ctx.user });
      if (!r.ok) return inapoi(r.eroare);
      await cost.recalculeazaRetete();
      const puse = await scrieIngredientele();
      return redirect(ctx.res, `/productie/retete/${p.id}?ok=${encodeURIComponent(`Rețeta a pornit de la „${r.dinNume}”: ${r.schimbari} ${r.schimbari === 1 ? "componentă copiată" : "componente copiate"}${puse ? `, plus ${puse} ${puse === 1 ? "ingredient scris" : "ingrediente scrise"} de tine` : ""}. Schimbă ce diferă.`)}`);
    }
    const puse = await scrieIngredientele();
    return redirect(ctx.res, `/productie/retete/${p.id}${puse ? "?ok=" + encodeURIComponent(`Rețeta e salvată cu ${puse} ${puse === 1 ? "ingredient" : "ingrediente"}. Costul s-a recalculat.`) : ""}`);
  });

  // ---- Rețeta unui produs ------------------------------------------------
  router.get("/productie/retete/:id", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await db
      .prepare("SELECT id, cod, denumire, unitate_masura, pret_vanzare, pret_achizitie, cost_reteta, cost_reteta_lipsa, cost_rata, reteta_baza, COALESCE(reteta_de_mana, 0) AS reteta_de_mana, reteta_de_mana_la, reteta_de_mana_de FROM produse WHERE id = ?")
      .get(ctx.params.id);
    if (!p) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/productie/retete", body: "<p>Produsul nu există.</p>" }));
    const baza = Number(p.reteta_baza) > 1 ? Number(p.reteta_baza) : 1;

    const d = await cost.detaliuReteta(p.id);
    const reper = await preturiReper();
    const r = reper.get(Number(p.id));
    const pretReper = r && r.mediu > 0 ? r.mediu : Number(p.pret_vanzare) || 0;
    const v = verdict(d.total, pretReper);
    const marja = pretReper > 0 && d.total > 0 ? ((pretReper - d.total) / pretReper) * 100 : null;

    const candidati = await db
      // Materiile generice întâi (lib/materie-generica.js): se pun în rețetă în locul unui produs anume.
      .prepare("SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, unitate_masura, pret_achizitie, COALESCE(e_generic, 0) AS e_generic FROM produse WHERE id != ? ORDER BY COALESCE(e_generic, 0) DESC, denumire LIMIT 4000")
      .all(p.id);
    // Cantitatea se schimbă pe loc (Vali, 27.11.2026): câmp + „Salvează" pe
    // fiecare rând. Text, nu type=number: „0,85" trebuie primit și el.
    // Ce a scris omul în altă unitate decât a produsului (lib/reteta-unitate.js).
    const RUn = require("../lib/reteta-unitate");
    const scrise = new Map((await db.prepare("SELECT componenta_id, cantitate_scrisa, um_scrisa FROM retete_componente WHERE produs_id = ? AND um_scrisa IS NOT NULL AND cantitate_scrisa IS NOT NULL").all(p.id).catch(() => [])).map((x) => [Number(x.componenta_id), x]));
    const celulaCantitate = (l) =>
      `<form method="post" action="/productie/retete/${p.id}/cantitate" class="inline-form" style="display:flex;gap:4px;align-items:center" data-cantitate-componenta="${l.componenta_id}">
         <input type="hidden" name="componenta_id" value="${l.componenta_id}">
         <input name="cantitate" inputmode="decimal" value="${esc(Number(scrise.has(Number(l.componenta_id)) ? scrise.get(Number(l.componenta_id)).cantitate_scrisa : l.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 9, useGrouping: false }))}" style="width:110px" aria-label="cantitate pe bucată">
         ${RUn.select({ nume: "um", umProdus: l.um, ales: scrise.has(Number(l.componenta_id)) ? scrise.get(Number(l.componenta_id)).um_scrisa : "", esc })}
         ${scrise.has(Number(l.componenta_id)) ? `<span style="font-size:12px;color:var(--text-muted)" data-egal-in-um>= ${esc(Number(l.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 9 }))} ${esc(l.um || "")}</span>` : ""}
         <button class="btn small secondary" type="submit">Salvează</button>
       </form>`;
    const cuReteta = (await produseCuReteta()).filter((x) => Number(x.id) !== Number(p.id));
    // Variantele de materie primă ale fiecărui rând (lib/retete-variante.js).
    const variante = await RV.aleProdusului(p.id);
    const optiuniProduse = candidati
      .map((c) => `<option value="${c.id}">${c.cod ? esc(c.cod) + " - " : ""}${esc(c.denumire)}${um(c) ? " · " + esc(um(c)) : ""}</option>`)
      .join("");
    // Rândurile pe categorie (Vali, 17.12.2026; lib/materie-generica.js).
    const MGr = require("../lib/materie-generica");
    const categoriiGen = await MGr.categorii();
    const categoriiRetetei = await MGr.categoriileRetetei(p.id);
    const numeComponenta = (l) => {
      const k = categoriiRetetei.get(Number(l.componenta_id));
      if (!k) return `<a href="/productie/retete/${l.componenta_id}">${esc(l.denumire)}</a>`;
      return `<span class="badge albastru" data-componenta-categorie>CATEGORIE</span> <strong>${esc(k.categorie)}</strong> <span style="color:var(--text-muted);font-size:12px">— orice produs din ea, cel mai vechi de pe stoc (FIFO)</span>
        <div style="font-size:12px;color:var(--text-muted)">${k.produse.map((m) => `${esc(m.denumire)} (${Number(m.stoc || 0).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${esc(m.unitate_masura || "")} pe stoc)`).join(" · ")}</div>`;
    };
    const celulaVariante = (l) => {
      const v = variante.get(Number(l.componenta_id)) || [];
      return `${v
        .map(
          (x) => `<div class="mic" data-varianta="${x.id}" style="display:flex;gap:6px;align-items:center;margin-top:3px">
             <span>sau <a href="/produse/${x.produs_id}">${esc(x.denumire)}</a>${x.cod ? " · " + esc(x.cod) : ""} — ${
               x.cantitate == null ? "aceeași cantitate" : esc(RT.scrisCantitate(x.cantitate)) + (um({ unitate_masura: x.um, denumire: x.denumire }) ? " " + esc(um({ unitate_masura: x.um, denumire: x.denumire })) : "")
             }</span>
             <form method="post" action="/productie/retete/${p.id}/varianta/${x.id}/scoate" class="inline-form" onsubmit="return confirm('Scoți varianta?')"><button class="link-btn danger" type="submit">scoate</button></form>
           </div>`
        )
        .join("")}`;
    };
    const istoric = await RT.istoric(p.id, 300);
    const cumAVenit = (h) => RT.SURSE[h.sursa] || h.sursa || "";
    const ceSaSchimbat = (h) =>
      h.fel === "dezlegat"
        ? esc(h.nota || "")
        : `${esc(h.componenta_nume || "#" + h.componenta_id)}: ${
            h.fel === "varianta_adaugata"
              ? `adăugată ca variantă${h.cantitate_noua != null ? `, <strong>${esc(RT.scrisCantitate(h.cantitate_noua))}</strong>` : ""}`
              : h.fel === "varianta_scoasa"
                ? "scoasă dintre variante"
            : h.fel === "adaugat"
              ? `adăugată, <strong>${esc(RT.scrisCantitate(h.cantitate_noua))}</strong>`
              : h.fel === "scos"
                ? `scoasă (era ${esc(RT.scrisCantitate(h.cantitate_veche))})`
                : `${esc(RT.scrisCantitate(h.cantitate_veche))} → <strong>${esc(RT.scrisCantitate(h.cantitate_noua))}</strong>`
          }${h.fel !== "dezlegat" && h.nota ? ` <span style="color:var(--text-muted);font-size:12px">(${esc(h.nota)})</span>` : ""}`;

    const body = `
      <div class="toolbar">
        <a class="btn secondary" href="/productie/retete">← Toate rețetele</a>
        <a class="btn secondary" href="/produse/${p.id}">Fișa produsului</a>
      </div>
      ${ctx.query.eroare ? `<div class="flash flash-rosu">${esc(String(ctx.query.eroare))}</div>` : ""}
      ${ctx.query.ok ? `<div class="flash">${esc(String(ctx.query.ok))}</div>` : ""}

      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Cod</div>${esc(p.cod || "—")}</div>
          <div><div class="k">Unitate de măsură</div>${esc(um(p) || "—")}</div>
          <div><div class="k">Cost din rețetă, pe bucată</div>${d.total > 0 ? `<strong>${bani4(d.total)}</strong>` : "—"}</div>
          <div><div class="k">Preț de referință</div>${pretReper > 0 ? pretLei(pretReper) : "—"}<br><span style="color:var(--text-muted);font-size:11px">${r && r.mediu > 0 ? `media a ${r.linii} linii facturate` : "preț de catalog"}</span></div>
          <div><div class="k">Marjă la prețul ăsta</div>${
            marja === null
              ? "—"
              : `<strong style="color:${marja >= 0 ? "var(--success)" : "var(--danger)"}">${bani4(pretReper - d.total)}</strong> <span style="color:var(--text-muted);font-size:11px">${marja.toFixed(1)}%</span>`
          }</div>
          <div><div class="k">Stare</div><span class="badge ${v.clasa}">${esc(v.text)}</span></div>
          <div><div class="k">Preț de achiziție scris pe produs</div>${Number(p.pret_achizitie) > 0 ? pretLei(p.pret_achizitie) : "—"}</div>
          <div><div class="k">Cost real din contabilitate</div>${Number(p.cost_rata) > 0 && pretReper > 0 ? `${money(Number(p.cost_rata) * pretReper)}<br><span style="color:var(--text-muted);font-size:11px">${(Number(p.cost_rata) * 100).toFixed(1)}% din preț</span>` : "—"}</div>
        </div>
      </div>

      ${
        v.cheie === "prea_mare"
          ? `<div class="detail-box" style="border-left:4px solid var(--danger)">
               <strong>Costul ăsta nu se poate folosi ca atare.</strong> Iese de ${(d.total / pretReper).toFixed(0)} ori mai mare
               decât prețul la care se vinde produsul. Aproape sigur rețeta a venit dintr-un raport de producție scris
               <em>pe lot</em>: cantitățile sunt cât s-a consumat pentru toată șarja, nu pentru o bucată. Împarte-le la
               câte bucăți au ieșit din lotul ăla și cifra devine reală. Dacă în SmartBill producția se scrie mereu pe
               mai multe bucăți (de exemplu la mia), scrie mai jos, la „Producția din SmartBill”, pe câte bucăți e un bon.
             </div>`
          : ""
      }
      ${
        v.cheie === "prea_mic"
          ? `<div class="detail-box" style="border-left:4px solid var(--warn)">
               Costul din rețetă e sub 5% din prețul de vânzare. De obicei înseamnă că lipsesc componente din rețetă,
               nu că produsul are marjă de 95%.
             </div>`
          : ""
      }

      ${
        Number(p.reteta_de_mana) === 1
          ? `<div class="detail-box" style="border-left:4px solid var(--accent,#2f5d9c)" data-reteta-de-mana>
               <strong>Rețetă ținută de mână.</strong> A fost schimbată de ${esc(p.reteta_de_mana_de || "un om")}${p.reteta_de_mana_la ? " la " + esc(String(p.reteta_de_mana_la).slice(0, 16)) : ""},
               ${
                 RT.SMARTBILL_OPRIT
                   ? ""
                   : `deci importul din SmartBill n-o mai rescrie. Dacă vrei să o refacă din nou din bonurile de producție:
               <form method="post" action="/productie/retete/${p.id}/dezleaga" class="inline-form" onsubmit="return confirm('Lași importul din SmartBill să rescrie rețeta? Cantitățile scrise de mână se pot schimba la următoarea sincronizare.')">
                 <button class="link-btn" type="submit">lasă SmartBill s-o refacă</button>
               </form>`
               }
             </div>`
          : ""
      }

      <h2>Din ce e făcută o bucată de ${esc(p.denumire)}</h2>
      <p class="explic">
        Fiecare componentă poate avea <strong>variante de materie primă</strong> (<a href="#variante">adaugă mai jos</a>): alte materii care pot
        ține locul ei. Care se folosește se alege pe comanda de producție, la „De cerut din depozit”. Costul și forecastul se
        socotesc pe componenta de bază.
        Cantitățile sunt <strong>pe o singură bucată</strong> de produs finit. Costul fiecărei componente se ia din
        rețeta ei, dacă e și ea făcută de noi, altfel din prețul ei de achiziție. Ce n-are cost apare pe roșu și nu
        se pune la total — un cost parțial e o limită de jos, nu o cifră finală.
      </p>
      ${
        d.linii.length
          ? table(
              ["Componentă", "Cantitate / bucată", "UM", "Cost unitar", "De unde", "Cost în produs", ""],
              d.linii
                .slice()
                .sort((a, b) => b.cost - a.cost)
                .map((l) => [
                  `${numeComponenta(l)}${celulaVariante(l)}`,
                  celulaCantitate(l),
                  esc(um({ unitate_masura: l.um, denumire: l.denumire })),
                  l.cost_unitar > 0 ? bani4(l.cost_unitar) : `<span style="color:var(--danger)">fără cost</span>`,
                  `<span style="color:var(--text-muted);font-size:12px">${esc(l.temei)}</span>`,
                  l.cost > 0 ? bani4(l.cost) : "—",
                  `<form method="post" action="/productie/retete/${p.id}/sterge" class="inline-form" onsubmit="return confirm('Scoți componenta din rețetă?')">
                     <input type="hidden" name="componenta_id" value="${l.componenta_id}">
                     <button class="link-btn danger" type="submit">Scoate</button>
                   </form>`,
                ]),
              { total: ["TOTAL pe bucată", "", "", "", "", d.total > 0 ? bani4(d.total) : "—", ""] }
            )
          : d.regie.length
            ? `<p style="color:var(--text-muted)">Rețeta n-are nicio componentă de marfă — doar costurile firmei de mai jos.</p>`
            : `<p style="color:var(--text-muted)">Rețeta nu e definită încă. Adaugă prima componentă mai jos.</p>`
      }
      ${d.lipsa ? `<p style="font-size:12px;color:var(--warn)">${d.lipsa} ${d.lipsa === 1 ? "componentă n-are" : "componente n-au"} cost, deci totalul e incomplet.</p>` : ""}
      ${
        d.regie.length
          ? `<h3 style="margin-top:18px">Costuri ale firmei, puse pe lot de contabilitate — nu intră în costul marfă</h3>
             <p class="explic">
               Raportul de producție din SmartBill repartizează pe fiecare lot și salariile, transportul, energia.
               Pentru contabilitate e corect: costul de producție le include. Aici rețeta dă costul
               <strong>mărfii</strong> dintr-o bucată, așa că liniile astea rămân scrise, dar nu se adună la total
               și nu se cer din depozit la necesarul de materie primă.
             </p>
             ${table(
               ["Cost al firmei", "Cantitate / bucată", "UM", "Cost unitar", "Pe bucată, lăsat deoparte", ""],
               d.regie
                 .slice()
                 .sort((a, b) => b.cost - a.cost)
                 .map((l) => [
                   esc(l.denumire),
                   celulaCantitate(l),
                   esc(um({ unitate_masura: l.um, denumire: l.denumire })),
                   l.cost_unitar > 0 ? bani4(l.cost_unitar) : "—",
                   l.cost > 0 ? `<span style="color:var(--text-muted)">${bani4(l.cost)}</span>` : "—",
                   `<form method="post" action="/productie/retete/${p.id}/sterge" class="inline-form" onsubmit="return confirm('Scoți linia din rețetă?')">
                      <input type="hidden" name="componenta_id" value="${l.componenta_id}">
                      <button class="link-btn danger" type="submit">Scoate</button>
                    </form>`,
                 ]),
               { total: ["Lăsat deoparte, pe bucată", "", "", "", d.totalRegie > 0 ? bani4(d.totalRegie) : "—", ""] }
             )}`
          : ""
      }

      ${
        RT.SMARTBILL_OPRIT
          ? `<div class="detail-box" data-retete-doar-erp style="border-left:4px solid var(--accent,#2f5d9c);max-width:760px">
               <strong>Rețeta se ține doar aici.</strong> Din decembrie 2026 bonurile de producție din SmartBill nu mai schimbă nicio rețetă:
               ce scrii pe pagina asta rămâne până o schimbă un om. Ce a venit din SmartBill până acum se vede în istoric.
             </div>`
          : `      <h2>Producția din SmartBill</h2>
      <p class="explic">
        Rețeta se reface din bonurile de producție din SmartBill. Dacă acolo produsul se scrie pe mai multe bucăți
        odată (plicurile, de exemplu, la mia: 1 pe bon = 1.000 de plicuri), scrie aici pe câte bucăți e un bon.
        Importul împarte atunci consumul la bucățile reale. Acum: <strong>1 pe bon = ${baza.toLocaleString("ro-RO")} ${baza === 1 ? "bucată" : "bucăți"}</strong>.
      </p>
      <form class="form" method="post" action="/productie/retete/${p.id}/baza" style="max-width:640px">
        <label class="field"><span>Un bon de producție din SmartBill înseamnă (bucăți)</span>
          <input type="number" name="baza" min="1" max="1000000" step="1" value="${baza}" required>
        </label>
        <label class="field" style="flex-direction:row;align-items:center;gap:8px">
          <input type="checkbox" name="imparte" value="1" checked style="width:auto;min-height:0">
          <span>Împarte și cantitățile de acum din rețetă (au venit din SmartBill pe bonul vechi)</span>
        </label>
        <div class="form-actions"><button class="btn" type="submit">Salvează</button></div>
      </form>

`
      }

      <h2>Adaugă o componentă</h2>
      <form class="form" method="post" action="/productie/retete/${p.id}/adauga" style="max-width:640px">
        <label class="field"><span>Componenta</span>
          <select name="componenta_id" required data-cautabil>
            ${categoriiGen.map((k) => `<option value="cat:${esc(k.categorie)}" data-optiune-categorie>CATEGORIE · ${esc(k.categorie)} — orice produs din ea, FIFO (${k.n} ${k.n === 1 ? "produs" : "produse"})</option>`).join("")}
            ${candidati
              .map((c) => `<option value="${c.id}">${Number(c.e_generic) === 1 ? "GENERIC · " : ""}${c.cod ? esc(c.cod) + " - " : ""}${esc(c.denumire)}${um(c) ? " · " + esc(um(c)) : ""}${Number(c.e_generic) === 1 ? " · FIFO, orice producător" : Number(c.pret_achizitie) > 0 ? " · " + Number(c.pret_achizitie).toLocaleString("ro-RO", { maximumFractionDigits: 4 }) + " lei" : " · fără preț"}</option>`)
              .join("")}
          </select>
        </label>
        <p class="mic" style="margin:-6px 0 8px" data-ajutor-categorie>Alege o „CATEGORIE” (sus în listă) în loc de un produs când în producție intră orice produs din ea — de exemplu orice granulă LDPE cu același MFI. Depozitul dă marfa cea mai veche, de la orice producător; prețul e al lotului scos. Categoriile materiilor prime se validează în <a href="/productie/retete/categorii-materii">Categoriile materiilor prime</a>.</p>
        <label class="field"><span>Cantitate pe o bucată de produs finit</span>
          <span style="display:flex;gap:6px;align-items:center"><input name="cantitate" inputmode="decimal" autocomplete="off" required placeholder="ex. 0,85" style="max-width:180px" data-cantitate-reteta>
            ${require("../lib/reteta-unitate").select({ nume: "um", esc })}</span>
          <span class="ajutor">Cu virgulă sau cu punct. Unitatea: a produsului sau una înrudită (850 g pentru o materie ținută în kg). Dacă știi consumul pe lot, împarte-l la câte bucăți au ieșit din lot.</span>
        </label>
        <div class="form-actions"><button class="btn" type="submit">Adaugă în rețetă</button></div>
      </form>

      ${
        d.linii.length
          ? `<h2 id="variante">Adaugă o variantă de materie primă</h2>
      <p class="explic">O altă materie care poate ține locul unei componente (alt furnizor, alt grad, reciclat în loc de virgin).
        Pe comanda de producție alegi care din ele se cere din depozit.</p>
      <form class="form" method="post" action="/productie/retete/${p.id}/varianta" style="max-width:640px" data-varianta-noua>
        <label class="field"><span>În locul componentei</span>
          <select name="componenta_id" required>${d.linii.map((l) => `<option value="${l.componenta_id}">${esc(l.denumire)}</option>`).join("")}</select>
        </label>
        <label class="field"><span>Varianta</span>
          <select name="varianta_id" required data-cautabil>${optiuniProduse}</select>
        </label>
        <label class="field"><span>Cantitate pe o bucată de produs finit</span>
          <input name="cantitate" inputmode="decimal" placeholder="gol = aceeași cu a componentei">
        </label>
        <div class="form-actions"><button class="btn" type="submit">Adaugă varianta</button></div>
      </form>`
          : ""
      }

      <h2>Ia rețeta de la alt produs</h2>
      <p class="explic">
        Pentru un produs care seamănă cu unul deja scris: se copiază componentele și cantitățile, apoi schimbi ce diferă.
        Rețeta celuilalt produs rămâne neatinsă.
      </p>
      <form class="form" method="post" action="/productie/retete/${p.id}/copiaza" style="max-width:640px" data-copiaza-reteta>
        <label class="field"><span>Produsul de la care se ia rețeta</span>
          <input name="din" list="rt-retete" required autocomplete="off" placeholder="scrie numele sau codul și alege-l din listă">
        </label>
        <label class="field" style="flex-direction:row;align-items:center;gap:8px">
          <input type="checkbox" name="inlocuieste" value="1" style="width:auto;min-height:0">
          <span>Înlocuiește rețeta de acum (scoate componentele pe care celălalt produs nu le are). Nebifat: doar adaugă și potrivește cantitățile.</span>
        </label>
        <div class="form-actions"><button class="btn secondary" type="submit">Copiază rețeta</button></div>
      </form>
      <datalist id="rt-retete">${cuReteta.map((x) => `<option value="${esc(optiuneProdus(x))}" label="${Number(x.componente)} componente">`).join("")}</datalist>

      <h2 id="istoric">Istoricul rețetei</h2>
      ${
        istoric.length
          ? `<div data-istoric-reteta>${table(
              ["Când", "Cine", "Ce s-a schimbat", "De unde"],
              istoric.map((h) => [esc(String(h.la || "").slice(0, 16)), esc(h.utilizator_nume || (h.sursa === "smartbill" ? "sincronizarea" : "—")), ceSaSchimbat(h), esc(cumAVenit(h))])
            )}</div>`
          : `<p style="color:var(--text-muted)" data-istoric-reteta>Nicio schimbare ținută minte încă. Istoricul se scrie de la 27.11.2026: orice componentă adăugată, modificată sau scoasă apare aici, cu cine și când.</p>`
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Rețeta: ${p.denumire}`, active: "/productie/retete", body }));
  });

  // Pe câte bucăți e un bon de producție din SmartBill pentru produsul ăsta.
  // Cu „împarte”, cantitățile de acum se trec pe noua bază: ele au venit din
  // aceleași bonuri, deci sunt pe baza veche. Fără bifă, se schimbă doar baza,
  // iar următorul import din SmartBill reface rețeta pe bucată.
  router.post("/productie/retete/:id/baza", async (ctx) => {
    const produsId = Number(ctx.params.id);
    const inapoi = (camp, m) => redirect(ctx.res, `/productie/retete/${produsId}?${camp}=${encodeURIComponent(m)}`);
    const nou = Math.round(nr(ctx.body.baza));
    if (!(nou >= 1) || nou > 1000000) return inapoi("eroare", "Scrie pe câte bucăți e un bon: un număr întreg între 1 și 1.000.000.");
    const p = await db.prepare("SELECT id, reteta_baza FROM produse WHERE id = ?").get(produsId);
    if (!p) return redirect(ctx.res, "/productie/retete");
    const vechi = Number(p.reteta_baza) > 1 ? Number(p.reteta_baza) : 1;
    const factor = nou / vechi;
    const imparte = String(ctx.body.imparte || "") === "1" && factor !== 1;
    if (imparte) {
      await db.prepare("UPDATE retete_componente SET cantitate = cantitate / ? WHERE produs_id = ?").run(factor, produsId);
    }
    await db.prepare("UPDATE produse SET reteta_baza = ? WHERE id = ?").run(nou > 1 ? nou : null, produsId);
    await cost.recalculeazaRetete();
    const cum = nou.toLocaleString("ro-RO");
    return inapoi(
      "ok",
      imparte
        ? `Gata: 1 pe bon = ${cum} buc. Cantitățile din rețetă au fost ${factor > 1 ? "împărțite" : "înmulțite"} la ${(factor > 1 ? factor : 1 / factor).toLocaleString("ro-RO")}, iar costul s-a recalculat.`
        : `Gata: 1 pe bon = ${cum} buc. Cantitățile au rămas cum erau; următorul import din SmartBill le reface pe bucată.`
    );
  });

  router.post("/productie/retete/:id/adauga", async (ctx) => {
    const produsId = Number(ctx.params.id);
    const compId = Number(ctx.body.componenta_id);
    const inapoi = (m) => redirect(ctx.res, `/productie/retete/${produsId}` + (m ? "?eroare=" + encodeURIComponent(m) : ""));
    // Cantitatea, cu virgulă și în unitatea aleasă, dusă în unitatea componentei (lib/reteta-unitate.js).
    const RU = require("../lib/reteta-unitate");
    const eCategorie = /^cat:/.test(String(ctx.body.componenta_id || ""));
    if (!eCategorie && !compId) return inapoi("Alege componenta și scrie o cantitate mai mare ca zero.");
    const scris = RU.inUnitateaProdusului(ctx.body.cantitate, ctx.body.um, await RU.umComponentei(db, ctx.body.componenta_id));
    if (!scris.ok) return inapoi(scris.eroare);
    const cant = scris.cantitate;
    // O categorie în loc de produs: orice produs din ea, FIFO (lib/materie-generica.js).
    if (eCategorie) {
      const r = await require("../lib/materie-generica").puneCategoria({ produsId, categorie: String(ctx.body.componenta_id).slice(4), cantitate: cant, user: ctx.user });
      if (!r.ok) return inapoi(r.eroare);
      await RU.tineMinteCategorie(db, produsId, r.categorie, scris);
      await cost.recalculeazaRetete();
      return inapoi("");
    }
    if (compId === produsId) return inapoi("Un produs nu poate intra în propria rețetă.");

    // Prin lib/retete.js: cu istoric, iar rețeta devine „ținută de mână".
    await RT.pune({ produsId, componentaId: compId, cantitate: cant, sursa: "om", user: ctx.user });
    await RU.tineMinte(db, produsId, compId, scris);

    // Costul se recalculează imediat: rețeta abia schimbată trebuie să se vadă
    // în marjă de la următoarea pagină, nu de la următorul import.
    await cost.recalculeazaRetete();
    return inapoi("");
  });

  // ---- Necesarul de materie primă al unei comenzi -------------------------
  // Rețeta spune ce intră într-o bucată; comanda spune câte bucăți. Din
  // înmulțirea lor iese lista de cules din depozit. Pagina asta NU scoate
  // nimic — arată doar ce trebuie luat, de pe care paleți (cei mai vechi
  // întâi, ca la FIFO) și ce lipsește. Scoaterea rămâne unde a fost mereu:
  // în ecranul de ieșire marfă, apăsată de omul din depozit.
  router.get("/productie/:id/necesar", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const c = await db
      .prepare(
        `SELECT c.*, pr.denumire AS produs_denumire, pr.unitate_masura AS produs_um, pr.pret_vanzare AS produs_pret_vanzare,
                p.nume AS partener_nume
           FROM comenzi_productie c
           LEFT JOIN produse pr ON pr.id = c.produs_id
           LEFT JOIN parteneri p ON p.id = c.partener_id
          WHERE c.id = ?`
      )
      .get(ctx.params.id);
    if (!c) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsită", active: "/productie", body: "<p>Comanda nu există.</p>" }));

    // Aceeași citire ca la cost și la recepție: „67,200" sunt 67.200 de bucăți.
    const cant = require("../lib/cantitate-text").citesteCantitate(c.cantitate, c.um);
    const capTabel = `
      <div class="toolbar">
        <a class="btn secondary" href="/productie/${c.id}">← Înapoi la comandă</a>
        ${c.produs_id ? `<a class="btn secondary" href="/productie/retete/${c.produs_id}">Rețeta produsului</a>` : ""}
        <a class="btn secondary" href="/stocuri/ct-park/iesire">Ieșire marfă din depozit</a>
      </div>
      <h1 style="margin:6px 0 2px">Necesar de materie primă — comanda ${esc(c.numar || c.id)}</h1>
      <p class="mic" style="margin:0 0 14px">
        ${esc(c.produs_denumire || c.tip_produs || "produs nespecificat")} ·
        ${cant ? esc(String(cant)) : "?"} ${esc(c.um || c.produs_um || "buc")}
        ${c.partener_nume || c.client_text ? ` · pentru ${esc(c.partener_nume || c.client_text)}` : ""}
      </p>`;

    const caseta = await FC.casetaProductie(c, {
      inapoi: `/productie/${c.id}/necesar`,
      poateScrie: Boolean(ctx.user && ["admin", "productie", "depozit"].includes(ctx.user.rol)),
    });
    const gol = (mesaj) =>
      send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: `Necesar comanda ${c.numar || c.id}`,
          active: "/productie",
          body: `${capTabel}<div class="card"><p style="margin:0">${mesaj}</p></div>${caseta}`,
        })
      );

    if (!c.produs_id) return gol('Comanda nu e legată de un produs din catalog, deci n-are rețetă. Leag-o din <a href="/productie/' + c.id + '">pagina comenzii</a>.');
    if (!cant) return gol("Comanda n-are o cantitate din care să se poată calcula necesarul.");

    const d = await cost.detaliuReteta(c.produs_id);
    if (!d.linii.length && d.regie.length)
      return gol(`Rețeta produsului <a href="/productie/retete/${c.produs_id}">${esc(c.produs_denumire || "")}</a> are doar costuri ale firmei (salarii, transport, energie), nicio componentă de marfă — n-ai ce scoate din depozit. Adaugă materialele în rețetă și necesarul apare singur.`);
    if (!d.linii.length) return gol(`Produsul <a href="/productie/retete/${c.produs_id}">${esc(c.produs_denumire || "")}</a> n-are încă rețetă. Scrie-o și necesarul apare singur.`);

    // O rețetă scrisă pe lot dă și un necesar de o mie de ori prea mare: 40 m²
    // de hârtie „pe plic", înmulțiți cu 700.000 de plicuri. Lista se arată în
    // continuare — componentele sunt bune, doar cantitățile nu — dar cu
    // avertismentul deasupra, ca nimeni să nu comande marfă după ea.
    const reperN = cost.pretReperProdus(
      await cost.preturiReper(c.produs_id),
      c.produs_id,
      c.produs_pret_vanzare,
      Number(c.valoare_estimata) > 0 && cant > 0 ? Number(c.valoare_estimata) / cant : 0
    );
    const peLot = cost.verdictReteta(d.total, reperN.pret).cheie === "prea_mare";

    // Ce e în depozit din fiecare componentă, palet cu palet, cele mai vechi
    // întâi — exact ordinea în care ar trebui scoase.
    const compIds = d.linii.map((l) => Number(l.componenta_id)).filter(Boolean);
    const paleti = compIds.length
      ? await db
          .prepare(
            `SELECT p.id, p.produs_id, p.cantitate, p.um, p.data_intrare, p.pret_unitar,
                    COALESCE(pr.denumire, p.produs_text) AS marfa,
                    COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), '')) AS furnizor
               FROM ct_paleti p LEFT JOIN produse pr ON pr.id = p.produs_id
               LEFT JOIN parteneri f ON f.id = p.furnizor_id
              WHERE p.data_iesire IS NULL AND p.produs_id IN (${compIds.map(() => "?").join(",")})
              ORDER BY p.produs_id, p.data_intrare ASC, p.id ASC`
          )
          .all(...compIds)
          .catch(() => [])
      : [];
    const peProdus = new Map();
    for (const p of paleti) {
      const k = Number(p.produs_id);
      if (!peProdus.has(k)) peProdus.set(k, []);
      peProdus.get(k).push(p);
    }

    let totalCost = 0;
    let lipsuri = 0;
    const randuri = d.linii.map((l) => {
      const nevoie = Number(l.cantitate) * cant;
      const stoc = peProdus.get(Number(l.componenta_id)) || [];
      // Paleții de luat: cele mai vechi, până se acoperă nevoia. Paletul se ia
      // întreg — depozitul nu ține fracțiuni de palet — deci ultimul depășește
      // de obicei nevoia, și spunem cât rămâne.
      let strans = 0;
      const luate = [];
      for (const p of stoc) {
        if (strans >= nevoie) break;
        luate.push(p);
        strans += Number(p.cantitate) || 0;
      }
      const inStoc = stoc.reduce((s2, p) => s2 + (Number(p.cantitate) || 0), 0);
      const lipsa = Math.max(0, nevoie - inStoc);
      if (lipsa > 0) lipsuri++;
      totalCost += nevoie * Number(l.cost_unitar || 0);
      const nrf = (x) => (Math.round(x * 1000) / 1000).toLocaleString("ro-RO");
      return [
        `<a href="/productie/retete/${l.componenta_id}">${esc(l.denumire)}</a>`,
        `${nrf(Number(l.cantitate))} ${esc(l.um || "")}`,
        `<b>${nrf(nevoie)}</b> ${esc(l.um || "")}`,
        `${nrf(inStoc)} ${esc(l.um || "")}<br><span class="mic">${stoc.length} ${stoc.length === 1 ? "palet" : "paleți"}</span>`,
        lipsa > 0
          ? `<span class="badge rosu">lipsesc ${nrf(lipsa)} ${esc(l.um || "")}</span>`
          : `<span class="badge verde">acoperit</span>`,
        luate.length
          ? `${luate.map((p) => `<a href="/stocuri/ct-park/paleti?q=${p.id}">#${p.id}</a><span class="mic"> · ${nrf(Number(p.cantitate) || 0)} · ${esc(String(p.data_intrare || "").slice(0, 10))}${p.furnizor ? " · " + esc(p.furnizor) : ""}</span>`).join("<br>")}
             ${strans > nevoie ? `<br><span class="mic">rămân ${nrf(strans - nevoie)} ${esc(l.um || "")}</span>` : ""}`
          : '<span class="mic">nimic în depozit</span>',
        Number(l.cost_unitar) > 0 ? money(nevoie * Number(l.cost_unitar)) : '<span class="mic">fără cost</span>',
      ];
    });

    const body = `
      ${capTabel}
      ${
        peLot
          ? `<div class="detail-box reteta-pe-lot" style="border-left:4px solid var(--danger)">
               <strong>Nu comanda marfă după lista asta.</strong> Rețeta produsului dă ${bani4(d.total)} pe bucată, de
               ${Math.round(d.total / reperN.pret).toLocaleString("ro-RO")} ori mai mult decât ${bani4(reperN.pret)} (${esc(reperN.sursa)}):
               pare scrisă pe lot, nu pe bucată, deci cantitățile de mai jos ies de tot atâtea ori prea mari.
               <a href="/productie/retete/${c.produs_id}">Repară rețeta</a> și necesarul se reface singur.
             </div>`
          : ""
      }
      <div class="cards">
        <div class="card"><div class="label">Componente în rețetă</div><div class="value">${d.linii.length}</div></div>
        <div class="card"><div class="label">Nu se acoperă din depozit</div>
          <div class="value" style="color:${lipsuri ? "var(--danger)" : "inherit"}">${lipsuri}</div></div>
        <div class="card"><div class="label">Cost materie primă</div><div class="value">${money(totalCost)}</div>
          <div class="mic">${d.lipsa ? `${d.lipsa} ${d.lipsa === 1 ? "componentă n-are" : "componente n-au"} cost — e o limită de jos` : "toate componentele au cost"}</div></div>
      </div>
      ${table(
        ["Componentă", "Pe bucată", "Necesar", "În depozit", "Acoperire", "Paleți de luat, FIFO", "Cost"],
        randuri
      )}
      ${caseta}
      <p class="explic">
        Lista asta <b>nu scoate nimic</b> din depozit — doar spune ce trebuie luat. Scoaterea se face din
        <a href="/stocuri/ct-park/iesire">Depozit → Ieșire marfă</a>, cu destinația <b>producție</b>, bifând paleții de mai sus.
        Paleții se scot întregi, așa că la ultimul palet rămâne de obicei o diferență — e scrisă pe rândul ei.
      </p>
      ${
        d.regie.length
          ? `<p class="explic">
               Rețeta mai are ${d.regie.length} ${d.regie.length === 1 ? "linie" : "linii"} de costuri ale firmei
               (${d.regie.map((l) => esc(l.denumire)).join(", ")}) — nu sunt marfă, nu se scot din depozit și nu intră în costul de mai sus.
             </p>`
          : ""
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Necesar comanda ${c.numar || c.id}`, active: "/productie", body }));
  });

  // Variantele de materie primă (lib/retete-variante.js).
  router.post("/productie/retete/:id/varianta", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const produsId = Number(ctx.params.id);
    const b = ctx.body || {};
    const r = await RV.adauga(produsId, b.componenta_id, b.varianta_id, String(b.cantitate == null ? "" : b.cantitate).trim(), ctx.user);
    const m = r.ok ? `„${r.nume}” e acum variantă pentru „${r.baza}”. Se alege pe comanda de producție.` : r.eroare;
    return redirect(ctx.res, `/productie/retete/${produsId}?${r.ok ? "ok" : "eroare"}=${encodeURIComponent(m)}`);
  });
  router.post("/productie/retete/:id/varianta/:vid/scoate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const produsId = Number(ctx.params.id);
    const r = await RV.scoate(produsId, ctx.params.vid, ctx.user);
    return redirect(ctx.res, `/productie/retete/${produsId}?${r.ok ? "ok" : "eroare"}=${encodeURIComponent(r.ok ? `Varianta „${r.nume}” a fost scoasă.` : r.eroare)}`);
  });

  router.post("/productie/retete/:id/sterge", async (ctx) => {
    const produsId = Number(ctx.params.id);
    const compId = Number(ctx.body.componenta_id);
    if (compId) await RT.scoate({ produsId, componentaId: compId, sursa: "om", user: ctx.user });
    await cost.recalculeazaRetete();
    return redirect(ctx.res, `/productie/retete/${produsId}`);
  });

  // Cantitatea unei componente, schimbată pe loc.
  router.post("/productie/retete/:id/cantitate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const produsId = Number(ctx.params.id);
    const compId = Number((ctx.body || {}).componenta_id);
    const inapoi = (camp, m) => redirect(ctx.res, `/productie/retete/${produsId}?${camp}=${encodeURIComponent(m)}`);
    const RU = require("../lib/reteta-unitate");
    const are = compId ? await db.prepare("SELECT rc.id, rc.um_scrisa, p.unitate_masura FROM retete_componente rc JOIN produse p ON p.id = rc.componenta_id WHERE rc.produs_id = ? AND rc.componenta_id = ?").get(produsId, compId) : null;
    if (!are) return inapoi("eroare", "Componenta nu mai e în rețetă.");
    const q = RU.inUnitateaProdusului((ctx.body || {}).cantitate, (ctx.body || {}).um, are.unitate_masura);
    if (!q.ok) return inapoi("eroare", q.eroare + " Ca să scoți componenta de tot, apasă „Scoate”.");
    const r = await RT.pune({ produsId, componentaId: compId, cantitate: q.cantitate, sursa: "om", user: ctx.user });
    await RU.tineMinte(db, produsId, compId, q);
    if (!r.schimbat && (are.um_scrisa || null) === (q.um_scrisa || null)) return inapoi("ok", "Cantitatea era deja aceasta; nu s-a schimbat nimic.");
    await cost.recalculeazaRetete();
    return inapoi("ok", "Cantitatea e schimbată și costul recalculat. Vechea valoare e în istoricul rețetei, mai jos.");
  });

  // Rețeta altui produs, copiată aici.
  router.post("/productie/retete/:id/copiaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const produsId = Number(ctx.params.id);
    const inapoi = (camp, m) => redirect(ctx.res, `/productie/retete/${produsId}?${camp}=${encodeURIComponent(m)}`);
    const din = idDinAles((ctx.body || {}).din);
    if (!din) return inapoi("eroare", "Alege din listă produsul de la care se ia rețeta.");
    const r = await RT.copiaza({ dinId: din, inId: produsId, inlocuieste: String((ctx.body || {}).inlocuieste || "") === "1", user: ctx.user });
    if (!r.ok) return inapoi("eroare", r.eroare);
    await cost.recalculeazaRetete();
    return inapoi("ok", r.schimbari ? `Rețeta lui „${r.dinNume}” a fost copiată: ${r.schimbari} ${r.schimbari === 1 ? "schimbare" : "schimbări"}, toate în istoric.` : `Rețeta era deja la fel cu a lui „${r.dinNume}”.`);
  });

  // Omul lasă din nou importul din SmartBill să refacă rețeta.
  router.post("/productie/retete/:id/dezleaga", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const produsId = Number(ctx.params.id);
    await RT.dezleaga({ produsId, user: ctx.user });
    return redirect(ctx.res, `/productie/retete/${produsId}?ok=${encodeURIComponent("De acum importul din SmartBill poate rescrie din nou rețeta asta.")}`);
  });
}

module.exports = { register };
