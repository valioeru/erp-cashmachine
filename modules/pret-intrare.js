"use strict";
// Procurement → Preț de intrare (lib/pret-intrare.js): facturile sosite cu alt
// preț decât cel de pe recepție și alegerea prețului de intrare.
const PI = require("../lib/pret-intrare");
const { esc, layout, table, subnavProcurement } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const CALE = "/procurement/pret-intrare";
const nr = (v) => Number(v) || 0;
const pret = (v) => (v === null || v === undefined ? "—" : nr(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 4 }));
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };

// Cine alege prețul: administratorul, financiarul, achizițiile și cine are Procurement.
function poate(user) {
  if (!user) return false;
  if (["admin", "financiar", "achizitii"].includes(String(user.rol))) return true;
  try { return require("../lib/auth").poateAccesa(user, "/procurement"); } catch (e) { return false; }
}

function register(router) {
  router.get(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    await PI.verificaFacturi().catch((e) => console.error("[pret-intrare] verificarea:", e.message));
    const toate = await PI.lista();
    const deAles = toate.filter((d) => d.stare === "de_ales");
    const alese = toate.filter((d) => d.stare !== "de_ales");
    const q = ctx.query || {};
    const dif = (d) => {
      const p = nr(d.pret_receptie) > 0 ? ((nr(d.pret_factura) - nr(d.pret_receptie)) / nr(d.pret_receptie)) * 100 : 0;
      return `<span class="badge ${p > 0 ? "rosu" : "verde"}">${p > 0 ? "+" : ""}${p.toFixed(2).replace(".", ",")}%</span>`;
    };
    const buton = (d, ce, text, clasa) =>
      `<form method="post" action="${CALE}/${d.id}/alege" class="inline-form" onsubmit="return confirm('${ce === "factura" ? "Prețul de intrare devine cel de pe factură și trece pe recepție și pe paleții ei." : "Rămâne prețul din comandă."} Se ține minte că tu ai ales, acum. Continui?')">
         <input type="hidden" name="ce" value="${ce}"><button class="btn small${clasa}" type="submit" data-alege="${ce}">${text}</button></form>`;
    const rand = (d) => [
      `<a href="/depozit/receptie/${d.receptie_id}">${esc(d.receptie || "#" + d.receptie_id)}</a><div class="mic">${esc(dataRo(d.receptie_data))} · ${esc(d.furnizor || "—")}</div>`,
      `${esc(d.produs || "")}<div class="mic">${nr(d.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${esc(d.um || "")}</div>`,
      `${pret(d.pret_receptie)} lei<div class="mic">${d.pret_din === "comanda" ? "din comandă" : d.pret_din === "manual" ? "scris la recepție" : d.pret_din === "calculat" ? "calculat" : "pe recepție"}</div>`,
      `${pret(d.pret_factura)} lei<div class="mic"><a href="/facturi/${d.factura_id}">${esc(d.factura || "#" + d.factura_id)}</a></div>`,
      dif(d),
      `${nr((nr(d.pret_factura) - nr(d.pret_receptie)) * nr(d.cantitate)).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei`,
    ];
    const body = `
      ${subnavProcurement(CALE, ctx.user)}
      ${q.mesaj ? `<div class="flash" role="status" data-mesaj-pret>${esc(String(q.mesaj))}</div>` : ""}
      <p style="max-width:860px;color:var(--text-muted)">La recepție prețul de intrare vine din comanda la furnizor. Când factura furnizorului ajunge în ERP cu alt preț (peste ${PI.PRAG_PCT}%), rândul apare aici și cineva alege prețul de intrare: cel din comandă sau cel de pe factură. Se ține minte cine a ales și când; prețul ales trece pe recepție și pe paleții ei.</p>
      <h2>De ales <span class="badge ${deAles.length ? "rosu" : "gri"}" data-de-ales>${deAles.length}</span></h2>
      ${
        deAles.length
          ? table(["Recepția", "Produs", "Preț pe recepție", "Preț pe factură", "Diferență", "Pe toată cantitatea", "Prețul de intrare"], deAles.map((d) => [...rand(d), `${buton(d, "comanda", "Rămâne cel din comandă", " secondary")} ${buton(d, "factura", "Iau prețul de pe factură", "")}`]))
          : '<p style="color:var(--text-muted)" data-nimic-de-ales>Nicio factură cu alt preț decât recepția ei.</p>'
      }
      <h2>Alese</h2>
      ${
        alese.length
          ? table(["Recepția", "Produs", "Preț pe recepție", "Preț pe factură", "Diferență", "Pe toată cantitatea", "Ales"], alese.map((d) => [...rand(d), `<strong>${d.ales === "factura" ? "cel de pe factură" : "cel din comandă"}</strong><div class="mic">${esc(d.ales_de || "?")}, ${esc(dataRo(d.ales_la))} ${esc(String(d.ales_la || "").slice(11, 16))}</div>`]))
          : '<p style="color:var(--text-muted)">Încă nimic.</p>'
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Preț de intrare: comandă sau factură", active: "/procurement", body }));
  });

  router.post(`${CALE}/:id/alege`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const r = await PI.alege(ctx.params.id, String((ctx.body || {}).ce || ""), ctx.user).catch((e) => ({ ok: false, mesaj: "N-am putut salva alegerea: " + e.message }));
    redirect(ctx.res, `${CALE}?mesaj=${encodeURIComponent(r.mesaj)}`);
  });
}

module.exports = { register, poate };
