/** Shared CSV field quoting and spreadsheet formula-injection protection. */
window.CSVUtils = Object.freeze({
  escapeCell(value) {
    let text = String(value ?? '');
    const formulaLike = /^[\u0000-\u0020\uFEFF]*[=+\-@＝＋－＠]/u.test(text);
    const numericLiteral = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:e[+-]?\d+)?$/i.test(text.trim());
    if (formulaLike && !numericLiteral) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  },

  parse(text, { maxRows = 10001, maxColumns = 50, maxFieldLength = 50000, maxTextLength = 25000000 } = {}) {
    if (typeof text !== 'string' || text.length > maxTextLength) throw new Error('CSV file exceeds the import limit');
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    let parsedRows = 0;
    const append = value => {
      field += value;
      if (field.length > maxFieldLength) throw new Error('CSV field is too long');
    };
    const pushField = () => {
      if (row.length >= maxColumns) throw new Error(`CSV supports at most ${maxColumns} columns`);
      row.push(field);
      field = '';
    };
    const pushRow = () => {
      pushField();
      if (row.some(value => value.length > 0)) {
        if (++parsedRows > maxRows) throw new Error('CSV contains too many rows');
        rows.push(row);
      }
      row = [];
    };
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (quoted) {
        if (character === '"' && text[index + 1] === '"') { append('"'); index++; }
        else if (character === '"') quoted = false;
        else append(character);
      } else if (character === '"' && field.length === 0) quoted = true;
      else if (character === ',') pushField();
      else if (character === '\n' || character === '\r') {
        if (character === '\r' && text[index + 1] === '\n') index++;
        pushRow();
      } else append(character);
    }
    if (quoted) throw new Error('CSV contains an unclosed quoted field');
    pushRow();
    return rows;
  }
});
