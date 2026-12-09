"use strict";
// CRM · Comision · ajustarea unei facturi (lib/comision-ajustari.js).
//
// O pagină pe factură, cu trei lucruri pe care le poate face agentul ei:
//   1. o scoate din calculul comisionului;
//   2. o lasă doar parțial — bifează produsele care intră sau scrie o valoare;
//   3. o trece încasată la data de pe OP, urcând OP-ul clientului (poză sau
//      PDF), care ajunge în Drive. Factura e atunci încasată peste tot în ERP.
const db = require("../lib/db");
const CA = require("../lib/comision-ajustari");
const { esc, money, layout, table, subnavCrm } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const nr = (v) => Number(v || 0);
const zi = (s) => String(s || "").slice(0, 10);
const aziRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 10);

function inapoi(ctx) {
  const a = parseInt((ctx.query && ctx.query.agent) || (ctx.body && ctx.body.agent), 10);
  return a > 0 ? `?agent=${a}` : "";
}

function register(router) {
  router.get("/crm/comision/factura/:id", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const f = await CA.factura(ctx.params.id);
    if (!f) return redirect(ctx.res, "/crm/comision");
    if (!(await CA.poate(ctx.user, f.id))) return redirect(ctx.res, "/crm/comision");
    const q = inapoi(ctx);
    const agentCamp = q ? `<input type="hidden" name="agent" value="${esc(q.replace(/\D/g, ""))}">` : "";
    const a = f.ajustare;
    const alese = new Set(a && a.linii ? JSON.parse(a.linii) : []);
    const mesaj = String(ctx.query.mesaj || "");
    const eroare = String(ctx.query.eroare || "");
    const opuri = f.plati.filter((p) => p.metoda === CA.METODA_OP);

    const stare = a
      ? `<div class="flash" data-ajustare-activa="${esc(a.fel)}">
           <strong>${a.fel === "exclusa" ? "Factura e scoasă din calculul comisionului." : `La comision intră ${money(nr(a.baza))} din ${money(f.net)} fără TVA (${(nr(a.factor) * 100).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}%).`}</strong>
           Pus de ${esc(a.pus_de_nume || "cineva")} pe ${esc(zi(a.pus_la))}${a.motiv ? " · " + esc(a.motiv) : ""}.
           <form method="post" action="/crm/comision/factura/${f.id}/intreaga" style="display:inline;margin-left:8px">${agentCamp}
             <button class="btn" type="submit" data-intreaga>Pune-o iar întreagă la comision</button>
           </form>
         </div>`
      : `<p class="explic" data-fara-ajustare>Acum factura intră întreagă la comision: din fiecare încasare a ei, valoarea fără TVA.</p>`;

    const html = `
      ${subnavCrm("/crm/comision", ctx.user)}
      <style>
        .caj-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-top:16px}
        .caj-card{border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--surface,#fff)}
        .caj-card h3{margin:0 0 6px;font-size:16px}
        .caj-card p{margin:0 0 10px;color:var(--text-muted);font-size:13px}
        .caj-card label{display:block;margin:8px 0 4px;font-size:13px}
        .caj-card input[type=text],.caj-card input[type=date],.caj-card input[type=file]{width:100%;max-width:100%;padding:7px 9px;border:1px solid var(--border);border-radius:6px;box-sizing:border-box}
        .caj-linie{display:flex;gap:8px;align-items:flex-start;margin:4px 0;font-size:13px}
        .caj-linie span{flex:1}
        .mic{color:var(--text-muted);font-size:12px}.explic{color:var(--text-muted);max-width:900px}
      </style>
      <p><a href="/crm/comision${q}">← Comisionul</a></p>
      <h1>Comision · factura ${esc(f.nume)}</h1>
      ${mesaj ? `<div class="flash" data-mesaj>${esc(mesaj)}</div>` : ""}
      ${eroare ? `<div class="flash" data-eroare style="border-color:var(--danger);color:var(--danger)">${esc(eroare)}</div>` : ""}
      <div class="cards">
        <div class="card"><div class="label">Client</div><div class="value" style="font-size:16px">${esc(f.client || "—")}</div><div class="mic">emisă ${esc(zi(f.data_emiterii))}${f.data_scadenta ? " · scadentă " + esc(zi(f.data_scadenta)) : ""}</div></div>
        <div class="card"><div class="label">Valoare fără TVA</div><div class="value">${money(f.net)}</div><div class="mic">${money(f.total)} cu TVA</div></div>
        <div class="card"><div class="label">Încasat</div><div class="value">${money(f.platit)}</div><div class="mic">mai e de încasat ${money(Math.max(f.rest, 0))}</div></div>
      </div>
      <p><a href="/facturi/${f.id}">Deschide factura</a></p>
      ${stare}

      <div class="caj-grid">
        <div class="caj-card">
          <h3>1. Scoate factura din calculul comisionului</h3>
          <p>Factura rămâne în ERP exact cum e; doar nu mai aduce comision, nici din ce s-a încasat, nici din ce se va încasa.</p>
          <form method="post" action="/crm/comision/factura/${f.id}/ajusteaza" onsubmit="return confirm('Scoți factura din calculul comisionului?')">
            ${agentCamp}<input type="hidden" name="fel" value="exclusa">
            <label>De ce (opțional)</label><input type="text" name="motiv" maxlength="300">
            <p style="margin-top:10px"><button class="btn" type="submit" data-scoate>Scoate din calcul</button></p>
          </form>
        </div>

        <div class="caj-card">
          <h3>2. Pune-o doar parțial</h3>
          <p>Alege produsele care intră la comision <em>sau</em> scrie valoarea fără TVA care intră.</p>
          ${
            f.linii.length
              ? `<form method="post" action="/crm/comision/factura/${f.id}/ajusteaza">
                   ${agentCamp}<input type="hidden" name="fel" value="produse">
                   ${f.linii
                     .map(
                       (l) => `<label class="caj-linie"><input type="checkbox" name="l_${l.id}" value="1" ${!a || a.fel !== "produse" || alese.has(l.id) ? "checked" : ""}>
                         <span>${esc(l.denumire || "produs")} <span style="color:var(--text-muted)">· ${l.cantitate.toLocaleString("ro-RO")} × ${l.pret_unitar.toLocaleString("ro-RO")}</span></span>
                         <strong>${money(l.net)}</strong></label>`
                     )
                     .join("")}
                   <label>De ce (opțional)</label><input type="text" name="motiv" maxlength="300">
                   <p style="margin-top:10px"><button class="btn" type="submit" data-produse>Intră doar produsele bifate</button></p>
                 </form>
                 <hr style="border:0;border-top:1px solid var(--border);margin:12px 0">`
              : `<p>Factura n-are produsele în ERP.</p>`
          }
          <form method="post" action="/crm/comision/factura/${f.id}/ajusteaza">
            ${agentCamp}<input type="hidden" name="fel" value="valoare">
            <label>Valoarea fără TVA care intră la comision (din ${money(f.net)})</label>
            <input type="text" name="valoare" inputmode="decimal" placeholder="ex. 1250,00" value="${a && a.fel === "valoare" ? esc(String(nr(a.baza).toFixed(2)).replace(".", ",")) : ""}">
            <label>De ce (opțional)</label><input type="text" name="motiv" maxlength="300">
            <p style="margin-top:10px"><button class="btn" type="submit" data-valoare>Intră doar valoarea asta</button></p>
          </form>
        </div>

        <div class="caj-card">
          <h3>3. Trece-o încasată, cu OP-ul clientului</h3>
          <p>Urci OP-ul (poză sau PDF); el ajunge în Drive, iar factura apare încasată peste tot în ERP, la data de pe OP.
             Când încasarea sosește și din SmartBill, nu se numără a doua oară.</p>
          ${
            f.rest > 0.01 && !["ciorna", "anulata"].includes(String(f.status))
              ? `<form method="post" action="/crm/comision/factura/${f.id}/incasata" enctype="multipart/form-data">
                   ${agentCamp}
                   <label>OP-ul clientului (imagine sau PDF)</label>
                   <input type="file" name="fisier" accept="image/*,application/pdf" required>
                   <label>Data de pe OP</label>
                   <input type="date" name="data" value="${aziRo()}" max="${aziRo()}" required>
                   <label>Suma de pe OP, cu TVA (gol = tot restul, ${money(f.rest)})</label>
                   <input type="text" name="suma" inputmode="decimal" placeholder="${esc(f.rest.toFixed(2).replace(".", ","))}">
                   <p style="margin-top:10px"><button class="btn primary" type="submit" data-incasata>Trece încasată</button></p>
                 </form>`
              : `<p data-deja-incasata><strong>${f.rest > 0.01 ? "Factura e ciornă sau anulată." : "Factura e deja încasată integral."}</strong></p>`
          }
          ${
            opuri.length
              ? table(
                  ["Data", "Suma", "OP", ""],
                  opuri.map((p) => [
                    esc(zi(p.data)),
                    money(nr(p.suma)),
                    p.dovada_link ? `<a href="${esc(p.dovada_link)}" target="_blank" rel="noopener" data-op-link>deschide OP-ul</a>` : "—",
                    p.confirmata_la
                      ? `<span class="badge verde" data-confirmata>confirmată de SmartBill ${esc(zi(p.confirmata_la))}</span>`
                      : `<form method="post" action="/crm/comision/plata-op/${p.id}/retrage" style="display:inline" onsubmit="return confirm('Retragi încasarea pusă cu OP?')">${agentCamp}<button class="link-btn" type="submit" data-retrage>retrage</button></form>`,
                  ])
                )
              : ""
          }
        </div>
      </div>`;
    send(ctx.res, 200, layout({ title: `Comision · ${f.nume}`, active: "/crm/comision", user: ctx.user, body: html }));
  });

  const inapoiLaFactura = (ctx, id, r) =>
    redirect(ctx.res, `/crm/comision/factura/${id}?${r.ok ? "mesaj" : "eroare"}=${encodeURIComponent(r.mesaj || "")}${inapoi(ctx).replace("?", "&")}`);

  router.post("/crm/comision/factura/:id/ajusteaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!(await CA.poate(ctx.user, ctx.params.id))) return redirect(ctx.res, "/crm/comision");
    const linii = Object.keys(ctx.body || {}).filter((k) => /^l_\d+$/.test(k)).map((k) => Number(k.slice(2)));
    const r = await CA.pune({ facturaId: ctx.params.id, fel: String(ctx.body.fel || ""), linii, valoare: ctx.body.valoare, motiv: ctx.body.motiv, user: ctx.user });
    inapoiLaFactura(ctx, ctx.params.id, r);
  });

  router.post("/crm/comision/factura/:id/intreaga", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!(await CA.poate(ctx.user, ctx.params.id))) return redirect(ctx.res, "/crm/comision");
    await CA.scoate(ctx.params.id, ctx.user);
    inapoiLaFactura(ctx, ctx.params.id, { ok: true, mesaj: "Factura intră iar întreagă la comision." });
  });

  router.post("/crm/comision/factura/:id/incasata", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!(await CA.poate(ctx.user, ctx.params.id))) return redirect(ctx.res, "/crm/comision");
    const fisiere = (ctx.body && ctx.body.__files && ctx.body.__files.fisier) || [];
    const r = await CA.incaseaza({ facturaId: ctx.params.id, data: ctx.body.data, suma: ctx.body.suma, fisier: fisiere[0], user: ctx.user });
    inapoiLaFactura(ctx, ctx.params.id, r);
  });

  router.post("/crm/comision/plata-op/:id/retrage", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await db.prepare("SELECT factura_id FROM plati WHERE id = ?").get(Number(ctx.params.id));
    if (!p || !(await CA.poate(ctx.user, p.factura_id))) return redirect(ctx.res, "/crm/comision");
    const r = await CA.retrage(ctx.params.id, ctx.user);
    inapoiLaFactura(ctx, p.factura_id, r);
  });
}

module.exports = { register };
