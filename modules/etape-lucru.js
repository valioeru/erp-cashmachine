"use strict";
// Producție → Etape: monitorul cu touch din hală (lib/etape-lucru.js).
//
// Calculatorul din hală stă logat pe contul producției (productie1).
// Lucrătorii n-au cont: pe etapă își ating numele (din Producție → Resurse),
// preiau, iar la sfârșit închid etapa cu cantitățile. Paginile de aici au
// butoane mari, de atins cu degetul, și se reîmprospătează singure.
//
// Sus, în dreapta, comutatorul RO / EN (lib/etape-limba.js); jos, bara cu
// etapele în lucru, ca omul să se întoarcă la a lui din orice ecran.
const db = require("../lib/db");
const { esc, layout, subnavProductie } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const EL = require("../lib/etape-lucru");
const L = require("../lib/etape-limba");

const nr = (v) => Number(v) || 0;
const CALE = "/productie/etape";
const ZILE_FINALIZATE = 3;

const zileInUrma = (n) => new Date(Date.now() - n * 86400000).toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const dataScurta = (d) => { const s = String(d || ""); return /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : ""; };

function capComanda(cp, t) {
  const client = cp.client || cp.client_text || "";
  return `<h3><a href="/productie/${cp.id}" style="text-decoration:none">${esc(cp.numar || "#" + cp.id)}</a> · ${esc(cp.tip_produs || "")}</h3>
    <p style="margin:0 0 10px;color:var(--text-muted);font-size:14px">${client ? esc(client) + " · " : ""}${esc(String(cp.cantitate || ""))} ${esc(cp.um || "")}${
      dataScurta(cp.data_livrare) ? ` · ${t("livrare")} ${dataScurta(cp.data_livrare)}` : ""
    } · ${t("trimisă în producție")} ${EL.ora(cp.trimisa_productie_la)}</p>`;
}

// Etichetele cutiilor: tipărire dintr-o atingere, și întoarcere la retipărit.
async function blocEtichete(s, poate, t) {
  const cp = s.cp;
  const loturi = await EL.loturiEtichete(cp.id);
  const tiparite = loturi.reduce((t, l) => t + nr(l.tiparite), 0);
  const cutii = s.cutii;
  const formCutii = poate
    ? `<form method="post" action="${CALE}/${cp.id}/cutii" class="et-rand" data-et-cutii>
         <label class="et-camp">${t("Câte cutii au rezultat")}<input name="cutii" inputmode="numeric" autocomplete="off" value="${cutii === null ? "" : cutii}" style="width:160px"></label>
         <div class="et-camp"><button class="btn secondary et-mare" type="submit">${cutii === null ? t("Salvează") : t("Schimbă")}</button></div>
       </form>`
    : "";
  let tipar = "";
  if (cutii === null || cutii === 0) {
    tipar = `<p class="mic">${t("Scrie câte cutii au rezultat, ca să iasă câte o etichetă pentru fiecare.")}</p>`;
  } else if (!loturi.length) {
    tipar = `<a class="btn et-mare" data-et-tipar="nou" href="/productie/etichete/noua?productie=${cp.id}&amp;cate=${cutii}">${t("Tipărește etichetele pentru cele {0} cutii", cutii)}</a>
      <p class="mic" style="margin-top:6px">${t("Se deschide eticheta comenzii, completată din comandă, cu {0} bucăți: verifici și apeși „Tipărește”.", cutii)}</p>`;
  } else if (loturi.length === 1) {
    const l = loturi[0];
    tipar =
      tiparite < cutii && poate
        ? `<form method="post" action="/productie/etichete/${l.id}/tipareste" data-et-tipar="rest">
             <input type="hidden" name="fel" value="suplimentar"><input type="hidden" name="cate" value="${cutii - tiparite}">
             <button class="btn et-mare" type="submit">${t(cutii - tiparite === 1 ? "Tipărește {0} etichetă (cutiile {1}–{2})" : "Tipărește {0} etichete (cutiile {1}–{2})", cutii - tiparite, tiparite + 1, cutii)}</button>
           </form>
           <p class="mic" style="margin-top:6px">${t("Lotul {0}: {1} din {2} etichete sunt deja tipărite.", esc(l.lot), tiparite, cutii)}</p>`
        : `<p style="margin:0 0 8px"><span class="badge verde">${t("etichete tipărite")}</span> ${t("Lotul {0}: {1} etichete pentru {2} cutii.", esc(l.lot), tiparite, cutii)}</p>`;
    tipar += `<p style="margin:10px 0 0"><a class="btn secondary et-mare" data-et-retipar href="/productie/etichete/${l.id}">${t("Retipărește etichete (din nou sau suplimentar)")}</a></p>`;
  } else {
    tipar = `<p style="margin:0 0 8px">${t("Comanda are {0} loturi de etichete; alege-l pe cel de tipărit:", loturi.length)}</p>
      ${loturi.map((l) => `<p style="margin:0 0 8px"><a class="btn secondary et-mare" data-et-retipar href="/productie/etichete/${l.id}">${t("Lot")} ${esc(l.lot)} · ${esc(l.produs || "")} · ${nr(l.tiparite)} ${t("tipărite")}</a></p>`).join("")}`;
  }
  return `<div class="et-card" id="etichete" data-et-etichete>
    <h3>${t("Etichetele cutiilor")}</h3>
    ${formCutii}
    ${tipar}
    <p style="margin:14px 0 0"><a class="btn secondary et-mare" data-et-spre-depozit href="${CALE}/${cp.id}/depozit">${t("Scoate spre depozit: scanează cutiile")}</a></p>
  </div>`;
}

// Bara „în lucru acum": pe contul producției o pune layout-ul pe orice ecran;
// celorlalți (administratorul) le-o punem doar pe paginile de aici.
const baraPentru = (user) => (user && user.rol === "productie" ? "" : EL.baraInLucru());

function register(router) {
  // Etapele în lucru chiar acum, pentru bara de jos (o citește scriptul ei).
  router.get(`${CALE}/in-lucru.json`, async (ctx) => {
    const etape = EL.POATE(ctx.user) ? await EL.inLucruAcum() : [];
    send(ctx.res, 200, JSON.stringify({ etape }), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  });

  // ---- Monitorul: toate comenzile trimise în producție -----------------------------
  router.get(CALE, async (ctx) => {
    const t = L.traducator(L.limbaDin(ctx.req));
    const toate = String((ctx.query || {}).toate || "") === "1";
    const comenzi = await db
      .prepare(
        `SELECT cp.*, p.nume AS client FROM comenzi_productie cp LEFT JOIN parteneri p ON p.id = cp.partener_id
          WHERE cp.trimisa_productie_la IS NOT NULL AND cp.status <> 'anulata'
            AND (cp.finalizata_etape_la IS NULL OR cp.finalizata_etape_la >= ?)
          ORDER BY (cp.finalizata_etape_la IS NOT NULL), COALESCE(NULLIF(cp.data_livrare, ''), '9999'), cp.trimisa_productie_la
          LIMIT 80`
      )
      .all(zileInUrma(toate ? 60 : ZILE_FINALIZATE));
    const carduri = [];
    let inLucru = 0, asteapta = 0, gata = 0;
    for (const cp of comenzi) {
      const s = await EL.citeste(cp);
      if (s.toateGata) gata++;
      else if (s.etape.some((e) => e.stare === "in_lucru")) inLucru++;
      else asteapta++;
      carduri.push(`<div class="et-card" id="c${cp.id}" data-et-comanda="${cp.id}">
        ${capComanda(cp, t)}
        ${EL.banda(s, (e) => `${CALE}/${cp.id}/${e.pas_nr}`, t)}
        ${
          s.toateGata
            ? `<p style="margin:10px 0 0"><span class="badge verde">${t("comanda finalizată")} ${EL.ora(s.finalizata_la)}</span>
                 <a class="btn secondary" style="margin-left:8px" href="${CALE}/${cp.id}/${s.ultima}#etichete">${t("Etichetele cutiilor")}</a>
                 <a class="btn secondary" style="margin-left:8px" href="${CALE}/${cp.id}/depozit">${t("Scoate spre depozit")}</a></p>`
            : ""
        }
      </div>`);
    }
    const body = `
      ${subnavProductie(CALE, ctx.user)}
      ${EL.STIL}
      <div class="toolbar et-sus">${L.comutator(t.limba)}</div>
      <p style="margin:0 0 8px;color:var(--text-muted);max-width:900px">
        ${t("Comenzile trimise în producție, cu etapele lor. Atinge o etapă ca s-o preiei sau s-o închizi.")}
        <strong>${inLucru}</strong> ${t("în lucru")} · <strong>${asteapta}</strong> ${t("așteaptă")} · <strong>${gata}</strong> ${t("finalizate")} ${toate ? t("în ultimele 60 de zile") : t("în ultimele {0} zile", ZILE_FINALIZATE)}.
        ${toate ? `<a href="${CALE}">${t("Doar cele recente")}</a>` : `<a href="${CALE}?toate=1">${t("Vezi și finalizatele mai vechi")}</a>`}
      </p>
      ${EL.legenda(t)}
      ${carduri.length ? carduri.join("") : `<p data-et-gol>${t("Nicio comandă nu e trimisă în producție. Se trimit din pagina comenzii de producție, cu „Trimite în producție”, după ce au fluxul, utilajele etapelor și materia primă alese.")}</p>`}
      ${baraPentru(ctx.user)}
      <script>
        // Monitorul stă deschis toată ziua: se reîmprospătează singur.
        setTimeout(function () { location.reload(); }, 60000);
      </script>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: t("Etape de producție"), active: "/productie", body }));
  });

  // ---- Scoaterea spre depozit: cutiile se scanează etichetă cu etichetă ----------
  // Înaintea paginii etapei: „/productie/etape/:cp/depozit" ar fi luat drept etapă.
  router.get(`${CALE}/:cp/depozit`, async (ctx) => {
    const cp = await db
      .prepare("SELECT cp.*, p.nume AS client FROM comenzi_productie cp LEFT JOIN parteneri p ON p.id = cp.partener_id WHERE cp.id = ?")
      .get(parseInt(ctx.params.cp, 10) || 0);
    if (!cp || !cp.trimisa_productie_la) return redirect(ctx.res, CALE);
    const t = L.traducator(L.limbaDin(ctx.req));
    const q = ctx.query || {};
    const d = await EL.liniiDepozit(cp);
    const deTrimis = d.linii.reduce((s, l) => s + l.deTrimis, 0);
    const trimise = d.linii.reduce((s, l) => s + l.trimise, 0);
    const aici = `${CALE}/${cp.id}/depozit`;
    const netrimise = d.scanari.filter((x) => !x.receptie_id).slice(-8).reverse();
    const body = `
      ${subnavProductie(CALE, ctx.user)}
      ${EL.STIL}
      <div class="toolbar et-sus"><a class="btn secondary et-mare" href="${CALE}#c${cp.id}">${t("← Toate comenzile")}</a>${L.comutator(t.limba)}</div>
      ${q.eroare ? `<p class="badge rosu" data-et-eroare style="display:inline-block;white-space:normal;line-height:1.5;font-size:18px;margin:0 0 8px">${esc(t.mesaj(q.eroare))}</p>` : ""}
      ${q.ok ? `<div class="flash" role="status">${esc(t.mesaj(q.ok))}</div>` : ""}
      <div class="et-card" data-et-depozit="${cp.id}">
        ${capComanda(cp, t)}
        <h3>${t("Scoate spre depozit")}</h3>
        <p style="margin:0 0 10px;color:var(--text-muted);max-width:820px">${t("Scanează eticheta fiecărei cutii pe care o scoți: o scanare = o cutie.")}
          ${t("Etichetele unui lot au același cod, deci aceeași cutie scanată de două ori se numără de două ori — dacă s-a întâmplat, „Șterge ultima scanare”.")}</p>
        <form method="post" action="${aici}/scaneaza" class="et-rand" data-et-scaneaza>
          <label class="et-camp">${t("Scanează eticheta cutiei")}<input name="cod" autofocus autocomplete="off" style="width:340px"></label>
          <div class="et-camp"><button class="btn secondary et-mare" type="submit">${t("Adaugă")}</button></div>
        </form>
        <p style="font-size:44px;font-weight:800;margin:6px 0" data-et-numar="${deTrimis}">${deTrimis} <span style="font-size:20px;font-weight:600">${deTrimis === 1 ? t("cutie scanată") : t("cutii scanate")}, ${t("de trimis")}</span></p>
        <p style="margin:0 0 10px;color:var(--text-muted)">${trimise ? `${t("Plecate deja în depozit:")} <strong>${trimise}</strong> ${t("cutii")}. ` : ""}${
          cp.cutii_rezultate ? t("Au rezultat {0} cutii în total.", nr(cp.cutii_rezultate)) : ""
        }</p>
        ${
          netrimise.length
            ? `<p class="mic" style="margin:0 0 10px">${t("Ultimele scanări:")} ${netrimise.map((x) => `${esc(x.cod)} ${EL.ora(x.scanat_la).slice(6)}`).join(" · ")}</p>
               <form method="post" action="${aici}/sterge" style="margin:0 0 14px"><button class="btn secondary" type="submit" data-et-sterge>${t("Șterge ultima scanare")}</button></form>`
            : ""
        }
        ${
          deTrimis
            ? `<form method="post" action="${aici}/trimite" data-et-trimite>
                 <div class="et-rand">${d.linii
                   .filter((l) => l.deTrimis)
                   .map(
                     (l) => `<label class="et-camp">${l.deTrimis} ${l.deTrimis === 1 ? t("cutie") : t("cutii")}${d.linii.length > 1 ? " · " + esc(l.denumire) : ""}: ${t("câte {0} într-o cutie", esc(l.um || t("bucăți")))}
                       <input name="pe_cutie_${esc(l.cheie)}" inputmode="decimal" autocomplete="off" value="${l.peCutie === null ? "" : String(l.peCutie).replace(".", ",")}" style="width:200px"></label>`
                   )
                   .join("")}</div>
                 <button class="btn et-mare" type="submit">${t(deTrimis === 1 ? "Trimite în depozit cele {0} cutie" : "Trimite în depozit cele {0} cutii", deTrimis)}</button>
                 <p class="mic" style="margin-top:6px">${t("Se deschide o recepție din producție, pe care depozitul o preia la „De alocat pe raft”. Comanda rămâne în producție până e pusă pe „Finalizată”.")}</p>
               </form>`
            : ""
        }
        ${d.linii.every((l) => !l.coduri.length) ? `<p class="badge galben" style="white-space:normal">${t("Comanda n-are produs din nomenclator și nici etichete tipărite, deci nu e niciun cod de scanat. Tipărește întâi etichetele cutiilor.")}</p>` : ""}
      </div>
      ${baraPentru(ctx.user)}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `${t("Spre depozit")} · ${cp.numar || "#" + cp.id}`, active: "/productie", body }));
  });
  const laDepozit = (ctx, r, okText) => {
    const cp = parseInt(ctx.params.cp, 10) || 0;
    if (r.lipsa) return redirect(ctx.res, CALE);
    redirect(ctx.res, `${CALE}/${cp}/depozit${r.ok ? (okText ? "?ok=" + encodeURIComponent(okText) : "") : "?eroare=" + encodeURIComponent(r.eroare)}`);
  };
  router.post(`${CALE}/:cp/depozit/scaneaza`, async (ctx) => laDepozit(ctx, await EL.scaneaza(ctx.params.cp, (ctx.body || {}).cod, ctx.user)));
  router.post(`${CALE}/:cp/depozit/sterge`, async (ctx) => {
    if (!EL.POATE(ctx.user) && !(ctx.user && ctx.user.rol === "depozit")) return redirect(ctx.res, CALE);
    laDepozit(ctx, await EL.stergeUltimaScanare(ctx.params.cp), "Ultima scanare e ștearsă.");
  });
  router.post(`${CALE}/:cp/depozit/trimite`, async (ctx) => {
    const r = await EL.trimiteScanate(ctx.params.cp, ctx.body || {}, ctx.user);
    laDepozit(ctx, r, r.mesaj);
  });

  // ---- O etapă a unei comenzi ---------------------------------------------------
  router.get(`${CALE}/:cp/:pas`, async (ctx) => {
    const cpRand = await db
      .prepare("SELECT cp.*, p.nume AS client FROM comenzi_productie cp LEFT JOIN parteneri p ON p.id = cp.partener_id WHERE cp.id = ?")
      .get(parseInt(ctx.params.cp, 10) || 0);
    const s = cpRand ? await EL.citeste(cpRand) : null;
    const e = s && s.etape.find((x) => x.pas_nr === (parseInt(ctx.params.pas, 10) || 0));
    if (!e || !s.trimisa) return redirect(ctx.res, CALE);
    const cp = s.cp;
    const poate = EL.POATE(ctx.user);
    const t = L.traducator(L.limbaDin(ctx.req));
    const q = ctx.query || {};
    const um = esc(cp.um || "");
    const aici = `${CALE}/${cp.id}/${e.pas_nr}`;
    let actiune = "";
    if (e.stare === "neajunsa") {
      const inainte = s.etape.filter((x) => x.pas_nr < e.pas_nr && !x.gata).map((x) => `${x.pas_nr}. ${x.operatie}`);
      actiune = `<p style="font-size:17px">${t("Încă nu s-a ajuns la etapa asta. Întâi se finalizează:")} <strong>${esc(inainte.join(", "))}</strong>.</p>`;
    } else if (e.poatePrelua) {
      const oameni = await db.prepare("SELECT id, nume, functie FROM resurse WHERE activ = 1 ORDER BY nume").all().catch(() => []);
      const ultima = e.ture[e.ture.length - 1];
      actiune = `${
        e.stare === "partiala"
          ? `<p style="font-size:17px;margin:0 0 6px"><span class="badge galben">${t("închisă parțial")}</span> ${esc(t(EL.MOTIVE[ultima.motiv_partial] || ""))}${ultima.materie_lipsa ? ": " + esc(ultima.materie_lipsa) : ""}. ${t("Făcut până acum:")} <strong>${EL.cant(e.rezultat)} ${um}</strong>. ${t("O preia cine continuă.")}</p>`
          : ""
      }${
        !poate
          ? `<p class="mic">${t("Etapele se preiau de pe contul producției.")}</p>`
          : oameni.length
            ? `<form method="post" action="${aici}/preia" data-et-preia>
                 <p style="font-size:17px;font-weight:600;margin:0">${t("Cine lucrează la etapa asta? Atinge-ți numele (pot fi mai mulți):")}</p>
                 <div class="et-nume">${oameni.map((o) => `<label><input type="checkbox" name="operator" value="${o.id}"><span>${esc(o.nume)}</span></label>`).join("")}</div>
                 <button class="btn et-mare" type="submit">${t("Preiau etapa")}</button>
               </form>
               ${
                 e.optionala && !e.ture.length
                   ? `<form method="post" action="${aici}/sare" style="margin-top:14px" data-et-sare><button class="btn secondary et-mare" type="submit">${t("Etapa nu se face la comanda asta — sari peste ea")}</button></form>`
                   : ""
               }`
            : `<p>${t("Nu e niciun lucrător în listă. Numele se scriu în")} <a href="/productie/resurse">Producție → Resurse</a>.</p>`
      }`;
    } else if (e.stare === "in_lucru") {
      const materii = await require("../lib/furnizor-comanda").materiileComenzii(cp).catch(() => []);
      const eUltima = e.pas_nr === s.ultima;
      actiune = `<p style="font-size:17px;margin:0 0 10px"><span class="badge galben">${t("în lucru")}</span> <strong>${esc(e.deschisa.operatori || "")}</strong>, ${t("preluată")} ${EL.ora(e.deschisa.preluat_la)}${
        e.rezultat ? ` · ${t("făcut în turele dinainte:")} ${EL.cant(e.rezultat)} ${um}` : ""
      }</p>
      ${
        poate
          ? `<form method="post" action="${aici}/inchide" data-et-inchide>
          <p style="font-weight:600;margin:0">${t("Cum a mers?")}</p>
          <div class="et-alege">
            <label><input type="radio" name="fel" value="normal" checked><span>${t("Normal, fără evenimente")}</span></label>
            <label><input type="radio" name="fel" value="evenimente"><span>${t("Cu evenimente (deșeu etc.)")}</span></label>
          </div>
          <div class="et-rand" data-grup="fel" data-val="normal">
            <label class="et-camp">${t("Cantitatea făcută")}${um ? " (" + um + ")" : ""}<input name="cantitate" inputmode="decimal" autocomplete="off" style="width:200px"></label>
          </div>
          <div data-grup="fel" data-val="evenimente" hidden>
            <div class="et-rand">
              <label class="et-camp">${t("Cantitate intrată")}<input name="cantitate_intrata" inputmode="decimal" autocomplete="off" style="width:180px"></label>
              <label class="et-camp">${t("Produs rezultat")}${um ? " (" + um + ")" : ""}<input name="cantitate_rezultata" inputmode="decimal" autocomplete="off" style="width:180px"></label>
              <label class="et-camp">${t("Deșeu rezultat")}<input name="cantitate_deseu" inputmode="decimal" autocomplete="off" style="width:180px"></label>
            </div>
            <label class="et-camp" style="max-width:640px">${t("De ce a rezultat deșeul")}<textarea name="motiv_deseu" rows="2" maxlength="500"></textarea></label>
          </div>
          ${eUltima ? `<div class="et-rand"><label class="et-camp">${t("Câte cutii au rezultat (pentru etichete)")}<input name="cutii" inputmode="numeric" autocomplete="off" style="width:200px"></label></div>` : ""}
          <p style="font-weight:600;margin:6px 0 0">${t("Cum închizi?")}</p>
          <div class="et-alege">
            <label><input type="radio" name="inchidere" value="totala" checked><span>${t("Etapa e gata")}</span></label>
            <label><input type="radio" name="inchidere" value="partiala"><span>${t("Închid parțial, mai e de lucru")}</span></label>
          </div>
          <div data-grup="inchidere" data-val="partiala" hidden>
            <p style="font-weight:600;margin:0">${t("De ce se oprește?")}</p>
            <div class="et-alege">
              <label><input type="radio" name="motiv_partial" value="schimb_tura"><span>${t("Schimb de tură")}</span></label>
              <label><input type="radio" name="motiv_partial" value="lipsa_materie"><span>${t("Lipsă materie primă")}</span></label>
            </div>
            <div data-grup="motiv_partial" data-val="lipsa_materie" hidden>
              <p style="font-weight:600;margin:0">${t("Ce materie lipsește?")}</p>
              <div class="et-alege">${materii.map((m) => `<label><input type="radio" name="materie_lipsa" value="${esc(m.cheie)}"><span>${esc(m.nume)}</span></label>`).join("")}</div>
              <label class="et-camp" style="max-width:520px">${materii.length ? t("Alta decât cele de mai sus") : t("Materia care lipsește")}<input name="materie_lipsa_text" maxlength="200" autocomplete="off"></label>
            </div>
          </div>
          <label class="et-camp" style="max-width:640px">${t("Observații (dacă e ceva de spus)")}<input name="observatii" maxlength="500" autocomplete="off"></label>
          <button class="btn et-mare" type="submit">${t("Închide etapa")}</button>
        </form>
        <script>
          (function () {
            var f = document.querySelector("[data-et-inchide]");
            if (!f) return;
            function potriveste() {
              f.querySelectorAll("[data-grup]").forEach(function (d) {
                var ales = f.querySelector('input[name="' + d.dataset.grup + '"]:checked:not(:disabled)');
                var parinteAscuns = d.parentElement.closest("[hidden]");
                d.hidden = !(ales && ales.value === d.dataset.val) || Boolean(parinteAscuns);
              });
              f.querySelectorAll("input, textarea, select").forEach(function (i) { i.disabled = Boolean(i.closest("[hidden]")); });
            }
            f.addEventListener("change", function () { potriveste(); potriveste(); });
            potriveste();
          })();
        </script>`
          : ""
      }`;
    } else if (e.stare === "finalizata") {
      actiune = `<p style="font-size:17px"><span class="badge verde">${t("finalizată")}</span> ${EL.ora(e.inchis_la)} · ${t("făcut")} <strong>${EL.cant(e.rezultat)} ${um}</strong>${e.deseu ? ` · ${t("deșeu")} ${EL.cant(e.deseu)}` : ""}</p>`;
    } else if (e.stare === "sarita") {
      actiune = `<p style="font-size:17px"><span class="badge gri">${t("sărită")}</span> ${t("Etapa nu se face la comanda asta.")}</p>`;
    }
    const etichete = e.pas_nr === s.ultima && e.ture.some((t) => t.inchis_la && t.fel !== "sarita") ? await blocEtichete(s, poate, t) : "";
    const body = `
      ${subnavProductie(CALE, ctx.user)}
      ${EL.STIL}
      <div class="toolbar et-sus"><a class="btn secondary et-mare" href="${CALE}#c${cp.id}">${t("← Toate comenzile")}</a>${L.comutator(t.limba)}</div>
      ${q.eroare ? `<p class="badge rosu" data-et-eroare style="display:inline-block;white-space:normal;line-height:1.5;font-size:16px;margin:0 0 8px">${esc(t.mesaj(q.eroare))}</p>` : ""}
      ${q.ok ? `<div class="flash" role="status">${esc(t.mesaj(q.ok))}</div>` : ""}
      <div class="et-card">${capComanda(cp, t)}${EL.banda(s, (x) => `${CALE}/${cp.id}/${x.pas_nr}`, t)}</div>
      <div class="et-card" data-et-etapa="${e.pas_nr}" data-et-stare="${e.stare}">
        <h3>${t("Etapa")} ${e.pas_nr}: ${esc(e.operatie)}${e.utilaj ? ` · ${esc(e.utilaj)}` : ""}</h3>
        ${e.conditie ? `<p class="mic">${esc(e.conditie)}</p>` : ""}
        ${actiune}
      </div>
      ${etichete}
      ${e.ture.length ? `<div class="et-card"><h3>${t("Cine a lucrat la etapa asta")}</h3>${EL.istoric([e], t)}</div>` : ""}
      ${baraPentru(ctx.user)}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `${t("Etapa")} ${e.pas_nr} · ${cp.numar || "#" + cp.id}`, active: "/productie", body }));
  });

  const inapoiLa = (ctx, r, okText, peMonitor) => {
    const cp = parseInt(ctx.params.cp, 10) || 0, pas = parseInt(ctx.params.pas, 10) || 0;
    if (r.lipsa) return redirect(ctx.res, CALE);
    if (!r.ok) return redirect(ctx.res, `${CALE}/${cp}/${pas}?eroare=${encodeURIComponent(r.eroare)}`);
    if (peMonitor) return redirect(ctx.res, `${CALE}#c${cp}`);
    redirect(ctx.res, `${CALE}/${cp}/${pas}?ok=${encodeURIComponent(okText)}`);
  };
  router.post(`${CALE}/:cp/:pas/preia`, async (ctx) => {
    const r = await EL.preia(ctx.params.cp, ctx.params.pas, (ctx.body || {}).operator, ctx.user);
    inapoiLa(ctx, r, "Etapa e preluată. Când termini, o închizi de aici.");
  });
  router.post(`${CALE}/:cp/:pas/sare`, async (ctx) => {
    const r = await EL.sare(ctx.params.cp, ctx.params.pas, ctx.user);
    inapoiLa(ctx, r, "", true);
  });
  router.post(`${CALE}/:cp/:pas/inchide`, async (ctx) => {
    const r = await EL.inchide(ctx.params.cp, ctx.params.pas, ctx.body || {}, ctx.user);
    // Ultima etapă, închisă: rămâne pe pagină, la etichete. Altfel, înapoi la monitor.
    if (r.ok && r.ultima) {
      const cp = parseInt(ctx.params.cp, 10) || 0, pas = parseInt(ctx.params.pas, 10) || 0;
      return redirect(ctx.res, `${CALE}/${cp}/${pas}?ok=${encodeURIComponent(r.gataComanda ? "Comanda e finalizată. Tipărește etichetele cutiilor." : "Etapa e închisă.")}#etichete`);
    }
    inapoiLa(ctx, r, "", true);
  });
  router.post(`${CALE}/:cp/cutii`, async (ctx) => {
    const cp = parseInt(ctx.params.cp, 10) || 0;
    const s = await EL.citeste(cp);
    if (!s || s.ultima === null) return redirect(ctx.res, CALE);
    const r = await EL.seteazaCutii(cp, (ctx.body || {}).cutii, ctx.user);
    redirect(ctx.res, `${CALE}/${cp}/${s.ultima}?${r.ok ? "ok=" + encodeURIComponent("Numărul de cutii e salvat.") : "eroare=" + encodeURIComponent(r.eroare)}#etichete`);
  });

  // ---- Butonul de pe comanda de producție ---------------------------------------
  router.post("/productie/:id/trimite-in-productie", async (ctx) => {
    const id = parseInt(ctx.params.id, 10) || 0;
    const r = await EL.trimite(id, ctx.user);
    if (r.lipsa) return redirect(ctx.res, "/productie");
    redirect(ctx.res, `/productie/${id}?${r.ok ? "ok_etape=" + encodeURIComponent(r.era ? "Comanda era deja trimisă în producție." : "Comanda e trimisă în producție: apare pe monitorul din hală.") : "eroare_etape=" + encodeURIComponent(r.eroare)}#etape`);
  });
}

module.exports = { register };
