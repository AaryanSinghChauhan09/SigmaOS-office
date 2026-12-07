/** Bounded offline ODS conversion for multi-sheet values and common formulas. */
class ODSAdapter {
  static MIME = 'application/vnd.oasis.opendocument.spreadsheet';
  static NS_OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  static NS_TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
  static NS_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  static NS_STYLE = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
  static NS_MANIFEST = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
  static MAX_SHEETS = 100;
  static MAX_ROWS = 10000;
  static MAX_COLUMNS = 1000;
  static MAX_CELLS = 100000;
  static MAX_AREA = 50000;
  static MAX_XML_BYTES = 20_000_000;

  static _elements(node, name) { return XLSXAdapter._elements(node, name); }
  static _children(node, name) { return Array.from(node?.children || []).filter(child => child.localName === name); }
  static _attr(node, namespace, name, prefix) { return node?.getAttributeNS(namespace, name) || node?.getAttribute(`${prefix}:${name}`) || ''; }
  static _esc(value) { return XLSXAdapter._xmlEscape(value); }
  static _xml(bytes, path) {
    if (!bytes || bytes.length > this.MAX_XML_BYTES) throw new Error(`ODS is missing or has oversized ${path}`);
    return XLSXAdapter._xml(bytes, path);
  }

  static _coordinates(row, column) {
    let letters = '';
    for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) letters = String.fromCharCode(65 + ((value - 1) % 26)) + letters;
    return `${letters}${row}`;
  }

  static _formulaParts(value, transform) {
    return String(value).split(/("(?:[^"]|"")*")/g).map((part, index) => index % 2 ? part : transform(part)).join('');
  }

  static _invalidFormulaParts(value, transform = part => part) {
    return this._formulaParts(value, part => /[^A-Za-z0-9_(),.:+*/%<>=!&' -]/.test(transform(part)) ? '\u0000' : '').includes('\u0000');
  }

  static _formula(value) {
    let formula = String(value || '').replace(/^[A-Za-z0-9_.-]+:=/, '');
    let supported = true;
    formula = this._formulaParts(formula, part => part.replace(/\[([^\]]+)\]/g, (_, reference) => {
      const range = reference.match(/^\.?\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\.?\$?([A-Z]{1,3})\$?([1-9]\d*))?$/i);
      if (!range) { supported = false; return ''; }
      const start = `${range[1].toUpperCase()}${range[2]}`;
      if (!XLSXAdapter._columnIndex(start)) { supported = false; return ''; }
      const end = range[3] ? `${range[3].toUpperCase()}${range[4]}` : '';
      if (end && !XLSXAdapter._columnIndex(end)) { supported = false; return ''; }
      return end ? `${start}:${end}` : start;
    }).replace(/;/g, ','));
    if (this._invalidFormulaParts(formula, part => part.replace(/\$/g, '').replace(/[\[\]]/g, '')) ||
        this._formulaParts(formula, part => /\[|\]|\$/.test(part) ? '\u0000' : '').includes('\u0000')) supported = false;
    return { formula: `=${formula}`, supported };
  }

  static _cellValue(cell, formulaText = '') {
    if (formulaText) {
      const formula = this._formula(formulaText);
      if (formula.supported && formula.formula.length <= 10000) return formula.formula;
    }
    const type = this._attr(cell, this.NS_OFFICE, 'value-type', 'office');
    if (type === 'boolean') return this._attr(cell, this.NS_OFFICE, 'boolean-value', 'office') === 'true' ? 'TRUE' : 'FALSE';
    if (['float', 'currency', 'percentage'].includes(type)) return this._attr(cell, this.NS_OFFICE, 'value', 'office');
    if (type === 'date') return this._attr(cell, this.NS_OFFICE, 'date-value', 'office');
    if (type === 'time') return this._attr(cell, this.NS_OFFICE, 'time-value', 'office');
    const stringValue = this._attr(cell, this.NS_OFFICE, 'string-value', 'office');
    return stringValue || this._elements(cell, 'p').map(paragraph => paragraph.textContent || '').join('\n');
  }

  static async read(input, title = 'Imported Spreadsheet') {
    const entries = await XLSXAdapter._readZip(input);
    const mime = entries.get('mimetype');
    if (!mime || new TextDecoder('utf-8', { fatal: true }).decode(mime) !== this.MIME) throw new Error('This OpenDocument file is not a spreadsheet');
    const content = this._xml(entries.get('content.xml'), 'content.xml');
    const spreadsheet = this._elements(content, 'spreadsheet').find(node => node.namespaceURI === this.NS_OFFICE);
    if (!spreadsheet) throw new Error('ODS spreadsheet content is missing');
    const tables = this._elements(spreadsheet, 'table').filter(table => {
      if (table.namespaceURI !== this.NS_TABLE) return false;
      let parent = table.parentElement;
      while (parent && parent !== spreadsheet && parent.namespaceURI !== this.NS_TABLE) parent = parent.parentElement;
      return parent === spreadsheet;
    });
    if (!tables.length || tables.length > this.MAX_SHEETS) throw new Error('ODS must contain between 1 and 100 sheets');

    const sheets = Object.create(null);
    const usedNames = new Set();
    let importedCells = 0;
    let maxRow = 30;
    let maxColumn = 15;
    let unsupportedFormulas = false;
    for (const table of tables) {
      let name = XLSXAdapter._safeSheetName(this._attr(table, this.NS_TABLE, 'name', 'table'), usedNames);
      if (['__proto__', 'constructor', 'prototype'].includes(name.toLowerCase())) name = XLSXAdapter._safeSheetName(`Sheet_${name}`, usedNames);
      const cells = {};
      const rows = this._elements(table, 'table-row').filter(row => {
        if (row.namespaceURI !== this.NS_TABLE) return false;
        let parent = row.parentElement;
        while (parent && parent !== table) {
          if (parent.namespaceURI === this.NS_TABLE && parent.localName === 'table') return false;
          parent = parent.parentElement;
        }
        return parent === table;
      });
      let rowNumber = 1;
      for (const row of rows) {
        const rowRepeat = Math.max(1, Math.min(this.MAX_ROWS, Number(this._attr(row, this.NS_TABLE, 'number-rows-repeated', 'table')) || 1));
        const rowCells = Array.from(row.children || []).filter(cell => cell.namespaceURI === this.NS_TABLE && ['table-cell', 'covered-table-cell'].includes(cell.localName));
        const parsed = [];
        let column = 1;
        for (const cell of rowCells) {
          const repeat = Math.max(1, Math.min(this.MAX_COLUMNS, Number(this._attr(cell, this.NS_TABLE, 'number-columns-repeated', 'table')) || 1));
          const sourceFormula = this._attr(cell, this.NS_TABLE, 'formula', 'table');
          if (sourceFormula && !this._formula(sourceFormula).supported) unsupportedFormulas = true;
          const value = cell.localName === 'covered-table-cell' ? '' : this._cellValue(cell, sourceFormula);
          if (value.length > 10000) throw new Error('ODS cell content exceeds the import limit');
          if (value !== '') {
            for (let col = column; col < column + repeat; col++) parsed.push([col, value]);
          }
          column += repeat;
          if (column > this.MAX_COLUMNS + 1) throw new Error('ODS exceeds the 1,000-column grid limit');
        }
        const finalRow = rowNumber + rowRepeat - 1;
        maxRow = Math.max(maxRow, finalRow);
        maxColumn = Math.max(maxColumn, column - 1);
        if (maxRow * maxColumn > this.MAX_AREA) throw new Error('ODS dimensions exceed the current 50,000-cell offline grid limit');
        if (parsed.length && rowRepeat > 1) {
          const repeatedRows = parsed.length * rowRepeat;
          if (importedCells + repeatedRows > this.MAX_CELLS) throw new Error('ODS contains more than 100,000 populated cells');
          for (let offset = 0; offset < rowRepeat; offset++) {
            for (const [col, value] of parsed) cells[this._coordinates(rowNumber + offset, col)] = { raw: value };
          }
          importedCells += repeatedRows;
        } else if (parsed.length) {
          for (const [col, value] of parsed) cells[this._coordinates(rowNumber, col)] = { raw: value };
          importedCells += parsed.length;
        }
        rowNumber = finalRow + 1;
        if (rowNumber > this.MAX_ROWS + 1) throw new Error('ODS exceeds the 10,000-row grid limit');
      }
      sheets[name] = cells;
    }
    return {
      format: 'SigmaOS.GridCraft', version: '2.0', title: String(title).slice(0, 1000), sheets,
      activeSheet: Object.keys(sheets)[0],
      omissions: [...(unsupportedFormulas ? ['formulas outside the supported single-sheet formula syntax'] : []), 'cell styles, charts, macros, and named ranges']
    };
  }

  static _exportFormula(formula) {
    let supported = true;
    const expression = this._formulaParts(formula.slice(1), part => part.replace(/\b([A-Z]{1,3}[1-9]\d*)\b/gi, ref => {
      if (!XLSXAdapter._columnIndex(ref.toUpperCase())) return ref;
      return `[.${ref.toUpperCase()}]`;
    }));
    const invalid = this._invalidFormulaParts(expression, part => part.replace(/\[\.[A-Z]{1,3}[1-9]\d*\]/g, ''));
    if (invalid) supported = false;
    return { value: `of:=${expression}`, supported };
  }

  static _exportCell(rawValue, computedValue, state) {
    const raw = String(rawValue ?? '');
    if (raw.startsWith('=')) {
      const formula = this._exportFormula(raw);
      if (!formula.supported) {
        state.unsupportedFormulas = true;
        return this._literalCell(computedValue ?? '');
      }
      const value = computedValue;
      if (typeof value === 'number' && Number.isFinite(value)) return `<table:table-cell table:formula="${this._esc(formula.value)}" office:value-type="float" office:value="${value}"/>`;
      return `<table:table-cell table:formula="${this._esc(formula.value)}" office:value-type="string" office:string-value="${this._esc(value ?? '')}"><text:p>${this._esc(value ?? '')}</text:p></table:table-cell>`;
    }
    return this._literalCell(raw);
  }

  static _literalCell(rawValue) {
    const raw = String(rawValue ?? '');
    if (/^(?:TRUE|FALSE)$/i.test(raw)) return `<table:table-cell office:value-type="boolean" office:boolean-value="${raw.toLowerCase()}"/>`;
    if (raw !== '' && Number.isFinite(Number(raw))) return `<table:table-cell office:value-type="float" office:value="${this._esc(raw)}"/>`;
    return `<table:table-cell office:value-type="string" office:string-value="${this._esc(raw)}"><text:p>${this._esc(raw)}</text:p></table:table-cell>`;
  }

  static write(sheets, title = 'SigmaOS Spreadsheet') {
    const entries = Object.entries(sheets || {});
    if (!entries.length || entries.length > this.MAX_SHEETS) throw new Error('Workbook must contain between 1 and 100 sheets');
    const usedNames = new Set();
    let totalCells = 0;
    const state = { unsupportedFormulas: false };
    const tables = entries.map(([rawName, cells]) => {
      const name = XLSXAdapter._safeSheetName(rawName, usedNames);
      if (['__proto__', 'constructor', 'prototype'].includes(name.toLowerCase())) throw new Error('Workbook contains a reserved sheet name');
      if (!cells || typeof cells !== 'object' || Array.isArray(cells)) throw new Error(`Sheet ${name} has invalid cell data`);
      const rows = new Map();
      let maxRow = 0;
      let maxColumn = 0;
      for (const [coord, cell] of Object.entries(cells)) {
        const position = XLSXAdapter._cellReference(coord);
        if (!position) continue;
        const raw = String(cell?.raw ?? cell?.value ?? cell ?? '');
        if (raw.length > 10000) throw new Error('Cell content exceeds the ODS export limit');
        if (raw === '') continue;
        if (!rows.has(position.row)) rows.set(position.row, []);
        rows.get(position.row).push({ ...position, raw, value: cell?.value });
        maxRow = Math.max(maxRow, position.row);
        maxColumn = Math.max(maxColumn, position.column);
        if (++totalCells > this.MAX_CELLS) throw new Error('Workbook exceeds the 100,000 populated cell export limit');
      }
      if (maxRow * Math.max(1, maxColumn) > this.MAX_AREA) throw new Error(`Sheet ${name} exceeds the 50,000-cell grid area`);
      const rowXml = [];
      let previousRow = 0;
      for (const [rowNumber, rowCells] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
        if (rowNumber - previousRow > 1) rowXml.push(`<table:table-row table:number-rows-repeated="${rowNumber - previousRow - 1}"/>`);
        const cellXml = [];
        let previousColumn = 0;
        for (const cell of rowCells.sort((a, b) => a.column - b.column)) {
          if (cell.column - previousColumn > 1) cellXml.push(`<table:table-cell table:number-columns-repeated="${cell.column - previousColumn - 1}"/>`);
          cellXml.push(this._exportCell(cell.raw, cell.value, state));
          previousColumn = cell.column;
        }
        rowXml.push(`<table:table-row>${cellXml.join('')}</table:table-row>`);
        previousRow = rowNumber;
      }
      return `<table:table table:name="${this._esc(name)}">${rowXml.join('')}</table:table>`;
    }).join('');

    const manifest = `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="${this.NS_MANIFEST}" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${this.MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
    const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="${this.NS_OFFICE}" xmlns:table="${this.NS_TABLE}" xmlns:text="${this.NS_TEXT}" office:version="1.3"><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="${this.NS_OFFICE}" xmlns:style="${this.NS_STYLE}" office:version="1.3"><office:styles/><office:automatic-styles/><office:master-styles/></office:document-styles>`;
    const metadata = `<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="${this.NS_OFFICE}" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3"><office:meta><dc:title>${this._esc(String(title).slice(0, 1000))}</dc:title><dc:creator>SigmaOS</dc:creator></office:meta></office:document-meta>`;
    const blob = XLSXAdapter._zipStored([
      ['mimetype', this.MIME], ['META-INF/manifest.xml', manifest], ['content.xml', content], ['styles.xml', styles], ['meta.xml', metadata]
    ], this.MIME);
    return { blob, omissions: [...(state.unsupportedFormulas ? ['some formulas'] : []), 'cell styles, charts, macros, and named ranges'] };
  }
}

window.ODSAdapter = ODSAdapter;
