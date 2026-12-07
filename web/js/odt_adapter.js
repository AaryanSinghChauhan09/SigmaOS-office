/** Bounded offline ODT conversion for editable text, headings, lists, and tables. */
class ODTAdapter {
  static MIME = 'application/vnd.oasis.opendocument.text';
  static NS_OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  static NS_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  static NS_TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
  static NS_STYLE = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
  static NS_FO = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
  static NS_XLINK = 'http://www.w3.org/1999/xlink';
  static NS_MANIFEST = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
  static MAX_XML_BYTES = 20_000_000;
  static MAX_NODES = 100_000;

  static _elements(node, name) { return XLSXAdapter._elements(node, name); }
  static _children(node, name) { return Array.from(node?.children || []).filter(child => child.localName === name); }
  static _child(node, name) { return this._children(node, name)[0] || null; }
  static _attr(node, namespace, name, prefix) { return node?.getAttributeNS(namespace, name) || node?.getAttribute(`${prefix}:${name}`) || ''; }
  static _esc(value) { return XLSXAdapter._xmlEscape(value); }

  static _xml(bytes, path) {
    if (!bytes || bytes.length > this.MAX_XML_BYTES) throw new Error(`ODT is missing or has oversized ${path}`);
    return XLSXAdapter._xml(bytes, path);
  }

  static async read(input, fallbackTitle = 'Imported Document') {
    const entries = await XLSXAdapter._readZip(input);
    const mimeBytes = entries.get('mimetype');
    const mime = mimeBytes ? new TextDecoder('utf-8', { fatal: true }).decode(mimeBytes) : '';
    if (mime !== this.MIME) throw new Error('This OpenDocument file is not a text document');
    const content = this._xml(entries.get('content.xml'), 'content.xml');
    const officeText = this._elements(content, 'text').find(node => node.namespaceURI === this.NS_OFFICE);
    if (!officeText) throw new Error('ODT text content is missing');

    const styles = new Map();
    const listStyles = new Map();
    const styleBytes = entries.get('styles.xml');
    const styleDocument = styleBytes ? this._xml(styleBytes, 'styles.xml') : null;
    for (const sourceDocument of [content, ...(styleDocument ? [styleDocument] : [])]) {
      for (const style of this._elements(sourceDocument, 'style')) {
        if (style.namespaceURI !== this.NS_STYLE || this._attr(style, this.NS_STYLE, 'family', 'style') !== 'text') continue;
        const name = this._attr(style, this.NS_STYLE, 'name', 'style');
        const props = this._child(style, 'text-properties');
        if (!name || !props) continue;
        styles.set(name, {
          bold: /bold|700|800|900/i.test(this._attr(props, this.NS_FO, 'font-weight', 'fo')),
          italic: /italic|oblique/i.test(this._attr(props, this.NS_FO, 'font-style', 'fo')),
          underline: this._attr(props, this.NS_STYLE, 'text-underline-style', 'style') !== 'none' && Boolean(this._attr(props, this.NS_STYLE, 'text-underline-style', 'style')),
          strike: this._attr(props, this.NS_STYLE, 'text-line-through-style', 'style') !== 'none' && Boolean(this._attr(props, this.NS_STYLE, 'text-line-through-style', 'style')),
          color: this._attr(props, this.NS_FO, 'color', 'fo')
        });
      }
      for (const listStyle of this._elements(sourceDocument, 'list-style')) {
        const name = this._attr(listStyle, this.NS_STYLE, 'name', 'style');
        if (name) listStyles.set(name, this._children(listStyle, 'list-level-style-number').length ? 'ol' : 'ul');
      }
    }

    const template = document.createElement('template');
    let nodes = 0;
    let characters = 0;
    let unsupportedImages = false;
    const appendText = (parent, value) => {
      characters += value.length;
      if (characters > 5_000_000) throw new Error('ODT expands beyond the Writer content limit');
      parent.appendChild(document.createTextNode(value));
    };
    const appendChildren = (parent, source) => {
      for (const child of Array.from(source.childNodes)) {
        if (++nodes > this.MAX_NODES) throw new Error('ODT contains too many document elements');
        if (child.nodeType === Node.TEXT_NODE) {
          appendText(parent, child.nodeValue || '');
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const local = child.localName;
        if (local === 's' && child.namespaceURI === this.NS_TEXT) {
          const count = Math.min(10000, Math.max(1, Number(this._attr(child, this.NS_TEXT, 'c', 'text')) || 1));
          appendText(parent, ' '.repeat(count));
        } else if (local === 'tab' && child.namespaceURI === this.NS_TEXT) {
          appendText(parent, '\t');
        } else if (local === 'line-break' && child.namespaceURI === this.NS_TEXT) {
          parent.appendChild(document.createElement('br'));
        } else if (local === 'a' && child.namespaceURI === this.NS_TEXT) {
          const href = this._attr(child, this.NS_XLINK, 'href', 'xlink');
          let target = null;
          try { const url = new URL(href); if (['https:', 'http:', 'mailto:'].includes(url.protocol)) target = document.createElement('a'); } catch (_) {}
          if (target) { target.href = href; target.rel = 'noopener noreferrer'; }
          appendChildren(target || parent, child);
          if (target) parent.appendChild(target);
        } else if (local === 'span' && child.namespaceURI === this.NS_TEXT) {
          const name = this._attr(child, this.NS_TEXT, 'style-name', 'text');
          const style = styles.get(name) || {};
          const span = document.createElement('span');
          if (/^#[\da-f]{6}$/i.test(style.color || '')) span.style.color = style.color;
          let content = span;
          for (const [enabled, tag] of [[style.bold, 'strong'], [style.italic, 'em'], [style.underline, 'u'], [style.strike, 's']]) {
            if (enabled) { const wrapper = document.createElement(tag); content.appendChild(wrapper); content = wrapper; }
          }
          appendChildren(content, child);
          parent.appendChild(span);
        } else if (local === 'frame' || local === 'object' || local === 'draw:image') {
          unsupportedImages = true;
        } else {
          appendChildren(parent, child);
        }
      }
    };
    const blocks = (source, parent) => {
      for (const child of Array.from(source.children || [])) {
        if (++nodes > this.MAX_NODES) throw new Error('ODT contains too many document elements');
        const local = child.localName;
        if (child.namespaceURI === this.NS_TEXT && (local === 'p' || local === 'h')) {
          const level = local === 'h' ? Math.min(6, Math.max(1, Number(this._attr(child, this.NS_TEXT, 'outline-level', 'text')) || 1)) : 0;
          const block = document.createElement(level ? `h${level}` : 'p');
          appendChildren(block, child);
          parent.appendChild(block);
        } else if (child.namespaceURI === this.NS_TEXT && local === 'list') {
          const list = document.createElement(listStyles.get(this._attr(child, this.NS_TEXT, 'style-name', 'text')) || 'ul');
          for (const item of this._children(child, 'list-item')) {
            const li = document.createElement('li');
            blocks(item, li);
            list.appendChild(li);
          }
          parent.appendChild(list);
        } else if (child.namespaceURI === this.NS_TABLE && local === 'table') {
          const table = document.createElement('table');
          for (const row of this._elements(child, 'table-row').filter(item => {
            if (item.namespaceURI !== this.NS_TABLE) return false;
            let ancestor = item.parentElement;
            while (ancestor && ancestor !== child) {
              if (ancestor.namespaceURI === this.NS_TABLE && ancestor.localName === 'table') return false;
              ancestor = ancestor.parentElement;
            }
            return ancestor === child;
          })) {
            const tr = document.createElement('tr');
            for (const cell of Array.from(row.children || []).filter(item =>
              item.namespaceURI === this.NS_TABLE && ['table-cell', 'covered-table-cell'].includes(item.localName))) {
              const td = document.createElement('td');
              if (cell.localName === 'table-cell') blocks(cell, td);
              if (!td.childNodes.length) td.appendChild(document.createElement('p'));
              tr.appendChild(td);
            }
            if (tr.children.length) table.appendChild(tr);
          }
          if (table.rows.length) parent.appendChild(table);
        } else if (local === 'list-header') {
          blocks(child, parent);
        }
      }
    };
    blocks(officeText, template.content);
    if (template.innerHTML.length > 5_000_000) throw new Error('Converted ODT exceeds the Writer content limit');
    let title = fallbackTitle;
    const metaBytes = entries.get('meta.xml');
    if (metaBytes) {
      const meta = this._xml(metaBytes, 'meta.xml');
      const dcTitle = this._elements(meta, 'title').find(node => node.namespaceURI === 'http://purl.org/dc/elements/1.1/');
      if (dcTitle?.textContent?.trim()) title = dcTitle.textContent.trim().slice(0, 1000);
    }
    return { title: String(title).slice(0, 1000), html: template.innerHTML, omissions: [...(unsupportedImages ? ['images and embedded objects'] : []), 'page layout, comments, and tracked changes'] };
  }

  static _styleFor(element, state) {
    const css = element.getAttribute?.('style') || '';
    const weight = element.tagName === 'B' || element.tagName === 'STRONG' || /(?:^|;)\s*font-weight\s*:\s*(?:bold|[7-9]00)/i.test(css);
    const italic = element.tagName === 'I' || element.tagName === 'EM' || /font-style\s*:\s*italic/i.test(css);
    const underline = element.tagName === 'U' || /text-decoration(?:-line)?\s*:[^;]*underline/i.test(css);
    const strike = element.tagName === 'S' || element.tagName === 'STRIKE' || /text-decoration(?:-line)?\s*:[^;]*line-through/i.test(css);
    const color = (css.match(/(?:^|;)\s*color\s*:\s*(#[\da-f]{6})\b/i) || [])[1]?.toUpperCase() || '';
    if (!weight && !italic && !underline && !strike && !color) return '';
    const signature = `${weight}:${italic}:${underline}:${strike}:${color}`;
    if (!state.textStyles.has(signature)) {
      const name = `T${state.textStyles.size + 1}`;
      state.textStyles.set(signature, { name, weight, italic, underline, strike, color });
    }
    return state.textStyles.get(signature).name;
  }

  static _inline(node, state) {
    if (++state.nodes > this.MAX_NODES) throw new Error('Writer document contains too many elements for ODT export');
    if (node.nodeType === Node.TEXT_NODE) return this._esc(node.nodeValue || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName;
    if (tag === 'BR') return '<text:line-break/>';
    if (tag === 'IMG' || tag === 'INPUT') { state.omissions.add(tag === 'IMG' ? 'images' : 'form controls'); return ''; }
    let content = Array.from(node.childNodes).map(child => this._inline(child, state)).join('');
    if (tag === 'A') {
      try {
        const url = new URL(node.getAttribute('href') || '');
        if (['http:', 'https:', 'mailto:'].includes(url.protocol)) content = `<text:a xlink:href="${this._esc(url.href)}">${content}</text:a>`;
      } catch (_) {}
    }
    const styleName = this._styleFor(node, state);
    if (styleName && content) content = `<text:span text:style-name="${styleName}">${content}</text:span>`;
    return content;
  }

  static _blocks(nodes, state) {
    const output = [];
    for (const node of Array.from(nodes)) {
      if (node.nodeType === Node.TEXT_NODE && !node.nodeValue.trim()) continue;
      if (++state.nodes > this.MAX_NODES) throw new Error('Writer document contains too many blocks for ODT export');
      if (node.nodeType !== Node.ELEMENT_NODE) {
        output.push(`<text:p>${this._inline(node, state)}</text:p>`);
        continue;
      }
      const tag = node.tagName;
      if (/^H[1-6]$/.test(tag)) {
        output.push(`<text:h text:outline-level="${tag.slice(1)}">${this._inline(node, state)}</text:h>`);
      } else if (tag === 'UL' || tag === 'OL') {
        const items = Array.from(node.children).filter(child => child.tagName === 'LI').map(item => `<text:list-item>${this._blocks(item.childNodes, state).join('') || '<text:p/>'}</text:list-item>`).join('');
        output.push(`<text:list text:style-name="${tag === 'OL' ? 'NumberedList' : 'BulletList'}">${items}</text:list>`);
      } else if (tag === 'TABLE') {
        const rows = Array.from(node.querySelectorAll(':scope > tbody > tr, :scope > thead > tr, :scope > tfoot > tr, :scope > tr')).map(row => {
          const cells = Array.from(row.children).filter(cell => ['TD', 'TH'].includes(cell.tagName)).map(cell => `<table:table-cell office:value-type="string">${this._blocks(cell.childNodes, state).join('') || '<text:p/>'}</table:table-cell>`).join('');
          return cells ? `<table:table-row>${cells}</table:table-row>` : '';
        }).join('');
        if (rows) output.push(`<table:table>${rows}</table:table>`);
      } else if (['P', 'BLOCKQUOTE', 'PRE'].includes(tag)) {
        output.push(`<text:p>${this._inline(node, state)}</text:p>`);
      } else if (['DIV', 'SECTION', 'ARTICLE', 'MAIN'].includes(tag)) {
        output.push(...this._blocks(node.childNodes, state));
      } else {
        output.push(`<text:p>${this._inline(node, state)}</text:p>`);
      }
    }
    return output;
  }

  static write(html, title = 'SigmaOS Document') {
    if (typeof html !== 'string' || html.length > 5_000_000) throw new Error('Writer content exceeds the ODT export limit');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const state = { nodes: 0, textStyles: new Map(), omissions: new Set() };
    const body = this._blocks(parsed.body.childNodes, state).join('');
    const styleNodes = [...state.textStyles.values()].map(style => {
      const props = [style.weight && 'fo:font-weight="bold"', style.italic && 'fo:font-style="italic"', style.underline && 'style:text-underline-style="solid"', style.strike && 'style:text-line-through-style="solid"', style.color && `fo:color="${style.color}"`].filter(Boolean).join(' ');
      return `<style:style style:name="${style.name}" style:family="text"><style:text-properties ${props}/></style:style>`;
    }).join('');
    const manifest = `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="${this.NS_MANIFEST}" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${this.MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
    const inlineStyles = [...state.textStyles.values()].map(style => `<style:style style:name="${style.name}" style:family="text"><style:text-properties ${[style.weight && 'fo:font-weight="bold"', style.italic && 'fo:font-style="italic"', style.underline && 'style:text-underline-style="solid"', style.strike && 'style:text-line-through-style="solid"', style.color && `fo:color="${style.color}"`].filter(Boolean).join(' ')}/></style:style>`).join('');
    const listStyles = '<text:list-style style:name="BulletList"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style><text:list-style style:name="NumberedList"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style>';
    const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="${this.NS_OFFICE}" xmlns:text="${this.NS_TEXT}" xmlns:table="${this.NS_TABLE}" xmlns:style="${this.NS_STYLE}" xmlns:fo="${this.NS_FO}" xmlns:xlink="${this.NS_XLINK}" office:version="1.3"><office:automatic-styles>${inlineStyles}${listStyles}</office:automatic-styles><office:body><office:text>${body || '<text:p/>'}</office:text></office:body></office:document-content>`;
    const styleSheet = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="${this.NS_OFFICE}" xmlns:style="${this.NS_STYLE}" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3"><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="11pt"/></style:default-style></office:styles><office:automatic-styles>${styleNodes}</office:automatic-styles><office:master-styles/></office:document-styles>`;
    const metadata = `<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="${this.NS_OFFICE}" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3"><office:meta><dc:title>${this._esc(String(title).slice(0, 1000))}</dc:title><dc:creator>SigmaOS</dc:creator></office:meta></office:document-meta>`;
    const blob = XLSXAdapter._zipStored([['mimetype', this.MIME], ['META-INF/manifest.xml', manifest], ['content.xml', content], ['styles.xml', styleSheet], ['meta.xml', metadata]], this.MIME);
    return { blob, omissions: [...state.omissions, 'page layout, comments, and tracked changes'] };
  }
}

window.ODTAdapter = ODTAdapter;
