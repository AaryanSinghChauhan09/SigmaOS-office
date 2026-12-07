/** Bounded offline DOCX conversion for common text, headings, links, lists, and tables. */
class DOCXAdapter {
  static MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  static NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  static NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  static NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  static MAX_XML_BYTES = 20_000_000;

  static _elements(node, localName) {
    return XLSXAdapter._elements(node, localName);
  }

  static _children(node, localName) {
    return Array.from(node?.children || []).filter(child => child.localName === localName);
  }

  static _child(node, localName) {
    return this._children(node, localName)[0] || null;
  }

  static _value(node) {
    return node?.getAttributeNS(this.NS_W, 'val') || node?.getAttribute('w:val') || '';
  }

  static _enabled(node) {
    if (!node) return false;
    const value = this._value(node).toLowerCase();
    return !['0', 'false', 'off', 'none'].includes(value);
  }

  static _safeHref(href) {
    try {
      const url = new URL(href);
      return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : '';
    } catch (_) { return ''; }
  }

  static async read(input, title = 'Imported Document') {
    const entries = await XLSXAdapter._readZip(input);
    const documentBytes = entries.get('word/document.xml');
    if (!documentBytes || documentBytes.length > this.MAX_XML_BYTES) throw new Error('DOCX document content is missing or too large');
    const wordDocument = XLSXAdapter._xml(documentBytes, 'word/document.xml');
    const body = this._elements(wordDocument, 'body')[0];
    if (!body) throw new Error('DOCX body is missing');

    const relationships = new Map();
    const relBytes = entries.get('word/_rels/document.xml.rels');
    if (relBytes) {
      const relXml = XLSXAdapter._xml(relBytes, 'document relationships');
      for (const relation of this._elements(relXml, 'Relationship')) {
        relationships.set(relation.getAttribute('Id'), {
          target: relation.getAttribute('Target') || '',
          external: relation.getAttribute('TargetMode') === 'External'
        });
      }
    }

    const numbering = new Map();
    const numberBytes = entries.get('word/numbering.xml');
    if (numberBytes) {
      const numberXml = XLSXAdapter._xml(numberBytes, 'numbering');
      const abstractFormats = new Map();
      for (const abstract of this._elements(numberXml, 'abstractNum')) {
        const id = abstract.getAttributeNS(this.NS_W, 'abstractNumId') || abstract.getAttribute('w:abstractNumId') || '';
        const level = this._elements(abstract, 'lvl')[0];
        const format = this._value(this._child(level, 'numFmt'));
        abstractFormats.set(id, format === 'bullet' ? 'ul' : 'ol');
      }
      for (const number of this._elements(numberXml, 'num')) {
        const id = number.getAttributeNS(this.NS_W, 'numId') || number.getAttribute('w:numId') || '';
        const abstractId = this._value(this._child(number, 'abstractNumId'));
        numbering.set(id, abstractFormats.get(abstractId) || 'ul');
      }
    }

    let unsupportedImages = false;
    let blockCount = 0;
    let convertedNodes = 0;
    const appendInline = (parent, node) => {
      if (++convertedNodes > 100000) throw new Error('DOCX contains too many inline elements');
      if (node.localName === 'r') {
        const runProps = this._child(node, 'rPr');
        const span = document.createElement('span');
        const color = this._value(this._child(runProps, 'color'));
        if (/^[0-9a-f]{6}$/i.test(color)) span.style.color = `#${color}`;
        const size = Number(this._value(this._child(runProps, 'sz')));
        if (Number.isFinite(size) && size >= 12 && size <= 192) span.style.fontSize = `${size / 2}pt`;
        const fonts = this._child(runProps, 'rFonts');
        const font = fonts?.getAttributeNS(this.NS_W, 'ascii') || fonts?.getAttribute('w:ascii') || '';
        if (/^[\w -]{1,60}$/.test(font)) span.style.fontFamily = font;
        let content = span;
        const wrap = (tag, value) => {
          if (!value) return;
          const element = document.createElement(tag);
          content.appendChild(element);
          content = element;
        };
        wrap('strong', this._enabled(this._child(runProps, 'b')));
        wrap('em', this._enabled(this._child(runProps, 'i')));
        wrap('u', this._enabled(this._child(runProps, 'u')));
        wrap('s', this._enabled(this._child(runProps, 'strike')) || this._enabled(this._child(runProps, 'dstrike')));
        const highlight = this._value(this._child(runProps, 'highlight'));
        if (highlight && highlight !== 'none') {
          const colors = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000' };
          if (colors[highlight]) { const mark = document.createElement('mark'); mark.style.backgroundColor = colors[highlight]; content.appendChild(mark); content = mark; }
        }
        for (const child of Array.from(node.children)) {
          if (child.localName === 't') content.appendChild(document.createTextNode(child.textContent || ''));
          else if (child.localName === 'tab') content.appendChild(document.createTextNode('\t'));
          else if (child.localName === 'br' || child.localName === 'cr') content.appendChild(document.createElement('br'));
          else if (['drawing', 'pict', 'object'].includes(child.localName)) unsupportedImages = true;
        }
        if (span.childNodes.length) parent.appendChild(span);
        return;
      }
      if (node.localName === 'hyperlink') {
        const id = node.getAttributeNS(this.NS_R, 'id') || node.getAttribute('r:id');
        const relation = relationships.get(id);
        const href = relation?.external ? this._safeHref(relation.target) : '';
        const anchor = href ? document.createElement('a') : parent;
        if (href) { anchor.href = href; anchor.rel = 'noopener noreferrer'; }
        for (const child of Array.from(node.children)) appendInline(anchor, child);
        if (href) parent.appendChild(anchor);
        return;
      }
      if (['drawing', 'pict', 'object'].includes(node.localName)) { unsupportedImages = true; return; }
      if (['ins', 'sdtContent', 'smartTag', 'customXml'].includes(node.localName)) {
        for (const child of Array.from(node.children)) appendInline(parent, child);
      }
    };

    const makeParagraph = (paragraph, container, listType = '') => {
      if (++convertedNodes > 100000) throw new Error('DOCX contains too many document elements');
      const properties = this._child(paragraph, 'pPr');
      const styleName = this._value(this._child(properties, 'pStyle'));
      const heading = styleName.match(/^Heading([1-6])$/i);
      const block = document.createElement(heading ? `h${heading[1]}` : 'p');
      const alignment = this._value(this._child(properties, 'jc'));
      if (['left', 'center', 'right', 'both'].includes(alignment)) block.style.textAlign = alignment === 'both' ? 'justify' : alignment;
      const indent = Number(this._value(this._child(properties, 'ind')) && (this._child(properties, 'ind').getAttributeNS(this.NS_W, 'left') || this._child(properties, 'ind').getAttribute('w:left')));
      if (Number.isFinite(indent) && indent > 0 && indent < 2880) block.style.marginLeft = `${indent / 20}pt`;
      for (const child of Array.from(paragraph.children)) if (child.localName !== 'pPr') appendInline(block, child);
      if (listType) {
        const item = document.createElement('li');
        item.append(...Array.from(block.childNodes));
        container.appendChild(item);
      } else container.appendChild(block);
      if (++blockCount > 50000) throw new Error('DOCX contains too many document blocks');
      return block;
    };

    const makeTable = (table, container) => {
      if (++convertedNodes > 100000) throw new Error('DOCX contains too many document elements');
      const htmlTable = document.createElement('table');
      const tbody = document.createElement('tbody');
      for (const row of this._children(table, 'tr')) {
        if (++convertedNodes > 100000) throw new Error('DOCX contains too many table elements');
        const tr = document.createElement('tr');
        for (const cell of this._children(row, 'tc')) {
          if (++convertedNodes > 100000) throw new Error('DOCX contains too many table elements');
          const td = document.createElement('td');
          for (const block of Array.from(cell.children)) {
            if (block.localName === 'p') makeParagraph(block, td);
            else if (block.localName === 'tbl') makeTable(block, td);
          }
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
        if (++blockCount > 50000) throw new Error('DOCX contains too many document blocks');
      }
      htmlTable.appendChild(tbody);
      container.appendChild(htmlTable);
    };

    const html = document.createElement('div');
    let activeList = null;
    for (const block of Array.from(body.children)) {
      if (block.localName === 'p') {
        const pPr = this._child(block, 'pPr');
        const numPr = this._child(pPr, 'numPr');
        const numId = this._value(this._child(numPr, 'numId'));
        const listType = numbering.get(numId) || '';
        if (listType) {
          if (!activeList || activeList.localName !== listType) {
            activeList = document.createElement(listType);
            html.appendChild(activeList);
          }
          makeParagraph(block, activeList, listType);
        } else {
          activeList = null;
          makeParagraph(block, html);
        }
      } else if (block.localName === 'tbl') {
        activeList = null;
        makeTable(block, html);
      } else if (['drawing', 'pict', 'object', 'altChunk'].includes(block.localName)) {
        unsupportedImages = true;
      }
    }
    if (html.innerHTML.length > 5_000_000) throw new Error('Converted DOCX content exceeds the Writer size limit');
    return {
      html: html.innerHTML,
      title: String(title).slice(0, 1000),
      omissions: [
        ...(unsupportedImages ? ['Images and embedded objects'] : []),
        'Comments, tracked changes, and advanced page layout'
      ]
    };
  }

  static _escape(value) {
    return XLSXAdapter._xmlEscape(value);
  }

  static _runProperties(properties) {
    const tags = [];
    if (properties.font) tags.push(`<w:rFonts w:ascii="${this._escape(properties.font)}" w:hAnsi="${this._escape(properties.font)}"/>`);
    if (properties.bold) tags.push('<w:b/>');
    if (properties.italic) tags.push('<w:i/>');
    if (properties.strike) tags.push('<w:strike/>');
    if (properties.color) tags.push(`<w:color w:val="${properties.color}"/>`);
    if (properties.size) tags.push(`<w:sz w:val="${properties.size}"/><w:szCs w:val="${properties.size}"/>`);
    if (properties.underline) tags.push('<w:u w:val="single"/>');
    return tags.length ? `<w:rPr>${tags.join('')}</w:rPr>` : '';
  }

  static _inline(node, state, inherited = {}) {
    if (++state.nodes > 100000) throw new Error('Writer document contains too many elements for DOCX export');
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue || '';
      return text ? `<w:r>${this._runProperties(inherited)}<w:t xml:space="preserve">${this._escape(text)}</w:t></w:r>` : '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE || ['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'IMG', 'INPUT'].includes(node.tagName)) return '';
    if (node.tagName === 'BR') return '<w:r><w:br/></w:r>';
    if (node.tagName === 'A') {
      const href = this._safeHref(node.getAttribute('href') || '');
      if (href) {
        let id = state.hyperlinkIds.get(href);
        if (!id) {
          id = `rId${state.nextRelationship++}`;
          state.hyperlinkIds.set(href, id);
          state.relationships.push(`<Relationship Id="${id}" Type="${this.NS_R}/hyperlink" Target="${this._escape(href)}" TargetMode="External"/>`);
        }
        return `<w:hyperlink r:id="${id}">${Array.from(node.childNodes).map(child => this._inline(child, state, inherited)).join('')}</w:hyperlink>`;
      }
    }
    const properties = { ...inherited };
    if (['B', 'STRONG'].includes(node.tagName)) properties.bold = true;
    if (['I', 'EM'].includes(node.tagName)) properties.italic = true;
    if (node.tagName === 'U') properties.underline = true;
    if (['S', 'STRIKE', 'DEL'].includes(node.tagName)) properties.strike = true;
    if (/^(?:bold|[6-9]00)$/.test(node.style?.fontWeight || '')) properties.bold = true;
    if (node.style?.fontStyle === 'italic' || node.style?.fontStyle === 'oblique') properties.italic = true;
    const decoration = node.style?.textDecorationLine || node.style?.textDecoration || '';
    if (/underline/.test(decoration)) properties.underline = true;
    if (/line-through/.test(decoration)) properties.strike = true;
    const color = node.style?.color || '';
    const hex = color.match(/^#([\da-f]{6})$/i);
    if (hex) properties.color = hex[1].toUpperCase();
    const size = node.style?.fontSize?.match(/^(\d+(?:\.\d+)?)pt$/i);
    if (size) properties.size = Math.max(12, Math.min(192, Math.round(Number(size[1]) * 2)));
    const font = node.style?.fontFamily?.replace(/^['"]|['"]$/g, '').split(',')[0].trim();
    if (font && /^[\w -]{1,60}$/.test(font)) properties.font = font;
    return Array.from(node.childNodes).map(child => this._inline(child, state, properties)).join('');
  }

  static _paragraph(node, state, options = {}) {
    const properties = [];
    const heading = node.tagName?.match(/^H([1-6])$/);
    if (heading) properties.push(`<w:pStyle w:val="Heading${heading[1]}"/>`);
    if (options.numId) properties.push(`<w:numPr><w:ilvl w:val="${options.level || 0}"/><w:numId w:val="${options.numId}"/></w:numPr>`);
    if (node.tagName === 'BLOCKQUOTE') properties.push('<w:ind w:left="720"/>');
    const alignment = node.style?.textAlign;
    if (['left', 'center', 'right', 'justify'].includes(alignment)) properties.push(`<w:jc w:val="${alignment === 'justify' ? 'both' : alignment}"/>`);
    const pPr = properties.length ? `<w:pPr>${properties.join('')}</w:pPr>` : '';
    const contents = Array.from(node.childNodes).map(child => this._inline(child, state)).join('');
    return `<w:p>${pPr}${contents || '<w:r><w:t></w:t></w:r>'}</w:p>`;
  }

  static _blocks(nodes, state) {
    const blocks = [];
    for (const node of Array.from(nodes)) {
      if (++state.nodes > 100000) throw new Error('Writer document contains too many elements for DOCX export');
      if (node.nodeType === Node.TEXT_NODE) {
        if ((node.nodeValue || '').trim()) blocks.push(`<w:p><w:r><w:t xml:space="preserve">${this._escape(node.nodeValue)}</w:t></w:r></w:p>`);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || ['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'IMG', 'INPUT'].includes(node.tagName)) continue;
      if (node.tagName === 'TABLE') {
        const rows = Array.from(node.querySelectorAll(':scope > tbody > tr, :scope > thead > tr, :scope > tfoot > tr, :scope > tr'));
        const rowXml = rows.map(row => {
          if (++state.nodes > 100000) throw new Error('Writer document contains too many table rows');
          const cells = Array.from(row.children).filter(cell => ['TD', 'TH'].includes(cell.tagName));
          if (!cells.length) return '<w:tr><w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p/></w:tc></w:tr>';
          const cellXml = cells.map(cell => {
            if (++state.nodes > 100000) throw new Error('Writer document contains too many table cells');
            return `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${this._blocks(cell.childNodes, state).join('') || '<w:p/>'}</w:tc>`;
          }).join('');
          return `<w:tr>${cellXml}</w:tr>`;
        }).join('');
        const columnCount = Math.max(1, ...rows.map(row => Array.from(row.children).filter(cell => ['TD', 'TH'].includes(cell.tagName)).length));
        const grid = `<w:tblGrid>${Array.from({ length: columnCount }, () => '<w:gridCol w:w="2400"/>').join('')}</w:tblGrid>`;
        blocks.push(`<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="B7C9D6"/><w:left w:val="single" w:sz="4" w:color="B7C9D6"/><w:bottom w:val="single" w:sz="4" w:color="B7C9D6"/><w:right w:val="single" w:sz="4" w:color="B7C9D6"/><w:insideH w:val="single" w:sz="4" w:color="B7C9D6"/><w:insideV w:val="single" w:sz="4" w:color="B7C9D6"/></w:tblBorders></w:tblPr>${grid}${rowXml}</w:tbl>`);
      } else if (node.tagName === 'UL' || node.tagName === 'OL') {
        const numId = node.tagName === 'UL' ? 1 : 2;
        for (const item of Array.from(node.children).filter(child => child.tagName === 'LI')) {
          if (++state.nodes > 100000) throw new Error('Writer document contains too many list items');
          blocks.push(this._paragraph(item, state, { numId }));
        }
      } else if (['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'].includes(node.tagName)) {
        blocks.push(this._paragraph(node, state));
      } else if (['DIV', 'SECTION', 'ARTICLE', 'MAIN'].includes(node.tagName)) {
        blocks.push(...this._blocks(node.childNodes, state));
      } else {
        blocks.push(this._paragraph(node, state));
      }
    }
    return blocks;
  }

  static write(html, title = 'SigmaOS Document') {
    if (typeof html !== 'string' || html.length > 5_000_000) throw new Error('Writer content exceeds the DOCX export limit');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const state = { hyperlinkIds: new Map(), relationships: [], nextRelationship: 1, nodes: 0 };
    const bodyContent = this._blocks(parsed.body.childNodes, state).join('');
    const numbering = `<w:numbering xmlns:w="${this.NS_W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
    const hasLists = /<(?:ul|ol)(?:\s|>)/i.test(parsed.body.innerHTML);
    const documentRelationships = [...(hasLists ? [`<Relationship Id="rId${state.nextRelationship++}" Type="${this.NS_R}/numbering" Target="numbering.xml"/>`] : []), ...state.relationships].join('');
    const contentTypes = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${hasLists ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ''}</Types>`;
    const rootRelationships = `<Relationships xmlns="${this.NS_REL}"><Relationship Id="rId1" Type="${this.NS_R}/officeDocument" Target="word/document.xml"/></Relationships>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${this.NS_W}" xmlns:r="${this.NS_R}"><w:body>${bodyContent}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const files = [
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>${contentTypes}`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>${rootRelationships}`],
      ['word/document.xml', documentXml]
    ];
    if (documentRelationships) files.push(['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${this.NS_REL}">${documentRelationships}</Relationships>`]);
    if (hasLists) files.push(['word/numbering.xml', `<?xml version="1.0" encoding="UTF-8"?>${numbering}`]);
    return XLSXAdapter._zipStored(files, this.MIME);
  }
}

window.DOCXAdapter = DOCXAdapter;
