"use strict";
// TEXTUL DINTR-UN PDF, CU POZIȚIA LUI PE PAGINĂ — fără nicio bibliotecă din afară.
//
// De ce există: extrasul de cont BRD se poate exporta DOAR ca PDF (Vali, 15.12.2026: „fă să meargă și PDF la
// BRD, doar așa pot exporta"), iar serverul are doar `pg` și `xlsx`. Fișierul ăsta citește PDF-urile simple,
// făcute de programe (nu scanate): obiecte nearhivate (fără „object streams"), fluxuri FlateDecode, fonturi cu
// tabelă ToUnicode. Exact așa sunt extrasele BRD (PDFlib). Un PDF scanat, criptat sau cu obiecte arhivate nu
// se poate citi aici și funcția o spune, nu ghicește.
//
// Întoarce paginile, fiecare cu bucățile ei de text: { x, y, s } — x de la stânga, y de jos în sus, în puncte.
const zlib = require("zlib");

class PdfNecitit extends Error {}

function obiecte(buf) {
  const s = buf.toString("latin1");
  const ob = new Map();
  const re = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const nr = Number(m[1]);
    const inceput = m.index + m[0].length;
    const sfarsit = s.indexOf("endobj", inceput);
    if (sfarsit < 0) break;
    let corp = s.slice(inceput, sfarsit);
    let flux = null;
    const iFlux = corp.search(/stream\r?\n/);
    let dict = corp;
    if (iFlux >= 0) {
      dict = corp.slice(0, iFlux);
      const start = inceput + iFlux + corp.slice(iFlux).match(/stream\r?\n/)[0].length;
      const lung = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict); // „/Length 13 0 R" e o trimitere, nu lungimea 13 (nici 1)
      let stop = lung ? start + Number(lung[1]) : s.indexOf("endstream", start);
      if (!lung) { while (stop > start && /[\r\n]/.test(s[stop - 1])) stop--; }
      flux = buf.subarray(start, stop);
      // „endobj" poate apărea și în fluxul binar: obiectul se termină după fluxul lui.
      re.lastIndex = Math.max(re.lastIndex, stop);
    }
    // Ultima definiție a unui obiect e cea bună (PDF-urile actualizate le rescriu la coadă).
    ob.set(nr, { nr, dict, flux });
  }
  return ob;
}

function despacheteaza(o) {
  if (!o || !o.flux) return Buffer.alloc(0);
  if (/\/Filter\s*(\[\s*)?\/FlateDecode/.test(o.dict)) {
    try { return zlib.inflateSync(o.flux); } catch (e) {
      try { return zlib.inflateSync(o.flux, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch (e2) { return Buffer.alloc(0); }
    }
  }
  if (/\/Filter/.test(o.dict)) return Buffer.alloc(0); // alt filtru (imagine): nu e text
  return o.flux;
}

const ref = (text, cheie) => { const m = new RegExp("/" + cheie + "\\s+(\\d+)\\s+\\d+\\s+R").exec(text); return m ? Number(m[1]) : null; };
const refuri = (text) => [...String(text || "").matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));

// Dicționarul de după o cheie: fie scris pe loc (<< … >>, cu cele din interior), fie un alt obiect.
function subdict(ob, text, cheie) {
  const i = text.search(new RegExp("/" + cheie + "\\s*<<"));
  if (i >= 0) {
    let k = text.indexOf("<<", i), ad = 0;
    for (let j = k; j < text.length - 1; j++) {
      if (text[j] === "<" && text[j + 1] === "<") { ad++; j++; }
      else if (text[j] === ">" && text[j + 1] === ">") { ad--; j++; if (ad === 0) return text.slice(k + 2, j - 1); }
    }
    return text.slice(k + 2);
  }
  const r = ref(text, cheie);
  return r && ob.get(r) ? ob.get(r).dict : "";
}

// Tabela ToUnicode: codul din PDF -> litera.
function cmap(text) {
  const harta = new Map();
  const u16 = (hex) => { let o = ""; for (let i = 0; i + 3 < hex.length; i += 4) o += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16)); return o; };
  for (const b of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of b[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) harta.set(parseInt(m[1], 16), u16(m[2]));
  for (const b of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of b[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)/g)) {
      const a = parseInt(m[1], 16), z = parseInt(m[2], 16);
      if (m[3][0] === "[") {
        const d = [...m[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => u16(x[1]));
        for (let c = a; c <= z && c - a < d.length; c++) harta.set(c, d[c - a]);
      } else {
        const baza = m[3].slice(1, -1);
        const cap = baza.slice(0, -4), coada = parseInt(baza.slice(-4), 16);
        for (let c = a; c <= z && c - a < 65536; c++) harta.set(c, u16(cap) + String.fromCharCode(coada + (c - a)));
      }
    }
  }
  return harta;
}

// Fluxul de conținut, spart în bucăți: numere, nume, șiruri, tablouri și operatori.
function* bucati(s) {
  let i = 0;
  const n = s.length;
  const alb = (c) => c === " " || c === "\n" || c === "\r" || c === "\t" || c === "\f" || c === "\0";
  const sir = () => {
    let ad = 1, o = "";
    i++;
    while (i < n && ad > 0) {
      const c = s[i];
      if (c === "\\") {
        const d = s[i + 1];
        if (d >= "0" && d <= "7") { let oct = ""; let j = i + 1; while (j < n && oct.length < 3 && s[j] >= "0" && s[j] <= "7") oct += s[j++]; o += String.fromCharCode(parseInt(oct, 8) & 255); i = j; continue; }
        const esc = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[d];
        if (d === "\r" || d === "\n") { i += 2; if (d === "\r" && s[i] === "\n") i++; continue; }
        o += esc !== undefined ? esc : d; i += 2; continue;
      }
      if (c === "(") ad++;
      if (c === ")") { ad--; if (ad === 0) { i++; break; } }
      o += c; i++;
    }
    return o;
  };
  const hex = () => {
    const j = s.indexOf(">", i);
    let h = s.slice(i + 1, j < 0 ? n : j).replace(/\s+/g, "");
    if (h.length % 2) h += "0";
    i = j < 0 ? n : j + 1;
    let o = "";
    for (let k = 0; k < h.length; k += 2) o += String.fromCharCode(parseInt(h.slice(k, k + 2), 16));
    return o;
  };
  while (i < n) {
    const c = s[i];
    if (alb(c)) { i++; continue; }
    if (c === "%") { while (i < n && s[i] !== "\n" && s[i] !== "\r") i++; continue; }
    if (c === "(") { yield { t: "s", v: sir() }; continue; }
    if (c === "<" && s[i + 1] === "<") { i += 2; yield { t: "o", v: "<<" }; continue; }
    if (c === ">" && s[i + 1] === ">") { i += 2; yield { t: "o", v: ">>" }; continue; }
    if (c === "<") { yield { t: "s", v: hex() }; continue; }
    if (c === "[") {
      i++;
      const el = [];
      while (i < n && s[i] !== "]") {
        if (alb(s[i])) { i++; continue; }
        if (s[i] === "(") { el.push({ t: "s", v: sir() }); continue; }
        if (s[i] === "<") { el.push({ t: "s", v: hex() }); continue; }
        let j = i;
        while (j < n && !alb(s[j]) && s[j] !== "]" && s[j] !== "(" && s[j] !== "<") j++;
        const cuv = s.slice(i, j);
        if (/^[-+.\d]/.test(cuv)) el.push({ t: "n", v: parseFloat(cuv) });
        i = j === i ? i + 1 : j;
      }
      i++;
      yield { t: "a", v: el };
      continue;
    }
    if (c === "/") { let j = i + 1; while (j < n && !alb(s[j]) && !"/[]()<>".includes(s[j])) j++; yield { t: "m", v: s.slice(i + 1, j) }; i = j; continue; }
    let j = i;
    while (j < n && !alb(s[j]) && !"/[]()<>".includes(s[j])) j++;
    if (j === i) { i++; continue; }
    const cuv = s.slice(i, j);
    i = j;
    if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(cuv)) yield { t: "n", v: parseFloat(cuv) };
    else yield { t: "o", v: cuv };
  }
}

const inmulteste = (m, k) => [m[0] * k[0] + m[1] * k[2], m[0] * k[1] + m[1] * k[3], m[2] * k[0] + m[3] * k[2], m[2] * k[1] + m[3] * k[3], m[4] * k[0] + m[5] * k[2] + k[4], m[4] * k[1] + m[5] * k[3] + k[5]];

function textulPaginii(continut, fonturi) {
  const out = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stiva = [];
  let tm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0], tl = 0, font = null, marime = 0;
  let mutat = true; // s-a repoziționat textul de la ultima bucată scrisă?
  const arg = [];
  const descifreaza = (bytes) => {
    const f = fonturi.get(font);
    if (!f) return "";
    let o = "";
    if (f.doi) { for (let k = 0; k + 1 < bytes.length; k += 2) o += f.harta.get((bytes.charCodeAt(k) << 8) | bytes.charCodeAt(k + 1)) || ""; }
    else { for (let k = 0; k < bytes.length; k++) o += f.harta.size ? f.harta.get(bytes.charCodeAt(k)) || "" : bytes[k]; }
    return o;
  };
  const scrie = (txt) => {
    if (!txt) return;
    const p = inmulteste(tm, ctm);
    if (!mutat && out.length) out[out.length - 1].s += txt;
    else out.push({ x: Math.round(p[4] * 100) / 100, y: Math.round(p[5] * 100) / 100, s: txt, m: marime });
    mutat = false;
  };
  const td = (x, y) => { tlm = inmulteste([1, 0, 0, 1, x, y], tlm); tm = tlm.slice(); mutat = true; };
  for (const b of bucati(continut)) {
    if (b.t !== "o") { arg.push(b); continue; }
    const nr = (k) => (arg[arg.length - k] && arg[arg.length - k].t === "n" ? arg[arg.length - k].v : 0);
    switch (b.v) {
      case "q": stiva.push(ctm.slice()); break;
      case "Q": if (stiva.length) ctm = stiva.pop(); break;
      case "cm": ctm = inmulteste([nr(6), nr(5), nr(4), nr(3), nr(2), nr(1)], ctm); break;
      case "BT": tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0]; mutat = true; break;
      case "Tf": font = arg[arg.length - 2] && arg[arg.length - 2].v; marime = nr(1); break;
      case "TL": tl = nr(1); break;
      case "Td": td(nr(2), nr(1)); break;
      case "TD": tl = -nr(1); td(nr(2), nr(1)); break;
      case "Tm": tlm = [nr(6), nr(5), nr(4), nr(3), nr(2), nr(1)]; tm = tlm.slice(); mutat = true; break;
      case "T*": td(0, -tl); break;
      case "Tj": if (arg.length && arg[arg.length - 1].t === "s") scrie(descifreaza(arg[arg.length - 1].v)); break;
      case "'": td(0, -tl); if (arg.length && arg[arg.length - 1].t === "s") scrie(descifreaza(arg[arg.length - 1].v)); break;
      case '"': td(0, -tl); if (arg.length && arg[arg.length - 1].t === "s") scrie(descifreaza(arg[arg.length - 1].v)); break;
      case "TJ": {
        const a = arg[arg.length - 1];
        if (a && a.t === "a") {
          let t = "";
          for (const e of a.v) { if (e.t === "s") t += descifreaza(e.v); else if (e.t === "n" && e.v < -250 && t && !t.endsWith(" ")) t += " "; }
          scrie(t);
        }
        break;
      }
      default: break;
    }
    arg.length = 0;
  }
  return out;
}

// PDF -> [{ nr, bucati: [{ x, y, s, m }] }]
function pagini(buf) {
  if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new PdfNecitit("Fișierul nu e un PDF.");
  const cap = buf.toString("latin1");
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(cap.slice(-4096)) || /\/Encrypt\s*<</.test(cap.slice(-4096))) throw new PdfNecitit("PDF-ul e protejat cu parolă; nu se poate citi.");
  const ob = obiecte(buf);
  let radacina = null;
  for (const o of ob.values()) if (/\/Type\s*\/Catalog\b/.test(o.dict)) radacina = o;
  if (!radacina) throw new PdfNecitit(/\/Type\s*\/ObjStm/.test(cap) ? "PDF-ul are obiectele arhivate (object streams); formatul ăsta nu se poate citi aici." : "PDF-ul n-are catalog de pagini.");
  const liste = [];
  const vizitate = new Set();
  const coboara = (nr, resurse) => {
    if (vizitate.has(nr)) return;
    vizitate.add(nr);
    const o = ob.get(nr);
    if (!o) return;
    const res = /\/Resources/.test(o.dict) ? subdict(ob, o.dict, "Resources") : resurse;
    if (/\/Type\s*\/Pages\b/.test(o.dict)) {
      const k = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict);
      for (const copil of refuri(k ? k[1] : "")) coboara(copil, res);
    } else if (/\/Type\s*\/Page\b/.test(o.dict)) liste.push({ o, res });
  };
  coboara(ref(radacina.dict, "Pages"), "");
  const fonturiCitite = new Map();
  const fontul = (nr) => {
    if (fonturiCitite.has(nr)) return fonturiCitite.get(nr);
    const o = ob.get(nr);
    const tu = o ? ref(o.dict, "ToUnicode") : null;
    const f = { doi: Boolean(o && /\/Subtype\s*\/Type0\b/.test(o.dict)), harta: tu && ob.get(tu) ? cmap(despacheteaza(ob.get(tu)).toString("latin1")) : new Map() };
    fonturiCitite.set(nr, f);
    return f;
  };
  return liste.map((p, i) => {
    const fd = subdict(ob, p.res, "Font");
    const fonturi = new Map();
    for (const m of fd.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) fonturi.set(m[1], fontul(Number(m[2])));
    const c = /\/Contents\s*\[([^\]]*)\]/.exec(p.o.dict);
    let nrFluxuri = c ? refuri(c[1]) : [ref(p.o.dict, "Contents")].filter(Boolean);
    // „/Contents 15 0 R", unde obiectul 15 e doar lista fluxurilor ([4 0 R 12 0 R]) — așa scrie PDFlib.
    if (!c && nrFluxuri.length === 1 && ob.get(nrFluxuri[0]) && !ob.get(nrFluxuri[0]).flux && /^\s*\[/.test(ob.get(nrFluxuri[0]).dict)) nrFluxuri = refuri(ob.get(nrFluxuri[0]).dict);
    const continut = nrFluxuri.map((n) => despacheteaza(ob.get(n)).toString("latin1")).join("\n");
    return { nr: i + 1, bucati: textulPaginii(continut, fonturi) };
  });
}

// Bucățile unei pagini, strânse pe rânduri (de sus în jos), fiecare rând cu celulele de la stânga la dreapta.
function randuri(pagina, toleranta = 2.5) {
  const b = pagina.bucati.filter((x) => String(x.s).trim() !== "").slice().sort((p, q) => q.y - p.y || p.x - q.x);
  const out = [];
  for (const x of b) {
    const r = out[out.length - 1];
    if (r && Math.abs(r.y - x.y) <= toleranta) r.celule.push(x);
    else out.push({ y: x.y, celule: [x] });
  }
  for (const r of out) r.celule.sort((p, q) => p.x - q.x);
  return out;
}

module.exports = { pagini, randuri, PdfNecitit };
