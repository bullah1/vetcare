// Stock Verification report: Excel (.xlsx) and A4 print, category by category.
import type { VerifyRow } from "@/lib/stock-count";

export type VerifySection = { title: string; rows: VerifyRow[] };

const HEAD = ["SL", "Product", "Opening", "Purchased", "Sold", "Sales Ret.", "Purch. Ret.", "Adjusted", "System Stock", "Physical", "Change", "Change ৳", "Status"];
const STATUS: Record<VerifyRow["status"], string> = { matched: "Matched", short: "Short", excess: "Excess", not_counted: "Not counted" };

export function sectionTotals(rows: VerifyRow[]) {
  const s = (f: (r: VerifyRow) => number | null) => rows.reduce((t, r) => t + (Number(f(r)) || 0), 0);
  return {
    opening: s((r) => r.opening), purchased: s((r) => r.purchased), sold: s((r) => r.sold),
    salesReturn: s((r) => r.salesReturn), purchaseReturn: s((r) => r.purchaseReturn), adjusted: s((r) => r.adjusted),
    system: s((r) => r.system), counted: s((r) => r.counted), change: s((r) => r.change), changeValue: s((r) => r.changeValue),
  };
}

function fileName(month: string, scope: string, ext: string) {
  const slug = scope.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `stock-verification-report_${month}_${slug}.${ext}`;
}

export async function downloadVerificationXlsx(opts: { sections: VerifySection[]; month: string; monthName: string; business: string; scope: string }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Stock Verification", {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: `&L${opts.business} · ${opts.monthName}&RPage &P of &N` },
    views: [{ showGridLines: false }],
  });
  ws.columns = [6, 38, 10, 10, 9, 9, 9, 9, 11, 10, 9, 11, 12].map((width) => ({ width }));
  const thin = { style: "thin" as const, color: { argb: "FF9CA3AF" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  const num = "#,##0.##;-#,##0.##;0";
  const signed = "+#,##0.##;-#,##0.##;0";

  const t = ws.addRow([`Stock Verification Report — ${opts.monthName}`]);
  ws.mergeCells(t.number, 1, t.number, 13); t.font = { bold: true, size: 15 }; t.height = 24;
  const t2 = ws.addRow([`${opts.business} · ${opts.scope} · Made ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`]);
  ws.mergeCells(t2.number, 1, t2.number, 13); t2.font = { size: 10, color: { argb: "FF4B5563" } };
  const t3 = ws.addRow(["System Stock = Opening + Purchased − Sold + Sales Ret. − Purch. Ret. ± Adjusted.  Change = Physical − System Stock.  Change ৳ at purchase price."]);
  ws.mergeCells(t3.number, 1, t3.number, 13); t3.font = { size: 9, italic: true, color: { argb: "FF6B7280" } };
  ws.addRow([]);

  const all: VerifyRow[] = [];
  for (const sec of opts.sections) {
    all.push(...sec.rows);
    const h = ws.addRow([sec.title.toUpperCase()]);
    ws.mergeCells(h.number, 1, h.number, 13);
    h.font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF374151" } };
    h.height = 20;
    const head = ws.addRow(HEAD);
    head.font = { bold: true, size: 9 };
    head.eachCell((c, i) => { c.border = border; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } }; c.alignment = { horizontal: i <= 2 ? "left" : "center", vertical: "middle", wrapText: true }; });
    sec.rows.forEach((r, i) => {
      const row = ws.addRow([String(i + 1).padStart(2, "0"), r.name, r.opening, r.purchased, r.sold, r.salesReturn, r.purchaseReturn, r.adjusted,
        r.system, r.counted ?? "", r.change ?? "", r.changeValue ?? "", STATUS[r.status]]);
      row.font = { size: 9 };
      row.eachCell({ includeEmpty: true }, (c, col) => {
        c.border = border;
        c.alignment = { horizontal: col === 1 ? "center" : col === 2 ? "left" : col === 13 ? "center" : "right", vertical: "middle" };
        if (col >= 3 && col <= 10) c.numFmt = num;
        if (col === 11 || col === 12) c.numFmt = signed;
      });
      const color = r.status === "short" ? "FFB91C1C" : r.status === "excess" ? "FFB45309" : r.status === "matched" ? "FF15803D" : "FF6B7280";
      row.getCell(13).font = { size: 9, bold: true, color: { argb: color } };
      if (r.status === "short" || r.status === "excess") row.getCell(11).font = { size: 9, bold: true, color: { argb: color } };
    });
    const s = sectionTotals(sec.rows);
    const tot = ws.addRow(["", `Total — ${sec.title}`, s.opening, s.purchased, s.sold, s.salesReturn, s.purchaseReturn, s.adjusted, s.system, s.counted, s.change, s.changeValue, ""]);
    tot.font = { bold: true, size: 9 };
    tot.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = border; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
      c.alignment = { horizontal: col <= 2 ? "left" : "right" };
      if (col >= 3) c.numFmt = col >= 11 ? signed : num;
    });
    ws.addRow([]);
  }
  if (opts.sections.length > 1) {
    const s = sectionTotals(all);
    const g = ws.addRow(["", "GRAND TOTAL", s.opening, s.purchased, s.sold, s.salesReturn, s.purchaseReturn, s.adjusted, s.system, s.counted, s.change, s.changeValue, ""]);
    g.font = { bold: true, size: 10 }; g.height = 22;
    g.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = { top: { style: "medium" }, bottom: { style: "medium" }, left: thin, right: thin };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1D5DB" } };
      c.alignment = { horizontal: col <= 2 ? "left" : "right", vertical: "middle" };
      if (col >= 3) c.numFmt = col >= 11 ? signed : num;
    });
  }
  ws.addRow([]);
  const sig = ws.addRow(["", "Counted by: ____________________", "", "", "Checked by: ____________________", "", "", "", "", "Approved by: ____________________"]);
  sig.height = 30; sig.font = { size: 10 };

  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  a.download = fileName(opts.month, opts.scope, "xlsx");
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const f = (v: number | null) => (v === null ? "" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const fs = (v: number | null) => (v === null ? "" : `${v > 0 ? "+" : ""}${f(v)}`);

/** A4 landscape print of the same report. Returns false if the pop-up was blocked. */
export function printVerification(opts: { sections: VerifySection[]; monthName: string; business: string; scope: string; summary: [string, string][] }) {
  const w = window.open("", "_blank", "width=1200,height=900");
  if (!w) return false;
  const all: VerifyRow[] = [];
  const body = opts.sections.map((sec) => {
    all.push(...sec.rows);
    const s = sectionTotals(sec.rows);
    const rows = sec.rows.map((r, i) => `<tr class="${r.status}">
      <td class="c">${String(i + 1).padStart(2, "0")}</td><td>${esc(r.name)}</td>
      <td>${f(r.opening)}</td><td>${f(r.purchased)}</td><td>${f(r.sold)}</td><td>${f(r.salesReturn)}</td><td>${f(r.purchaseReturn)}</td><td>${fs(r.adjusted)}</td>
      <td><b>${f(r.system)}</b></td><td><b>${f(r.counted)}</b></td><td class="chg">${fs(r.change)}</td><td class="chg">${fs(r.changeValue)}</td><td class="st">${STATUS[r.status]}</td></tr>`).join("");
    return `<tr class="cat"><td colspan="13">${esc(sec.title)} <span>· ${sec.rows.length} products</span></td></tr>${rows}
      <tr class="tot"><td></td><td>Total — ${esc(sec.title)}</td><td>${f(s.opening)}</td><td>${f(s.purchased)}</td><td>${f(s.sold)}</td><td>${f(s.salesReturn)}</td><td>${f(s.purchaseReturn)}</td><td>${fs(s.adjusted)}</td><td>${f(s.system)}</td><td>${f(s.counted)}</td><td>${fs(s.change)}</td><td>${fs(s.changeValue)}</td><td></td></tr>`;
  }).join("");
  const g = sectionTotals(all);
  const grand = opts.sections.length > 1 ? `<tr class="grand"><td></td><td>GRAND TOTAL</td><td>${f(g.opening)}</td><td>${f(g.purchased)}</td><td>${f(g.sold)}</td><td>${f(g.salesReturn)}</td><td>${f(g.purchaseReturn)}</td><td>${fs(g.adjusted)}</td><td>${f(g.system)}</td><td>${f(g.counted)}</td><td>${fs(g.change)}</td><td>${fs(g.changeValue)}</td><td></td></tr>` : "";
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Stock Verification ${esc(opts.monthName)}</title><style>
    @page { size: A4 landscape; margin: 10mm; }
    body { font: 10px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; margin: 0; }
    h1 { font-size: 17px; margin: 0 0 2px; } .sub { color: #555; margin-bottom: 8px; }
    .sum { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    .sum div { border: 1px solid #ccc; border-radius: 6px; padding: 4px 8px; } .sum b { display: block; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #bbb; padding: 3px 5px; text-align: right; font-variant-numeric: tabular-nums; }
    th { background: #e5e7eb; font-size: 9px; } th:nth-child(2), td:nth-child(2) { text-align: left; } td.c { text-align: center; }
    thead { display: table-header-group; } tr { break-inside: avoid; }
    .cat td { background: #374151; color: #fff; text-align: left; font-weight: 700; font-size: 11px; } .cat span { font-weight: 400; opacity: .8; }
    .tot td { background: #f3f4f6; font-weight: 700; } .grand td { background: #d1d5db; font-weight: 800; border-top: 2px solid #111; border-bottom: 2px solid #111; }
    .short .chg, .short .st { color: #b91c1c; font-weight: 700; } .excess .chg, .excess .st { color: #b45309; font-weight: 700; }
    .matched .st { color: #15803d; } .not_counted .st { color: #6b7280; } td.st { text-align: center; }
    .sig { display: flex; justify-content: space-between; margin-top: 40px; } .sig div { border-top: 1px solid #111; width: 30%; padding-top: 4px; text-align: center; }
  </style></head><body>
    <h1>Stock Verification Report — ${esc(opts.monthName)}</h1>
    <div class="sub">${esc(opts.business)} · ${esc(opts.scope)} · Printed ${new Date().toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}</div>
    <div class="sum">${opts.summary.map(([k, v]) => `<div>${esc(k)}<b>${esc(v)}</b></div>`).join("")}</div>
    <table><thead><tr>${HEAD.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body}${grand}</tbody></table>
    <div class="sig"><div>Counted by</div><div>Checked by</div><div>Approved by</div></div>
    <script>window.onload = () => { window.print(); };</script>
  </body></html>`);
  w.document.close();
  return true;
}

// ------------------------------------------------ Not counted list
// A short sheet of the products still to count: what the POS expects and a blank
// box to write the physical count, category by category.

const NC_HEAD = ["SL", "Product", "Sale Price", "System Stock", "Stock Value", "Physical (write)"];
const ncTotals = (rows: VerifyRow[]) => ({
  system: rows.reduce((t, r) => t + (Number(r.system) || 0), 0),
  value: rows.reduce((t, r) => t + (Number(r.system) || 0) * (Number(r.price) || 0), 0),
});

export async function downloadNotCountedXlsx(opts: { sections: VerifySection[]; month: string; monthName: string; business: string; scope: string }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Not Counted", {
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: `&L${opts.business} · Not counted · ${opts.monthName}&RPage &P of &N` },
    views: [{ showGridLines: false }],
  });
  ws.columns = [6, 46, 11, 13, 14, 16].map((width) => ({ width }));
  const thin = { style: "thin" as const, color: { argb: "FF9CA3AF" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  const num = "#,##0.##;-#,##0.##;0";
  const count = opts.sections.reduce((t, s) => t + s.rows.length, 0);

  const t = ws.addRow([`Not Counted Products — ${opts.monthName}`]);
  ws.mergeCells(t.number, 1, t.number, 6); t.font = { bold: true, size: 15 }; t.height = 24;
  const t2 = ws.addRow([`${opts.business} · ${opts.scope} · ${count} products · Made ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`]);
  ws.mergeCells(t2.number, 1, t2.number, 6); t2.font = { size: 10, color: { argb: "FF4B5563" } };
  ws.addRow([]);

  const all: VerifyRow[] = [];
  for (const sec of opts.sections) {
    all.push(...sec.rows);
    const h = ws.addRow([`${sec.title.toUpperCase()}  ·  ${sec.rows.length} products`]);
    ws.mergeCells(h.number, 1, h.number, 6);
    h.font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF374151" } };
    h.height = 20;
    const head = ws.addRow(NC_HEAD);
    head.font = { bold: true, size: 10 };
    head.eachCell((c, i) => { c.border = border; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } }; c.alignment = { horizontal: i <= 2 ? "left" : "center", vertical: "middle", wrapText: true }; });
    sec.rows.forEach((r, i) => {
      const row = ws.addRow([String(i + 1).padStart(2, "0"), r.name, r.price, r.system, r.system * r.price, null]);
      row.font = { size: 10 }; row.height = 20;
      row.eachCell({ includeEmpty: true }, (c, col) => {
        c.border = border;
        c.alignment = { horizontal: col === 1 ? "center" : col === 2 ? "left" : "right", vertical: "middle", wrapText: col === 2 };
        if (col >= 3) c.numFmt = num;
      });
    });
    const s = ncTotals(sec.rows);
    const tot = ws.addRow(["", `Total — ${sec.title}`, "", s.system, s.value, ""]);
    tot.font = { bold: true, size: 10 };
    tot.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = border; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
      c.alignment = { horizontal: col <= 2 ? "left" : "right" };
      if (col >= 3) c.numFmt = num;
    });
    ws.addRow([]);
  }
  if (opts.sections.length > 1) {
    const s = ncTotals(all);
    const g = ws.addRow(["", `GRAND TOTAL · ${all.length} products`, "", s.system, s.value, ""]);
    g.font = { bold: true, size: 11 }; g.height = 22;
    g.eachCell({ includeEmpty: true }, (c, col) => {
      c.border = { top: { style: "medium" }, bottom: { style: "medium" }, left: thin, right: thin };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1D5DB" } };
      c.alignment = { horizontal: col <= 2 ? "left" : "right", vertical: "middle" };
      if (col >= 3) c.numFmt = num;
    });
  }
  ws.addRow([]);
  const sig = ws.addRow(["", "Counted by: ____________________", "", "Checked by: ____________________"]);
  sig.height = 30; sig.font = { size: 10 };

  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const slug = opts.scope.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  a.download = `not-counted-products_${opts.month}_${slug}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** A4 portrait print of the not-counted list. Returns false if the pop-up was blocked. */
export function printNotCounted(opts: { sections: VerifySection[]; monthName: string; business: string; scope: string }) {
  const w = window.open("", "_blank", "width=900,height=900");
  if (!w) return false;
  const all: VerifyRow[] = [];
  const body = opts.sections.map((sec) => {
    all.push(...sec.rows);
    const s = ncTotals(sec.rows);
    const rows = sec.rows.map((r, i) => `<tr><td class="c">${String(i + 1).padStart(2, "0")}</td><td>${esc(r.name)}</td>
      <td>${f(r.price)}</td><td><b>${f(r.system)}</b></td><td>${f(r.system * r.price)}</td><td class="w"></td></tr>`).join("");
    return `<tr class="cat"><td colspan="6">${esc(sec.title)} <span>· ${sec.rows.length} products</span></td></tr>${rows}
      <tr class="tot"><td></td><td>Total — ${esc(sec.title)}</td><td></td><td>${f(s.system)}</td><td>${f(s.value)}</td><td></td></tr>`;
  }).join("");
  const g = ncTotals(all);
  const grand = opts.sections.length > 1 ? `<tr class="grand"><td></td><td>GRAND TOTAL · ${all.length} products</td><td></td><td>${f(g.system)}</td><td>${f(g.value)}</td><td></td></tr>` : "";
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Not Counted ${esc(opts.monthName)}</title><style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font: 11px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; margin: 0; }
    h1 { font-size: 17px; margin: 0 0 2px; } .sub { color: #555; margin-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: right; font-variant-numeric: tabular-nums; }
    th { background: #e5e7eb; font-size: 10px; } th:nth-child(2), td:nth-child(2) { text-align: left; } td.c { text-align: center; }
    td.w { width: 18%; } thead { display: table-header-group; } tr { break-inside: avoid; }
    .cat td { background: #374151; color: #fff; text-align: left; font-weight: 700; font-size: 12px; } .cat span { font-weight: 400; opacity: .8; }
    .tot td { background: #f3f4f6; font-weight: 700; } .grand td { background: #d1d5db; font-weight: 800; border-top: 2px solid #111; border-bottom: 2px solid #111; }
    .sig { display: flex; justify-content: space-between; margin-top: 40px; } .sig div { border-top: 1px solid #111; width: 40%; padding-top: 4px; text-align: center; }
  </style></head><body>
    <h1>Not Counted Products — ${esc(opts.monthName)}</h1>
    <div class="sub">${esc(opts.business)} · ${esc(opts.scope)} · ${all.length} products · Printed ${new Date().toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}</div>
    <table><thead><tr>${NC_HEAD.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body}${grand}</tbody></table>
    <div class="sig"><div>Counted by</div><div>Checked by</div></div>
    <script>window.onload = () => { window.print(); };</script>
  </body></html>`);
  w.document.close();
  return true;
}
