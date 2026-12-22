"use strict";
// Listă derulantă în care se poate scrie: se filtrează pe măsură ce scrii.
//
// CEREREA LUI VALI, 16.12.2026, cu poza listei „Adaugă componentă" din rețeta
// unui produs (mii de produse, alfabetic): „Aici să poți scrie și să se
// filtreze pe măsură ce scrii."
//
// Un <select> nativ sare doar după primele litere scrise repede; „QE1FBN" din
// mijlocul denumirii nu-l găsește niciodată. Aici, oricărui
// <select data-cautabil> i se pune deasupra o căsuță:
//   • scrii și rămân doar opțiunile care conțin TOATE cuvintele scrise,
//     oriunde în text (cod sau denumire), fără diacritice și litere mari;
//   • lista se deschide sub căsuță cu ce s-a găsit și prima potrivire e deja
//     aleasă — Enter o păstrează, săgețile se mută, clicul alege;
//   • căsuța goală = lista întreagă, ca înainte.
// Ce se trimite e tot valoarea din <select>: formularul și serverul nu știu
// nimic de căsuță. Fără JavaScript rămâne lista obișnuită.
//
// Scriptul e o funcție adevărată, trimisă cu toString() (ca lib/filtre-tabel.js),
// ca expresiile regulate să nu trebuiască scăpate de două ori.

function selectCautare() {
  function fara(s) {
    return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  }
  function porneste(sel) {
    if (sel.__cautabil) return;
    sel.__cautabil = true;
    var optiuni = Array.prototype.slice.call(sel.options);
    var texte = optiuni.map(function (o) { return fara(o.text + " " + o.value); });
    var caseta = document.createElement("input");
    caseta.type = "search";
    caseta.className = "select-cauta";
    caseta.autocomplete = "off";
    caseta.placeholder = sel.getAttribute("data-cautabil") || "Scrie ca să cauți (cod sau denumire)…";
    caseta.setAttribute("aria-label", "caută în listă");
    var nota = document.createElement("div");
    nota.className = "select-cauta-nota";
    sel.parentNode.insertBefore(caseta, sel);
    sel.parentNode.insertBefore(nota, sel.nextSibling);
    // Denumirea întreagă a opțiunii alese, pe mai multe rânduri (Vali,
    // 22.12.2026: „să se vadă toată denumirea"): lista o taie la lățimea ei.
    var intreg = document.createElement("div");
    intreg.className = "select-cauta-intreg";
    sel.parentNode.insertBefore(intreg, nota);
    function arataIntreg() {
      var o = sel.options[sel.selectedIndex];
      intreg.textContent = o && o.value !== "" && !o.hidden ? o.text : "";
    }
    sel.addEventListener("change", arataIntreg);

    function vazute() { return optiuni.filter(function (o) { return !o.hidden; }); }
    function deschide(n) { sel.size = Math.max(2, Math.min(10, n)); sel.classList.add("select-deschis"); }
    function inchide() { sel.size = 0; sel.removeAttribute("size"); sel.classList.remove("select-deschis"); }
    function filtreaza() {
      var cuvinte = fara(caseta.value).split(" ").filter(Boolean);
      var gasite = 0, prima = null;
      optiuni.forEach(function (o, i) {
        var ok = !cuvinte.length || cuvinte.every(function (c) { return texte[i].indexOf(c) !== -1; });
        o.hidden = !ok;
        o.style.display = ok ? "" : "none";
        if (ok) { gasite++; if (!prima && o.value !== "") prima = o; }
      });
      if (!cuvinte.length) { inchide(); nota.textContent = ""; arataIntreg(); return; }
      if (prima) prima.selected = true;
      arataIntreg();
      if (gasite) deschide(gasite); else inchide();
      nota.textContent = gasite ? (gasite === 1 ? "o potrivire" : gasite + " potriviri") : "nimic găsit — scrie altfel";
    }
    function alege() {
      var o = sel.options[sel.selectedIndex];
      if (o && !o.hidden) caseta.value = o.text;
      optiuni.forEach(function (x) { x.hidden = false; x.style.display = ""; });
      inchide();
      nota.textContent = "";
      arataIntreg();
    }
    function muta(pas) {
      var v = vazute();
      if (!v.length) return;
      var i = v.indexOf(sel.options[sel.selectedIndex]);
      var j = Math.max(0, Math.min(v.length - 1, (i < 0 ? -1 : i) + pas));
      v[j].selected = true;
      arataIntreg();
    }
    caseta.addEventListener("input", filtreaza);
    caseta.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowDown") { ev.preventDefault(); muta(1); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); muta(-1); }
      else if (ev.key === "Enter" && sel.classList.contains("select-deschis")) { ev.preventDefault(); alege(); }
      else if (ev.key === "Escape") { caseta.value = ""; filtreaza(); }
    });
    sel.addEventListener("click", function () { if (sel.classList.contains("select-deschis")) alege(); });
    sel.addEventListener("keydown", function (ev) { if (ev.key === "Enter" && sel.classList.contains("select-deschis")) { ev.preventDefault(); alege(); } });
    // La trimitere, filtrul nu trebuie să lase ascunsă opțiunea aleasă.
    if (sel.form) sel.form.addEventListener("submit", function () { optiuni.forEach(function (x) { x.hidden = false; }); });
  }
  document.querySelectorAll("select[data-cautabil]").forEach(porneste);
}

const STIL = `<style>
.select-cauta { display:block; width:100%; box-sizing:border-box; margin:0 0 4px; }
.select-cauta-nota { font-size:12px; color:var(--text-muted); min-height:0; }
select.select-deschis { height:auto; padding:2px; width:max-content; min-width:100%; max-width:min(1200px, 94vw); position:relative; z-index:5; }
.select-cauta-intreg { font-size:13px; font-weight:600; white-space:normal; overflow-wrap:anywhere; margin:2px 0; }
select.select-deschis option { padding:3px 6px; }
</style>`;

function script() {
  return `${STIL}<script>(${selectCautare.toString()})();</script>`;
}

module.exports = { selectCautare, script, STIL };
