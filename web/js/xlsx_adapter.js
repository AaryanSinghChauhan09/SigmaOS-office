/** Minimal bounded XLSX reader/writer using browser APIs only. */
class XLSXAdapter {
  static MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  static MAX_ARCHIVE_BYTES = 50_000_000;
  static MAX_ENTRY_BYTES = 20_000_000;
  static MAX_CELLS = 100_000;

  static _crcTable() {
    if (this.crcTable) return this.crcTable;
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let value = n;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      table[n] = value >>> 0;
    }
    this.crcTable = table;
    return table;
  }

  static _crc32(bytes) {
    const table = this._crcTable();
    let crc = 0xffffffff;
    for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  static async _readZip(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.byteLength < 22 || bytes.byteLength > this.MAX_ARCHIVE_BYTES) throw new Error('XLSX archive size is unsupported');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const min = Math.max(0, bytes.length - 65_557);
    let end = -1;
    for (let offset = bytes.length - 22; offset >= min; offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { end = offset; break; }
    }
    if (end < 0) throw new Error('XLSX ZIP directory was not found');
    if (end + 22 + view.getUint16(end + 20, true) !== bytes.length) throw new Error('XLSX ZIP directory terminator is invalid');
    const entryCount = view.getUint16(end + 10, true);
    const directorySize = view.getUint32(end + 12, true);
    const directoryOffset = view.getUint32(end + 16, true);
    if (entryCount > 2000 || directoryOffset + directorySize > end) throw new Error('XLSX ZIP directory is invalid');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const entries = new Map();
    let offset = directoryOffset;
    let totalExpanded = 0;
    for (let i = 0; i < entryCount; i++) {
      if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw new Error('XLSX ZIP entry is invalid');
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      const crc = view.getUint32(offset + 16, true);
      const compressedSize = view.getUint32(offset + 20, true);
      const expandedSize = view.getUint32(offset + 24, true);
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const next = offset + 46 + nameLength + extraLength + commentLength;
      if (next > bytes.length || (flags & 1) || ![0, 8].includes(method) ||
          expandedSize > this.MAX_ENTRY_BYTES || compressedSize > this.MAX_ARCHIVE_BYTES) {
        throw new Error('XLSX contains an unsupported or oversized ZIP entry');
      }
      const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      if (!name || name.startsWith('/') || name.split('/').includes('..')) throw new Error('XLSX contains an unsafe path');
      totalExpanded += expandedSize;
      if (totalExpanded > this.MAX_ARCHIVE_BYTES) throw new Error('XLSX expands beyond the import limit');
      if (name.endsWith('/')) { offset = next; continue; }
      if (entries.has(name)) throw new Error('XLSX contains duplicate ZIP paths');
      if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('XLSX local ZIP header is invalid');
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      if (dataOffset + compressedSize > bytes.length) throw new Error('XLSX ZIP data is truncated');
      const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);
      let data;
      if (method === 0) data = compressed.slice();
      else {
        if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot decompress XLSX files offline');
        try {
          const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          data = new Uint8Array(await new Response(stream).arrayBuffer());
        } catch (_) {
          throw new Error('XLSX uses a compression format unavailable in this browser');
        }
      }
      if (data.length !== expandedSize || this._crc32(data) !== crc) throw new Error('XLSX ZIP entry failed its integrity check');
      entries.set(name, data);
      offset = next;
    }
    return entries;
  }

  static _xml(bytes, path) {
    if (!bytes) throw new Error(`XLSX is missing ${path}`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (/<!DOCTYPE/i.test(text)) throw new Error('XLSX XML declarations are not supported');
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (xml.querySelector('parsererror')) throw new Error(`XLSX XML is malformed: ${path}`);
    return xml;
  }

  static _elements(parent, localName) {
    return Array.from(parent.getElementsByTagNameNS('*', localName));
  }

  static _columnIndex(ref) {
    const match = String(ref || '').match(/^([A-Z]{1,3})([1-9]\d*)$/i);
    if (!match) return null;
    let column = 0;
    for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
    const row = Number(match[2]);
    if (row > 10000 || column > 1000) return null;
    return { row, column };
  }

  static _safeSheetName(name, used) {
    let safe = String(name || '').replace(/[^A-Za-z0-9 _-]/g, '_').trim();
    if (!/^[A-Za-z]/.test(safe)) safe = `Sheet_${safe}`;
    safe = safe.slice(0, 31) || 'Sheet1';
    let candidate = safe;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      const tail = `_${suffix++}`;
      candidate = `${safe.slice(0, 31 - tail.length)}${tail}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  }

  static async read(input, title = 'Imported Spreadsheet') {
    const entries = await this._readZip(input);
    const workbook = this._xml(entries.get('xl/workbook.xml'), 'xl/workbook.xml');
    const relationships = this._xml(entries.get('xl/_rels/workbook.xml.rels'), 'workbook relationships');
    const relationshipTargets = new Map(this._elements(relationships, 'Relationship').map(item => [
      item.getAttribute('Id'), item.getAttribute('Target')
    ]));
    const sharedStrings = [];
    if (entries.has('xl/sharedStrings.xml')) {
      const sharedXml = this._xml(entries.get('xl/sharedStrings.xml'), 'shared strings');
      for (const item of this._elements(sharedXml, 'si')) {
        sharedStrings.push(item.textContent || '');
        if (sharedStrings.length > 1_000_000) throw new Error('XLSX contains too many shared strings');
      }
    }
    const sheets = {};
    const usedNames = new Set();
    let importedCells = 0;
    let maxRow = 30;
    let maxColumn = 15;
    const sheetNodes = this._elements(workbook, 'sheet');
    if (!sheetNodes.length || sheetNodes.length > 100) throw new Error('XLSX must contain between 1 and 100 worksheets');
    for (const sheetNode of sheetNodes) {
      const relId = sheetNode.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheetNode.getAttribute('r:id');
      const target = relationshipTargets.get(relId);
      if (!target) throw new Error('XLSX worksheet relationship is missing');
      let path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      const parts = [];
      for (const part of path.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') { if (!parts.length) throw new Error('XLSX worksheet path is invalid'); parts.pop(); }
        else parts.push(part);
      }
      path = parts.join('/');
      if (!path.startsWith('xl/')) throw new Error('XLSX worksheet path is outside the workbook');
      const sheetXml = this._xml(entries.get(path), path);
      const cells = {};
      for (const cell of this._elements(sheetXml, 'c')) {
        const coord = this._columnIndex(cell.getAttribute('r'));
        if (!coord) continue;
        maxRow = Math.max(maxRow, coord.row);
        maxColumn = Math.max(maxColumn, coord.column);
        const formula = this._elements(cell, 'f')[0];
        const valueNode = this._elements(cell, 'v')[0];
        const inlineNode = this._elements(cell, 'is')[0];
        const type = cell.getAttribute('t');
        let raw = '';
        if (formula && formula.textContent.trim()) raw = `=${formula.textContent.trim()}`;
        else if (type === 'inlineStr') raw = inlineNode?.textContent || '';
        else if (valueNode) {
          const value = valueNode.textContent || '';
          if (type === 's') {
            const index = Number(value);
            if (!Number.isInteger(index) || index < 0 || index >= sharedStrings.length) throw new Error('XLSX shared string reference is invalid');
            raw = sharedStrings[index];
          } else if (type === 'b') raw = value === '1' ? 'TRUE' : 'FALSE';
          else if (type === 'e') raw = `#${value}`;
          else raw = value;
        }
        if (!raw) continue;
        if (String(raw).length > 10000) throw new Error('XLSX cell content exceeds the import limit');
        let colNumber = coord.column;
        let colName = '';
        while (colNumber > 0) { const remainder = (colNumber - 1) % 26; colName = String.fromCharCode(65 + remainder) + colName; colNumber = Math.floor((colNumber - 1) / 26); }
        cells[`${colName}${coord.row}`] = { raw: String(raw) };
        if (++importedCells > this.MAX_CELLS) throw new Error('XLSX contains more than 100,000 populated cells');
      }
      const name = this._safeSheetName(sheetNode.getAttribute('name'), usedNames);
      sheets[name] = cells;
    }
    if (maxRow * maxColumn > 50_000) throw new Error('XLSX dimensions exceed the current 50,000-cell offline grid limit');
    const activeSheet = Object.keys(sheets)[0];
    return { format: 'SigmaOS.GridCraft', version: '2.0', title: String(title).slice(0, 1000), sheets, activeSheet };
  }

  static _xmlEscape(value) {
    return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  static _cellReference(coord) {
    const match = String(coord).toUpperCase().match(/^([A-Z]{1,3})([1-9]\d*)$/);
    if (!match) return null;
    let column = 0;
    for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64;
    const row = Number(match[2]);
    return row <= 10000 && column <= 1000 ? { ref: `${match[1]}${row}`, row, column } : null;
  }

  static _worksheetXml(cells) {
    const rows = new Map();
    for (const [coord, cell] of Object.entries(cells || {})) {
      const position = this._cellReference(coord);
      if (!position) continue;
      if (!rows.has(position.row)) rows.set(position.row, []);
      rows.get(position.row).push({ ...position, raw: String(cell?.raw ?? cell?.value ?? cell ?? ''), value: cell?.value });
    }
    const rowXml = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([rowNumber, rowCells]) => {
      const cellXml = rowCells.sort((a, b) => a.column - b.column).map(cell => {
        const raw = cell.raw;
        if (raw.startsWith('=')) {
          const value = cell.value;
          if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${cell.ref}"><f>${this._xmlEscape(raw.slice(1))}</f><v>${value}</v></c>`;
          if (typeof value === 'boolean') return `<c r="${cell.ref}" t="b"><f>${this._xmlEscape(raw.slice(1))}</f><v>${value ? '1' : '0'}</v></c>`;
          if (typeof value === 'string' && value.startsWith('#')) return `<c r="${cell.ref}" t="e"><f>${this._xmlEscape(raw.slice(1))}</f><v>${this._xmlEscape(value)}</v></c>`;
          return `<c r="${cell.ref}" t="str"><f>${this._xmlEscape(raw.slice(1))}</f><v>${this._xmlEscape(value ?? '')}</v></c>`;
        }
        if (/^(?:TRUE|FALSE)$/i.test(raw)) return `<c r="${cell.ref}" t="b"><v>${raw.toUpperCase() === 'TRUE' ? '1' : '0'}</v></c>`;
        if (raw !== '' && Number.isFinite(Number(raw))) return `<c r="${cell.ref}"><v>${this._xmlEscape(raw)}</v></c>`;
        return `<c r="${cell.ref}" t="inlineStr"><is><t xml:space="preserve">${this._xmlEscape(raw)}</t></is></c>`;
      }).join('');
      return `<row r="${rowNumber}">${cellXml}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
  }

  static _zipStored(files, mime = this.MIME) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;
    for (const [name, text] of files) {
      const nameBytes = encoder.encode(name);
      const data = encoder.encode(text);
      if (nameBytes.length > 65535 || data.length > this.MAX_ENTRY_BYTES) throw new Error('XLSX export entry is too large');
      const crc = this._crc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true); lv.setUint16(12, 0x0021, true); lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true); lv.setUint16(26, nameBytes.length, true); local.set(nameBytes, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true); cv.setUint16(14, 0x0021, true); cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, localOffset, true); central.set(nameBytes, 46);
      centralParts.push(central);
      localOffset += local.length + data.length;
    }
    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const count = centralParts.length;
    if (localOffset + centralSize + 22 > this.MAX_ARCHIVE_BYTES || count > 65535) throw new Error('XLSX export exceeds the 50 MB limit');
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, count, true); ev.setUint16(10, count, true);
    ev.setUint32(12, centralSize, true); ev.setUint32(16, localOffset, true);
    return new Blob([...localParts, ...centralParts, end], { type: mime });
  }

  static write(sheets, title = 'SigmaOS Spreadsheet') {
    const entries = Object.entries(sheets || {});
    if (!entries.length || entries.length > 100) throw new Error('Workbook must contain between 1 and 100 sheets');
    const safeEntries = entries.map(([name, cells]) => {
      if (!/^[A-Za-z][A-Za-z0-9 _-]{0,30}$/.test(name)) throw new Error('Workbook contains an unsupported sheet name');
      return [name, cells];
    });
    const sheetNodes = safeEntries.map(([name], index) => `<sheet name="${this._xmlEscape(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('');
    const relationshipNodes = safeEntries.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('');
    const typeNodes = safeEntries.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
    const files = [
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${typeNodes}</Types>`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNodes}</sheets><calcPr calcMode="auto" fullCalcOnLoad="1"/></workbook>`],
      ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationshipNodes}</Relationships>`]
    ];
    let cellCount = 0;
    safeEntries.forEach(([name, cells], index) => {
      if (!cells || typeof cells !== 'object' || Array.isArray(cells)) throw new Error(`Sheet ${name} has invalid cell data`);
      cellCount += Object.keys(cells).length;
      if (cellCount > this.MAX_CELLS) throw new Error('Workbook exceeds the 100,000 cell export limit');
      files.push([`xl/worksheets/sheet${index + 1}.xml`, this._worksheetXml(cells)]);
    });
    return this._zipStored(files);
  }
}

window.XLSXAdapter = XLSXAdapter;
