"use strict";
// Anunțurile pop-up ale omului autentificat (lib/anunturi.js): pagina le cere
// de aici și tot aici spune că au fost văzute. Fiecare își vede doar pe ale lui.

const AN = require("../lib/anunturi");

function json(res, cod, obiect) {
  const corp = JSON.stringify(obiect);
  res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(corp) });
  res.end(corp);
}

const { esc, layout } = require("../lib/render");
const { send, redirect } = require("../lib/router");

function register(router) {
  router.get("/anunturi/ale-mele", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { anunturi: [] });
    // Cu pop-up-urile oprite pagina nu mai primește nimic de arătat, doar
    // numărul de necitite pentru semnul din meniu.
    // Pontajul zilei următoare: semnul roșu de lângă „Pontaj” și, de la 13:00, o notificare.
    const pontaj = await require("../lib/pontaj").aminteste(ctx.user).catch(() => ({ lipsa: false }));
    const popup = await AN.vreaPopup(ctx.user.id);
    const r = popup ? await AN.nevazute(ctx.user.id) : [];
    json(ctx.res, 200, {
      popup,
      pontaj_lipsa: Boolean(pontaj && pontaj.lipsa),
      necitite: await AN.cateNevazute(ctx.user.id),
      anunturi: r.map((a) => ({ id: Number(a.id), titlu: a.titlu, mesaj: a.mesaj || "", legatura: AN.legaturaBuna(a.legatura), eticheta_legatura: a.eticheta_legatura || "", creat_la: a.creat_la || "" })),
    });
  });

  router.post("/anunturi/:id/vazut", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { ok: false });
    await AN.vazut(ctx.user.id, parseInt(ctx.params.id, 10)).catch(() => null);
    json(ctx.res, 200, { ok: true });
  });

  // Pagina „Notificări": toate, una sub alta, cu data și ora, cele noi sus și
  // însemnate; istoricul rămâne. De aici se pornesc și se opresc pop-up-urile.
  router.get("/notificari", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const popup = await AN.vreaPopup(ctx.user.id);
    const lista = await AN.toate(ctx.user.id, 300);
    const noi = lista.filter((a) => !a.vazut_la).length;
    const q = ctx.query || {};
    const mesaj = q.ok === "popup_da" ? "Pop-up-urile sunt pornite: mesajele noi îți apar peste pagină."
      : q.ok === "popup_nu" ? "Pop-up-urile sunt oprite: mesajele noi se adună aici, iar lângă „Notificări”, sus, vezi câte sunt necitite."
      : q.ok === "vazute" ? "Toate notificările sunt marcate ca văzute." : "";
    const randuri = lista.map((a) => {
      const l = AN.legaturaBuna(a.legatura);
      return `<tr data-notificare="${Number(a.id)}"${a.vazut_la ? "" : ' data-noua style="background:#f0f7ff"'}>
        <td style="white-space:nowrap;vertical-align:top">${esc(AN.oraRo(a.creat_la))}${a.vazut_la ? "" : ' <span style="background:#1f5fbf;color:#fff;border-radius:8px;font-size:11px;padding:1px 7px;margin-left:4px">nouă</span>'}</td>
        <td style="vertical-align:top"><div style="font-weight:600">${esc(a.titlu)}</div>${a.mesaj ? `<div style="color:var(--text-muted);margin-top:2px">${esc(a.mesaj)}</div>` : ""}</td>
        <td style="vertical-align:top;white-space:nowrap">${esc(a.de_la_nume || "—")}</td>
        <td style="vertical-align:top;white-space:nowrap;text-align:right">${l ? `<a class="btn secondary small" href="${esc(l)}">${esc(a.eticheta_legatura || "Deschide")}</a>` : ""}</td>
      </tr>`;
    }).join("");
    const body = `
      ${mesaj ? `<div class="flash" role="status">${esc(mesaj)}</div>` : ""}
      <div class="detail-box" data-preferinta-popup="${popup ? "da" : "nu"}">
        <form method="post" action="/notificari/popup" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin:0">
          <label style="display:flex;gap:8px;align-items:center;font-weight:600;margin:0;cursor:pointer">
            <input type="checkbox" name="popup" value="1"${popup ? " checked" : ""} onchange="this.form.submit()" style="width:18px;height:18px">
            Vreau și pop-up-uri (mesajul îmi apare peste pagină, pe loc)
          </label>
          <noscript><button type="submit" class="btn secondary small">Salvează</button></noscript>
        </form>
        <div style="color:var(--text-muted);font-size:13px;margin-top:6px">${popup
          ? "Dacă sunt prea multe, scoate bifa: nu mai sare nimic peste pagină, iar mesajele se adună aici."
          : "Pop-up-urile sunt oprite. Mesajele noi le găsești aici; lângă „Notificări”, sus, vezi câte sunt necitite."}</div>
        <div data-notificari-browser style="margin-top:10px;font-size:13px"></div>
        <script>
        (function () {
          var z = document.querySelector("[data-notificari-browser]");
          function arata() {
            if (!window.Notification) { z.textContent = "Browserul acesta nu arată notificări în afara paginii: mesajele apar când revii în ERP."; return; }
            var p = Notification.permission;
            if (p === "granted") { z.textContent = "Mesajele îți apar și când lucrezi în alt program sau în altă filă (notificare pe ecran)."; return; }
            if (p === "denied") { z.textContent = "Notificările pe ecran sunt blocate pentru ERP în browser: le pornești din lacătul de lângă adresă → Notificări → Permite."; return; }
            z.innerHTML = '<button type="button" class="btn small">Arată-mi mesajele și când lucrez în alt program</button>';
            z.firstChild.onclick = function () { Notification.requestPermission().then(arata); };
          }
          arata();
        })();
        </script>
      </div>
      <p style="margin:12px 0 0"><a class="btn small" href="/notificari/mesaj" data-spre-mesaj>Trimite un mesaj colegilor</a></p>
      <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center;margin:14px 0 8px">
        <div data-notificari-rezumat>${lista.length ? `${lista.length} ${lista.length === 1 ? "notificare" : "notificări"}${noi ? `, din care <b>${noi}</b> ${noi === 1 ? "nouă" : "noi"}` : ", toate văzute"}${lista.length === 300 ? " (ultimele 300)" : ""}` : ""}</div>
        ${noi ? `<form method="post" action="/notificari/vazute" style="margin:0"><button type="submit" class="btn secondary small">Marchează-le pe toate ca văzute</button></form>` : ""}
      </div>
      ${lista.length
        ? `<div style="overflow-x:auto"><table class="table"><thead><tr><th>Data și ora</th><th>Ce s-a întâmplat</th><th>De la</th><th></th></tr></thead><tbody>${randuri}</tbody></table></div>`
        : '<p style="color:var(--text-muted)">Nicio notificare încă. Aici apar validările de facturi, aprobările, schimbările de status pe comenzile tale și celelalte mesaje care te privesc.</p>'}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Notificări", active: "/notificari", body }));
  });

  router.post("/notificari/popup", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const da = String((ctx.body || {}).popup || "") === "1";
    await AN.punePopup(ctx.user.id, da);
    redirect(ctx.res, "/notificari?ok=" + (da ? "popup_da" : "popup_nu"));
  });

  // MESAJE ÎNTRE COLEGI (Vali, 10.12.2026): „un buton în dreapta sus la ERP,
  // «trimite mesaj»: orice user alege cui să trimită — unuia, mai multora sau
  // tuturor —, cu text și emoticoane, și apare în pop-up la ceilalți."
  const EMOTICOANE = ["😀", "😂", "😉", "😛", "😎", "👍", "👎", "🙏", "👏", "💪", "❤️", "🔥", "✅", "❌", "⚠️", "⏰", "📦", "🚚", "📞", "☕"];
  const colegii = (eu) => require("../lib/db").prepare("SELECT id, nume, rol FROM utilizatori WHERE COALESCE(activ, 1) = 1 AND id <> ? ORDER BY nume").all(eu).catch(() => []);
  router.get("/notificari/mesaj", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const colegi = await colegii(ctx.user.id);
    const ales = new Set(String(q.catre || "").split(",").map((x) => parseInt(x, 10)).filter(Boolean));
    const body = `
      ${q.ok === "trimis" ? `<div class="flash" role="status" data-mesaj-trimis>Mesajul a fost trimis către ${esc(String(q.cui || ""))}.</div>` : ""}
      ${q.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : ""}
      <form method="post" action="/notificari/trimite" class="detail-box" data-trimite-mesaj style="max-width:860px">
        <div style="font-weight:600;margin-bottom:6px">Cui trimiți</div>
        <label style="display:flex;gap:8px;align-items:center;font-weight:600;margin:0 0 8px;cursor:pointer"><input type="checkbox" name="toti" value="1" data-toti style="width:18px;height:18px"> Tuturor colegilor (${colegi.length})</label>
        <div data-colegi style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:4px 14px;margin-bottom:12px">
          ${colegi.map((c) => `<label style="display:flex;gap:8px;align-items:center;font-weight:400;margin:0;cursor:pointer"><input type="checkbox" name="catre" value="${c.id}"${ales.has(Number(c.id)) ? " checked" : ""} style="width:17px;height:17px"> ${esc(c.nume)}</label>`).join("")}
        </div>
        <label style="display:block;font-weight:600;margin-bottom:4px" for="mesaj-text">Mesajul</label>
        <textarea id="mesaj-text" name="mesaj" rows="3" required maxlength="500" style="width:100%" placeholder="scrie aici"></textarea>
        <div data-emoticoane style="display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 12px">
          ${EMOTICOANE.map((e) => `<button type="button" data-emoticon="${e}" title="adaugă în mesaj" style="font-size:20px;line-height:1;padding:4px 7px;border:1px solid var(--border,#d0d5dd);border-radius:6px;background:#fff;cursor:pointer">${e}</button>`).join("")}
        </div>
        <button class="btn" type="submit">Trimite mesajul</button>
        <a class="btn secondary" href="/notificari">Notificările mele</a>
        <div style="color:var(--text-muted);font-size:13px;margin-top:8px">Mesajul apare peste pagină la cei aleși (dacă au pop-up-urile pornite) și rămâne în Notificările lor, cu numele tău.</div>
      </form>
      <script>
        (function () {
          var f = document.querySelector("[data-trimite-mesaj]"); if (!f) return;
          var t = f.querySelector("textarea"), toti = f.querySelector("[data-toti]"), lista = f.querySelector("[data-colegi]");
          f.querySelectorAll("[data-emoticon]").forEach(function (b) {
            b.addEventListener("click", function () {
              var e = b.getAttribute("data-emoticon"), a = t.selectionStart == null ? t.value.length : t.selectionStart, z = t.selectionEnd == null ? a : t.selectionEnd;
              t.value = t.value.slice(0, a) + e + t.value.slice(z); t.focus(); t.selectionStart = t.selectionEnd = a + e.length;
            });
          });
          function vezi() { lista.style.opacity = toti.checked ? ".45" : "1"; }
          toti.addEventListener("change", vezi); vezi();
        })();
      </script>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Trimite un mesaj", active: "/notificari", body }));
  });

  router.post("/notificari/trimite", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const inapoi = (p) => redirect(ctx.res, "/notificari/mesaj?" + p);
    const text = String(b.mesaj || "").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " ").trim().slice(0, 500);
    if (!text) return inapoi("eroare=" + encodeURIComponent("Scrie mesajul."));
    const colegi = await colegii(ctx.user.id);
    const cerute = new Set([].concat(b.catre || []).flatMap((x) => String(x).split(",")).map((x) => parseInt(x, 10)).filter(Boolean));
    const catre = String(b.toti || "") === "1" ? colegi : colegi.filter((c) => cerute.has(Number(c.id)));
    if (!catre.length) return inapoi("eroare=" + encodeURIComponent("Alege cui trimiți: un coleg, mai mulți sau toți."));
    let trimise = 0;
    for (const c of catre) if (await AN.pune({ utilizatorId: c.id, titlu: `Mesaj de la ${ctx.user.nume}`, mesaj: text, deLa: ctx.user.id, legatura: `/notificari/mesaj?catre=${ctx.user.id}`, etichetaLegatura: "Răspunde" })) trimise++;
    if (!trimise) return inapoi("eroare=" + encodeURIComponent("Mesajul n-a putut fi trimis."));
    console.log(`[mesaje] ${ctx.user.nume} → ${trimise} ${trimise === 1 ? "coleg" : "colegi"}`);
    inapoi("ok=trimis&cui=" + encodeURIComponent(String(b.toti || "") === "1" ? `toți colegii (${trimise})` : trimise <= 4 ? catre.map((c) => c.nume).join(", ") : `${trimise} colegi`));
  });

  router.post("/notificari/vazute", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    await AN.vazuteToate(ctx.user.id);
    redirect(ctx.res, "/notificari?ok=vazute");
  });
}

module.exports = { register };
