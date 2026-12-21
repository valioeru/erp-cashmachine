"use strict";
// „De livrat": lista simplă a depozitului, plus hotărârea administratorului
// (spre depozit / spre producție). Regulile sunt în lib/indrumare-comanda.js.
const IN = require("../lib/indrumare-comanda");
const { esc, layout, table, subnavDepozit } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const poateDepozit = (u) => Boolean(u && (u.rol === "admin" || u.rol === "depozit"));
const dataRo = (s) => {
  const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "—";
};

function register(router) {
  router.get("/depozit/de-livrat", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const lista = await IN.deLivrat();
    const admin = IN.eAdmin(ctx.user);
    const deIndrumat = admin ? await IN.deIndrumat() : [];
    const q = ctx.query || {};
    const etichete = /^\d+(,\d+)*$/.test(String(q.etichete || "")) ? ` <a class="btn small secondary" href="/stocuri/ct-park/etichete?paleti=${q.etichete}" target="_blank" data-etichete-iesire>Tipărește etichetele</a>` : "";
    const mesaj = q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}${etichete}</div>` : "";
    const eroare = q.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : "";
    const LM = require("../lib/livrare-mod");

    const carduri = lista.length
      ? lista.map(({ comanda: c, linii, asteaptaProductia, inProductie }) => {
          const randuri = linii.map((l) => [
            esc(l.denumire),
            `<b>${IN.cant(l.deScos)}</b> ${esc(l.um)}${l.iesit > 0 ? `<div style="font-size:12px;color:var(--text-muted)">din ${IN.cant(l.comandat)}; ieșit ${IN.cant(l.iesit)}</div>` : ""}`,
            l.paleti && l.paleti.length
              ? l.paleti.map((p) => `<a href="/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${c.id}&palet=${p.palet_id}" data-ia-de-pe="${p.palet_id}">${esc(p.cod)}</a> · ${IN.cant(p.cantitate)} ${esc(p.um || "")}${p.loc ? ` · <b>${esc(p.loc)}</b>` : ' · <span style="color:var(--text-muted)">fără loc</span>'}`).join("<br>") +
                (l.peStoc < l.deScos - 0.0001 ? `<div style="font-size:12px;color:var(--danger)">pe stoc doar ${IN.cant(l.peStoc)}</div>` : "")
              : '<span class="badge rosu">nu e pe stoc</span>',
          ]);
          // Comanda aflată în producție: aceeași listă, altă culoare, fără butonul de scos.
          if (inProductie) {
            return `<div class="detail-box" data-comanda-in-productie="${c.id}" style="margin-bottom:14px;background:#eaf1fb;border-left:5px solid #2f5d9c">
              <div style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:baseline;justify-content:space-between">
                <div><strong style="font-size:17px">${esc(c.numar || "#" + c.id)}</strong> · ${esc(c.client)}
                  <span class="badge albastru" data-pentru-productie>PENTRU PRODUCȚIE</span>
                  <span style="font-size:13px;color:#2f5d9c">${asteaptaProductia ? `${asteaptaProductia} ${asteaptaProductia === 1 ? "cerere" : "cereri"} în lucru la producție` : "așteaptă marfa din producție"} — nu e încă de scos</span></div>
                <div style="font-size:13px">livrare: <b>${dataRo(c.data_livrare_promisa || c.data_livrare_ceruta)}</b> · ${esc(LM.text(c))}</div>
              </div>
              ${c.livrare_adresa ? `<div style="font-size:13px;color:var(--text-muted);margin-top:2px">${esc(c.livrare_adresa)}${c.livrare_contact ? " · " + esc(c.livrare_contact) : ""}${c.livrare_telefon ? " · " + esc(c.livrare_telefon) : ""}</div>` : ""}
              <div style="overflow-x:auto;margin-top:8px">${table(["Produs", "De livrat", "Pe stoc acum"], linii.map((l) => [esc(l.denumire), `<b>${IN.cant(l.deScos)}</b> ${esc(l.um)}`, l.peStoc > 0.0001 ? `${IN.cant(l.peStoc)} ${esc(l.um)}` : '<span style="color:var(--text-muted)">—</span>']))}</div>
              <div class="form-actions" style="margin-top:8px"><a class="btn secondary small" data-ambalare href="/depozit/ambalare/comanda/${c.id}">Ambalare și etichete paleți</a> <a class="btn secondary small" href="/comenzi/${c.id}">Comanda</a></div>
            </div>`;
          }
          return `<div class="detail-box" data-comanda-de-livrat="${c.id}" style="margin-bottom:14px;border-left:5px solid #2f7d4f">
            <div style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:baseline;justify-content:space-between">
              <div><strong style="font-size:17px">${esc(c.numar || "#" + c.id)}</strong> · ${esc(c.client)} ${IN.eticheta(c)}
                ${asteaptaProductia ? `<span class="badge albastru" title="Restul comenzii e încă în producție">${asteaptaProductia} în producție</span>` : ""}</div>
              <div style="font-size:13px">livrare: <b>${dataRo(c.data_livrare_promisa || c.data_livrare_ceruta)}</b> · ${esc(LM.text(c))}</div>
            </div>
            ${c.livrare_adresa ? `<div style="font-size:13px;color:var(--text-muted);margin-top:2px">${esc(c.livrare_adresa)}${c.livrare_contact ? " · " + esc(c.livrare_contact) : ""}${c.livrare_telefon ? " · " + esc(c.livrare_telefon) : ""}</div>` : ""}
            <div style="overflow-x:auto;margin-top:8px">${table(["Produs", "De scos", "De pe paleții (cei mai vechi întâi)"], randuri)}</div>
            ${poateDepozit(ctx.user) ? `<div class="form-actions" style="margin-top:8px"><a class="btn" data-scoate-marfa href="/stocuri/ct-park/iesire?destinatie=comanda&comanda_id=${c.id}">Scoate marfa și fă avizul</a>
              <a class="btn secondary small" data-ambalare href="/depozit/ambalare/comanda/${c.id}">Ambalare și etichete paleți</a>
              <a class="btn secondary small" href="/comenzi/${c.id}">Comanda</a></div>` : ""}
          </div>`;
        }).join("")
      : '<p style="color:var(--text-muted)" data-nimic-de-livrat>Nicio comandă de scos din depozit acum.</p>';

    // DE DAT ÎN PRODUCȚIE (lib/de-dat-productie.js): ce a cerut producția, cu
    // cantitatea cerută, cât s-a dat și de pe ce paleți se ia. Portocaliu, ca să
    // nu se amestece cu livrările la clienți (verde) și cu marfa aflată în producție (albastru).
    const DP = await require("../lib/de-dat-productie").lista().catch((e) => { console.error("[de-livrat] producția:", e.message); return { comenzi: [], cereri: [] }; });
    const ORANJ = "#c07018";
    // La materia generică (lib/materie-generica.js) paleții sunt ai mai multor produse: se scrie care și de la cine.
    const paletiLink = (lista, cpId, generica) =>
      lista && lista.length
        ? lista.map((p) => `<a href="/stocuri/ct-park/iesire?destinatie=productie${cpId ? "&comanda_productie_id=" + cpId : ""}&palet=${p.palet_id}">${esc(p.cod)}</a> · ${p.loc ? esc(p.loc) : "fără loc"} · ${IN.cant(p.cantitate)} ${esc(p.um || "")}${p.lot ? ` <span style="color:var(--text-muted)">lot ${esc(p.lot)}</span>` : ""}${generica ? `<div data-palet-generic style="font-size:12px;color:var(--text-muted)">${esc(String(p.produs || "").slice(0, 70))}${p.furnizor ? " · " + esc(p.furnizor) : ""}</div>` : ""}`).join("<br>")
        : '<span class="badge rosu">nu e pe stoc</span>';
    const carduriProductie = DP.comenzi
      .map(({ cp, materii, date, deDat }) => {
        const randuri = materii.map((m) => [
          `${m.cod ? `<span class="badge gri">${esc(m.cod)}</span> ` : ""}${esc(m.nume)}${m.generica ? ' <span class="badge albastru" data-materie-generica title="Se ia de pe paleții cei mai vechi, de la orice producător; prețul e al lotului scos">generică · FIFO de la orice producător</span>' : ""}`,
          m.cantitate ? `<b style="font-size:16px" data-ceruta>${esc(m.cantitate)}</b>` : '<span class="badge galben">cantitate nescrisă</span>',
          m.dat > 0 ? `${IN.cant(m.dat)}` : "—",
          m.ramas === null ? (m.dat > 0 ? "—" : '<span style="color:var(--text-muted)">de dat</span>') : m.ramas > 0.0005 ? `<b style="color:${ORANJ}">${IN.cant(m.ramas)} ${esc(m.ceruta.um || "")}</b>` : '<span class="badge verde">dat tot</span>',
          paletiLink(m.paleti, cp.id, m.generica),
        ]);
        const dateTabel = date.length
          ? `<details style="margin-top:8px" open><summary style="cursor:pointer;font-size:13px">Dat până acum: ${date.length} ${date.length === 1 ? "ieșire" : "ieșiri"} — întoarce restul nefolosit</summary>
              ${table(["Palet", "Marfă", "Dat (fără ce s-a întors)", "Întoarce restul"], date.map((d) => [
                `<a href="/stocuri/ct-park/palet/${d.palet_id}">${esc(d.palet || "#" + d.palet_id)}</a><div style="font-size:12px;color:var(--text-muted)">lot ${esc(d.lot || "—")} · ${dataRo(d.data)}</div>`,
                esc(d.denumire),
                `${IN.cant(d.cantitate)} ${esc(d.um)}${d.intors ? `<div style="font-size:12px;color:var(--text-muted)">întors ${IN.cant(d.intors)}</div>` : ""}`,
                d.rest_inchis
                  ? '<span class="badge verde" data-rest-inchis>folosit tot</span>'
                  : poateDepozit(ctx.user) && d.cantitate > 0.0005
                  ? `<form method="post" action="/depozit/de-livrat/intoarce-rest" class="inline-form" style="display:flex;gap:6px;align-items:center">
                       <input type="hidden" name="iesire_id" value="${d.iesire_id}">
                       <input name="cantitate" inputmode="decimal" autocomplete="off" placeholder="cât se întoarce" style="width:130px" required> ${esc(d.um)}
                       <button class="btn small secondary" type="submit" data-intoarce-rest>Întoarce</button></form>`
                  : "",
              ]))}</details>`
          : "";
        // Ce scoate butonul, scris înainte de apăsare: paleții întregi, cei mai vechi (lib/de-dat-productie.js, recomanda).
        const deScos = [];
        for (const m of materii) for (const p of (m.recomandare && m.recomandare.paleti) || []) if (!deScos.some((y) => y.palet_id === p.palet_id)) deScos.push(p);
        const motive = materii.map((m) => m.recomandare && m.recomandare.motiv).filter(Boolean);
        const recomandare = deDat && (deScos.length || motive.length)
          ? `<div data-recomandare-fifo style="margin-top:8px;font-size:13px;padding:6px 10px;background:#fff;border:1px dashed ${ORANJ};border-radius:6px">
               ${deScos.length ? `<b>Recomandat pe FIFO, paleți întregi:</b> ${deScos.map((p) => `${esc(p.cod)} · ${p.loc ? esc(p.loc) : "fără loc"} · ${IN.cant(p.cantitate)} ${esc(p.um || "")}`).join("; ")}. Ce nu se folosește se întoarce mai jos, la „Întoarce”.` : ""}
               ${motive.length ? `<div style="color:var(--danger)">${esc(motive.join("; "))}</div>` : ""}
             </div>`
          : "";
        return `<div class="detail-box" data-de-dat-productie="${cp.id}" style="margin-bottom:14px;background:#fdf3e6;border-left:5px solid ${ORANJ}">
          <div style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:baseline;justify-content:space-between">
            <div><strong style="font-size:17px">${esc(cp.numar || "#" + cp.id)}</strong> · ${esc(cp.client || "")}
              <span class="badge" style="background:${ORANJ};color:#fff">DE DAT ÎN PRODUCȚIE</span>
              ${deDat ? "" : '<span class="badge verde">materia e dată</span>'}</div>
            <div style="font-size:13px">${esc(String(cp.tip_produs || "").slice(0, 90))} · ${esc(String(cp.cantitate || ""))} ${esc(cp.um || "")}${cp.data_livrare ? ` · livrare <b>${dataRo(cp.data_livrare)}</b>` : ""}</div>
          </div>
          ${randuri.length ? `<div style="overflow-x:auto;margin-top:8px">${table(["Materie cerută", "Cantitate cerută", "Dat", "De dat", "De pe paleții (cei mai vechi întâi)"], randuri)}</div>` : '<p style="margin:8px 0 0;font-size:13px">Pe comandă nu e scrisă materia primă.</p>'}
          ${dateTabel}
          ${recomandare}
          <div class="form-actions" style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">${
            poateDepozit(ctx.user)
              ? (deScos.length
                  ? `<form method="post" action="/depozit/de-livrat/scoate-productie" class="inline-form"><input type="hidden" name="comanda_productie_id" value="${cp.id}"><button class="btn small" style="background:${ORANJ};border-color:${ORANJ}" type="submit" data-scoate-fifo>Scoate acum ${deScos.length === 1 ? "paletul recomandat" : "cei " + deScos.length + " paleți recomandați"}</button></form> `
                  : "") + `<a class="btn small secondary" href="/stocuri/ct-park/iesire?destinatie=productie&comanda_productie_id=${cp.id}">${deScos.length ? "Alege alți paleți" : "Scoate materie pentru comanda asta"}</a> `
              : ""
          }<a class="btn secondary small" href="/productie/${cp.id}">Comanda de producție</a></div>
        </div>`;
      })
      .join("");
    const cereriProductie = DP.cereri.length
      ? `<div class="detail-box" data-cereri-materie style="margin-bottom:14px;background:#fdf3e6;border-left:5px solid ${ORANJ}">
          <strong>Cereri de materie primă de la producție</strong> <span class="badge" style="background:${ORANJ};color:#fff">${DP.cereri.length}</span>
          <div style="overflow-x:auto;margin-top:8px">${table(["Materie", "Cantitate cerută", "Termen", "Cerut de", "De pe paleții (cei mai vechi întâi)"], DP.cereri.map((m) => [
            `${m.cod ? `<span class="badge gri">${esc(m.cod)}</span> ` : ""}${esc(m.produs || m.descriere || "—")}${m.observatii ? `<div style="font-size:12px;color:var(--text-muted)">${esc(m.observatii)}</div>` : ""}`,
            `<b style="font-size:16px">${IN.cant(m.cantitate)} ${esc(m.um || "")}</b>`,
            `${dataRo(m.termen_cerut)}${m.status === "confirmata" ? ` <span class="badge albastru">confirmată${m.termen_confirmat ? " " + dataRo(m.termen_confirmat) : ""}</span>` : ' <span class="badge gri">nevalidată</span>'}`,
            `${esc(m.cerut_de || "")}${m.productie_numar ? `<div style="font-size:12px;color:var(--text-muted)">pentru ${esc(m.productie_numar)}</div>` : ""}`,
            paletiLink(m.paleti, m.productie_id),
          ]))}</div>
          <div class="form-actions" style="margin-top:8px"><a class="btn secondary small" href="/depozit/aprovizionare">Validează sau închide cererile</a></div>
        </div>`
      : "";
    // CERUT DE FULFILMENT (Vali, 18.12.2026; lib/ff-comenzi.js): marfa pe care fulfilmentul o cere pentru
    // comenzile Sameday trimise spre el. Se dă cu „Adu în fulfillment"; cererea se închide singură la intrare.
    const FF = await require("../lib/ff-comenzi").cereriDeschise().catch((e) => { console.error("[de-livrat] cererile fulfilmentului:", e.message); return []; });
    const cereriFulfilment = FF.length
      ? `<h2 id="cerut-fulfilment" style="margin-top:26px">Cerut de fulfilment — ${FF.length}</h2>
         <div class="detail-box" data-cereri-fulfilment style="margin-bottom:14px;border-left:5px solid #22262b">
          <p style="margin:0 0 8px;max-width:820px;color:var(--text-muted);font-size:13px">Marfă cerută de fulfilment pentru comenzile Sameday. Apasă pe palet ca să o dai: paletul (sau partea din el) iese din depozit și intră în stocul de fulfilment, iar cererea se închide singură.</p>
          <div style="overflow-x:auto">${table(["Produs", "Cerut", "Pentru comanda", "Cerut de", "De pe paleții (cei mai vechi întâi)", ""], FF.map((f) => [
            `${f.cod ? `<span class="badge gri">${esc(f.cod)}</span> ` : ""}${esc(f.denumire)}`,
            `<b style="font-size:16px">${IN.cant(f.ramas)} ${esc(f.um || "")}</b>${f.adus > 0 ? `<div style="font-size:12px;color:var(--text-muted)">din ${IN.cant(f.cantitate)}; venit ${IN.cant(f.adus)}</div>` : ""}`,
            f.comanda_id ? `<a href="/comenzi/${f.comanda_id}">${esc(f.comanda_numar || "#" + f.comanda_id)}</a>` : "—",
            `${esc(f.cerut_de || "")}<div style="font-size:12px;color:var(--text-muted)">${esc(String(f.creata_la || "").slice(0, 16))}</div>`,
            f.paleti.length
              ? f.paleti.map((p) => `<a href="/fulfillment/intrare?palet=${p.palet_id}${Number(p.cantitate) > f.ramas + 0.0005 ? "&cantitate=" + f.ramas : ""}" data-da-fulfilment="${p.palet_id}">${esc(p.cod)}</a> · ${p.loc ? esc(p.loc) : "fără loc"} · ${IN.cant(p.cantitate)} ${esc(p.um || "")}`).join("<br>")
              : '<span class="badge rosu">nu e pe stoc</span>',
            poateDepozit(ctx.user) ? `<form method="post" action="/fulfillment/cereri/${f.id}/inchide" class="inline-form"><input type="hidden" name="inapoi" value="depozit"><button class="btn small secondary" type="submit" data-inchide-cerere-ff="${f.id}" title="Nu avem marfa sau nu mai e de dat">Închide</button></form>` : "",
          ]))}</div>
        </div>`
      : "";
    const nrProductie = DP.comenzi.filter((x) => x.deDat).length + DP.cereri.length;
    // RĂMAS DIN PRODUCȚIE (Vali, 17.12.2026): marfa dată pe comenzi care nu mai au card — terminate — sau fără
    // comandă. Fără lista asta, restul nu se mai putea întoarce după ce producția termina comanda.
    const DPL = require("../lib/de-dat-productie");
    const zileRest = String(q.rest_zile || "") === String(DPL.ZILE_REST_MAX) ? DPL.ZILE_REST_MAX : DPL.ZILE_REST;
    const rest = poateDepozit(ctx.user) ? await DPL.deIntors(zileRest, DP.comenzi.map((x) => x.cp.id)).catch((e) => { console.error("[de-livrat] restul din producție:", e.message); return []; }) : [];
    const restProductie = poateDepozit(ctx.user)
      ? `<div class="detail-box" id="rest-productie" data-rest-productie style="margin-bottom:14px;background:#fdf3e6;border-left:5px solid ${ORANJ}">
          <strong>Rămas din producție — întoarce restul</strong> <span class="badge" style="background:${ORANJ};color:#fff" data-rest-cate>${rest.length}</span>
          <p style="margin:4px 0 8px;max-width:820px;color:var(--text-muted);font-size:13px">Marfa dată în producție în ultimele ${zileRest} zile, pe comenzi deja terminate sau fără comandă. Dacă a rămas ceva după ce s-a produs, scrie cât și apasă „Întoarce”: revine în depozit pe același lot și preț și apare la Intrare marfă, de pus pe raft. Dacă s-a folosit tot, scrie <b>0</b> și apasă „Întoarce”: rândul iese din listă, fără nicio mișcare de stoc. După o întoarcere rândul iese și el din listă: ce n-a venit înapoi e socotit folosit.
            ${zileRest === DPL.ZILE_REST_MAX ? `<a href="/depozit/de-livrat#rest-productie">Doar ultimele ${DPL.ZILE_REST} zile</a>` : `<a href="/depozit/de-livrat?rest_zile=${DPL.ZILE_REST_MAX}#rest-productie" data-rest-mai-vechi>Arată ${DPL.ZILE_REST_MAX} de zile</a>`}</p>
          ${rest.length
            ? `<input type="search" data-rest-cauta placeholder="caută după palet, marfă sau comanda de producție" autocomplete="off" style="width:100%;max-width:420px;margin-bottom:8px">
               <div style="overflow-x:auto">${table(["Dat pe", "Palet", "Marfă", "Comanda de producție", "Se mai poate întoarce", "Întoarce restul"], rest.map((d) => [
                 dataRo(d.data),
                 `<a href="/stocuri/ct-park/palet/${d.palet_id}">${esc(d.cod || "#" + d.palet_id)}</a>${d.lot ? `<div style="font-size:12px;color:var(--text-muted)">lot ${esc(d.lot)}</div>` : ""}`,
                 esc(d.denumire),
                 d.productie_id ? `<a href="/productie/${d.productie_id}">${esc(d.productie_numar)}</a>${d.terminata ? ' <span class="badge gri">terminată</span>' : ""}${d.tip_produs ? `<div style="font-size:12px;color:var(--text-muted)">${esc(String(d.tip_produs).slice(0, 70))}</div>` : ""}` : '<span style="color:var(--text-muted)">fără comandă</span>',
                 `<b>${IN.cant(d.ramas)}</b> ${esc(d.um)}${d.intors ? `<div style="font-size:12px;color:var(--text-muted)">din ${IN.cant(d.iesit)}; întors ${IN.cant(d.intors)}</div>` : ""}`,
                 `<form method="post" action="/depozit/de-livrat/intoarce-rest" class="inline-form" style="display:flex;gap:6px;align-items:center">
                    <input type="hidden" name="iesire_id" value="${d.iesire_id}"><input type="hidden" name="inapoi" value="rest"><input type="hidden" name="rest_zile" value="${zileRest}">
                    <input name="cantitate" inputmode="decimal" autocomplete="off" placeholder="cât se întoarce" style="width:130px" required> ${esc(d.um)}
                    <button class="btn small secondary" type="submit" data-intoarce-rest-terminat="${d.iesire_id}">Întoarce</button></form>`,
               ]))}</div>
               <script>
                 (function () {
                   var cutie = document.currentScript.parentNode;
                   var camp = cutie.querySelector("[data-rest-cauta]");
                   if (!camp) return;
                   camp.addEventListener("input", function () {
                     var t = camp.value.trim().toLowerCase();
                     cutie.querySelectorAll("tbody tr").forEach(function (r) { r.hidden = t !== "" && r.textContent.toLowerCase().indexOf(t) < 0; });
                   });
                 })();
               </script>`
            : `<p style="margin:0;font-size:13px" data-rest-nimic>Nimic de întors din ultimele ${zileRest} zile.</p>`}
        </div>`
      : "";
    const sectiuneProductie =
      carduriProductie || cereriProductie || restProductie
        ? `<h2 id="de-dat-productie" style="margin-top:26px;color:${ORANJ}">De dat în producție — ${nrProductie}</h2>
           <p style="max-width:820px;color:var(--text-muted);font-size:13px">Materia cerută de producție, cu cantitatea cerută. Dacă dai paletul întreg, ce nu se folosește se întoarce cu „Întoarce restul”: revine în depozit pe același lot și preț și apare la Intrare marfă, de pus pe raft. După ce comanda de producție s-a terminat, restul se întoarce din lista „Rămas din producție”, de mai jos.</p>
           ${cereriProductie}${carduriProductie}${restProductie}`
        : "";

    const sectiuneAdmin = admin
      ? `<h2 id="de-indrumat" style="margin-top:26px">De îndrumat — ${deIndrumat.length}</h2>
         <p style="max-width:820px;color:var(--text-muted);font-size:13px">Comenzi deschise la care încă nu s-a hotărât de unde se livrează. „Spre producție” cere producției tot ce a rămas de livrat; „depozit + producție” cere doar ce nu e pe stoc. Hotărârea se poate schimba și de pe pagina comenzii.</p>
         ${deIndrumat.length
           ? table(["Comanda", "Client", "Produse", "Livrare", "Unde merge"], deIndrumat.map((c) => [
               `<a href="/comenzi/${c.id}">${esc(c.numar || "#" + c.id)}</a>`,
               esc(c.client),
               `<span style="font-size:13px">${esc(String(c.produse || "—").slice(0, 220))}</span>`,
               dataRo(c.data_livrare_promisa || c.data_livrare_ceruta),
               IN.formular(c, ctx.user, "/depozit/de-livrat#de-indrumat"),
             ]))
           : '<p style="color:var(--text-muted)">Toate comenzile deschise au o hotărâre.</p>'}`
      : "";

    const body = `
      ${subnavDepozit("/depozit/de-livrat", ctx.user)}
      <p style="max-width:820px;color:var(--text-muted)">Comenzile trimise de administrator spre depozit. Aici doar iei marfa: scrie de pe ce palet și din ce loc, apeși „Scoate marfa”, iar ieșirea face avizul și trece comanda pe „gata de livrare”. Comenzile pe albastru, marcate „pentru producție”, sunt încă în lucru la producție: apar aici ca să știi ce urmează, dar nu sunt de scos până intră marfa în depozit.</p>
      ${mesaj}${eroare}
      <div class="cards">
        <div class="card"><div class="label">De scos din depozit</div><div class="value">${lista.filter((x) => !x.inProductie).length}</div><div style="font-size:12px">${lista.filter((x) => !x.inProductie).reduce((s, x) => s + x.linii.length, 0)} produse</div></div>
        <div class="card" style="border-left:4px solid #2f5d9c"><div class="label">În producție</div><div class="value" data-cate-in-productie>${lista.filter((x) => x.inProductie).length}</div><div style="font-size:12px">urmează să intre în depozit</div></div>
        <div class="card" style="border-left:4px solid #c07018"><div class="label">De dat în producție</div><div class="value" data-cate-de-dat-productie>${nrProductie}</div><div style="font-size:12px">${carduriProductie || cereriProductie ? '<a href="#de-dat-productie">vezi mai jos</a>' : "nimic cerut"}${rest.length ? ` · <a href="#rest-productie" data-rest-link>de întors din producție: ${rest.length}</a>` : ""}</div></div>
        ${FF.length ? `<div class="card" style="border-left:4px solid #22262b"><div class="label">Cerut de fulfilment</div><div class="value" data-cate-cerut-fulfilment>${FF.length}</div><div style="font-size:12px"><a href="#cerut-fulfilment">vezi mai jos</a></div></div>` : ""}
        ${admin ? `<div class="card"><div class="label">De îndrumat</div><div class="value">${deIndrumat.length}</div><div style="font-size:12px"><a href="#de-indrumat">vezi mai jos</a></div></div>` : ""}
      </div>
      ${carduri}
      ${cereriFulfilment}
      ${sectiuneProductie}
      ${sectiuneAdmin}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Depozit — de livrat", active: "/depozit", body }));
  });

  // O apăsare scoate spre producție paleții recomandați pe FIFO (Vali, 14.12.2026).
  router.post("/depozit/de-livrat/scoate-productie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poateDepozit(ctx.user)) return redirect(ctx.res, "/depozit/de-livrat?eroare=" + encodeURIComponent("Marfa o scoate depozitul."));
    const r = await require("../lib/de-dat-productie").scoate((ctx.body || {}).comanda_productie_id, ctx.user, require("./ct-park").iesireIntreaga);
    if (!r.ok) return redirect(ctx.res, "/depozit/de-livrat?eroare=" + encodeURIComponent(r.eroare) + "#de-dat-productie");
    const text = `Au ieșit spre producție, pentru ${r.numar}: ${r.paleti.map((p) => `${p.cod} (${p.loc || "fără loc"}, ${IN.cant(p.cantitate)} ${p.um || ""})`).join("; ")}. Restul nefolosit se întoarce de la „Întoarce”.`;
    redirect(ctx.res, `/depozit/de-livrat?ok=${encodeURIComponent(text)}&etichete=${r.scoase.join(",")}#de-dat-productie`);
  });

  // Restul nefolosit de producție se întoarce în depozit (lib/neconform.js, dinProductie cu bun: true).
  router.post("/depozit/de-livrat/intoarce-rest", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poateDepozit(ctx.user)) return redirect(ctx.res, "/depozit/de-livrat?eroare=" + encodeURIComponent("Restul îl întoarce depozitul."));
    const b = ctx.body || {};
    const NC = require("../lib/neconform");
    // „0" = s-a folosit tot: nu se întoarce nimic, ieșirea doar iese din listă (Vali, 18.12.2026).
    const r = NC.eZero(b.cantitate) ? await NC.inchideRest({ iesireId: b.iesire_id, user: ctx.user }) : await NC.dinProductie({ iesireId: b.iesire_id, cantitate: b.cantitate, user: ctx.user, bun: true });
    // Din lista „Rămas din producție" te întorci tot la ea, cu aceeași fereastră de zile.
    const dinRest = String(b.inapoi || "") === "rest";
    const zile = dinRest && /^\d{1,3}$/.test(String(b.rest_zile || "")) ? `&rest_zile=${b.rest_zile}` : "";
    // Din „Rămas din producție" restul se întoarce o singură dată: după întoarcere rândul iese din listă,
    // ce n-a venit înapoi e socotit folosit (Vali, 21.12.2026: „după ce se întoarce să dispară din listă").
    if (dinRest && r.ok && !r.inchis) await NC.inchideRest({ iesireId: b.iesire_id, user: ctx.user }).catch((e) => console.error("[de-livrat] închiderea restului:", e.message));
    redirect(ctx.res, `/depozit/de-livrat?${r.ok && r.inchis ? "ok=" + encodeURIComponent(`Nimic de întors din paletul ${r.cod}: s-a folosit tot. Rândul a ieșit din listă.`) : r.ok ? "ok=" + encodeURIComponent(`S-au întors în depozit ${IN.cant(r.cantitate)} ${r.um}, pe paletul ${r.cod}. Așteaptă raftul în Intrare marfă.${dinRest ? " Rândul a ieșit din listă." : ""}`) : "eroare=" + encodeURIComponent(r.eroare)}${zile}#${dinRest ? "rest-productie" : "de-dat-productie"}`);
  });

  router.post("/comenzi/:id/indrumare", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = parseInt(ctx.params.id, 10);
    const b = ctx.body || {};
    // Înapoi doar pe o pagină de-a noastră: comanda sau lista depozitului.
    const inapoi = String(b.inapoi || "").startsWith("/depozit/de-livrat") ? "/depozit/de-livrat" : `/comenzi/${id}`;
    const sep = inapoi.includes("?") ? "&" : "?";
    const r = await IN.seteaza(id, b.indrumare, ctx.user, { termen: b.termen });
    if (!r.ok) return redirect(ctx.res, `${inapoi}${sep}eroare=${encodeURIComponent(r.eroare)}`);
    const v = IN.VARIANTE[IN.varianta(b.indrumare)];
    redirect(ctx.res, `${inapoi}${sep}ok=${encodeURIComponent(`Comanda merge ${v.text}.` + (r.cerute ? ` ${r.cerute} ${r.cerute === 1 ? "cerere trimisă" : "cereri trimise"} producției.` : ""))}`);
  });
}

module.exports = { register };
