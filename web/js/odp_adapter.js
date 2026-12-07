/** Bounded offline ODP conversion for editable slide text and solid backgrounds. */
class ODPAdapter {
  static MIME = 'application/vnd.oasis.opendocument.presentation';
  static NS_OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  static NS_DRAW = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';
  static NS_PRESENTATION = 'urn:oasis:names:tc:opendocument:xmlns:presentation:1.0';
  static NS_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  static NS_STYLE = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
  static NS_SVG = 'urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0';
  static NS_FO = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
  static NS_MANIFEST = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
  static MAX_SLIDES = 500;
  static MAX_ELEMENTS_PER_SLIDE = 1000;
  static MAX_XML_BYTES = 20_000_000;
  static MAX_TEXT = 50_000;
  static MAX_TOTAL_TEXT = 5_000_000;
  static MAX_NODES = 500_000;

  static _elements(node, name) { return XLSXAdapter._elements(node, name); }
  static _children(node, name) { return Array.from(node?.children || []).filter(child => child.localName === name); }
  static _attr(node, namespace, name, prefix) { return node?.getAttributeNS(namespace, name) || node?.getAttribute(`${prefix}:${name}`) || ''; }
  static _esc(value) { return XLSXAdapter._xmlEscape(value); }
  static _xml(bytes, path) {
    if (!bytes || bytes.length > this.MAX_XML_BYTES) throw new Error(`ODP is missing or has oversized ${path}`);
    return XLSXAdapter._xml(bytes, path);
  }
  static _color(value, fallback = '#1e3a5f') { return /^#[\da-f]{6}$/i.test(value || '') ? value : fallback; }

  static _paragraphText(node, state) {
    let output = '';
    const append = value => {
      state.characters += value.length;
      if (state.characters > this.MAX_TOTAL_TEXT) throw new Error('ODP expands beyond the presentation text limit');
      output += value;
    };
    const visit = current => {
      for (const child of Array.from(current.childNodes || [])) {
        if (++state.nodes > this.MAX_NODES) throw new Error('ODP contains too many document elements');
        if (child.nodeType === Node.TEXT_NODE) append(child.nodeValue || '');
        else if (child.nodeType === Node.ELEMENT_NODE) {
          if (child.namespaceURI === this.NS_TEXT && child.localName === 's') {
            const count = Math.min(10000, Math.max(1, Number(this._attr(child, this.NS_TEXT, 'c', 'text')) || 1));
            append(' '.repeat(count));
          } else if (child.namespaceURI === this.NS_TEXT && child.localName === 'tab') append('\t');
          else if (child.namespaceURI === this.NS_TEXT && child.localName === 'line-break') append('\n');
          else visit(child);
        }
      }
    };
    visit(node);
    return output;
  }

  static async read(input, fallbackTitle = 'Imported Presentation') {
    const entries = await XLSXAdapter._readZip(input);
    const mime = entries.get('mimetype');
    if (!mime || new TextDecoder('utf-8', { fatal: true }).decode(mime) !== this.MIME) throw new Error('This OpenDocument file is not a presentation');
    const content = this._xml(entries.get('content.xml'), 'content.xml');
    const presentation = this._elements(content, 'presentation').find(node => node.namespaceURI === this.NS_OFFICE);
    if (!presentation) throw new Error('ODP presentation content is missing');

    const pageStyles = new Map();
    const textStyles = new Map();
    const stylesBytes = entries.get('styles.xml');
    const styles = stylesBytes ? this._xml(stylesBytes, 'styles.xml') : null;
    for (const source of [content, ...(styles ? [styles] : [])]) {
      for (const style of this._elements(source, 'style')) {
        if (style.namespaceURI !== this.NS_STYLE) continue;
        const styleName = this._attr(style, this.NS_STYLE, 'name', 'style');
        const family = this._attr(style, this.NS_STYLE, 'family', 'style');
        if (family === 'paragraph' || family === 'text') {
          const textProperties = this._elements(style, 'text-properties').find(item => item.namespaceURI === this.NS_STYLE);
          const color = this._attr(textProperties, this.NS_FO, 'color', 'fo');
          if (styleName && /^#[\da-f]{6}$/i.test(color)) textStyles.set(styleName, color);
        }
        if (family !== 'drawing-page') continue;
        const name = this._attr(style, this.NS_STYLE, 'name', 'style');
        const properties = this._elements(style, 'drawing-page-properties').find(item => item.namespaceURI === this.NS_DRAW);
        const color = this._attr(properties, this.NS_DRAW, 'fill-color', 'draw');
        if (name && /^#[\da-f]{6}$/i.test(color)) pageStyles.set(name, color);
      }
    }

    const pages = this._elements(presentation, 'page').filter(page => page.namespaceURI === this.NS_DRAW && page.parentElement === presentation);
    if (!pages.length || pages.length > this.MAX_SLIDES) throw new Error('ODP must contain between 1 and 500 slides');
    let omissions = false;
    const importState = { nodes: 0, characters: 0 };
    const slides = pages.map((page, index) => {
      if (['image', 'object', 'chart', 'custom-shape', 'rect', 'ellipse', 'line', 'connector', 'g', 'path'].some(name => this._elements(page, name).length)) omissions = true;
      const frames = this._elements(page, 'frame').filter(frame => {
        if (frame.namespaceURI !== this.NS_DRAW) return false;
        let parent = frame.parentElement;
        while (parent && parent !== page) {
          if (parent.namespaceURI === this.NS_DRAW && parent.localName === 'page') return false;
          parent = parent.parentElement;
        }
        return parent === page;
      });
      if (frames.length > this.MAX_ELEMENTS_PER_SLIDE) throw new Error('ODP slide contains too many elements');
      let title = '';
      const body = [];
      let textColor = '';
      for (const frame of frames) {
        const textBox = this._elements(frame, 'text-box').find(item => item.namespaceURI === this.NS_DRAW);
        if (!textBox) { omissions = true; continue; }
        const paragraphs = this._elements(textBox, 'p').filter(item => item.namespaceURI === this.NS_TEXT)
          .map(paragraph => {
            let text = this._paragraphText(paragraph, importState);
            let parent = paragraph.parentElement;
            while (parent && parent !== textBox && parent.localName !== 'list-item') parent = parent.parentElement;
            if (parent?.localName === 'list-item' && text) text = `• ${text}`;
            return text;
          });
        const values = paragraphs.filter(value => value !== '');
        if (!values.length) continue;
        const kind = this._attr(frame, this.NS_PRESENTATION, 'class', 'presentation');
        const isTitle = !title && (kind === 'title' || frames.indexOf(frame) === 0);
        if (isTitle) {
          title = values[0].slice(0, 1000);
          const styleName = this._attr(this._elements(textBox, 'p')[0], this.NS_TEXT, 'style-name', 'text');
          textColor = textStyles.get(styleName) || textColor;
          body.push(...values.slice(1));
        } else {
          const styleName = this._attr(this._elements(textBox, 'p')[0], this.NS_TEXT, 'style-name', 'text');
          textColor ||= textStyles.get(styleName) || '';
          body.push(...values);
        }
      }
      const contentText = body.join('\n');
      if (contentText.length > this.MAX_TEXT) throw new Error('ODP slide text exceeds the import limit');
      const styleName = this._attr(page, this.NS_DRAW, 'style-name', 'draw');
      const bg = this._color(pageStyles.get(styleName));
      const fallbackText = Number.parseInt(bg.slice(1), 16);
      const luminance = (0.2126 * ((fallbackText >> 16) & 255)) + (0.7152 * ((fallbackText >> 8) & 255)) + (0.0722 * (fallbackText & 255));
      return {
        title: title || `Slide ${index + 1}`,
        content: contentText,
        notes: '',
        bg,
        textColor: textColor || (luminance > 150 ? '#111111' : '#FFFFFF'),
        layout: 'content',
        transition: 'fade',
        elements: []
      };
    });
    const metaBytes = entries.get('meta.xml');
    let title = fallbackTitle;
    if (metaBytes) {
      const metadata = this._xml(metaBytes, 'meta.xml');
      const dcTitle = this._elements(metadata, 'title').find(node => node.namespaceURI === 'http://purl.org/dc/elements/1.1/');
      if (dcTitle?.textContent?.trim()) title = dcTitle.textContent.trim();
    }
    return {
      format: 'SigmaOS.DeckCraft', version: '2.0', title: String(title).slice(0, 1000), slides,
      omissions: [...(omissions ? ['images, charts, and embedded objects'] : []), 'speaker notes, transitions, animations, and advanced layout']
    };
  }

  static _textParagraph(text, styleName) {
    return `<text:p text:style-name="${styleName}">${this._esc(text)}</text:p>`;
  }

  static _frame({ name, kind = '', x, y, width, height, paragraphs }) {
    const classAttr = kind ? ` presentation:class="${kind}"` : '';
    return `<draw:frame draw:name="${this._esc(name)}"${classAttr} svg:x="${x.toFixed(3)}cm" svg:y="${y.toFixed(3)}cm" svg:width="${width.toFixed(3)}cm" svg:height="${height.toFixed(3)}cm"><draw:text-box>${paragraphs}</draw:text-box></draw:frame>`;
  }

  static _bodyParagraphs(content, styleName, listStyleName) {
    const lines = String(content || '').slice(0, this.MAX_TEXT).split(/\r?\n/);
    const output = [];
    let bulletItems = [];
    const flush = () => {
      if (bulletItems.length) output.push(`<text:list text:style-name="${listStyleName}">${bulletItems.map(line => `<text:list-item>${this._textParagraph(line, styleName)}</text:list-item>`).join('')}</text:list>`);
      bulletItems = [];
    };
    for (const line of lines) {
      if (/^\s*[•*-]\s+/.test(line)) bulletItems.push(line.replace(/^\s*[•*-]\s+/, ''));
      else { flush(); if (line) output.push(this._textParagraph(line, styleName)); }
    }
    flush();
    return output.join('') || this._textParagraph('', styleName);
  }

  static write(deck) {
    if (!deck || !Array.isArray(deck.slides) || !deck.slides.length || deck.slides.length > this.MAX_SLIDES) {
      throw new Error('Presentation must contain between 1 and 500 slides');
    }
    const pageStyles = [];
    const textStyles = [];
    const listStyles = '<text:list-style style:name="BulletList"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style><text:list-style style:name="NumberedList"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style>';
    const pages = [];
    let omissions = false;
    let totalText = 0;
    let totalElements = 0;
    for (const [index, source] of deck.slides.entries()) {
      if (!source || typeof source !== 'object') throw new Error('Presentation contains an invalid slide');
      const slide = source;
      const bg = this._color(slide.bg);
      const textColor = this._color(slide.textColor, '#ffffff');
      const pageStyle = `DP${index + 1}`;
      const titleStyle = `Title${index + 1}`;
      const bodyStyle = `Body${index + 1}`;
      const title = String(slide.title || `Slide ${index + 1}`).slice(0, 1000);
      const content = String(slide.content || '').slice(0, this.MAX_TEXT);
      const extraElements = Array.isArray(slide.elements) ? slide.elements.filter(item => item?.type === 'text').slice(0, 500) : [];
      totalText += title.length + content.length + extraElements.reduce((sum, item) => sum + String(item.text || '').slice(0, 20000).length, 0);
      totalElements += 2 + extraElements.length;
      if (totalText > this.MAX_TOTAL_TEXT) throw new Error('Presentation exceeds the 5 MB ODP text export limit');
      if (totalElements > 100_000) throw new Error('Presentation contains too many elements for ODP export');
      if (Array.isArray(slide.elements) && slide.elements.some(item => item?.type === 'image')) omissions = true;
      if (slide.gradient) omissions = true;
      if (slide.notes) omissions = true;

      pageStyles.push(`<style:style style:name="${pageStyle}" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="${bg}"/></style:style>`);
      textStyles.push(`<style:style style:name="${titleStyle}" style:family="paragraph"><style:text-properties fo:font-size="24pt" fo:font-weight="bold" fo:color="${textColor}"/></style:style>`);
      textStyles.push(`<style:style style:name="${bodyStyle}" style:family="paragraph"><style:text-properties fo:font-size="14pt" fo:color="${textColor}"/></style:style>`);

      let pageContent = this._frame({ name: `Title ${index + 1}`, kind: 'title', x: 1.4, y: 0.9, width: 25.2, height: 3.2, paragraphs: this._textParagraph(title, titleStyle) });
      pageContent += this._frame({ name: `Body ${index + 1}`, x: 1.5, y: 4.0, width: 24.8, height: 11.0, paragraphs: this._bodyParagraphs(content, bodyStyle, 'BulletList') });
      for (const [elementIndex, element] of extraElements.entries()) {
        const x = Math.max(0, Math.min(27.5, (Number(element.x) || 0) * 28 / 900));
        const y = Math.max(0, Math.min(15.25, (Number(element.y) || 0) * 15.75 / 500));
        const width = Math.max(0.5, Math.min(28 - x, 1000 * 28 / 900));
        const height = Math.max(0.5, Math.min(15.75 - y, 1000 * 15.75 / 500));
        const styleName = `Extra${index + 1}_${elementIndex + 1}`;
        const fontSize = Math.max(6, Math.min(144, Number(element.fontSize) || 18));
        textStyles.push(`<style:style style:name="${styleName}" style:family="paragraph"><style:text-properties fo:font-size="${fontSize}pt" fo:color="${textColor}"/></style:style>`);
        pageContent += this._frame({ name: `Text ${index + 1}-${elementIndex + 1}`, x, y, width, height, paragraphs: this._textParagraph(String(element.text || '').slice(0, 20000), styleName) });
      }
      pages.push(`<draw:page draw:name="Slide${index + 1}" draw:style-name="${pageStyle}" draw:master-page-name="Default">${pageContent}</draw:page>`);
    }

    const manifest = `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="${this.NS_MANIFEST}" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${this.MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
    const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="${this.NS_OFFICE}" xmlns:draw="${this.NS_DRAW}" xmlns:presentation="${this.NS_PRESENTATION}" xmlns:text="${this.NS_TEXT}" xmlns:style="${this.NS_STYLE}" xmlns:fo="${this.NS_FO}" xmlns:svg="${this.NS_SVG}" office:version="1.3"><office:automatic-styles>${textStyles.join('')}${listStyles}</office:automatic-styles><office:body><office:presentation>${pages.join('')}</office:presentation></office:body></office:document-content>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="${this.NS_OFFICE}" xmlns:style="${this.NS_STYLE}" xmlns:draw="${this.NS_DRAW}" xmlns:fo="${this.NS_FO}" office:version="1.3"><office:styles/><office:automatic-styles>${pageStyles.join('')}<style:page-layout style:name="PM1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1"/></office:master-styles></office:document-styles>`;
    const metadata = `<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="${this.NS_OFFICE}" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3"><office:meta><dc:title>${this._esc(String(deck.title || 'SigmaOS Presentation').slice(0, 1000))}</dc:title><dc:creator>SigmaOS</dc:creator></office:meta></office:document-meta>`;
    const blob = XLSXAdapter._zipStored([
      ['mimetype', this.MIME], ['META-INF/manifest.xml', manifest], ['content.xml', content], ['styles.xml', styles], ['meta.xml', metadata]
    ], this.MIME);
    return { blob, omissions: [...(omissions ? ['images, gradients, and speaker notes'] : []), 'animations, transitions, and advanced layout'] };
  }
}

window.ODPAdapter = ODPAdapter;
