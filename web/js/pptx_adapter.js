/** Bounded offline PPTX conversion for editable slide text and solid backgrounds. */
class PPTXAdapter {
  static MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  static NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  static NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  static NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  static NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  static MAX_SLIDES = 500;

  static _elements(node, name) { return XLSXAdapter._elements(node, name); }
  static _children(node, name) { return Array.from(node?.children || []).filter(child => child.localName === name); }
  static _child(node, name) { return this._children(node, name)[0] || null; }
  static _val(node) { return node?.getAttributeNS(this.NS_A, 'val') || node?.getAttribute('a:val') || ''; }
  static _color(value, fallback = '1E3A5F') { return /^#[\da-f]{3,8}$/i.test(value || '') ? value.slice(1).toUpperCase().padEnd(6, '0').slice(0, 6) : fallback; }
  static _esc(value) { return XLSXAdapter._xmlEscape(value); }

  static async read(input, title = 'Imported Presentation') {
    const entries = await XLSXAdapter._readZip(input);
    const presentation = XLSXAdapter._xml(entries.get('ppt/presentation.xml'), 'ppt/presentation.xml');
    const relXml = XLSXAdapter._xml(entries.get('ppt/_rels/presentation.xml.rels'), 'presentation relationships');
    const targets = new Map(this._elements(relXml, 'Relationship').map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
    const slideList = this._elements(presentation, 'sldId');
    if (!slideList.length || slideList.length > this.MAX_SLIDES) throw new Error('PPTX must contain between 1 and 500 slides');
    const slides = [];
    let omissions = false;
    for (const [index, slideRef] of slideList.entries()) {
      const relId = slideRef.getAttributeNS(this.NS_R, 'id') || slideRef.getAttribute('r:id');
      const target = targets.get(relId);
      if (!target) throw new Error('PPTX slide relationship is missing');
      let path = target.startsWith('/') ? target.slice(1) : `ppt/${target}`;
      const parts = [];
      for (const part of path.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') { if (!parts.length) throw new Error('PPTX slide path is invalid'); parts.pop(); }
        else parts.push(part);
      }
      path = parts.join('/');
      if (!path.startsWith('ppt/')) throw new Error('PPTX slide path is outside the presentation');
      const slide = XLSXAdapter._xml(entries.get(path), path);
      const cSld = this._elements(slide, 'cSld')[0];
      const shapeTree = this._child(cSld, 'spTree');
      if (!shapeTree) throw new Error('PPTX slide has no shape tree');
      const bgPr = this._child(this._child(cSld, 'bg'), 'bgPr');
      const bgFill = this._child(bgPr, 'solidFill');
      const background = this._child(bgFill, 'srgbClr');
      const bg = background ? `#${this._val(background)}` : '#1e3a5f';
      let titleText = '';
      const bodyLines = [];
      const shapes = this._children(shapeTree, 'sp');
      if (shapes.length > 1000) throw new Error('PPTX slide contains too many shapes');
      for (const shape of shapes) {
        const textBody = this._child(shape, 'txBody');
        if (!textBody) continue;
        const paragraphs = this._children(textBody, 'p').map(paragraph =>
          this._elements(paragraph, 't').map(text => text.textContent || '').join('')
        ).filter(text => text !== '');
        if (!paragraphs.length) continue;
        const placeholder = this._elements(shape, 'ph')[0];
        const placeholderType = placeholder?.getAttribute('type') || '';
        const shapeText = paragraphs.join('\n');
        const isTitle = !titleText && (['title', 'ctrTitle'].includes(placeholderType) || shapes.indexOf(shape) === 0);
        if (isTitle) {
          titleText = paragraphs[0].slice(0, 1000);
          if (paragraphs.length > 1) bodyLines.push(...paragraphs.slice(1));
        } else {
          bodyLines.push(...paragraphs);
        }
        if (shapeText.length > 20000) throw new Error('PPTX shape text exceeds the import limit');
      }
      if (this._elements(slide, 'pic').length || this._elements(slide, 'graphicFrame').length || this._elements(slide, 'oleObj').length) omissions = true;
      slides.push({
        title: titleText || `Slide ${index + 1}`,
        content: bodyLines.join('\n').slice(0, 50000),
        notes: '', bg: this._color(bg), textColor: '#FFFFFF', layout: 'content', transition: 'fade', elements: []
      });
    }
    return {
      format: 'SigmaOS.DeckCraft', version: '2.0', title: String(title).slice(0, 1000), slides,
      omissions: [
        ...(omissions ? ['Images, charts, and embedded objects'] : []),
        'Speaker notes, animations, transitions, and advanced layout'
      ]
    };
  }

  static _textParagraph(text, color, size, options = {}) {
    const bullet = options.bullet ? '<a:pPr marL="342900" indent="-228600"><a:buChar char="•"/></a:pPr>' : '<a:pPr/>';
    const run = text ? `<a:r><a:rPr lang="en-US" sz="${size}" b="${options.bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Aptos"/></a:rPr><a:t xml:space="preserve">${this._esc(text)}</a:t></a:r>` : '';
    return `<a:p>${bullet}${run}<a:endParaRPr lang="en-US"/></a:p>`;
  }

  static _shape(id, name, x, y, width, height, paragraphs) {
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${this._esc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0"/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
  }

  static _slideXml(slide, slideIndex) {
    const bg = this._color(slide.bg);
    const color = this._color(slide.textColor, 'FFFFFF');
    const title = this._textParagraph(String(slide.title || `Slide ${slideIndex + 1}`).slice(0, 1000), color, 3200, { bold: true });
    const lines = String(slide.content || '').slice(0, 50000).split(/\r?\n/);
    const body = lines.map(line => {
      const bullet = /^\s*[•*-]\s/.test(line);
      return this._textParagraph(line.replace(/^\s*[•*-]\s/, ''), color, 1800, { bullet });
    }).join('');
    let nextId = 4;
    const extras = (Array.isArray(slide.elements) ? slide.elements : []).filter(el => el?.type === 'text').slice(0, 500).map(el => {
      const x = Math.round(Math.max(-10000, Math.min(10000, Number(el.x) || 0)) * 9525);
      const y = Math.round(Math.max(-10000, Math.min(10000, Number(el.y) || 0)) * 9525);
      const size = Math.round(Math.max(6, Math.min(144, Number(el.fontSize) || 18)) * 100);
      return this._shape(nextId++, `Text ${nextId}`, x, y, 4_000_000, 1_000_000,
        this._textParagraph(String(el.text || '').slice(0, 20000), color, size));
    }).join('');
    const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
    const titleShape = this._shape(2, 'Title', 914400, 450000, 10_363_200, 1_400_000, title);
    const bodyShape = this._shape(3, 'Body', 914400, 2_000_000, 10_363_200, 4_000_000, body || this._textParagraph('', color, 1800));
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="${this.NS_A}" xmlns:r="${this.NS_R}" xmlns:p="${this.NS_P}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${group}${titleShape}${bodyShape}${extras}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  }

  static write(deck) {
    if (!deck || !Array.isArray(deck.slides) || !deck.slides.length || deck.slides.length > this.MAX_SLIDES) {
      throw new Error('Presentation must contain between 1 and 500 slides');
    }
    const slides = deck.slides;
    const slideIds = slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join('');
    const slideRelationships = slides.map((_, index) => `<Relationship Id="rId${index + 2}" Type="${this.NS_R}/slide" Target="slides/slide${index + 1}.xml"/>`).join('');
    const slideContentTypes = slides.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('');
    const master = `<p:sldMaster xmlns:a="${this.NS_A}" xmlns:r="${this.NS_R}" xmlns:p="${this.NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
    const layout = `<p:sldLayout xmlns:a="${this.NS_A}" xmlns:r="${this.NS_R}" xmlns:p="${this.NS_P}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
    const theme = `<a:theme xmlns:a="${this.NS_A}" name="SigmaOS"><a:themeElements><a:clrScheme name="SigmaOS"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="SigmaOS"><a:majorFont><a:latin typeface="Aptos Display"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="SigmaOS"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slideContentTypes}</Types>`;
    const presentation = `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:a="${this.NS_A}" xmlns:r="${this.NS_R}" xmlns:p="${this.NS_P}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slideIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="wide"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
    const presentationRels = `<Relationships xmlns="${this.NS_REL}"><Relationship Id="rId1" Type="${this.NS_R}/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slideRelationships}</Relationships>`;
    const files = [
      ['[Content_Types].xml', contentTypes],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${this.NS_REL}"><Relationship Id="rId1" Type="${this.NS_R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`],
      ['ppt/presentation.xml', presentation],
      ['ppt/_rels/presentation.xml.rels', presentationRels],
      ['ppt/slideMasters/slideMaster1.xml', master],
      ['ppt/slideMasters/_rels/slideMaster1.xml.rels', `<Relationships xmlns="${this.NS_REL}"><Relationship Id="rId1" Type="${this.NS_R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${this.NS_R}/theme" Target="../theme/theme1.xml"/></Relationships>`],
      ['ppt/slideLayouts/slideLayout1.xml', layout],
      ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<Relationships xmlns="${this.NS_REL}"><Relationship Id="rId1" Type="${this.NS_R}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`],
      ['ppt/theme/theme1.xml', theme]
    ];
    slides.forEach((slide, index) => {
      files.push([`ppt/slides/slide${index + 1}.xml`, this._slideXml(slide, index)]);
      files.push([`ppt/slides/_rels/slide${index + 1}.xml.rels`, `<Relationships xmlns="${this.NS_REL}"><Relationship Id="rId1" Type="${this.NS_R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`]);
    });
    return XLSXAdapter._zipStored(files, this.MIME);
  }
}

window.PPTXAdapter = PPTXAdapter;
