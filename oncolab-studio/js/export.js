/* OncoLab Studio (Browser Edition) — Offline CSV, SpreadsheetML Excel & JSON Session Exporter */
(function (root) {
  'use strict';

  var NS = (root.OncoLab = root.OncoLab || {});

  function escCsv(val) {
    var s = String(val === null || val === undefined ? '' : val);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(headers, rows) {
    var lines = [headers.map(escCsv).join(',')];
    for (var i = 0; i < rows.length; i++) {
      lines.push(rows[i].map(escCsv).join(','));
    }
    return lines.join('\n');
  }

  function escXml(val) {
    return String(val === null || val === undefined ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Zero-dependency multi-sheet Excel SpreadsheetML workbook (.xls/.xml compatible with Excel & LibreOffice).
   */
  function toMultiSheetExcelXml(sheets) {
    var xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<?mso-application progid="Excel.Sheet"?>\n' +
      '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">\n';
    sheets.forEach(function (sh) {
      xml += '  <Worksheet ss:Name="' + escXml(sh.name.slice(0, 31)) + '"><Table>\n';
      var allRows = [sh.headers].concat(sh.rows);
      allRows.forEach(function (row) {
        xml += '    <Row>';
        row.forEach(function (cell) {
          var isNum = typeof cell === 'number' && Number.isFinite(cell);
          xml += '<Cell><Data ss:Type="' + (isNum ? 'Number' : 'String') + '">' + escXml(cell) + '</Data></Cell>';
        });
        xml += '</Row>\n';
      });
      xml += '  </Table></Worksheet>\n';
    });
    xml += '</Workbook>';
    return xml;
  }

  function triggerDownload(content, filename, mimeType) {
    if (typeof document === 'undefined') return;
    var blob = new Blob([content], { type: mimeType });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  var api = {
    toCsv: toCsv,
    toMultiSheetExcelXml: toMultiSheetExcelXml,
    triggerDownload: triggerDownload,
  };

  NS.Export = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
