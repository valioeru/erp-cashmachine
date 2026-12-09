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
    const mesaj = q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : "";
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
          return `<div class="detail-box" data-comanda-de-livrat="${c.id}" style="margin-bottom:14px">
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
        ${admin ? `<div class="card"><div class="label">De îndrumat</div><div class="value">${deIndrumat.length}</div><div style="font-size:12px"><a href="#de-indrumat">vezi mai jos</a></div></div>` : ""}
      </div>
      ${carduri}
      ${sectiuneAdmin}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Depozit — de livrat", active: "/depozit", body }));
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
