function downloadBlob(blob, filename) {
  // Native Android APK bridge (fixes WebView blob download restriction)
  if (window.ReelxAndroid?.saveFile) {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = String(reader.result || '').split(',')[1] || '';
      window.ReelxAndroid.saveFile(filename, blob.type || 'application/octet-stream', base64);
    };
    reader.readAsDataURL(blob);
    return;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 600);
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escPdf(str) {
  // Pure ASCII safe for standard Helvetica PDF font
  return String(str ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function summarize(rows) {
  let totalDebit = 0;
  let totalCredit = 0;
  for (const r of rows) {
    if (r.type === 'debit') totalDebit += Number(r.amount) || 0;
    if (r.type === 'credit') totalCredit += Number(r.amount) || 0;
  }
  return { totalDebit, totalCredit, net: totalCredit - totalDebit };
}

/* ==================== EXCEL (.xls SpreadsheetML — 100% Offline) ==================== */
export function exportExcel(rows, meta) {
  const { totalDebit, totalCredit, net } = summarize(rows);
  const cur = meta.currency || '₹';

  const xmlRows = rows.map((r) => {
    const mode = r.accountLabel || (r.type === 'transfer' ? `${r.account.toUpperCase()} -> ${r.toAccount.toUpperCase()}` : r.account.toUpperCase());
    const debit = r.type === 'debit' ? Number(r.amount).toFixed(2) : '';
    const credit = r.type === 'credit' ? Number(r.amount).toFixed(2) : '';
    const xfer = r.type === 'transfer' ? Number(r.amount).toFixed(2) : '';
    return `
      <Row>
        <Cell><Data ss:Type="String">${escHtml(r.date + (r.time ? ' ' + r.time : ''))}</Data></Cell>
        <Cell><Data ss:Type="String">${escHtml(r.category)}</Data></Cell>
        <Cell><Data ss:Type="String">${escHtml(r.note || '-')}</Data></Cell>
        <Cell><Data ss:Type="String">${escHtml(mode)}</Data></Cell>
        <Cell ss:StyleID="Num">${debit ? `<Data ss:Type="Number">${debit}</Data>` : '<Data ss:Type="String"></Data>'}</Cell>
        <Cell ss:StyleID="Num">${credit ? `<Data ss:Type="Number">${credit}</Data>` : '<Data ss:Type="String"></Data>'}</Cell>
        <Cell ss:StyleID="Num">${xfer ? `<Data ss:Type="Number">${xfer}</Data>` : '<Data ss:Type="String"></Data>'}</Cell>
        <Cell ss:StyleID="Num"><Data ss:Type="Number">${Number(r.runningBalance || 0).toFixed(2)}</Data></Cell>
      </Row>`;
  }).join('');

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title"><Font ss:Bold="1" ss:Size="14" ss:Color="#0F766E"/></Style>
  <Style ss:ID="Head"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F766E" ss:Pattern="Solid"/></Style>
  <Style ss:ID="Num"><NumberFormat ss:Format="#,##0.00"/></Style>
  <Style ss:ID="Total"><Font ss:Bold="1"/><Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.00"/></Style>
 </Styles>
 <Worksheet ss:Name="Bank Statement">
  <Table>
   <Row><Cell ss:StyleID="Title"><Data ss:Type="String">reelxmoney Bank-Style Account Statement (${escHtml(cur)})</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">Period: ${escHtml(meta.periodLabel || 'All Dates')} | Account: ${escHtml(meta.accountLabel || 'All Accounts')}</Data></Cell></Row>
   <Row/>
   <Row>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Date</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Category</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Particulars / Note</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Mode</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Debit (${escHtml(cur)})</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Credit (${escHtml(cur)})</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Transfer (${escHtml(cur)})</Data></Cell>
    <Cell ss:StyleID="Head"><Data ss:Type="String">Balance (${escHtml(cur)})</Data></Cell>
   </Row>
   ${xmlRows}
   <Row>
    <Cell ss:StyleID="Total"><Data ss:Type="String">TOTAL</Data></Cell>
    <Cell ss:StyleID="Total"/><Cell ss:StyleID="Total"/><Cell ss:StyleID="Total"/>
    <Cell ss:StyleID="Total"><Data ss:Type="Number">${totalDebit.toFixed(2)}</Data></Cell>
    <Cell ss:StyleID="Total"><Data ss:Type="Number">${totalCredit.toFixed(2)}</Data></Cell>
    <Cell ss:StyleID="Total"/>
    <Cell ss:StyleID="Total"><Data ss:Type="Number">${net.toFixed(2)}</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8' });
  downloadBlob(blob, `reelxmoney_Statement_${meta.fileDate || 'export'}.xls`);
}

/* ==================== WORD (.doc — 100% Offline) ==================== */
export function exportWord(rows, meta) {
  const { totalDebit, totalCredit, net } = summarize(rows);
  const cur = meta.currency || '₹';

  const trs = rows.map((r) => {
    const mode = r.accountLabel || (r.type === 'transfer' ? `${r.account.toUpperCase()} &rarr; ${r.toAccount.toUpperCase()}` : r.account.toUpperCase());
    return `<tr>
      <td>${escHtml(r.date)}${r.time ? `<br><span style="color:#666;font-size:10px;">${escHtml(r.time)}</span>` : ''}</td>
      <td><b>${escHtml(r.category)}</b><br><span style="color:#555;font-size:11px;">${escHtml(r.note || '')}</span></td>
      <td>${mode}</td>
      <td style="text-align:right;color:#b91c1c;">${r.type === 'debit' ? escHtml(cur + Number(r.amount).toLocaleString('en-IN')) : ''}</td>
      <td style="text-align:right;color:#047857;">${r.type === 'credit' ? escHtml(cur + Number(r.amount).toLocaleString('en-IN')) : ''}</td>
      <td style="text-align:right;font-weight:bold;">${escHtml(cur + Number(r.runningBalance || 0).toLocaleString('en-IN'))}</td>
    </tr>`;
  }).join('');

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office"
    xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
    <head><meta charset="utf-8"><title>Account Statement</title>
    <style>
      body { font-family: Calibri, Arial, sans-serif; color: #0f172a; }
      h1 { color: #0f766e; margin-bottom: 4px; }
      .meta { color: #475569; font-size: 12px; margin-bottom: 14px; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th { background: #0f766e; color: #fff; padding: 7px; text-align: left; }
      td { border-bottom: 1px solid #cbd5e1; padding: 6px; }
      .summary { margin-top: 14px; font-size: 13px; }
    </style></head>
    <body>
      <h1>reelxmoney — Account Statement</h1>
      <div class="meta">Period: ${escHtml(meta.periodLabel || 'All Dates')} | Account: ${escHtml(meta.accountLabel || 'All Accounts')} | Generated: ${new Date().toLocaleString()}</div>
      <table>
        <thead>
          <tr><th>Date</th><th>Category &amp; Particulars</th><th>Mode</th><th style="text-align:right;">Debit</th><th style="text-align:right;">Credit</th><th style="text-align:right;">Balance</th></tr>
        </thead>
        <tbody>${trs}</tbody>
      </table>
      <div class="summary">
        <b>Total Debit:</b> ${escHtml(cur + totalDebit.toLocaleString('en-IN'))} &nbsp;|&nbsp;
        <b>Total Credit:</b> ${escHtml(cur + totalCredit.toLocaleString('en-IN'))} &nbsp;|&nbsp;
        <b>Net Flow:</b> ${escHtml(cur + net.toLocaleString('en-IN'))}
      </div>
    </body></html>`;

  const blob = new Blob(['\ufeff', html], { type: 'application/msword;charset=utf-8' });
  downloadBlob(blob, `reelxmoney_Statement_${meta.fileDate || 'export'}.doc`);
}

/* ==================== PURE-JS PDF 1.4 GENERATOR (100% Offline, Zero Dependencies) ==================== */
export function exportPDF(rows, meta) {
  const { totalDebit, totalCredit, net } = summarize(rows);
  const pageW = 595.28; // A4 width pt
  const pageH = 841.89; // A4 height pt
  const margin = 36;
  const rowsPerPage = 38;

  const pages = [];
  const totalPages = Math.max(1, Math.ceil(rows.length / rowsPerPage));

  for (let p = 0; p < totalPages; p++) {
    const chunk = rows.slice(p * rowsPerPage, (p + 1) * rowsPerPage);
    const cmds = [];

    // Header bar
    cmds.push('0.06 0.46 0.43 rg');
    cmds.push(`${margin} ${pageH - 72} ${pageW - margin * 2} 38 re f`);
    cmds.push('1 1 1 rg');
    cmds.push(`BT /F2 14 Tf ${margin + 12} ${pageH - 50} Td (reelxmoney - Bank Style Statement) Tj ET`);
    cmds.push(`BT /F1 9 Tf ${margin + 12} ${pageH - 64} Td (${escPdf(`Period: ${meta.periodLabel || 'All'} | Account: ${meta.accountLabel || 'All'} | Page ${p + 1}/${totalPages}`)}) Tj ET`);

    // Table header
    let y = pageH - 96;
    cmds.push('0.93 0.95 0.97 rg');
    cmds.push(`${margin} ${y - 4} ${pageW - margin * 2} 18 re f`);
    cmds.push('0.1 0.14 0.22 rg');
    cmds.push(`BT /F2 8.5 Tf ${margin + 4} ${y} Td (DATE & TIME) Tj ET`);
    cmds.push(`BT /F2 8.5 Tf ${margin + 96} ${y} Td (CATEGORY & NOTE) Tj ET`);
    cmds.push(`BT /F2 8.5 Tf ${margin + 286} ${y} Td (MODE) Tj ET`);
    cmds.push(`BT /F2 8.5 Tf ${margin + 356} ${y} Td (DEBIT) Tj ET`);
    cmds.push(`BT /F2 8.5 Tf ${margin + 416} ${y} Td (CREDIT) Tj ET`);
    cmds.push(`BT /F2 8.5 Tf ${margin + 474} ${y} Td (BALANCE) Tj ET`);

    y -= 18;
    for (const r of chunk) {
      const desc = `${r.category}${r.note ? ' - ' + r.note : ''}`.slice(0, 32);
      const mode = (r.accountLabel || (r.type === 'transfer' ? `${r.account}->${r.toAccount}`.toUpperCase() : r.account.toUpperCase())).slice(0, 12);
      const debit = r.type === 'debit' ? `Rs.${Number(r.amount).toLocaleString('en-IN')}` : '-';
      const credit = r.type === 'credit' ? `Rs.${Number(r.amount).toLocaleString('en-IN')}` : '-';
      const bal = `Rs.${Number(r.runningBalance || 0).toLocaleString('en-IN')}`;

      cmds.push('0.12 0.16 0.23 rg');
      cmds.push(`BT /F1 7 Tf ${margin + 4} ${y} Td (${escPdf(r.date + (r.time ? ' ' + r.time : ''))}) Tj ET`);
      cmds.push(`BT /F1 7.8 Tf ${margin + 96} ${y} Td (${escPdf(desc)}) Tj ET`);
      cmds.push(`BT /F1 7.8 Tf ${margin + 286} ${y} Td (${escPdf(mode)}) Tj ET`);
      cmds.push('0.75 0.15 0.15 rg');
      cmds.push(`BT /F1 7.8 Tf ${margin + 356} ${y} Td (${escPdf(debit)}) Tj ET`);
      cmds.push('0.02 0.52 0.35 rg');
      cmds.push(`BT /F1 7.8 Tf ${margin + 416} ${y} Td (${escPdf(credit)}) Tj ET`);
      cmds.push('0.12 0.16 0.23 rg');
      cmds.push(`BT /F1 7.8 Tf ${margin + 474} ${y} Td (${escPdf(bal)}) Tj ET`);

      // Subtle row divider
      cmds.push('0.88 0.90 0.93 RG 0.4 w');
      cmds.push(`${margin} ${y - 4} m ${pageW - margin} ${y - 4} l S`);
      y -= 16;
    }

    if (p === totalPages - 1) {
      y -= 10;
      cmds.push('0.93 0.96 0.95 rg');
      cmds.push(`${margin} ${y - 8} ${pageW - margin * 2} 22 re f`);
      cmds.push('0.06 0.46 0.43 rg');
      const summary = `TOTAL DEBIT: Rs.${totalDebit.toLocaleString('en-IN')}   |   TOTAL CREDIT: Rs.${totalCredit.toLocaleString('en-IN')}   |   NET: Rs.${net.toLocaleString('en-IN')}`;
      cmds.push(`BT /F2 9 Tf ${margin + 8} ${y} Td (${escPdf(summary)}) Tj ET`);
    }

    pages.push(cmds.join('\n'));
  }

  // Assemble minimal valid PDF 1.4
  const objs = [];
  const addObj = (str) => { objs.push(str); return objs.length; };

  const fontRegular = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBold = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds = [];
  const pagesPlaceholderIdx = addObj(''); // filled below

  for (const stream of pages) {
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesPlaceholderIdx} 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objs[pagesPlaceholderIdx - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderIdx} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objs.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

  const blob = new Blob([pdf], { type: 'application/pdf' });
  downloadBlob(blob, `reelxmoney_Statement_${meta.fileDate || 'export'}.pdf`);
}
