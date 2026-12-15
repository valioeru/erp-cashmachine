"use strict";
// Numele conturilor, pentru descrierea care apare când ții mouse-ul pe un cont (Vali, 15.12.2026: „la mouseover peste
// conturi scrie descrierea lui"). Întâi denumirea din SmartBill Conta (analiticul are acolo numele partenerului sau al
// băncii), apoi planul general; un analitic necunoscut primește numele sinteticului lui.
const db = require("./db");
const { esc } = require("./render");

async function incarca() {
  const m = new Map();
  for (const c of await db.prepare("SELECT simbol, denumire FROM plan_conturi").all().catch(() => [])) if (c.denumire) m.set(String(c.simbol), String(c.denumire));
  for (const c of await db.prepare("SELECT simbol, denumire FROM conta_conturi WHERE COALESCE(TRIM(denumire), '') <> ''").all().catch(() => [])) m.set(String(c.simbol), String(c.denumire));
  const nume = (simbol) => {
    const s = String(simbol || "").trim();
    if (!s) return "";
    if (m.has(s)) return m.get(s);
    const sintetic = s.split(".")[0];
    return m.has(sintetic) ? `${m.get(sintetic)} (analitic ${s.slice(sintetic.length + 1)})` : "";
  };
  // Contul scris îngroșat, cu descrierea lui la mouseover.
  const html = (simbol) => { const d = nume(simbol); return `<b${d ? ` title="${esc(d)}" data-cont-descris` : ""}>${esc(simbol || "")}</b>`; };
  return { nume, html };
}

module.exports = { incarca };
