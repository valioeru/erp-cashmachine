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
    const paletiLink = (lista, cpId) =>
      lista && lista.length
        ? lista.map((p) => `<a href="/stocuri/ct-park/iesire?destinatie=productie${cpId ? "&comanda_productie_id=" + cpId : ""}&palet=${p.palet_id}">${esc(p.cod)}</a> · ${p.loc ? esc(p.loc) : "fără loc"} · ${IN.cant(p.cantitate)} ${esc(p.um || "")}${p.lot ? ` <span style="color:var(--text-muted)">lot ${esc(p.lot)}</span>` : ""}`).join("<br>")
        : '<span class="badge rosu">nu e pe stoc</span>';
    const carduriProductie = DP.comenzi
      .map(({ cp, materii, date, deDat }) => {
        const randuri = materii.map((m) => [
          `${m.cod ? `<span class="badge gri">${esc(m.cod)}</span> ` : ""}${esc(m.nume)}`,
          m.cantitate ? `<b style="font-size:16px" data-ceruta>${esc(m.cantitate)}</b>` : '<span class="badge galben">cantitate nescrisă</span>',
          m.dat > 0 ? `${IN.cant(m.dat)}` : "—",
          m.ramas === null ? (m.dat > 0 ? "—" : '<span style="color:var(--text-muted)">de dat</span>') : m.ramas > 0.0005 ? `<b style="color:${ORANJ}">${IN.cant(m.ramas)} ${esc(m.ceruta.um || "")}</b>` : '<span class="badge verde">dat tot</span>',
          paletiLink(m.paleti, cp.id),
        ]);
        const dateTabel = date.length
          ? `<details style="margin-top:8px" open><summary style="cursor:pointer;font-size:13px">Dat până acum: ${date.length} ${date.length === 1 ? "ieșire" : "ieșiri"} — întoarce restul nefolosit</summary>
              ${table(["Palet", "Marfă", "Dat (fără ce s-a întors)", "Întoarce restul"], date.map((d) => [
                `<a href="/stocuri/ct-park/palet/${d.palet_id}">${esc(d.palet || "#" + d.palet_id)}</a><div style="font-size:12px;color:var(--text-muted)">lot ${esc(d.lot || "—")} · ${dataRo(d.data)}</div>`,
                esc(d.denumire),
                `${IN.cant(d.cantitate)} ${esc(d.um)}${d.intors ? `<div style="font-size:12px;color:var(--text-muted)">întors ${IN.cant(d.intors)}</div>` : ""}`,
                poateDepozit(ctx.user) && d.cantitate > 0.0005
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
    const nrProductie = DP.comenzi.filter((x) => x.deDat).length + DP.cereri.length;
    const sectiuneProductie =
      carduriProductie || cereriProductie
        ? `<h2 id="de-dat-productie" style="margin-top:26px;color:${ORANJ}">De dat în producție — ${nrProductie}</h2>
           <p style="max-width:820px;color:var(--text-muted);font-size:13px">Materia cerută de producție, cu cantitatea cerută. Dacă dai paletul întreg, ce nu se folosește se întoarce cu „Întoarce restul”: revine în depozit pe același lot și preț și apare la Intrare marfă, de pus pe raft.</p>
           ${cereriProductie}${carduriProductie}`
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
        <div class="card" style="border-left:4px solid #c07018"><div class="label">De dat în producție</div><div class="value" data-cate-de-dat-productie>${nrProductie}</div><div style="font-size:12px">${sectiuneProductie ? '<a href="#de-dat-productie">vezi mai jos</a>' : "nimic cerut"}</div></div>
        ${admin ? `<div class="card"><div class="label">De îndrumat</div><div class="value">${deIndrumat.length}</div><div style="font-size:12px"><a href="#de-indrumat">vezi mai jos</a></div></div>` : ""}
      </div>
      ${carduri}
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
    const r = await require("../lib/neconform").dinProductie({ iesireId: b.iesire_id, cantitate: b.cantitate, user: ctx.user, bun: true });
    redirect(ctx.res, `/depozit/de-livrat?${r.ok ? "ok=" + encodeURIComponent(`S-au întors în depozit ${IN.cant(r.cantitate)} ${r.um}, pe paletul ${r.cod}. Așteaptă raftul în Intrare marfă.`) : "eroare=" + encodeURIComponent(r.eroare)}#de-dat-productie`);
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
