// Stock value list (.xlsx): SL · Product · Purchase Price · Sale Price · Quantity ·
// Total Purchase Value · Total Sale Value — one sheet per business, category by
// category, with category totals, a grand total and a summary sheet. Reading only.

export type ValueItem = { name: string; purchase: number; sale: number; qty: number };
export type ValueSection = { title: string; items: ValueItem[] };
export type ValueSheet = { business: string; sections: ValueSection[] };

const HEAD = ["SL", "Product Name", "Purchase Price", "Sale Price", "Quantity", "Total Purchase Value", "Total Sale Value"];
const NUM = "#,##0.##;-#,##0.##;0";
const TK = "#,##0.00;-#,##0.00;0";

const r2 = (v: number) => Math.round(v * 100) / 100;
export function valueTotals(items: ValueItem[]) {
  return items.reduce((t, i) => ({
    qty: t.qty + i.qty,
    purchase: r2(t.purchase + i.qty * i.purchase),
    sale: r2(t.sale + i.qty * i.sale),
  }), { qty: 0, purchase: 0, sale: 0 });
}

/** Builds the workbook. `ExcelJS` is passed in so the browser can load it lazily. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildStockValueWorkbook(ExcelJS: any, sheets: ValueSheet[], date = new Date()) {
  const day = date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Dhaka" });
  const wb = new ExcelJS.Workbook();
  wb.created = date;
  const thin = { style: "thin" as const, color: { argb: "FF9CA3AF" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  const fill = (argb: string) => ({ type: "pattern" as const, pattern: "solid" as const, fgColor: { argb } });

  // Summary first when there is more than one business.
  if (sheets.length > 1) {
    const ws = wb.addWorksheet("Summary", { views: [{ showGridLines: false }],
      pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    ws.columns = [30, 12, 14, 20, 20].map((width) => ({ width }));
    const t = ws.addRow([`Stock Value Summary — ${day}`]);
    ws.mergeCells(t.number, 1, t.number, 5); t.font = { bold: true, size: 15 }; t.height = 24;
    ws.addRow([]);
    const head = ws.addRow(["Business", "Products", "Quantity", "Total Purchase Value", "Total Sale Value"]);
    head.font = { bold: true };
    head.eachCell((c: any) => { c.border = border; c.fill = fill("FFE5E7EB"); c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });
    const all: ValueItem[] = [];
    for (const s of sheets) {
      const items = s.sections.flatMap((x) => x.items);
      all.push(...items);
      const tt = valueTotals(items);
      const r = ws.addRow([s.business, items.length, tt.qty, tt.purchase, tt.sale]);
      r.eachCell({ includeEmpty: true }, (c: any, col: number) => { c.border = border; if (col > 1) { c.numFmt = col >= 4 ? TK : NUM; c.alignment = { horizontal: "right" }; } });
    }
    const g = valueTotals(all);
    const gr = ws.addRow(["GRAND TOTAL", all.length, g.qty, g.purchase, g.sale]);
    gr.font = { bold: true }; gr.height = 22;
    gr.eachCell({ includeEmpty: true }, (c: any, col: number) => {
      c.border = { top: { style: "medium" }, bottom: { style: "medium" }, left: thin, right: thin }; c.fill = fill("FFD1D5DB");
      if (col > 1) { c.numFmt = col >= 4 ? TK : NUM; c.alignment = { horizontal: "right" }; }
    });
  }

  for (const s of sheets) {
    const ws = wb.addWorksheet(s.business.slice(0, 31), {
      pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        margins: { left: 0.35, right: 0.35, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 }, horizontalCentered: true },
      headerFooter: { oddFooter: `&L${s.business} · Stock Value · ${day}&RPage &P of &N` },
      views: [{ showGridLines: false }],
    });
    ws.columns = [6, 42, 12, 11, 10, 17, 17].map((width) => ({ width }));
    const items = s.sections.flatMap((x) => x.items);
    const tt = valueTotals(items);

    const t1 = ws.addRow([`Stock Value List — ${s.business}`]);
    ws.mergeCells(t1.number, 1, t1.number, 7); t1.font = { bold: true, size: 15 }; t1.height = 24;
    const t2 = ws.addRow([`Date: ${day}  ·  ${items.length} products  ·  Total purchase value ৳ ${tt.purchase.toLocaleString("en-US", { minimumFractionDigits: 2 })}  ·  Total sale value ৳ ${tt.sale.toLocaleString("en-US", { minimumFractionDigits: 2 })}`]);
    ws.mergeCells(t2.number, 1, t2.number, 7); t2.font = { size: 10, color: { argb: "FF4B5563" } };
    ws.addRow([]);

    const totalRows: number[] = [];
    for (const sec of s.sections) {
      if (!sec.items.length) continue;
      const h = ws.addRow([`${sec.title.toUpperCase()}  ·  ${sec.items.length} products`]);
      ws.mergeCells(h.number, 1, h.number, 7);
      h.font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } }; h.fill = fill("FF374151"); h.height = 20;
      const head = ws.addRow(HEAD);
      head.font = { bold: true, size: 10 }; head.height = 28;
      head.eachCell((c: any, col: number) => { c.border = border; c.fill = fill("FFE5E7EB"); c.alignment = { horizontal: col <= 2 ? "left" : "center", vertical: "middle", wrapText: true }; });
      const first = head.number + 1;
      sec.items.forEach((it, i) => {
        const r = ws.addRow([String(i + 1).padStart(2, "0"), it.name, it.purchase, it.sale, it.qty, null, null]);
        const n = r.number;
        r.getCell(6).value = { formula: `C${n}*E${n}`, result: r2(it.purchase * it.qty) };
        r.getCell(7).value = { formula: `D${n}*E${n}`, result: r2(it.sale * it.qty) };
        r.font = { size: 10 };
        r.eachCell({ includeEmpty: true }, (c: any, col: number) => {
          c.border = border;
          c.alignment = { horizontal: col === 1 ? "center" : col === 2 ? "left" : "right", vertical: "middle", wrapText: col === 2 };
          if (col === 3 || col === 4) c.numFmt = TK;
          if (col === 5) c.numFmt = NUM;
          if (col >= 6) c.numFmt = TK;
        });
        if (!it.purchase) r.getCell(3).fill = fill("FFFECACA"); // purchase price missing
      });
      const last = ws.lastRow!.number;
      const st = valueTotals(sec.items);
      const tot = ws.addRow(["", `Total — ${sec.title}`, "", "", null, null, null]);
      tot.getCell(5).value = { formula: `SUM(E${first}:E${last})`, result: st.qty };
      tot.getCell(6).value = { formula: `SUM(F${first}:F${last})`, result: st.purchase };
      tot.getCell(7).value = { formula: `SUM(G${first}:G${last})`, result: st.sale };
      tot.font = { bold: true, size: 10 };
      tot.eachCell({ includeEmpty: true }, (c: any, col: number) => {
        c.border = border; c.fill = fill("FFF3F4F6");
        c.alignment = { horizontal: col <= 2 ? "left" : "right" };
        if (col === 5) c.numFmt = NUM; if (col >= 6) c.numFmt = TK;
      });
      totalRows.push(tot.number);
      ws.addRow([]);
    }

    if (totalRows.length > 1) {
      const g = ws.addRow(["", "GRAND TOTAL (all categories)", "", "", null, null, null]);
      g.getCell(5).value = { formula: totalRows.map((n) => `E${n}`).join("+"), result: tt.qty };
      g.getCell(6).value = { formula: totalRows.map((n) => `F${n}`).join("+"), result: tt.purchase };
      g.getCell(7).value = { formula: totalRows.map((n) => `G${n}`).join("+"), result: tt.sale };
      g.font = { bold: true, size: 11 }; g.height = 24;
      g.eachCell({ includeEmpty: true }, (c: any, col: number) => {
        c.border = { top: { style: "medium" }, bottom: { style: "medium" }, left: thin, right: thin }; c.fill = fill("FFD1D5DB");
        c.alignment = { horizontal: col <= 2 ? "left" : "right", vertical: "middle" };
        if (col === 5) c.numFmt = NUM; if (col >= 6) c.numFmt = TK;
      });
    }
    const missing = items.filter((i) => !i.purchase).length;
    if (missing) {
      ws.addRow([]);
      const note = ws.addRow(["", `${missing} product(s) have no purchase price (red) — their purchase value counts as 0.`]);
      note.font = { size: 9, italic: true, color: { argb: "FFB91C1C" } };
    }
    ws.addRow([]);
    const sig = ws.addRow(["", "Prepared by: ____________________", "", "", "Checked by: ____________________"]);
    sig.height = 30; sig.font = { size: 10 };
  }
  return wb;
}

/** Browser download. */
export async function downloadStockValueXlsx(sheets: ValueSheet[], date = new Date()) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = buildStockValueWorkbook(ExcelJS, sheets, date);
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const slug = sheets.length > 1 ? "all-businesses" : sheets[0]?.business.toLowerCase().replace(/[^a-z0-9]+/g, "-") ?? "stock";
  a.download = `stock-value-list_${slug}_${date.toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
