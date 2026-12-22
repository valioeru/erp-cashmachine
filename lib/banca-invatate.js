"use strict";
// CE ÎNVAȚĂ BANCA DIN CE FACE OMUL (Vali, 22.12.2026: „nu uita să înveți după ce a făcut o anumită legătură
// Ștefania, să țină minte pe viitor să lege la fel tranzacțiile identice").
//
// Două lucruri se țin minte, în tabela banca_invatate:
//   • NOTA: conturile cu care omul a validat nota unei tranzacții. Următoarea tranzacție „la fel" (aceeași
//     firmă, același sens, același fel de operațiune și același partener — sau, fără partener, aceeași
//     descriere fără numere) primește aceleași conturi, cu contul de bancă al extrasului ei.
//   • PARTENERUL: cu ce partener din ERP a legat omul, de mână, o tranzacție de o factură. Următoarele
//     tranzacții de la același plătitor / către același beneficiar (IBAN, CUI sau nume) caută facturile
//     partenerului aceluia, chiar dacă numele din extras nu seamănă cu cel din ERP.
//
// „La fel" e hotărât de CHEIE, făcută doar din ce nu se schimbă de la o plată la alta. Suma, data, numărul
// facturii și referința băncii nu intră în ea. Fără partener și cu o descriere prea scurtă nu se învață nimic:
// o regulă pe „plata" ar prinde tot.
// Baza de date se cere abia la folosire: cheile de mai jos se pot verifica fără ea.
const db = { prepare: (sql) => require("./db").prepare(sql) };

const text = (v) => String(v == null ? "" : v).trim();
const cifre = (v) => String(v == null ? "" : v).replace(/\D/g, "");
const acum = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const litere = (s) => text(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const eBanca = (c) => /^512[14](\.|$)/.test(text(c));
const B = "@banca";

// Cine e de partea cealaltă: IBAN-ul, apoi CUI-ul, apoi numele (fără SRL / SA).
function cheiePartener(t) {
  const iban = text(t && t.partener_iban).replace(/\s/g, "").toUpperCase();
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return "iban:" + iban;
  const cui = cifre(t && t.partener_cui);
  if (cui.length >= 4 && cui.length !== 13) return "cui:" + cui;
  const nume = litere(t && t.partener_nume).replace(/\b(srl|sa|s r l|s a|sc|pfa|ii)\b/g, " ").replace(/\s+/g, " ").trim();
  return nume.replace(/ /g, "").length >= 5 ? "nume:" + nume : "";
}

// Descrierea fără ce se schimbă de la o tranzacție la alta: paranteze drepte (referința băncii), numărul de
// ordine „(2)", date, numere.
function cheieDescriere(t) {
  const d = text(t && t.descriere).replace(/\[[^\]]*\]/g, " ").replace(/\(\d+\)\s*$/, " ");
  const k = litere(d).split(" ").filter((w) => w && !/\d/.test(w)).join(" ");
  return k.replace(/ /g, "").length >= 10 ? k.slice(0, 120) : "";
}

// Cheia notei: firmă | sens | fel | partener sau descriere. Gol = nu se învață.
function cheieNota(t, firmaId) {
  const cine = cheiePartener(t) || (cheieDescriere(t) ? "text:" + cheieDescriere(t) : "");
  if (!cine) return "";
  return ["nota", Number(firmaId || t.firma_id) || 0, Number(t.suma) > 0 ? "+" : "-", litere(t.tip) || "-", cine].join("|");
}
const cheiePart = (t, firmaId) => { const c = cheiePartener(t); return c ? ["partener", Number(firmaId || t.firma_id) || 0, Number(t.suma) > 0 ? "+" : "-", c].join("|") : ""; };

async function pune(cheie, fel, o, user) {
  if (!cheie) return false;
  await db.prepare(
    `INSERT INTO banca_invatate (cheie, fel, firma_id, debit, credit, operatiune, partener_id, exemplu, pus_de, pus_la, folosiri)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT (cheie) DO UPDATE SET debit = EXCLUDED.debit, credit = EXCLUDED.credit, operatiune = EXCLUDED.operatiune, partener_id = EXCLUDED.partener_id,
       exemplu = EXCLUDED.exemplu, pus_de = EXCLUDED.pus_de, pus_la = EXCLUDED.pus_la`
  ).run(cheie, fel, Number(o.firma_id) || null, o.debit || null, o.credit || null, o.operatiune || null, Number(o.partener_id) || null, text(o.exemplu).slice(0, 200), (user && user.nume) || "?", acum());
  return true;
}

// Omul a validat nota tranzacției `t` cu `debit` = `credit`. Contul de bancă se ține ca „@banca".
// Nota pe o factură anume nu se învață aici: partenerul ei are analiticul lui și se regăsește oricum.
async function invataNota(t, n, user) {
  const debit = text(n.debit), credit = text(n.credit);
  if (!debit || !credit || (!eBanca(debit) && !eBanca(credit))) return false;
  if (eBanca(debit) && eBanca(credit)) return false;
  return pune(cheieNota(t, n.firma_id), "nota", { firma_id: n.firma_id || t.firma_id, debit: eBanca(debit) ? B : debit, credit: eBanca(credit) ? B : credit, operatiune: n.operatiune, partener_id: n.partener_id, exemplu: t.descriere }, user).catch((e) => { console.error("[banca-invatate] nota:", e.message); return false; });
}

// Omul a legat de mână tranzacția `t` de o factură a partenerului `partenerId`.
async function invataPartener(t, partenerId, user) {
  if (!Number(partenerId)) return false;
  return pune(cheiePart(t), "partener", { firma_id: t.firma_id, partener_id: partenerId, exemplu: `${text(t.partener_nume)} · ${text(t.descriere)}` }, user).catch((e) => { console.error("[banca-invatate] partener:", e.message); return false; });
}

// Tot ce s-a învățat, pentru o trecere prin tranzacții.
async function incarca() {
  const r = await db.prepare("SELECT cheie, fel, debit, credit, operatiune, partener_id, pus_de, pus_la FROM banca_invatate").all().catch(() => []);
  return new Map(r.map((x) => [x.cheie, x]));
}
// Conturile învățate pentru `t`, cu contul de bancă `b` pus la locul lui; null dacă nu s-a învățat nimic.
function notaPentru(t, harta, firmaId, b) {
  const x = harta && harta.get(cheieNota(t, firmaId));
  if (!x || x.fel !== "nota") return null;
  const pe = (c) => (c === B ? b : c);
  return { debit: pe(x.debit), credit: pe(x.credit), operatiune: x.operatiune || "", partener_id: Number(x.partener_id) || null, de: x.pus_de || "", la: x.pus_la || "" };
}
function partenerPentru(t, harta, firmaId) {
  const x = harta && harta.get(cheiePart(t, firmaId));
  return x && x.fel === "partener" && Number(x.partener_id) ? Number(x.partener_id) : null;
}

module.exports = { cheiePartener, cheieDescriere, cheieNota, cheiePart, invataNota, invataPartener, incarca, notaPentru, partenerPentru };
