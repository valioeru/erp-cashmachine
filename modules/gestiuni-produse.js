"use strict";
// Produse → Gestiuni: lista gestiunilor, gestiuni noi și mutarea codurilor dintr-una în alta
// (Vali, 18.12.2026). Regulile sunt în lib/gestiuni-produse.js.
const G = require("../lib/gestiuni-produse");
const { esc, layout, table } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const CALE = "/produse/gestiuni";

function register(router) {
  router.get(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const poate = G.poate(ctx.user);
    const { gestiuni, fara } = await G.lista();
    const g = String(q.g || "");
    const text = G.curat(q.q);
    const rez = await G.produse({ gestiune: g, q: text });
    const mesaj = q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : "";
    const eroare = q.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : "";
    const legatura = (v) => `${CALE}?g=${encodeURIComponent(v)}#muta`;

    const listaGestiuni = table(
      ["Gestiune", "Produse", ""],
      gestiuni
        .map((x) => [
          `<b>${esc(x.nume)}</b>${x.produse === 0 ? ' <span class="badge gri">goală</span>' : ""}`,
          String(x.produse),
          x.produse ? `<a href="${legatura(x.nume)}" data-vezi-gestiune>vezi și mută produsele</a>` : "",
        ])
        .concat(fara ? [['<span style="color:var(--text-muted)">fără gestiune</span>', String(fara), `<a href="${legatura(G.FARA)}">vezi și mută produsele</a>`]] : [])
    );

    const optiuni = (ales, cuToate) =>
      (cuToate ? `<option value="">— toate —</option>` : `<option value="">— alege —</option>`) +
      gestiuni.map((x) => `<option value="${esc(x.nume)}"${x.nume.toLowerCase() === String(ales).toLowerCase() ? " selected" : ""}>${esc(x.nume)}${cuToate ? ` (${x.produse})` : ""}</option>`).join("") +
      (cuToate && fara ? `<option value="${G.FARA}"${ales === G.FARA ? " selected" : ""}>fără gestiune (${fara})</option>` : "");

    const randuri = rez.randuri.map((p) => [
      poate ? `<input type="checkbox" name="ids" value="${p.id}" data-produs>` : "",
      p.cod ? `<span class="badge gri">${esc(p.cod)}</span>` : "",
      `<a href="/produse/${p.id}">${esc(p.denumire)}</a>`,
      esc(p.gestiune || "—"),
    ]);
    const rezultate = rez.faraFiltru
      ? '<p style="color:var(--text-muted)" data-fara-filtru>Alege o gestiune sau caută un cod ori o denumire (minimum 2 litere), ca să vezi produsele.</p>'
      : !randuri.length
      ? '<p style="color:var(--text-muted)" data-nimic>Niciun produs pe filtrul ăsta.</p>'
      : `<form method="post" action="${CALE}/muta" data-form-muta>
           <input type="hidden" name="g" value="${esc(g)}"><input type="hidden" name="q" value="${esc(text)}">
           ${poate
             ? `<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0;padding:8px 10px;background:#f4f6f9;border-radius:6px;position:sticky;top:0;z-index:2">
                  <label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" data-bifeaza-tot> bifează tot ce se vede</label>
                  <span>mută în</span> <select name="in" required style="max-width:240px">${optiuni("", false)}</select>
                  <button class="btn" type="submit" data-muta>Mută produsele bifate</button>
                  <span data-cate-bifate style="font-size:13px;color:var(--text-muted)"></span>
                </div>`
             : '<p style="font-size:13px;color:var(--text-muted)">Coduri mută administratorul, financiarul sau gestionarul.</p>'}
           <input type="search" data-filtru placeholder="filtrează lista de mai jos" autocomplete="off" style="width:100%;max-width:420px;margin-bottom:8px">
           ${rez.taiat ? `<p style="font-size:13px;color:var(--warn)">Se văd primele ${G.LIMITA} produse. Caută mai precis ca să ajungi la celelalte.</p>` : ""}
           <div style="overflow-x:auto">${table(["", "Cod", "Produs", "Gestiunea de acum"], randuri)}</div>
         </form>
         <script>
           (function () {
             var f = document.querySelector("[data-form-muta]");
             if (!f) return;
             var randuri = function () { return [].slice.call(f.querySelectorAll("tbody tr")); };
             var cate = f.querySelector("[data-cate-bifate]");
             var numara = function () { if (cate) cate.textContent = f.querySelectorAll("[data-produs]:checked").length + " bifate"; };
             var tot = f.querySelector("[data-bifeaza-tot]");
             if (tot) tot.addEventListener("change", function () {
               randuri().forEach(function (r) { var c = r.querySelector("[data-produs]"); if (c && !r.hidden) c.checked = tot.checked; });
               numara();
             });
             f.addEventListener("change", numara);
             var filtru = f.querySelector("[data-filtru]");
             if (filtru) filtru.addEventListener("input", function () {
               var t = filtru.value.trim().toLowerCase();
               randuri().forEach(function (r) { r.hidden = t !== "" && r.textContent.toLowerCase().indexOf(t) < 0; });
             });
             numara();
           })();
         </script>`;

    const istoric = await G.mutari(30);
    const body = `
      <p style="margin:0 0 6px"><a href="/produse">← Produse</a></p>
      <p style="max-width:860px;color:var(--text-muted)">Gestiunea din contabilitate în care stă fiecare produs (cea de pe fișa produsului). De aici adaugi gestiuni noi și muți unul sau mai multe coduri dintr-o gestiune în alta. Mutarea schimbă doar gestiunea scrisă pe produs: nu mișcă stoc și nu atinge paleții din depozit.</p>
      ${mesaj}${eroare}
      <h2 style="margin-top:14px">Gestiuni — ${gestiuni.length}</h2>
      <div style="overflow-x:auto;max-width:760px">${listaGestiuni}</div>
      ${poate
        ? `<form method="post" action="${CALE}/adauga" class="inline-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px">
             <input name="nume" placeholder="numele gestiunii noi" maxlength="80" required style="max-width:300px">
             <button class="btn secondary" type="submit" data-adauga-gestiune>Adaugă gestiunea</button>
           </form>`
        : ""}
      <h2 id="muta" style="margin-top:26px">Mută coduri între gestiuni</h2>
      <form method="get" action="${CALE}" class="filtre" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px">
        <select name="g" style="max-width:260px">${optiuni(g, true)}</select>
        <input type="search" name="q" value="${esc(text)}" placeholder="cod sau denumire" style="max-width:260px">
        <button class="btn secondary" type="submit">Arată produsele</button>
      </form>
      ${rezultate}
      ${istoric.length
        ? `<details style="margin-top:22px" data-istoric-mutari><summary style="cursor:pointer">Ultimele mutări — ${istoric.length}</summary>
             <div style="overflow-x:auto">${table(["Când", "Produs", "Din", "În", "Cine"], istoric.map((m) => [
               esc(String(m.mutat_la || "").slice(0, 16)),
               `${m.cod ? `<span class="badge gri">${esc(m.cod)}</span> ` : ""}<a href="/produse/${m.produs_id}">${esc(m.denumire)}</a>`,
               esc(m.din || "fără gestiune"),
               `<b>${esc(m.in_gestiune)}</b>`,
               esc(m.mutat_de || ""),
             ]))}</div></details>`
        : ""}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Gestiuni produse", active: "/produse", body }));
  });

  router.post(`${CALE}/adauga`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const r = await G.adauga((ctx.body || {}).nume, ctx.user);
    redirect(ctx.res, `${CALE}?${r.ok ? "ok=" + encodeURIComponent(`Gestiunea „${r.nume}” a fost adăugată. Mută produse în ea de mai jos.`) : "eroare=" + encodeURIComponent(r.eroare)}`);
  });

  router.post(`${CALE}/muta`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const r = await G.muta({ ids: [].concat(b.ids || []), in: b.in, user: ctx.user });
    const filtru = `g=${encodeURIComponent(String(b.g || ""))}&q=${encodeURIComponent(String(b.q || ""))}`;
    const text = r.ok
      ? r.mutate
        ? `${r.mutate} ${r.mutate === 1 ? "produs mutat" : "produse mutate"} în „${r.in}”.` + (r.sarite ? ` ${r.sarite} ${r.sarite === 1 ? "era" : "erau"} deja acolo.` : "")
        : `Produsele bifate erau deja în „${r.in}”.`
      : r.eroare;
    redirect(ctx.res, `${CALE}?${filtru}&${r.ok ? "ok" : "eroare"}=${encodeURIComponent(text)}#muta`);
  });
}

module.exports = { register, CALE };
