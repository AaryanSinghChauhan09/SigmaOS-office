/** Shared CSV field quoting and spreadsheet formula-injection protection. */
window.CSVUtils = Object.freeze({
  escapeCell(value) {
    let text = String(value ?? '');
    const formulaLike = /^[\u0000-\u0020\uFEFF]*[=+\-@＝＋－＠]/u.test(text);
    const numericLiteral = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:e[+-]?\d+)?$/i.test(text.trim());
    if (formulaLike && !numericLiteral) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }
});
