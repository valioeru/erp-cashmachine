"use strict";
const { ROLURI, poateAccesa, sectiune, ghidPentru } = require("./auth");
// Scriptul care prinde cititorul de coduri de bare pe orice pagină (lib/scan.js).
const { scriptScaner } = require("./scan");
// Filtrele ca în Excel de pe capul tabelelor care le cer (table(..., { filtre })).
const { script: scriptFiltre, bara: baraFiltre } = require("./filtre-tabel");

function esc(v) {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// Datele se scriu in firma zz.ll.aaaa, nu aaaa-ll-zz. Traducerea se face aici,
// la iesire, o singura data pentru toata aplicatia: „dataRo” pentru cine vrea
// sa formateze punctual, si „dateleInText” care trece prin HTML-ul paginii si
// schimba DOAR textul dintre etichete.
//
// De ce asa si nu prin fiecare modul: un <input type="date"> cere obligatoriu
// aaaa-ll-zz in atributul „value”, la fel si linkurile cu ?de=...&la=... . Daca
// am fi umblat prin module am fi stricat, mai devreme sau mai tarziu, exact
// campurile alea. Atributele, <script>, <style> si <textarea> raman neatinse.
const RE_DATA_ISO = /\b(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?(?::\d{2})?\b/g;

function dataRo(v) {
  const s = v === null || v === undefined ? "" : String(v);
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s);
  if (!m) return s;
  const zi = `${m[3]}.${m[2]}.${m[1]}`;
  return m[4] ? `${zi} ${m[4]}:${m[5]}` : zi;
}

const FARA_TRADUCERE = { script: 1, style: 1, textarea: 1 };

function dateleInText(html) {
  const s = String(html === null || html === undefined ? "" : html);
  const inlocuieste = (bucata) =>
    bucata.replace(RE_DATA_ISO, (tot, an, luna, zi, ora, minut) => {
      const a = Number(an);
      const n = Number(luna);
      const z = Number(zi);
      // Un cod de produs poate arata a data („1530-23-05”). Cerem si an
      // plauzibil, nu doar luna si zi valide.
      if (a < 1990 || a > 2100 || n < 1 || n > 12 || z < 1 || z > 31) return tot;
      return ora ? `${zi}.${luna}.${an} ${ora}:${minut}` : `${zi}.${luna}.${an}`;
    });
  let out = "";
  let i = 0;
  let sarim = null;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt === -1) {
      out += sarim ? s.slice(i) : inlocuieste(s.slice(i));
      break;
    }
    const text = s.slice(i, lt);
    out += sarim ? text : inlocuieste(text);
    const gt = s.indexOf(">", lt);
    if (gt === -1) {
      out += s.slice(lt);
      break;
    }
    const eticheta = s.slice(lt, gt + 1);
    out += eticheta;
    const nume = (/^<\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(eticheta) || [])[1];
    const nm = nume ? nume.toLowerCase() : "";
    if (sarim) {
      if (eticheta[1] === "/" && nm === sarim) sarim = null;
    } else if (FARA_TRADUCERE[nm] && eticheta[1] !== "/" && !/\/>\s*$/.test(eticheta)) {
      sarim = nm;
    }
    i = gt + 1;
  }
  return out;
}

function money(v) {
  const n = Number(v || 0);
  return n.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " lei";
}

// Prețul UNITAR, în lei: până la patru zecimale, câte are de fapt.
//
// `money` e pentru sume — bani de încasat, la două zecimale. Un preț pe
// bucată scris cu `money` minte: 0,079 lei apare „0,08 lei", iar lângă el
// stau 30.000 de bucăți și 2.370,00 lei, care nu mai ies la socoteală
// (factura CSHM 3448, 26.11.2026 — Vali: „aici ai calculat greșit"). Suma era
// bună; prețul afișat era rotunjit. Orice preț pe unitate se scrie cu funcția
// asta; 23,50 rămâne „23,50", nu „23,5000".
function pretLei(v) {
  return require("./curs-bnr").scriePret(v == null || v === "" ? 0 : v) + " lei";
}

// Cantitatea unei comenzi, despărțită în NUMĂR și UNITATE.
//
// Pe comenzi scria „120 buc” într-o singură celulă. Arată bine și nu se poate
// folosi la nimic: coloana nu se sortează după mărime (se sortează ca text,
// deci „1.200” vine înaintea lui „90”), nu se adună, și copiată în Excel
// aterizează ca text, nu ca cifră.
//
// Atenție la cum sunt ținute datele: `comenzi_productie.cantitate` e TEXT, nu
// număr, fiindcă registrul de comenzi vine dintr-un Excel completat de mână.
// Acolo scrie uneori „120”, alteori „120 buc”, alteori „1.200”. Coloana `um`
// există și are implicit „buc”, dar nu e completată peste tot.
//
// De-aia NU reinterpretăm numărul: îl lăsăm scris exact cum l-a scris omul și
// doar mutăm coada în coloana ei. Dacă am „normaliza”, „1.200” ar putea
// deveni 1,2 (punct ca separator zecimal) și am strica o comandă de 1.200 de
// bucăți — un bug tăcut, pe care nimeni nu l-ar prinde până la livrare.
//
// Unitatea explicită din `um` bate ce scrie în text. Când nu există niciuna,
// nu inventăm „buc”: o cantitate fără unitate rămâne fără unitate, iar
// depozitul trebuie să vadă asta, nu o presupunere de-a noastră.
function despartCantitate(valoare, um) {
  const brut = valoare === null || valoare === undefined ? "" : String(valoare).trim();
  const explicit = String(um || "").trim();
  if (!brut) return { numar: "", um: explicit };
  // numărul din față, exact cum a fost scris; restul e unitatea
  const m = brut.match(/^([+-]?[\d.,  ]*\d)\s*(.*)$/);
  if (!m) return { numar: brut, um: explicit };
  return { numar: m[1].trim(), um: explicit || m[2].trim() };
}

// Cele două fețe ale ei, pentru locurile care au nevoie doar de una.
function cantitate(valoare, um) {
  return despartCantitate(valoare, um).numar;
}
function unitate(valoare, um) {
  return despartCantitate(valoare, um).um || "—";
}

// ---------------------------------------------------------------------------
// Alegerea clientului: căutare în TOATĂ baza, nu doar în clienții tăi
//
// Până acum clientul se alegea dintr-un <select> nativ cu ~1.900 de firme, sau
// dintr-un <datalist>. Un <select> nativ caută DOAR după prima literă: scrii
// „dinamic” și nu ajungi niciodată la DYNAMIC PARCEL DISTRIBUTION. Firma e
// acolo, cu facturi pe ea, dar pentru omul din fața ecranului e totuna cu a nu
// exista — și așa se nasc dubletele, pe care pe urmă le unificăm manual.
//
// Căutarea de aici merge pe orice bucată din nume sau din CUI, fără diacritice,
// pe toată baza. Un agent găsește și clienții colegilor: lângă fiecare scrie
// AL CUI e, ca să vorbească cu colegul, nu să-l calce sau să deschidă al doilea
// dosar pentru aceeași firmă.
//
// Numele scris de mână rămâne valabil: dacă firma nu e în ERP, textul pleacă
// în `client_nou` și partenerul se creează la salvare. De-aia câmpul de
// căutare ESTE câmpul trimis, nu unul decorativ pe lângă el.
//
// Lista pleacă o singură dată în pagină, ca date, nu câte o copie pe rând.
//
// `mentiuni` (opțional): Map id client → text, pentru clienții cu întârzieri
// la plată. Textul intră ca a șasea valoare în rândul clientului și apare sub
// căsuță când clientul e ales. Nu oprește nimic — doar spune (Vali,
// 03.11.2026). Fără `mentiuni`, rândurile sunt exact cum erau.
function randuriClienti(parteneri, agenti, mentiuni) {
  const numeAgent = {};
  for (const a of agenti || []) numeAgent[a.id] = a.nume;
  const NF = require("./nume-firma");
  return (parteneri || []).map((p) => {
    const alCui = p.agent_id && numeAgent[p.agent_id] ? "clientul lui " + numeAgent[p.agent_id] : "fără agent alocat";
    const lamurire = [p.cui ? "CUI " + p.cui : "", alCui].filter(Boolean).join(" · ");
    // Textul de căutare conține ȘI forma fără „SC”: cine scrie din obișnuință
    // „sc aquila” tot trebuie să găsească, chiar dacă în bază scrie „Aquila”.
    // A patra valoare e numele curat, după care se face potrivirea de la
    // ÎNCEPUT — ca să scrii „a” și să ajungi la Aquila, nu la toate cele 400
    // de firme care au un „a” pe undeva.
    const rand = [p.id, p.nume, NF.textCautare(p.nume, p.cui), lamurire, NF.cheieNume(p.nume)];
    const mentiune = mentiuni && typeof mentiuni.get === "function" ? mentiuni.get(Number(p.id)) : null;
    if (mentiune) rand.push(String(mentiune));
    return rand;
  });
}

// Căsuța de căutare. `nume` e numele câmpului text trimis la server (textul
// scris de mână), iar id-ul ales ajunge în `partener_id`.
// `obligatoriu: true` pentru formularele care NU pot crea un client nou (ofertă,
// comandă de vânzare, calculator): acolo un nume scris de mână n-ar avea id, iar
// formularul ar pleca fără client. Cu steagul pus, nu pleacă până nu se alege
// din listă.
function cautaClient(opts) {
  const o = opts || {};
  const nume = o.nume || "client_nou";
  const valoare = o.valoare ? esc(o.valoare) : "";
  const idAles = o.partenerId ? String(o.partenerId) : "";
  const placeholder = o.placeholder || "scrie 2-3 litere din nume sau CUI";
  // `clientNou: true` pune pe cutie lista de campuri si deschide butonul
  // „+ Client nou". Nu e pornit peste tot: pe un ecran de raport n-are ce
  // cauta un formular care scrie in nomenclator.
  const CN = require("./client-nou");
  const campuriNou = o.clientNou
    ? ` data-client-nou='${JSON.stringify(CN.CAMPURI).replace(/'/g, "&#39;").replace(/</g, "\\u003c")}'`
    : "";
  return `<span class="alege-client${o.obligatoriu ? " client-obligatoriu" : ""}"${campuriNou} style="position:relative;display:block">
      <input type="hidden" name="partener_id" value="${esc(idAles)}">
      <input type="search" class="cauta-client" name="${esc(nume)}" value="${valoare}"
             placeholder="${esc(placeholder)}" autocomplete="off" style="width:100%">
    </span>`;
}

// Scriptul, o singură dată pe pagină oricâte căsuțe ar fi.
function cautaClientScript(randuri) {
  const date = JSON.stringify(randuri || []).replace(/</g, "\\u003c");
  return `<script>
    (function () {
      if (window.__alegeClient) { window.__alegeClient.date = ${date}; return; }
      var S = { date: ${date}, MAX: 25 };
      window.__alegeClient = S;
      function fara(x) {
        return String(x || "").toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/\\s+/g, " ").trim();
      }
      function esc(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      }
      function cauta(q) {
        var intreg = fara(q);
        var bucati = intreg.split(" ").filter(Boolean);
        if (!bucati.length) return [];
        // Doua gramezi: cele care INCEP cu ce ai scris, si cele care doar il
        // contin pe undeva. Scrii „a” si vrei Aquila, nu cele 400 de firme
        // care au un „a” la mijloc — dar nici nu le arunci, fiindca uneori
        // cauti un cuvant din mijlocul numelui.
        var inceput = [], oriunde = [];
        for (var i = 0; i < S.date.length; i++) {
          var r = S.date[i], bun = true;
          for (var j = 0; j < bucati.length; j++) if (r[2].indexOf(bucati[j]) < 0) { bun = false; break; }
          if (!bun) continue;
          var curat = r[4] || r[2];
          if (curat.indexOf(intreg) === 0) inceput.push(r);
          else oriunde.push(r);
          if (inceput.length >= S.MAX) break;
        }
        return inceput.concat(oriunde).slice(0, S.MAX);
      }
      function inchide(cutie) { var l = cutie.querySelector(".rezultate-clienti"); if (l) l.remove(); }
      // Mentiunea de intarziere la plata: a sasea valoare din randul
      // clientului, trimisa doar de paginile care o au (comanda). Nu opreste
      // nimic — spune, sub casuta, ce trebuie sa stie cine plaseaza comanda.
      function mentiune(cutie, r) {
        var m = cutie.querySelector(".mentiune-client");
        var t = r && r[5] ? String(r[5]) : "";
        if (!t) { if (m) m.remove(); return; }
        if (!m) {
          m = document.createElement("div");
          m.className = "mentiune-client";
          m.style.cssText = "margin-top:6px;font-size:13px;font-weight:600;color:var(--danger,#b42318)";
          cutie.appendChild(m);
        }
        m.textContent = t;
      }
      function alege(cutie, r) {
        cutie.querySelector('input[name="partener_id"]').value = r[0];
        var c = cutie.querySelector(".cauta-client");
        c.value = r[1];
        inchide(cutie);
        mentiune(cutie, r);
        // Pentru ce mai depinde de client în formular (termenul de plată,
        // lib/termen-plata.js). Paginile care n-au nimic de umplut îl ignoră.
        try {
          cutie.dispatchEvent(new CustomEvent("client-ales", { bubbles: true, detail: { id: r[0], nume: r[1] } }));
        } catch (e) {}
      }
      // Pagina deschisa cu un client deja ales (formular intors cu o eroare,
      // modificarea unei comenzi): mentiunea se vede de la inceput.
      document.querySelectorAll(".alege-client").forEach(function (cutie) {
        var ales = cutie.querySelector('input[name="partener_id"]');
        if (!ales || !ales.value) return;
        for (var i = 0; i < S.date.length; i++) {
          if (String(S.date[i][0]) === String(ales.value)) { mentiune(cutie, S.date[i]); break; }
        }
      });
      function deseneaza(cutie, q) {
        inchide(cutie);
        var gasite = cauta(q);
        // Butonul de client nou apare si cand lista are rezultate, nu doar
        // cand e goala: cazul real e tocmai acela in care vezi trei firme
        // asemanatoare si niciuna nu e aia. Dar numai unde clientul se si
        // poate scrie (formularul de comanda il cere prin data-client-nou).
        var potScrie = cutie.hasAttribute("data-client-nou") && String(q || "").trim().length >= 2;
        if (!gasite.length && !potScrie) return;
        var l = document.createElement("div");
        l.className = "rezultate-clienti";
        l.style.cssText = "position:absolute;z-index:60;left:0;right:0;top:100%;max-height:260px;overflow:auto;" +
          "background:var(--card,#fff);border:1px solid var(--border,#d7dae0);border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,.12)";
        for (var i = 0; i < gasite.length; i++) {
          var r = gasite[i];
          var el = document.createElement("div");
          el.style.cssText = "padding:6px 9px;cursor:pointer;font-size:13px;border-bottom:1px solid var(--border,#eee)";
          el.innerHTML = "<strong>" + esc(r[1]) + "</strong>" +
            (r[3] ? '<br><span style="font-size:11px;color:var(--text-muted)">' + esc(r[3]) + "</span>" : "");
          el.onmouseenter = function () { this.style.background = "var(--bg-subtle,#f3f4f6)"; };
          el.onmouseleave = function () { this.style.background = ""; };
          (function (rr) { el.onmousedown = function (ev) { ev.preventDefault(); alege(cutie, rr); }; })(r);
          l.appendChild(el);
        }
        if (potScrie) {
          var nou = document.createElement("div");
          nou.style.cssText = "padding:8px 9px;cursor:pointer;font-size:13px;font-weight:600;color:var(--primary,#2f5d9c);" +
            "border-top:1px solid var(--border,#ddd)";
          nou.textContent = "+ Client nou: „" + q.trim() + "”";
          nou.onmousedown = function (ev) { ev.preventDefault(); deschideClientNou(cutie, q.trim()); };
          l.appendChild(nou);
        }
        cutie.appendChild(l);
      }

      // ---- clientul scris pe loc ---------------------------------------
      //
      // Campurile si ce e obligatoriu vin din lib/client-nou.js, printr-un
      // atribut pe cutie. Scrise aici de mana, s-ar despartit de ce verifica
      // serverul, iar formularul ar cere altceva decat accepta ruta.
      function deschideClientNou(cutie, nume) {
        inchide(cutie);
        if (cutie.querySelector(".client-nou-panou")) return;
        var campuri = [];
        try { campuri = JSON.parse(cutie.getAttribute("data-client-nou") || "[]"); } catch (e) {}
        var p = document.createElement("div");
        p.className = "client-nou-panou";
        p.innerHTML =
          '<div class="client-nou-titlu">Client nou</div>' +
          campuri.map(function (c) {
            // Camp cu bifa (adresa de livrare): bifata din start; cat e
            // bifata, campul nu se vede si nu se trimite nimic scris in el.
            if (c.bifa) {
              return '<div class="client-nou-cu-bifa"><span>' + esc(c.eticheta) + '</span>' +
                '<label style="display:flex;align-items:center;gap:6px;font-weight:400"><input type="checkbox" data-bifa="' + esc(c.numeBifa) + '" data-pentru="' + esc(c.nume) + '" checked style="width:auto"> ' + esc(c.bifa) + '</label>' +
                '<input data-camp="' + esc(c.nume) + '" placeholder="' + esc(c.exemplu || "") + '" style="display:none"></div>';
            }
            return '<label><span>' + esc(c.eticheta) + (c.obligatoriu ? ' <b>*</b>' : '') + '</span>' +
              '<input data-camp="' + esc(c.nume) + '" placeholder="' + esc(c.exemplu || "") + '"' +
              (c.nume === "nume" ? ' value="' + esc(nume) + '"' : '') + '></label>';
          }).join("") +
          '<div class="client-nou-eroare"></div>' +
          '<div class="client-nou-butoane">' +
            '<button type="button" class="btn small client-nou-scrie">Scrie clientul</button>' +
            '<button type="button" class="link-btn client-nou-renunta">Renunță</button>' +
          '</div>';
        cutie.appendChild(p);
        var primGol = p.querySelector('input[data-camp="cui"]');
        if (primGol) primGol.focus();

        p.querySelectorAll("input[data-bifa]").forEach(function (b) {
          b.addEventListener("change", function () {
            var camp = p.querySelector('input[data-camp="' + b.getAttribute("data-pentru") + '"]');
            if (!camp) return;
            camp.style.display = b.checked ? "none" : "";
            if (!b.checked) camp.focus();
          });
        });
        p.querySelector(".client-nou-renunta").onclick = function () { p.remove(); };
        p.querySelector(".client-nou-scrie").onclick = function () {
          var btn = this;
          var av = p.querySelector(".client-nou-eroare");
          var corp = {};
          p.querySelectorAll("input[data-camp]").forEach(function (i) { corp[i.getAttribute("data-camp")] = i.value; });
          p.querySelectorAll("input[data-bifa]").forEach(function (b) { corp[b.getAttribute("data-bifa")] = b.checked ? "1" : "0"; });
          btn.disabled = true;
          var textVechi = btn.textContent;
          btn.textContent = "Se scrie…";
          fetch("/parteneri/rapid", {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(corp),
          })
            .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
            .then(function (res) {
              btn.disabled = false; btn.textContent = textVechi;
              if (!res.ok || !res.d || !res.d.id) {
                av.innerHTML = ((res.d && res.d.gresite) || ["Nu am putut scrie clientul."])
                  .map(function (x) { return "<div>" + esc(x) + "</div>"; }).join("");
                return;
              }
              var d = res.d;
              // Intra si in lista din pagina, ca sa fie gasibil fara
              // reincarcare — si de pe alte campuri de client din acelasi ecran.
              if (!S.date.some(function (x) { return String(x[0]) === String(d.id); })) {
                S.date.push([d.id, d.nume, fara(d.nume + " " + (d.cui || "")), d.cui || "", fara(d.nume)]);
              }
              cutie.querySelector('input[name="partener_id"]').value = d.id;
              cutie.querySelector(".cauta-client").value = d.nume;
              p.remove();
              // Clientul abia scris e si el „ales": ce depinde de client in
              // formular (termenul de plata, „Livrare la") se umple la fel.
              try {
                cutie.dispatchEvent(new CustomEvent("client-ales", { bubbles: true, detail: { id: d.id, nume: d.nume } }));
              } catch (e) {}
              if (d.reutilizat) {
                // Nu e o eroare — dar omul trebuie sa stie ca n-a facut o
                // firma noua, ci a nimerit una care exista.
                var semn = document.createElement("div");
                semn.className = "client-nou-semn";
                semn.textContent = "Firma exista deja (gasita dupa " + (d.dupa || "nume") + "), am folosit-o pe aceea" +
                  (d.alAltuia ? " — e trecuta pe alt agent." : ".");
                cutie.appendChild(semn);
                setTimeout(function () { semn.remove(); }, 9000);
              }
            })
            .catch(function () {
              btn.disabled = false; btn.textContent = textVechi;
              av.textContent = "Nu am putut scrie clientul. Verifică legătura.";
            });
        };
      }
      document.addEventListener("input", function (e) {
        if (!e.target.classList || !e.target.classList.contains("cauta-client")) return;
        var cutie = e.target.closest(".alege-client");
        // De la prima tastă alegerea veche nu mai e valabilă: altfel s-ar
        // trimite firma dinainte, cu alt nume scris în căsuță.
        cutie.querySelector('input[name="partener_id"]').value = "";
        mentiune(cutie, null);
        deseneaza(cutie, e.target.value);
      });
      document.addEventListener("focusout", function (e) {
        if (!e.target.classList || !e.target.classList.contains("cauta-client")) return;
        var cutie = e.target.closest(".alege-client");
        setTimeout(function () { inchide(cutie); }, 150);
      });
      // Unde clientul e obligatoriu, formularul nu pleacă fără o alegere din
      // listă: un nume scris de mână n-ar avea id, iar comanda ar ajunge fără
      // client, ca și cum s-ar fi completat.
      document.addEventListener("submit", function (e) {
        var cutie = e.target.querySelector ? e.target.querySelector(".client-obligatoriu") : null;
        if (!cutie) return;
        if (cutie.querySelector('input[name="partener_id"]').value) return;
        e.preventDefault();
        var c = cutie.querySelector(".cauta-client");
        c.focus();
        deseneaza(cutie, c.value);
        if (!c.value) c.placeholder = "alege întâi un client din listă";
      });
    })();
  </script>
  <style>
    .client-nou-panou { position:absolute; z-index:70; left:0; right:0; top:100%; margin-top:4px; padding:12px;
      background:var(--surface,#fff); border:1px solid var(--primary,#2f5d9c); border-radius:8px;
      box-shadow:0 8px 24px rgba(0,0,0,.16); display:grid; gap:7px; }
    .client-nou-titlu { font-weight:700; font-size:13px; }
    .client-nou-panou label { display:flex; flex-direction:column; gap:2px; font-size:11px; color:var(--text-muted); }
    .client-nou-panou label b { color:var(--danger,#b3261e); }
    .client-nou-panou .client-nou-cu-bifa { display:flex; flex-direction:column; gap:2px; font-size:11px; color:var(--text-muted); }
    .client-nou-panou .client-nou-cu-bifa label { flex-direction:row; font-size:12px; color:var(--text); }
    .client-nou-panou input { font-size:14px; padding:7px 8px; border:1px solid var(--border,#ddd); border-radius:6px; }
    .client-nou-eroare { color:var(--danger,#b3261e); font-size:12px; }
    .client-nou-eroare div { margin-top:2px; }
    .client-nou-butoane { display:flex; gap:10px; align-items:center; }
    .client-nou-semn { margin-top:5px; font-size:12px; color:var(--text-muted); }
    @media (max-width: 760px) {
      .client-nou-panou input { font-size:16px; min-height:44px; }
      .client-nou-panou .btn { min-height:44px; }
    }
  </style>`;
}

// Bara principală are șase intrări, nu șaisprezece. Fiecare e o zonă de
// lucru, iar ce ține de ea stă în subnavigația ei — altfel meniul se citește
// ca o listă de tabele din baza de date, nu ca munca oamenilor.
const NAV = [
  // Emailul a stat o vreme aici, ca intrare de sine statatoare. A coborat sub
  // Management: inboxul intreg e unealta de condus firma, nu de operat in ea.
  // Emailurile care conteaza pentru munca de zi cu zi se vad oricum acolo unde
  // le e locul — pe fisa partenerului, a ofertei si a facturii.
  { href: "/crm", label: "Vânzări" },
  // Comenzile stau pe cont propriu, la vedere pentru oricine e logat. Au stat
  // sub Vânzări, iar producția și depozitul aveau dreptul pe /comenzi fără să
  // aibă pe unde intra: butonul Vânzări nu li se arăta. Vezi MEREU_PERMISE
  // din lib/auth — acolo e scris de ce.
  { href: "/comenzi", label: "Comenzi", zona: "/comenzi" },
  // Cererile de preț: agentul le scrie, achizițiile le rezolvă. Două roluri
  // diferite pe aceeași pagină, deci intrare proprie — sub Vânzări n-ar fi
  // văzut-o achizițiile, sub Depozit n-ar fi văzut-o agentul.
  { href: "/rfq", label: "Cereri de preț", zona: "/rfq" },
  { href: "/marketing/contacte", label: "Marketing", zona: "/marketing" },
  // „altfel": pagina pe care intră cine n-are toată zona, dar are o bucată
  // din ea. Cine n-are Depozitul vede din el doar stocul la zi — de pe
  // 09.11.2026 oricine e logat, nu doar agentul (vezi PAGINI_AGENT în
  // lib/auth) —, deci butonul îl duce direct acolo: harta i-ar da „Nu ai acces".
  { href: "/stocuri/ct-park", label: "Depozit", zona: "/depozit", altfel: ["/stocuri/ct-park/stoc"] },
  // Cine are doar bifa „Etichete produs” (Vali, 16.11.2026: „Gabi să aibă
  // acces la generatorul de etichete”) primește butonul Producție, dar spre
  // generator: lista comenzilor de producție i-ar da „Nu ai acces”. Pe paginile
  // generatorului butonul se aprinde pentru toată lumea.
  { href: "/productie", label: "Producție", altfel: ["/productie/etichete"], evidentiaza: ["/productie/etichete"] },
  // Logistica stă pe cont propriu, nu sub Depozit: cine alocă transportul nu
  // e neapărat cine scoate marfa din rafturi, iar pagina se deschide de
  // câteva ori pe zi. Sub Depozit ar fi fost cu două clicuri mai departe de
  // omul care sună transportatorii.
  { href: "/logistica", label: "Logistică", zona: "/logistica" },
  // Fulfillment e ALTĂ GESTIUNE decât depozitul, și fizic alt loc: „iese din
  // depozit în altă zonă, inclusiv fizic”. De-aia stă pe cont propriu, nu
  // sub Depozit — omul care ambalează comenzile Sameday nu intră niciodată
  // în rafturile din CT-Park, iar cel din CT-Park nu vede AWB-uri.
  { href: "/fulfillment", label: "Fulfillment", zona: "/fulfillment" },
  // Fluxurile tehnologice au stat o vreme pe cont propriu in bara de sus,
  // cu argumentul ca se citesc inainte sa existe comanda. Vali le-a mutat
  // sub Productie: „Fluxuri meniul e in productie nu distinct sus.” Are
  // dreptate — cine se uita la fluxuri e tot omul din productie, iar o bara
  // de sus cu paisprezece intrari nu mai e o bara, e o lista.
  { href: "/procurement", label: "Procurement" },
  { href: "/financiar", label: "Financiar" },
  // Bugetul stă separat, la cererea lui Vali: nu e un raport pe care îl citești,
  // e un document la care lucrezi — și se deschide de zeci de ori într-o lună
  // de planificare. Sub „Rapoarte” ar fi fost cu două clicuri mai departe.
  { href: "/buget", label: "Buget", zona: "/buget" },
  // Dezvoltarea a stat o vreme DOAR sub Management. Dreptul de a scrie o cerere
  // il avea toata lumea (MEREU_PERMISE din lib/auth), dar intrarea din bara se
  // vedea doar daca omul avea voie la o zona de management — adica la nimeni in
  // afara de admin. Agentii aveau dreptul si n-aveau pe unde sa intre: pagina
  // exista, dar nu ducea niciun buton la ea.
  //
  // De-aia sta acum si pe cont propriu, la vedere pentru oricine e logat:
  // problema pe care o vede omul de la depozit sau agentul in fata clientului e
  // exact aia care trebuie sa ajunga la administrator, si nu are cum s-o scrie
  // daca nu gaseste unde. Filtrul de mai jos o arata tuturor fara nicio bifa,
  // fiindca poateAccesa("/dezvoltare") e adevarat pentru oricine e logat.
  { href: "/dezvoltare", label: "Dezvoltare" },
  // Noutățile stau lângă Dezvoltare, și tot la vedere pentru oricine e logat:
  // sunt două capete ale aceleiași conversații — acolo se cere, aici se vede
  // ce s-a făcut. Cererea lui Vali, 27.10.2026. Dacă ar fi stat sub
  // Management, ar fi văzut-o doar administratorul — adică singurul om care
  // oricum știe ce s-a schimbat.
  { href: "/noutati", label: "Noutăți" },
  //
  // Management strange la un loc ce tine de condus firma, nu de operat in ea:
  // tabloul de bord, rapoartele, configurarile si utilizatorii. Sunt patru
  // ZONE separate la drepturi (cine vede rapoartele nu vede si utilizatorii),
  // dar o singura intrare in bara de sus — de-aia „zone” e o lista: intrarea
  // se arata daca omul are voie la macar una dintre ele.
  // „zone” decide cine VEDE intrarea; „evidentiaza” decide doar cand se
  // aprinde. Cele doua nu-s acelasi lucru: /email e deschis oricui
  // (MEREU_PERMISE), deci pus in „zone” ar fi facut Managementul vizibil
  // pentru toata lumea. Asa, omul de la depozit intrat pe /email vede
  // intrarea aprinsa doar daca are oricum drept la ea.
  //
  // „/dezvoltare” NU mai e aici: are butonul lui, si s-ar fi aprins doua
  // deodata.
  {
    href: "/",
    label: "Management",
    zone: ["/", "/rapoarte", "/configurari", "/admin/utilizatori"],
    evidentiaza: ["/email"],
  },
];

// Calculatoarele stau sub o singură intrare de meniu („Calculator preț”).
// Care anume se deschide se alege din lista derulantă, iar fiecare are pagina
// lui — deci se poate trimite un link direct la calculul potrivit.
const CALCULATOARE = [
  ["/calculator", "Preț pe categorie de produs"],
  ["/calculator/awb", "Plicuri AWB — C3 / C4 / C5 / C6"],
  ["/calculator/pungi", "Pungi curier — de la granulă la cutie"],
  ["/calculator/cutii", "Cutii carton — formate/lipite și autoformare"],
  ["/calculator/generator-cutii", "Generator cutii carton — desfășurată, placă și preț carton"],
  ["/calculator/stretch", "Role stretch — cost din jumbo"],
];

function selectorCalculator(activ) {
  const opt = CALCULATOARE.map(
    ([href, et]) => `<option value="${href}"${href === activ ? " selected" : ""}>${esc(et)}</option>`
  ).join("");
  return `<div class="calc-selector">
    <label class="field" style="margin:0;max-width:420px">
      <span>Calculator</span>
      <select onchange="if(this.value&&this.value!=location.pathname)location.href=this.value">${opt}</select>
    </label>
  </div>`;
}

// Subnavigația CRM. Stă aici, într-un singur loc, pentru că e folosită din
// mai multe module — până acum era copiată în fiecare, ca să nu se ceară
// unele pe altele în cerc.
function subnavCrm(activ, user) {
  const eAdmin = user && user.rol === "admin";
  const linkuri = [
    ["/crm", "Pipeline"],
    ["/crm/birou", "Biroul meu"],
    ["/crm/calendar", "Calendar"],
    ["/crm/comision", "Comisionul meu"],
    ["/crm/alocare", "Clienții mei"],
    ["/crm/contacte", "Contactări"],
    ["/parteneri", "Parteneri"],
    ["/scadente", "Scadențe"],
    ["/oferte", "Oferte"],
    ["/contracte", "Contracte"],
    ["/comenzi", "Comenzi"],
    // Stocul la zi pe produse (Depozit → Stoc la zi) stă și aici, lângă
    // Produse: agentul se uită în el când vorbește cu clientul și tot de acolo
    // rezervă marfa. Îl vede oricine e logat (PAGINI_AGENT din lib/auth), deci
    // linkul apare la toți. Stă ÎNAINTE de Produse, ca să nu rupă șirul
    // Produse → Cereri de preț → Calculator preț de mai jos. Cererea lui Vali,
    // 09.11.2026: „pune link și acolo”.
    ["/stocuri/ct-park/stoc", "Stoc la zi"],
    ["/produse", "Produse"],
    // Cererea de preț se naște aici, în discuția cu clientul: omul cere ceva
    // ce nu e în nomenclator. Intrarea proprie din bara de sus exista de la
    // început, dar agentul lucrează în Vânzări, iar acolo n-o avea sub mână —
    // trebuia să iasă din zona lui ca s-o găsească. Acum stă lângă „Produse”:
    // te uiți în nomenclator, nu-l găsești, ceri prețul. Linkul se arată doar
    // cui are voie pe /rfq — `subnav` filtrează singur.
    ["/rfq", "Cereri de preț"],
    ["/calculator", "Calculator preț"],
    // Generatorul de cutii de carton (Vali, 02.12.2026): „vizibil la toți
    // agenții de vânzări". Stă sub /calculator, deci îl are cine are calculatorul.
    ["/calculator/generator-cutii", "Generator cutii"],
    // Prețurile de vânzare din ofertele furnizorilor (+25%), doar de citit și
    // de copiat în ofertă — cererea lui Vali, 29.10.2026. Vezi
    // modules/procurement.js, ADAOS_CATALOG.
    ["/crm/catalog-preturi", "Catalog prețuri"],
    ["/crm/leaduri", "Lead-uri"],
    ["/crm/concurenta", "Prețurile concurenței"],
    ["/crm/emailuri", "Emailurile clienților mei"],
    ["/crm/activitate", "Activitate & emailuri"],
    ["/taskuri", "Task-uri"],
  ];
  if (eAdmin) linkuri.push(["/alocari", "Alocări clienți"]);
  return subnav(linkuri, activ, user);
}

// Comenzile, ca drum întreg: cine le-a plasat, cine le verifică pe stoc,
// cine le produce și cine le facturează. Fiecare om vede în bara asta doar
// ce are voie să deschidă — `subnav` filtrează singur — deci agentul vede
// lista și comanda nouă, iar depozitul vede și coada lui.
function subnavComenzi(activ, user) {
  return subnav(
    [
      ["/comenzi", "Toate comenzile"],
      ["/comenzi/nou", "Comandă nouă"],
      // Proforma se emite din comandă, de agentul ei (Vali, 18.11.2026).
      ["/proforme/emite", "Emite proformă"],
      ["/proforme", "Proforme"],
      // Facturile făcute de agent din comenzile lui: ciornele care așteaptă
      // validarea financiarului și cele emise, de tipărit sau descărcat.
      ["/facturile-mele", "Facturile mele"],
      // Al doilea loc în care agentul dă de un produs pe care nu-l avem:
      // scrie comanda și linia nu are ce selecta. De-aia cererea de preț e și
      // aici, nu doar în Vânzări.
      ["/rfq", "Cereri de preț"],
      ["/depozit", "De verificat pe stoc"],
      ["/productie", "Comenzi de producție"],
      ["/depozit/aprovizionare", "De aprovizionat"],
      ["/facturi", "Facturare"],
      // Avizul pleacă împreună cu comanda (Vali, 03.11.2026: „pune linkul în
      // comenzi, ăla cu avize”). Îl vede doar cine are bifa „Avize”.
      ["/avize", "Avize"],
      // Comenzile zilnice Sameday: de aici le urcă Gabi, iar ERP-ul face din
      // ele comanda zilei. Îl vede cine are bifa raportului (sau Rapoartele).
      ["/rapoarte/comenzi-la-zi", "Comenzi Sameday"],
    ],
    activ,
    user
  );
}

// Depozitul: ce e pe stoc, ce a comandat lumea și ce cumpărăm.
function subnavDepozit(activ, user) {
  return subnav(
    [
      ["/depozit/de-livrat", "De livrat"],
      ["/depozit", "Comenzi deschise"],
      ["/depozit/receptie", "Recepție marfă"],
      ["/stocuri", "Stocuri & inventar"],
      ["/depozit/inventar", "Inventar fizic"],
      ["/stocuri/ct-park", "Depozit CT-Park"],
      ["/depozit/schimba-cod", "Schimbă codul mărfii"],
      ["/depozit/neconforma", "Marfă neconformă"],
      // Avizele ies din depozit (la livrarea pe comandă), deci se găsesc și
      // de aici — dar numai cine are bifa „Avize” vede linkul.
      ["/avize", "Avize"],
      ["/depozit/aprovizionare", "De aprovizionat"],
      ["/depozit/forecast", "Forecast aprovizionări"],
      ["/depozite", "Locații"],
      ["/facturi/achizitii", "Achiziții"],
    ],
    activ,
    user
  );
}

// Cum se fabrică: drumul prin utilaje, regulile de alocare, cilindrii.
function subnavFluxuri(activ, user) {
  return subnav(
    [
      ["/fluxuri", "Fluxuri tehnologice"],
      ["/fluxuri/reguli", "Reguli de alocare"],
      ["/fluxuri/produse", "Formate și norme"],
      ["/fluxuri/cilindri", "Cilindri flexo"],
      ["/fluxuri/formule", "Formule și necunoscute"],
      ["/productie/utilaje", "Utilaje"],
    ],
    activ,
    user
  );
}

// Transportul: coada de curse, cine le duce, cu ce tarife, și la câți km.
function subnavLogistica(activ, user) {
  return subnav(
    [
      ["/logistica", "Curse"],
      ["/logistica/transportatori", "Transportatori & mașini"],
      ["/logistica/distante", "Distanțe"],
    ],
    activ,
    user
  );
}

// Banii și oamenii, la un loc: sunt aceleași mâini care se ocupă de ele.
function subnavFinanciar(activ, user) {
  return subnav(
    [
      ["/financiar", "Sumar"],
      ["/financiar/note-contabile", "Note contabile"],
      ["/banca", "Bancă"],
      ["/financiar/extrase", "Extrase"],
      ["/facturi", "Facturare"],
      ["/avize", "Avize"],
      ["/financiar/factoring", "Factoring"],
      ["/produse", "Produse"],
      ["/parteneri", "Parteneri"],
      ["/angajati", "Angajați"],
      ["/angajati/organigrama", "Organigramă"],
      ["/achizitii-admin", "Cereri administrative"],
      ["/salarii", "Salarizare"],
      ["/costuri", "Cost company"],
      ["/costuri/decont", "Decont agenți"],
      ["/import", "Import date"],
    ],
    activ,
    user
  );
}

// Subnavigația potrivită zonei, ca paginile vechi să n-o ceară fiecare.
// Management: tabloul de bord, rapoartele, configurarile si administrarea.
// Fiecare link se arata doar daca omul are voie la el — subnav() filtreaza.
function subnavManagement(activ, user) {
  return subnav(
    [
      ["/", "Dashboard"],
      ["/rapoarte", "Rapoarte"],
      ["/email", "Email"],
      ["/dezvoltare", "Dezvoltare"],
      ["/configurari/date", "Configurări"],
      ["/admin/utilizatori", "Utilizatori"],
      ["/admin/date", "Verificări date"],
      ["/admin/sincronizare", "Agendă și știri"],
      ["/admin/backup", "Backup"],
      ["/alocari", "Alocări clienți"],
    ],
    activ,
    user
  );
}

// Marketing: oamenii si ce le trimitem.
function subnavMarketing(activ, user) {
  return subnav(
    [
      ["/marketing/contacte", "Contacte"],
      ["/marketing/aniversari", "Aniversări"],
      ["/marketing/emailuri", "Emailuri trimise"],
    ],
    activ,
    user
  );
}

// Achizițiile, ca drum întreg: ce ne-au ofertat, ce am comandat efectiv, la
// ce preț am mai cumpărat și ce cere depozitul.
function subnavProcurement(activ, user) {
  return subnav(
    [
      ["/procurement", "Oferte furnizori"],
      ["/procurement/comenzi", "Comenzi furnizori"],
      // Ce e de comandat ca să fie mereu stoc (Vali, 11.11.2026): istoricul de
      // vânzări, comenzile în curs și rețetele (lib/forecast-aprovizionare.js).
      ["/procurement/forecast", "Forecast de comandat"],
      ["/procurement/comenzi/preturi", "Istoric prețuri"],
      ["/procurement/verificare-cost", "Verificare cost achiziție"],
      ["/procurement/pret-intrare", "Preț de intrare"],
      ["/procurement/articole", "Articole & categorii"],
      // Coada de curățenie: produsele pe care agenții le-au scris direct pe
      // comandă, fără cod și fără preț de achiziție. Stă la achiziții fiindcă
      // ele le pot duce la capăt. Dacă pagina e goală, nu e nimic de făcut.
      ["/produse/provizorii", "Produse de verificat"],
      ["/rfq", "Cereri de preț"],
      ["/depozit/aprovizionare", "De aprovizionat"],
      ["/facturi/achizitii", "Facturi de achiziție"],
      ["/achizitii-admin", "Cereri administrative"],
    ],
    activ,
    user
  );
}

function subnavPentru(activ, user) {
  const z = sectiune(activ);
  if (z === "/comenzi") return subnavComenzi(activ, user);
  if (z === "/procurement") return subnavProcurement(activ, user);
  if (z === "/crm") return subnavCrm(activ, user);
  if (z === "/depozit") return subnavDepozit(activ, user);
  if (z === "/financiar" || z === "/produse") return subnavFinanciar(activ, user);
  // Generatorul de etichete are zona lui (bifa „Etichete produs”), dar stă în
  // aceeași subnavigație; cine are doar bifa vede din ea doar generatorul.
  if (z === "/productie" || z === "/productie/etichete") return subnavProductie(activ, user);
  if (z === "/logistica") return subnavLogistica(activ, user);
  if (z === "/fluxuri") return subnavFluxuri(activ, user);
  if (z === "/marketing") return subnavMarketing(activ, user);
  // Cele patru zone de management impart aceeasi subnavigatie.
  if (
    z === "/" || z === "/rapoarte" || z === "/configurari" || z === "/admin/utilizatori" ||
    z === "/email" || z === "/dezvoltare"
  ) {
    return subnavManagement(activ, user);
  }
  return "";
}

// Producția: comenzile ei, cererile venite din depozit și materia primă
// pe care o cere înapoi de la depozit.
function subnavProductie(activ, user) {
  return subnav(
    [
      ["/productie", "Comenzi în lucru"],
      ["/productie/etape", "Etape (monitor)"],
      ["/productie/planificare", "Planificare"],
      ["/productie/utilaje", "Utilaje"],
      ["/productie/resurse", "Resurse"],
      ["/productie/program", "Program"],
      ["/productie/retete", "Rețete"],
      ["/fluxuri", "Fluxuri"],
      ["/productie/cereri", "Cereri din depozit"],
      ["/productie/materie", "Materie primă"],
      ["/productie/etichete", "Etichete produs"],
    ],
    activ,
    user
  );
}

// Administrare: ce ține de aplicație, nu de business.
function subnavAdmin(activ, user) {
  return subnav(
    [
      ["/admin/utilizatori", "Utilizatori"],
      ["/admin/date", "Verificări date"],
      ["/admin/sincronizare", "Agendă și știri"],
      ["/admin/backup", "Backup"],
      ["/alocari", "Alocări clienți"],
    ],
    activ,
    user
  );
}

// Un link către o pagină la care utilizatorul primește 403 nu e navigație, e
// o capcană. Așa că subnavigația arată doar ce poate deschide omul.
function subnav(linkuri, activ, user) {
  const permise = user ? linkuri.filter(([h]) => poateAccesa(user, h)) : linkuri;
  if (!permise.length) return "";
  return `<div class="subnav">${permise
    .map(([h, t]) => `<a href="${h}" class="subnav-link${activ === h ? " activ" : ""}">${esc(t)}</a>`)
    .join("")}</div>`;
}

// Poza de profil. Când omul n-a urcat una, colțul din dreapta sus nu rămâne
// gol și nici nu arată un pătrat cenușiu: arată o caricatură cu un semn de
// plus, adică un buton care spune singur ce vrea de la tine. Poza e ținută în
// baza de date ca data-URI (utilizatori.poza), micșorată în browser înainte
// de trimitere, deci nu avem nevoie de un director de fișiere pe disc — pe
// Render discul e efemer și pozele ar dispărea la fiecare redeploy.
const CARICATURA = `<svg viewBox="0 0 36 36" width="30" height="30" aria-hidden="true">
  <circle cx="18" cy="18" r="17" fill="#e8edf3"/>
  <circle cx="18" cy="14" r="6" fill="#b6c3d2"/>
  <path d="M6.5 31c1.8-6 6.2-9 11.5-9s9.7 3 11.5 9" fill="#b6c3d2"/>
  <circle cx="15.6" cy="13.4" r="1.1" fill="#fff"/>
  <circle cx="20.4" cy="13.4" r="1.1" fill="#fff"/>
  <path d="M15.2 16.6c1.6 1.3 4 1.3 5.6 0" stroke="#fff" stroke-width="1.2" fill="none" stroke-linecap="round"/>
</svg>`;

// Aceeași bulină se folosește și în pagina de profil, de aceea e exportată.
function avatar(user, marime) {
  const px = marime || 30;
  if (user && user.poza) {
    return `<img src="${esc(user.poza)}" alt="${esc(user.nume || "")}" class="avatar" style="width:${px}px;height:${px}px">`;
  }
  return `<span class="avatar avatar-gol" style="width:${px}px;height:${px}px">${CARICATURA}<span class="avatar-plus">+</span></span>`;
}

// Capul care face ERP-ul instalabil pe telefon.
//
// Nu e o a doua aplicație: e tot ERP-ul ăsta, doar că Android și iPhone îl pot
// pune cu iconiță pe ecran și îl deschid pe tot ecranul, fără bara de browser.
// De-aia nu se dublează nimic — ce schimbăm aici se vede și pe telefon în
// aceeași clipă. Service worker-ul (public/sw.js) NU ține nicio pagină în
// buzunar, doar foaia de stil și iconițele; motivul e scris acolo.
//
// Înregistrarea se face după „load”, ca să nu întârzie prima deschidere, și e
// învelită în try: un browser fără service worker (sau cu el oprit din
// setări) trebuie să arate ERP-ul la fel, nu o eroare.
function capPwa() {
  return `<meta name="theme-color" content="#2f5d9c">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="ERP CM">
<script>
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    try { navigator.serviceWorker.register("/sw.js"); } catch (e) {}
  });
}
</script>`;
}

// Butoanele din bara de sus pe care le vede omul, fiecare cu adresa la care
// îl duce. De obicei adresa e cea scrisă în NAV; cine n-are toată zona, dar
// are una dintre paginile din „altfel", primește butonul spre pagina aia.
function navPentru(user) {
  return NAV.map((item) => {
    if (!user) return item; // ecranul de login n-are user — nu ar trebui să apară oricum
    // „doarAdmin” a devenit o simplă etichetă: cine vede ce se decide dintr-un
    // singur loc, din secțiunile bifate pe om (vezi lib/auth).
    if (item.zone) return item.zone.some((z) => poateAccesa(user, z)) ? item : null;
    if (poateAccesa(user, item.zona || item.href)) return item;
    const alta = (item.altfel || []).find((h) => poateAccesa(user, h));
    return alta ? Object.assign({}, item, { href: alta }) : null;
  }).filter(Boolean);
}

function layout({ title, active, body, flash, user }) {
  const navItems = navPentru(user);
  const zonaActiva = sectiune(active);
  const navHtml = navItems
    .map((item) => {
      const activa = item.zone
        ? item.zone.concat(item.evidentiaza || []).includes(zonaActiva)
        : [item.zona || item.href].concat(item.evidentiaza || []).includes(zonaActiva);
      return `<a href="${item.href}" class="navlink${activa ? " active" : ""}">${esc(item.label)}</a>`;
    })
    .join("");

  // Dacă pagina nu și-a pus singură subnavigația, i-o punem noi.
  const corpBrut = String(body || "").includes('class="subnav"') ? body : subnavPentru(active, user) + body;
  const corp = dateleInText(corpBrut);

  // Link-ul de ajutor: duce în capitolul de ghid al secțiunii în care se află
  // omul. Îl calculăm aici, o singură dată, ca fiecare pagină să-l aibă fără să
  // știe de el. Pe paginile ghidului însuși n-are rost.
  const ajutorHtml = String(active || "").startsWith("/ghid")
    ? ""
    : `<a class="ajutor-link" href="/ghid/${ghidPentru(zonaActiva)}" title="Cum se folosește secțiunea asta">
        <span class="ajutor-semn">?</span> Cum se folosește
      </a>`;

  // „Scanează": pagina cu câmpul de cod și camera telefonului. Cu cititorul de
  // coduri nu e nevoie de ea — se scanează de oriunde (scriptScaner).
  const userBoxHtml = user
    ? `<div class="userbox">
        <a href="/scan" class="userbox-scan" title="Scanează un cod de bare: produs, comandă, aviz, palet, AWB"
           style="text-decoration:none;color:var(--text);border:1px solid var(--border,#d0d5dd);border-radius:6px;padding:3px 9px">Scanează</a>
        <a href="/notificari/mesaj" class="userbox-mesaj" data-trimite-mesaj-buton title="Trimite un mesaj unui coleg, mai multora sau tuturor"
           style="text-decoration:none;color:var(--text);border:1px solid var(--border,#d0d5dd);border-radius:6px;padding:3px 9px;white-space:nowrap">Trimite mesaj</a>
        <a href="/pontaj" class="userbox-pontaj" title="Pontaj și concedii: se completează zilnic, pentru ziua următoare"
           style="text-decoration:none;color:var(--text);border:1px solid var(--border,#d0d5dd);border-radius:6px;padding:3px 9px;white-space:nowrap">Pontaj<span data-pontaj-semn title="Ziua următoare nu e completată" style="display:none;background:#b42318;color:#fff;border-radius:9px;font-size:11px;font-weight:600;line-height:18px;min-width:18px;padding:0 5px;text-align:center;margin-left:5px">!</span></a>
        <a href="/notificari" class="userbox-notificari" data-notificari title="Notificările tale: validări, aprobări, schimbări de status"
           style="text-decoration:none;color:var(--text);border:1px solid var(--border,#d0d5dd);border-radius:6px;padding:3px 9px;white-space:nowrap">Notificări<span data-notificari-cate></span></a>
        <a href="/profil" class="userbox-poza" title="${user.poza ? "Profilul meu" : "Urcă-ți o poză de profil"}">${avatar(user, 30)}</a>
        <a href="/profil" class="userbox-nume">${esc(user.nume)} <span class="userbox-rol">(${esc(ROLURI[user.rol] || user.rol)})</span></a>
        <form method="post" action="/logout" class="inline-form"><button type="submit" class="link-btn">Ieșire</button></form>
      </div>`
    : "";

  return `<!doctype html>
<html lang="ro">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · ERP Cash Machine</title>
<link rel="stylesheet" href="/style.css">
${capPwa()}
</head>
<body>
<header class="topbar">
  <a class="brand" href="/">${require("./sigla").semn({ culoare: "#000", marime: 26, atribute: 'class="brand-semn" style="align-self:center;flex:none;display:block"' })}<span class="brand-erp">ERP</span> <span class="brand-firma">Cash Machine</span> <span class="brand-srl">SRL</span></a>
  <nav class="nav">${navHtml}</nav>
  ${userBoxHtml}
</header>
<main class="content">
${flash ? `<div class="flash">${esc(flash)}</div>` : ""}
<div class="titlu-rand"><h1>${esc(title)}</h1>${ajutorHtml}</div>
${corp}
</main>
<footer class="footer">Acces pe bază de cont, cu roluri separate. Fiecare utilizator vede doar secțiunile permise rolului său.</footer>
${user ? require("./anunturi").inPagina() : ""}
${user ? require("./top-vanzari").inPagina() : ""}
<script>
// Sortare la click pe orice antet de tabel. Detectează automat numerele în
// format românesc ("1.234,56 lei"), datele (yyyy-mm-dd) și textul.
(function () {
  function valoare(td) {
    // O celulă poate conține o listă derulantă (ex. reprezentantul din
    // registrul de comenzi). Acolo textContent le-ar da pe TOATE opțiunile,
    // deci toate rândurile ar arăta la fel. Luăm doar ce e ales.
    var sel = td.querySelector && td.querySelector("select");
    var t = sel
      ? ((sel.options[sel.selectedIndex] || {}).text || "").trim()
      : (td.textContent || "").trim();
    if (!t || t === "—") return { n: null, t: "" };
    var d = t.match(/^(\\d{4})-(\\d{2})-(\\d{2})/);
    if (d) return { n: Date.parse(d[0]), t: t.toLowerCase() };
    var r = t.match(/^(\\d{2})\\.(\\d{2})\\.(\\d{4})/);
    if (r) return { n: Date.parse(r[3] + "-" + r[2] + "-" + r[1]), t: t.toLowerCase() };
    var curatat = t.replace(/lei|zile|%/g, "").trim();
    if (/^-?[\\d.,\\s]+$/.test(curatat) && /\\d/.test(curatat)) {
      var nr = parseFloat(curatat.replace(/\\./g, "").replace(/\\s/g, "").replace(",", "."));
      if (!isNaN(nr)) return { n: nr, t: t.toLowerCase() };
    }
    return { n: null, t: t.toLowerCase() };
  }
  document.addEventListener("click", function (ev) {
    var th = ev.target.closest("th.sortabil");
    if (!th) return;
    var tabel = th.closest("table");
    var thead = th.closest("thead") || th.closest("tr").parentNode;
    // La tabele cu antet pe două rânduri (balanța) sortăm doar dacă antetul e
    // pe ultimul rând de antet — altfel indexul coloanei n-ar corespunde.
    var randuriAntet = tabel.querySelectorAll("thead tr").length || 1;
    if (randuriAntet > 1 && th.parentNode !== tabel.querySelector("thead tr:last-child")) return;
    var idx = Array.prototype.indexOf.call(th.parentNode.children, th);
    var tbody = tabel.querySelector("tbody") || tabel;
    var randuri = Array.prototype.filter.call(tbody.querySelectorAll("tr"), function (r) {
      return r.querySelector("td") && !r.querySelector("td.empty");
    });
    if (randuri.length < 2) return;
    var directie = th.dataset.sort === "asc" ? -1 : 1;
    tabel.querySelectorAll("th.sortabil").forEach(function (x) { delete x.dataset.sort; x.classList.remove("sort-asc", "sort-desc"); });
    th.dataset.sort = directie === 1 ? "asc" : "desc";
    th.classList.add(directie === 1 ? "sort-asc" : "sort-desc");
    randuri.sort(function (a, b) {
      var va = valoare(a.children[idx] || {});
      var vb = valoare(b.children[idx] || {});
      if (va.n !== null && vb.n !== null) return (va.n - vb.n) * directie;
      if (va.n !== null) return -directie;
      if (vb.n !== null) return directie;
      return va.t.localeCompare(vb.t, "ro") * directie;
    });
    randuri.forEach(function (r) { tbody.appendChild(r); });
  });
})();

// Coloane: latime trasa cu mouse-ul, si ascuns/reafisat.
//
// De ce exista: la comenzile de productie sunt vreo cincisprezece coloane.
// Pe un ecran de laptop, denumirea produsului intra pe trei randuri si
// clientul se taie, iar omul care se uita la lista vrea de fapt patru
// coloane, nu toate. Pana acum singura solutie era sa dai zoom out pana nu
// se mai citea nimic.
//
// Ce se tine minte si unde: latimile si coloanele ascunse stau in
// localStorage, pe cheia tabelului. E o preferinta a OMULUI de la
// calculatorul ala, nu un setaj al firmei — doi oameni se pot uita la
// aceeasi lista cu coloane diferite, si asa si trebuie. De-aia nu merge in
// baza de date.
//
// localStorage poate lipsi sau arunca (fereastra privata, date de site
// blocate), deci fiecare citire si scriere e in try/catch si tabelul merge
// normal si fara el — doar ca uita setarile la reincarcare.
(function () {
  function citeste(cheie) {
    try { return JSON.parse(localStorage.getItem(cheie) || "{}") || {}; } catch (e) { return {}; }
  }
  function scrie(cheie, val) {
    try { localStorage.setItem(cheie, JSON.stringify(val)); } catch (e) { /* fereastra privata */ }
  }

  function porneste(tabel) {
    var cheie = "tabel:" + tabel.dataset.tabel;
    var stare = citeste(cheie);
    if (!stare.latimi) stare.latimi = {};
    if (!stare.ascunse) stare.ascunse = [];
    var capete = Array.prototype.slice.call(tabel.querySelectorAll("thead tr:last-child th"));
    var panou = document.querySelector('[data-coloane-pentru="' + tabel.dataset.tabel + '"]');

    // Textul care nu mai incape dupa ce s-a ingustat coloana: se taie cu trei
    // puncte si se pune intreg in „title”, deci se vede la mouseover. Pana
    // acum se taia pur si simplu, si nu mai aveai cum sa-l citesti fara sa
    // largesti coloana la loc. Vali, 26.10.2026.
    //
    // Se pune title DOAR unde chiar e taiat, si se scoate cand nu mai e:
    // altfel ar aparea o eticheta galbena peste fiecare celula din tabel.
    function taieSiArata() {
      tabel.querySelectorAll("tbody td").forEach(function (td) {
        if (td.classList.contains("empty") || td.style.display === "none") return;
        // Celulele cu butoane, liste sau legaturi se lasa in pace: acolo
        // „title” ar acoperi ce spune deja butonul.
        if (td.querySelector("select, button, input")) return;
        var taiat = td.scrollWidth > td.clientWidth + 1;
        if (taiat) {
          td.style.overflow = "hidden";
          td.style.textOverflow = "ellipsis";
          if (!td.title) td.title = (td.textContent || "").trim();
        } else if (td.dataset.titlu !== "al-meu") {
          // Nu stergem un title pus de pagina (produs, caracteristici): acolo
          // textul intreg e util si cand incape.
          if (td.title && td.title === (td.textContent || "").trim()) td.removeAttribute("title");
        }
      });
    }

    function aplica() {
      capete.forEach(function (th, i) {
        var ascuns = stare.ascunse.indexOf(i) !== -1;
        th.style.display = ascuns ? "none" : "";
        var lat = stare.latimi[i];
        th.style.width = lat ? lat + "px" : "";
        tabel.querySelectorAll("tbody tr, tfoot tr").forEach(function (tr) {
          var td = tr.children[i];
          // Randul "Niciun rand inca" are un singur td cu colspan: nu se atinge.
          if (td && !td.classList.contains("empty")) td.style.display = ascuns ? "none" : "";
        });
      });
      // Cu latimi fixate, textul care nu incape se taie in loc sa impinga
      // coloana. Asta e si ideea: omul alege ce vrea sa vada intreg.
      tabel.style.tableLayout = Object.keys(stare.latimi).length ? "fixed" : "";
      taieSiArata();
      if (panou) {
        var n = stare.ascunse.length;
        var buton = panou.querySelector("summary");
        if (buton) buton.textContent = n ? "Coloane (" + n + " ascunse)" : "Coloane";
      }
    }

    // --- bifele de ascuns/aratat -------------------------------------------
    if (panou && !panou.dataset.gata) {
      panou.dataset.gata = "1";
      var lista = panou.querySelector("[data-lista]");
      capete.forEach(function (th, i) {
        var nume = (th.textContent || "").trim() || "coloana " + (i + 1);
        var et = document.createElement("label");
        et.style.cssText = "display:flex;gap:6px;align-items:center;font-size:13px;padding:2px 0";
        var bifa = document.createElement("input");
        bifa.type = "checkbox";
        bifa.checked = stare.ascunse.indexOf(i) === -1;
        bifa.addEventListener("change", function () {
          var k = stare.ascunse.indexOf(i);
          if (bifa.checked) { if (k !== -1) stare.ascunse.splice(k, 1); }
          else if (k === -1) stare.ascunse.push(i);
          scrie(cheie, stare);
          aplica();
        });
        et.appendChild(bifa);
        et.appendChild(document.createTextNode(nume));
        lista.appendChild(et);
      });
      var reset = panou.querySelector("[data-reset]");
      if (reset) {
        reset.addEventListener("click", function (ev) {
          ev.preventDefault();
          stare = { latimi: {}, ascunse: [] };
          scrie(cheie, stare);
          lista.querySelectorAll("input[type=checkbox]").forEach(function (b) { b.checked = true; });
          aplica();
        });
      }
    }

    // --- tragerea de margine ------------------------------------------------
    capete.forEach(function (th, i) {
      if (th.querySelector(".grip")) return;
      // „position: sticky” din CSS tine capul de tabel pe ecran cand derulezi
      // in jos. Scriind „relative” peste el, capul pleaca in sus odata cu
      // randurile si nu mai stii ce coloana citesti — exact asta a reclamat
      // Vali pe 26.10.2026. Un element sticky e si el bloc de referinta pentru
      // copiii pozitionati absolut, deci manerul sta la fel de bine fara sa-l
      // schimbam. Punem „relative” doar daca th-ul chiar n-are nicio pozitie.
      if (getComputedStyle(th).position === "static") th.style.position = "relative";
      var grip = document.createElement("span");
      grip.className = "grip";
      grip.style.cssText =
        "position:absolute;top:0;right:0;width:7px;height:100%;cursor:col-resize;user-select:none;z-index:2";
      grip.title = "Trage ca să schimbi lățimea";
      // Fara asta, o tragere scurta ajunge la ascultatorul de sortare de mai
      // sus si tabelul se reordoneaza cand voiai doar sa ingustezi o coloana.
      grip.addEventListener("click", function (ev) { ev.stopPropagation(); ev.preventDefault(); });
      grip.addEventListener("mousedown", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var x0 = ev.clientX;
        var w0 = th.getBoundingClientRect().width;
        // Fixam latimile tuturor coloanelor la valorile lor de acum, o
        // singura data. Altfel, cu table-layout:fixed, cele fara latime
        // scrisa sar la o alta marime in momentul tragerii.
        capete.forEach(function (alt, j) {
          if (stare.ascunse.indexOf(j) === -1 && !stare.latimi[j]) {
            stare.latimi[j] = Math.round(alt.getBoundingClientRect().width);
          }
        });
        function misca(e2) {
          var w = Math.max(40, Math.round(w0 + (e2.clientX - x0)));
          stare.latimi[i] = w;
          th.style.width = w + "px";
          tabel.style.tableLayout = "fixed";
        }
        function gata() {
          document.removeEventListener("mousemove", misca);
          document.removeEventListener("mouseup", gata);
          document.body.style.cursor = "";
          scrie(cheie, stare);
          aplica();
        }
        document.body.style.cursor = "col-resize";
        document.addEventListener("mousemove", misca);
        document.addEventListener("mouseup", gata);
      });
      th.appendChild(grip);
    });

    aplica();
  }

  document.querySelectorAll("table.table[data-tabel]").forEach(porneste);
})();

// A doua bara de scroll, lipita de marginea de jos a ferestrei.
//
// Problema, pe scurt: registrul de comenzi are 18 coloane si 400 de randuri.
// Bara de scroll orizontala a containerului sta sub tabel, deci ca sa te duci
// la dreapta trebuia sa derulezi pana la capatul de jos al paginii, sa tragi
// de bara, si sa urci inapoi. Acum e o a doua bara, identica si
// sincronizata, care sta lipita de jos cat timp tabelul e pe ecran.
//
// Nu inlocuieste bara originala — o dubleaza. Daca scriptul nu ruleaza din
// orice motiv, tabelul se deruleaza exact ca inainte.
(function () {
  document.querySelectorAll(".tabel-lat").forEach(function (cutie) {
    const tabel = cutie.querySelector("table");
    if (!tabel) return;

    // Daca tabelul incape pe ecran, nu are rost nicio bara in plus.
    function laTa() { return tabel.scrollWidth > cutie.clientWidth + 2; }

    const bara = document.createElement("div");
    bara.className = "scroll-lipit";
    const umplutura = document.createElement("div");
    bara.appendChild(umplutura);
    cutie.insertAdjacentElement("afterend", bara);

    let dinBara = false;
    let dinCutie = false;
    bara.addEventListener("scroll", function () {
      if (dinCutie) return;
      dinBara = true;
      cutie.scrollLeft = bara.scrollLeft;
      dinBara = false;
    });
    cutie.addEventListener("scroll", function () {
      if (dinBara) return;
      dinCutie = true;
      bara.scrollLeft = cutie.scrollLeft;
      dinCutie = false;
    });

    function masoara() {
      umplutura.style.width = tabel.scrollWidth + "px";
      const trebuie = laTa();
      bara.style.display = trebuie ? "" : "none";
      bara.scrollLeft = cutie.scrollLeft;
    }
    masoara();
    window.addEventListener("resize", masoara);
    // Coloanele se pot ascunde si redimensiona din panoul „Coloane”, iar
    // atunci latimea tabelului se schimba sub bara. ResizeObserver prinde si
    // asta, si orice altceva misca tabelul.
    if (window.ResizeObserver) new ResizeObserver(masoara).observe(tabel);

    // Shift+rotita deruleaza orizontal, ca in Excel. Se face oriunde in
    // tabel, deci nu mai trebuie nimerita bara deloc.
    cutie.addEventListener(
      "wheel",
      function (ev) {
        if (!ev.shiftKey || !laTa()) return;
        const delta = ev.deltaY || ev.deltaX;
        if (!delta) return;
        ev.preventDefault();
        cutie.scrollLeft += delta;
      },
      { passive: false }
    );
  });
})();
</script>
${user ? scriptScaner() : ""}
${user ? require("./vorbe").script() : ""}
${corp.includes('data-filtre="') ? scriptFiltre() : ""}
${corp.includes("data-cautabil") ? require("./select-cautare").script() : ""}
</body>
</html>`;
}

function table(headers, rows, opts) {
  // Toate antetele sunt sortabile la click (scriptul global din layout).
  // Un antet care începe cu "<" e HTML intenționat (ex: checkbox-ul de
  // „selectează tot” din Producție) — se redă ca atare și nu e sortabil.
  const thead = `<tr>${headers
    .map((h) => (String(h).startsWith("<") ? `<th>${h}</th>` : `<th class="sortabil" title="Click pentru sortare">${esc(h)}</th>`))
    .join("")}</tr>`;
  const tbody = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
    .join("");
  // Rând de total opțional (opts.total = listă de celule, deja formatate).
  const tfoot =
    opts && Array.isArray(opts.total) && rows.length
      ? `<tfoot><tr style="font-weight:600;background:var(--bg-subtle,#f6f7f9);border-top:2px solid var(--border)">${opts.total
          .map((cell) => `<td>${cell}</td>`)
          .join("")}</tr></tfoot>`
      : "";
  // opts.coloane = o cheie scurtă (ex. "comenzi-productie"). Când e dată,
  // tabelul primește coloane care se pot trage de margine și ascunde, iar
  // alegerea omului se ține minte în browserul lui (vezi scriptul din layout).
  // Se pune doar pe tabelele lungi, unde chiar e o problemă — nu peste tot.
  const cheie = opts && opts.coloane ? String(opts.coloane).replace(/[^\w-]/g, "") : null;
  // opts.filtre = o cheie scurtă (ex. "comenzi"). Capul tabelului primește
  // filtre ca în Excel (lib/filtre-tabel.js), iar deasupra lui stă bara cu
  // câte rânduri se văd și totalul lor.
  const cheieFiltre = opts && opts.filtre ? String(opts.filtre).replace(/[^\w-]/g, "") : null;
  const tabelSimplu = `<table class="table"${cheie ? ` data-tabel="${cheie}"` : ""}${cheieFiltre ? ` data-filtre="${cheieFiltre}"` : ""}${cheieFiltre && opts.cauta ? " data-cauta" : ""}><thead>${thead}</thead><tbody>${tbody || `<tr><td colspan="${headers.length}" class="empty">Niciun rând încă.</td></tr>`}</tbody>${tfoot}</table>`;
  const tabel = cheieFiltre ? baraFiltre(cheieFiltre) + tabelSimplu : tabelSimplu;
  if (!cheie) return tabel;
  return `
    <details class="coloane-panou" data-coloane-pentru="${cheie}" style="margin:0 0 8px">
      <summary style="cursor:pointer;font-size:13px;color:var(--text-muted);display:inline-block">Coloane</summary>
      <div class="detail-box" style="margin-top:6px;max-width:520px">
        <p style="margin:0 0 8px;font-size:12px;color:var(--text-muted)">
          Debifează ce nu te interesează, sau trage de marginea din dreapta a unui cap de coloană ca să-i schimbi
          lățimea. Se ține minte pe calculatorul tău — colegul tău poate avea alte coloane.
        </p>
        <div data-lista style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:2px 14px"></div>
        <p style="margin:10px 0 0"><a href="#" data-reset style="font-size:12px">Înapoi la toate coloanele</a></p>
      </div>
    </details>
    ${tabel}`;
}

// Denumirea lungă într-un tabel care nu rupe rândurile (.tabel-scroll).
//
// Vali, 11.11.2026, cu poza din Stoc la zi: „când denumirea e așa mare te rog
// să o faci pe 2-3 rânduri, că se extinde prea mult coloana și nu mai încap
// toate". O pungă de curier cu denumirea de 170 de litere stătea pe un singur
// rând și lățea coloana cât ecranul; restul coloanelor ieșeau din el.
//
// Cutia e cât textul, dar cel mult NUME_LAT: numele obișnuite (până pe la 60
// de litere) rămân pe un rând, cele lungi se rup pe două-trei. Lățimea e în
// „em", deci ține pasul cu mărimea literei; pe telefon nu trece de 70% din
// ecran. Nu se taie nimic din denumire: la pungi, tocmai sfârșitul ei
// (dimensiunea) le deosebește.
//
// De ce 32: măsurat în Chromium, la litera de 14px a tabelelor, cu cele trei
// pungi din poză (1.180 px pe un rând cu lățimile Arial, 1.224 cu Inter).
// Sub 30em, cea mai lungă trece pe al patrulea rând; de la 32em în sus,
// numele de 60 de litere rămân pe un rând. Mai lat de atât nu câștigă nimic
// și ia loc celorlalte coloane.
const NUME_LAT = "32em";
function numeLung(html) {
  return `<strong class="nume-lung" style="display:block;width:max-content;max-width:min(${NUME_LAT},70vw);white-space:normal;overflow-wrap:anywhere">${html}</strong>`;
}

function actionLinks(links) {
  return `<div class="actions">${links
    .map((l) =>
      l.method === "post"
        ? `<form method="post" action="${l.href}" onsubmit="return confirm('${esc(l.confirm || "Sigur?")}')" class="inline-form"><button type="submit" class="link-btn ${l.danger ? "danger" : ""}">${esc(l.label)}</button></form>`
        : `<a href="${l.href}" class="link-btn">${esc(l.label)}</a>`
    )
    .join("")}</div>`;
}

module.exports = { capPwa, esc, money, pretLei, cantitate, unitate, despartCantitate, randuriClienti, cautaClient, cautaClientScript, selectorCalculator, dataRo, dateleInText, avatar, layout, table, numeLung, NUME_LAT, actionLinks, subnavCrm, subnavComenzi, subnavDepozit, subnavFinanciar, subnavProductie, subnavProcurement, subnavLogistica, subnavFluxuri, subnavAdmin, subnavPentru, sectiune, NAV, navPentru };
