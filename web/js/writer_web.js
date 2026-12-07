/**
 * SigmaOS Writer Web (WordCraft).
 * Fully offline WYSIWYG rich text document processor for Chromium-based browsers.
 * Features: font controls, alignment, find/replace, image insert, link insert,
 *           horizontal rule, print, undo/redo, keyboard shortcuts (Ctrl+S, Ctrl+H, Ctrl+P).
 */
class WriterWeb {
  constructor(editorElement, options = {}) {
    this.editor = editorElement;
    this.docId = options.docId || 'doc_' + Date.now();
    this.title = options.title || 'Untitled Document';
    this.onWordCountChange = options.onWordCountChange || null;
    this._saveTimer = null;
    this._findReplacePanel = null;
    this.comments = [];
    this.formatPainterActive = false;
    this.copiedFormat = null;
    this.setupListeners();
  }

  setupListeners() {
    this.editor.addEventListener('input', () => {
      this.updateStats();
      this.triggerAutoSave();
    });
    // Ctrl+S → immediate save; Ctrl+H → find/replace; Ctrl+P → print
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 's') {
        e.preventDefault();
        this.triggerAutoSave(true).then(saved => {
          if (saved) window.sigmaApp && window.sigmaApp.showNotification('Document saved', 'success');
        });
      }
      if (e.ctrlKey && e.key === 'h') {
        e.preventDefault();
        this.toggleFindReplace();
      }
      if (e.ctrlKey && e.key === 'p') {
        e.preventDefault();
        this.print();
      }
    });
    this.updateStats();
  }

  execCommand(cmd, val = null) {
    this.editor.focus();
    document.execCommand(cmd, false, val);
    this.updateStats();
  }

  setFontFamily(family) {
    this.execCommand('fontName', family);
  }

  setFontSize(size) {
    // execCommand fontSize expects 1–7; we map px sizes
    const sizeMap = { 10: 1, 12: 2, 14: 3, 16: 4, 18: 5, 24: 6, 36: 7 };
    const mapped = sizeMap[parseInt(size)] || 3;
    this.execCommand('fontSize', mapped);
    // Supplement with direct style for exact sizes
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (!range.collapsed) {
        const span = document.createElement('span');
        span.style.fontSize = size + 'px';
        try { range.surroundContents(span); } catch (_) {}
      }
    }
  }

  setTextColor(color) {
    this.execCommand('foreColor', color);
  }

  setHighlight(color) {
    this.execCommand('hiliteColor', color);
  }

  setAlignment(align) {
    // align: 'Left' | 'Center' | 'Right' | 'Full'
    this.execCommand('justify' + align);
  }

  indent() { this.execCommand('indent'); }
  outdent() { this.execCommand('outdent'); }

  insertTable(rows = 3, cols = 3) {
    let html = '<table border="1" style="width:100%; border-collapse:collapse; margin:12px 0;">';
    html += '<thead><tr>';
    for (let c = 0; c < cols; c++) {
      html += `<th style="padding:8px; border:1px solid #444; background:#f0f0f0; font-weight:600;">Column ${c + 1}</th>`;
    }
    html += '</tr></thead><tbody>';
    for (let r = 0; r < rows - 1; r++) {
      html += '<tr>';
      for (let c = 0; c < cols; c++) {
        html += `<td style="padding:8px; border:1px solid #444; min-width:60px;" contenteditable="true"></td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table><p><br></p>';
    this.execCommand('insertHTML', html);
  }

  insertHorizontalRule() {
    this.execCommand('insertHTML', '<hr style="border:none; border-top:2px solid #ccc; margin:16px 0;"><p><br></p>');
  }

  insertLink(url, text) {
    let safeUrl;
    try {
      const parsed = new URL(url, document.baseURI);
      if (url.startsWith('#') || ['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol)) {
        safeUrl = url;
      }
    } catch (_) { /* Invalid link input is ignored. */ }
    if (!safeUrl) {
      window.sigmaApp && window.sigmaApp.showNotification('Use a valid web, email, phone, or in-document link', 'info');
      return;
    }
    this.execCommand('insertHTML', `<a href="${this._esc(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#4dabf7;">${this._esc(text || url)}</a>`);
  }

  insertImage(dataURL) {
    this.execCommand('insertHTML', `<img src="${dataURL}" style="max-width:100%; height:auto; display:block; margin:8px 0;" alt="Inserted image">`);
  }

  generateTOC() {
    const headings = this.editor.querySelectorAll('h1, h2, h3');
    if (!headings || headings.length === 0) {
      window.sigmaApp && window.sigmaApp.showNotification('No headings (H1, H2, H3) found for TOC', 'info');
      return;
    }
    let tocHtml = `<div class="writer-toc-block" style="background:#181825; border:1px solid #313244; padding:16px; border-radius:6px; margin:16px 0;">
      <h4 style="margin:0 0 10px 0; color:#81c784; font-size:15px;">📑 Table of Contents</h4>
      <ul style="list-style:none; padding-left:4px; margin:0; line-height:1.8;">`;
    headings.forEach((h, idx) => {
      const id = h.id || `toc_h_${idx}`;
      h.id = id;
      const level = parseInt(h.tagName.substring(1));
      const indent = (level - 1) * 18;
      const title = h.innerText.trim() || `Section ${idx + 1}`;
      tocHtml += `<li style="padding-left:${indent}px; font-size:13px;">
        <a href="#${id}" style="color:#4dabf7; text-decoration:none;">${level === 1 ? '• ' : '- '}${title}</a>
      </li>`;
    });
    tocHtml += `</ul></div><p><br></p>`;
    this.execCommand('insertHTML', tocHtml);
    window.sigmaApp && window.sigmaApp.showNotification('Table of Contents generated', 'success');
  }

  insertFootnote(noteText = 'Footnote reference note') {
    const existingFootnotes = this.editor.querySelectorAll('.footnote-ref');
    const fnNum = existingFootnotes.length + 1;
    const fnId = `footnote_${fnNum}`;
    const fnRefHtml = `<sup class="footnote-ref" style="color:#81c784; font-weight:bold; cursor:pointer;" title="${this._esc(noteText)}"><a href="#${fnId}" style="text-decoration:none; color:inherit;">[${fnNum}]</a></sup>`;
    this.execCommand('insertHTML', fnRefHtml);

    // Append to or create footnotes section at document bottom
    let fnSection = this.editor.querySelector('.writer-footnotes-section');
    if (!fnSection) {
      fnSection = document.createElement('div');
      fnSection.className = 'writer-footnotes-section';
      fnSection.style.cssText = 'border-top:1px solid #444; margin-top:28px; padding-top:12px; font-size:12px; color:var(--text-muted);';
      fnSection.innerHTML = '<strong style="color:var(--text-muted);">Footnotes:</strong><ol style="margin-top:6px; padding-left:20px;"></ol>';
      this.editor.appendChild(fnSection);
    }
    const ol = fnSection.querySelector('ol');
    if (ol) {
      const li = document.createElement('li');
      li.id = fnId;
      li.innerHTML = `${this._esc(noteText)} <a href="#writer-editor" style="color:#4dabf7; text-decoration:none;">↩</a>`;
      ol.appendChild(li);
    }
    this.updateStats();
    this.triggerAutoSave();
  }

  // --- MathCraft Formula Insertion ---
  insertMathFormula(latex = '\\sum_{i=1}^n x_i') {
    const span = document.createElement('span');
    span.className = 'math-inline-pill';
    span.contentEditable = 'false';
    span.style.cssText = 'display:inline-block; background:#181825; border:1px solid #40a02b; padding:2px 8px; border-radius:4px; font-family:monospace; color:#81c784; margin:0 4px;';
    span.title = `LaTeX: ${latex}`;
    span.innerText = `📐 ${latex}`;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(span);
    } else {
      this.editor.appendChild(span);
    }
    this.updateStats();
    this.triggerAutoSave();
  }

  // --- Page Margins Configuration ---
  setPageMargins(type = 'normal') {
    // normal: 40px, narrow: 20px, wide: 60px
    const marginMap = { normal: '40px', narrow: '20px', wide: '70px' };
    const pad = marginMap[type] || '40px';
    this.editor.style.padding = pad;
    window.sigmaApp && window.sigmaApp.showNotification(`Margins set to ${type}`, 'info');
  }

  // --- Markdown Split View Mode ---
  toggleSplitView() {
    const container = document.querySelector('.writer-container');
    let mdPane = document.getElementById('writer-md-pane');
    if (!container) return;

    if (mdPane && mdPane.style.display !== 'none') {
      // Hide split view
      mdPane.style.display = 'none';
      container.classList.remove('split-view-active');
      window.sigmaApp && window.sigmaApp.showNotification('Split view closed', 'info');
    } else {
      if (!mdPane) {
        mdPane = document.createElement('textarea');
        mdPane.id = 'writer-md-pane';
        mdPane.className = 'writer-md-editor';
        mdPane.placeholder = 'Markdown source code…';
        mdPane.spellcheck = false;
        container.insertBefore(mdPane, this.editor);

        mdPane.addEventListener('input', () => {
          this.editor.replaceChildren(this.sanitizeDocumentHTML(this.markdownToHTML(mdPane.value)));
          this.updateStats();
          this.triggerAutoSave();
        });
      }
      mdPane.value = this.toMarkdown();
      mdPane.style.display = 'block';
      container.classList.add('split-view-active');
      window.sigmaApp && window.sigmaApp.showNotification('Markdown split view active', 'info');
    }
  }

  markdownToHTML(md) {
    if (!md) return '<p><br></p>';
    let html = md
      .replace(/^### (.*$)/gim, '<h3>$1</h3>')
      .replace(/^## (.*$)/gim, '<h2>$1</h2>')
      .replace(/^# (.*$)/gim, '<h1>$1</h1>')
      .replace(/\*\*(.*?)\*\*/gim, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/gim, '<em>$1</em>')
      .replace(/!\[(.*?)\]\((.*?)\)/gim, '<img alt="$1" src="$2" style="max-width:100%;" />')
      .replace(/\[(.*?)\]\((.*?)\)/gim, '<a href="$2" target="_blank">$1</a>')
      .replace(/\n\n/gim, '</p><p>')
      .replace(/^\- (.*$)/gim, '<li>$1</li>');
    return `<p>${html}</p>`;
  }

  insertChecklist(itemText = 'To-do item') {
    const html = `<div class="writer-checklist-item" style="display:flex; align-items:center; gap:8px; margin:4px 0;"><input type="checkbox" style="cursor:pointer; width:16px; height:16px;"><span>${itemText}</span></div><p><br></p>`;
    this.execCommand('insertHTML', html);
  }

  setWatermark(text = 'CONFIDENTIAL') {
    let wm = this.editor.querySelector('.writer-watermark-overlay');
    if (!text || text.trim() === '') {
      if (wm) wm.remove();
      window.sigmaApp && window.sigmaApp.showNotification('Watermark removed', 'info');
      return;
    }
    if (!wm) {
      wm = document.createElement('div');
      wm.className = 'writer-watermark-overlay';
      this.editor.style.position = 'relative';
      this.editor.appendChild(wm);
    }
    wm.innerText = text.toUpperCase();
    window.sigmaApp && window.sigmaApp.showNotification(`Watermark set: ${text.toUpperCase()}`, 'info');
    this.triggerAutoSave();
  }

  setLineSpacing(factor = 1.5) {
    this.editor.style.lineHeight = String(factor);
    window.sigmaApp && window.sigmaApp.showNotification(`Line spacing: ${factor}`, 'info');
    this.triggerAutoSave();
  }

  setPageColor(color = '#ffffff') {
    this.editor.style.backgroundColor = color;
    this.triggerAutoSave();
  }

  mailMerge(record = {}) {
    let matchCount = 0;
    const walker = document.createTreeWalker(this.editor, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);
    for (const node of textNodes) {
      node.nodeValue = node.nodeValue.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (token, key) => {
        if (!Object.prototype.hasOwnProperty.call(record, key)) return token;
        matchCount++;
        return String(record[key]);
      });
    }
    this.updateStats();
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification(`Mail merge: ${matchCount} tokens replaced`, 'success');
    return matchCount;
  }

  insertCallout(type = 'NOTE', text = 'Important note content goes here.') {
    const borderColors = { NOTE: '#4dabf7', TIP: '#81c784', WARNING: '#ffb74d', CAUTION: '#e57373', IMPORTANT: '#ba68c8' };
    const bgColors     = { NOTE: '#182438', TIP: '#162e20', WARNING: '#382b18', CAUTION: '#3b1c1c', IMPORTANT: '#2c1a38' };
    const borderColor = borderColors[type] || '#4dabf7';
    const bgColor = bgColors[type] || '#182438';
    const html = `<div class="writer-callout" style="border-left: 4px solid ${borderColor}; background-color: ${bgColor}; padding: 12px 16px; margin: 14px 0; border-radius: 4px;">
      <strong style="color: ${borderColor}; font-size: 13px;">[!${this._esc(type)}]</strong>
      <p style="margin: 6px 0 0 0; font-size: 14px;">${this._esc(text)}</p>
    </div><p><br></p>`;
    this.execCommand('insertHTML', html);
  }

  insertCodeBlock(code = 'fn main() {\n    println!("Hello, SigmaOS!");\n}', lang = 'rust') {
    const html = `<pre class="writer-code-block" style="background:#11111b; color:#cdd6f4; padding:12px; border-radius:6px; font-family:monospace; font-size:13px; margin:12px 0; overflow-x:auto;"><code>// ${this._esc(lang)}\n${this._esc(code)}</code></pre><p><br></p>`;
    this.execCommand('insertHTML', html);
  }

  getOutline() {
    const headings = this.editor.querySelectorAll('h1, h2, h3');
    const outline = [];
    headings.forEach((h, idx) => {
      const id = 'heading_' + idx;
      h.id = id;
      outline.push({
        id,
        level: parseInt(h.tagName.substring(1)),
        text: h.innerText.trim() || 'Untitled Section'
      });
    });
    return outline;
  }

  toggleFindReplace() {
    const panel = document.getElementById('writer-find-replace');
    if (panel) {
      const hidden = panel.style.display === 'none' || !panel.style.display;
      panel.style.display = hidden ? 'flex' : 'none';
      if (hidden) {
        const findinput = panel.querySelector('.fr-find-input');
        if (findinput) findinput.focus();
      }
    }
  }

  findReplace(findText, replaceText, replaceAll = false) {
    if (!findText) return 0;
    const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, replaceAll ? 'gi' : 'i');
    const walker = document.createTreeWalker(this.editor, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);
    let count = 0;
    for (const node of textNodes) {
      if (!replaceAll && count > 0) break;
      node.nodeValue = node.nodeValue.replace(re, () => {
        count++;
        return String(replaceText ?? '');
      });
    }
    if (count) this.triggerAutoSave();
    return count;
  }

  findNext(findText) {
    if (!findText) return;
    window.find(findText, false, false, true, false, false, false);
  }

  // --- Statistics ---
  getWordCount() {
    const text = this.editor.innerText.trim();
    if (!text) return 0;
    return text.split(/\s+/).filter(w => w.length > 0).length;
  }

  getCharacterCount() {
    return this.editor.innerText.length;
  }

  updateStats() {
    const wc = this.getWordCount();
    const cc = this.getCharacterCount();
    const readMinutes = Math.max(1, Math.ceil(wc / 200));
    const el = document.getElementById('writer-stats');
    if (el) el.textContent = `${wc} words | ${cc} chars | ~${readMinutes} min read`;
    if (this.onWordCountChange) this.onWordCountChange(wc, cc);
  }

  addComment(text = null, author = 'Reviewer') {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      const promptText = prompt('Enter comment for current cursor position:', text || 'Review note');
      if (!promptText) return;
      const commentId = 'cmt_' + Date.now();
      const mark = document.createElement('mark');
      mark.className = 'doc-comment-anchor';
      mark.dataset.commentId = commentId;
      mark.textContent = ' 💬 [Note] ';
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      if (range) {
        range.insertNode(mark);
      } else {
        this.editor.appendChild(mark);
      }
      this.comments.push({
        id: commentId,
        author: author,
        text: promptText,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        resolved: false,
        snippet: '[Inline Marker]'
      });
      this.renderComments();
      this.triggerAutoSave();
      window.sigmaApp && window.sigmaApp.showNotification('Comment added', 'success');
      return commentId;
    }

    const range = sel.getRangeAt(0);
    const selectedText = range.toString().trim() || 'Selected passage';
    const commentText = text || prompt(`Comment on "${selectedText.slice(0, 25)}...":`, 'Please review');
    if (!commentText) return;

    const commentId = 'cmt_' + Date.now();
    const mark = document.createElement('mark');
    mark.className = 'doc-comment-anchor';
    mark.dataset.commentId = commentId;
    mark.title = `${author}: ${commentText}`;

    try {
      range.surroundContents(mark);
    } catch (_) {
      const contents = range.extractContents();
      mark.appendChild(contents);
      range.insertNode(mark);
    }

    this.comments.push({
      id: commentId,
      author: author,
      text: commentText,
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      resolved: false,
      snippet: selectedText.slice(0, 40)
    });

    this.renderComments();
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification('Comment attached', 'success');
    return commentId;
  }

  resolveComment(commentId) {
    const cmt = this.comments.find(c => c.id === commentId);
    if (!cmt) return;
    cmt.resolved = !cmt.resolved;
    const mark = this.editor.querySelector(`mark[data-comment-id="${commentId}"]`);
    if (mark) {
      if (cmt.resolved) mark.classList.add('comment-resolved');
      else mark.classList.remove('comment-resolved');
    }
    this.renderComments();
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification(`Comment marked as ${cmt.resolved ? 'resolved' : 'active'}`, 'info');
  }

  deleteComment(commentId) {
    this.comments = this.comments.filter(c => c.id !== commentId);
    const mark = this.editor.querySelector(`mark[data-comment-id="${commentId}"]`);
    if (mark) {
      while (mark.firstChild) mark.parentNode.insertBefore(mark.firstChild, mark);
      mark.parentNode.removeChild(mark);
    }
    this.renderComments();
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification('Comment deleted', 'info');
  }

  toggleCommentsPanel() {
    let panel = document.getElementById('writer-comments-pane');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'writer-comments-pane';
      panel.className = 'writer-comments-sidebar';
      const container = document.querySelector('.writer-container');
      if (container) container.appendChild(panel);
    }
    const isHidden = panel.style.display === 'none';
    panel.style.display = isHidden ? 'flex' : 'none';
    if (isHidden) this.renderComments();
  }

  renderComments() {
    let panel = document.getElementById('writer-comments-pane');
    if (!panel) return;
    panel.innerHTML = `
      <div class="comments-header">
        <h4>Comments (${this.comments.length})</h4>
        <button class="comments-close-btn" onclick="document.getElementById('writer-comments-pane').style.display='none'">✕</button>
      </div>
    `;
    if (this.comments.length === 0) {
      panel.innerHTML += `<div class="comment-empty">No comments yet. Select text and click "💬 Comment" to annotate.</div>`;
      return;
    }
    this.comments.forEach(c => {
      const card = document.createElement('div');
      card.className = `comment-card ${c.resolved ? 'resolved' : ''}`;
      card.innerHTML = `
        <div class="comment-meta">
          <strong>${this._esc(c.author)}</strong>
          <span class="comment-time">${c.createdAt}</span>
        </div>
        <div class="comment-snippet">"${this._esc(c.snippet)}"</div>
        <div class="comment-body">${this._esc(c.text)}</div>
        <div class="comment-actions">
          <button class="comment-btn-resolve">${c.resolved ? '↩ Reopen' : '✓ Resolve'}</button>
          <button class="comment-btn-delete">🗑 Delete</button>
        </div>
      `;
      card.querySelector('.comment-btn-resolve').onclick = () => this.resolveComment(c.id);
      card.querySelector('.comment-btn-delete').onclick = () => this.deleteComment(c.id);
      card.onclick = (e) => {
        if (e.target.tagName !== 'BUTTON') {
          const mark = this.editor.querySelector(`mark[data-comment-id="${c.id}"]`);
          if (mark) {
            mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
            mark.classList.add('comment-flash');
            setTimeout(() => mark.classList.remove('comment-flash'), 1200);
          }
        }
      };
      panel.appendChild(card);
    });
  }

  showDocumentStats() {
    const text = this.editor.innerText.trim();
    const wc = this.getWordCount();
    const cc = this.getCharacterCount();
    const ccNoSpace = text.replace(/\s/g, '').length;
    const paragraphs = (text.split(/\n+/).filter(p => p.trim().length > 0)).length || 1;
    const sentences = (text.match(/[.!?]+(?:\s|$)/g) || []).length || 1;
    const wordsPerSentence = Math.round((wc / sentences) * 10) / 10;
    const readingMin = Math.max(1, Math.ceil(wc / 200));
    const speakingMin = Math.max(1, Math.ceil(wc / 130));

    // Syllable count estimation
    const words = text.toLowerCase().match(/[a-z]+/g) || [];
    let syllables = 0;
    words.forEach(w => {
      const syl = w.replace(/(?:[^laeiouy]|ed|es|e)$/, '')
                   .replace(/^y/, '')
                   .match(/[aeiouy]{1,2}/g);
      syllables += syl ? syl.length : 1;
    });
    if (syllables < wc) syllables = wc;

    // Flesch Reading Ease Formula: 206.835 - 1.015*(words/sentences) - 84.6*(syllables/words)
    let flesch = 206.835 - 1.015 * (wc / sentences) - 84.6 * (syllables / Math.max(1, wc));
    flesch = Math.max(0, Math.min(100, Math.round(flesch)));

    let grade = 'Standard';
    if (flesch >= 90) grade = 'Very Easy (5th grade)';
    else if (flesch >= 80) grade = 'Easy (6th grade)';
    else if (flesch >= 70) grade = 'Fairly Easy (7th grade)';
    else if (flesch >= 60) grade = 'Standard (8th-9th grade)';
    else if (flesch >= 50) grade = 'Fairly Difficult (10th-12th grade)';
    else if (flesch >= 30) grade = 'Difficult (College)';
    else grade = 'Very Difficult (Graduate)';

    const statsObj = {
      words: wc,
      characters: cc,
      charactersNoSpaces: ccNoSpace,
      paragraphs,
      sentences,
      wordsPerSentence,
      estimatedReadingTime: `${readingMin} min`,
      estimatedSpeakingTime: `${speakingMin} min`,
      fleschReadingEase: flesch,
      readabilityGrade: grade
    };

    const modalHtml = `
      <div id="writer-stats-modal" class="office-modal-backdrop">
        <div class="office-modal-card">
          <div class="office-modal-header">
            <h3>📊 Document Statistics & Readability</h3>
            <button class="office-modal-close" onclick="document.getElementById('writer-stats-modal').remove()">✕</button>
          </div>
          <div class="office-modal-body">
            <div class="stats-grid">
              <div class="stat-pill"><span class="stat-num">${wc}</span><span class="stat-lbl">Words</span></div>
              <div class="stat-pill"><span class="stat-num">${cc}</span><span class="stat-lbl">Characters</span></div>
              <div class="stat-pill"><span class="stat-num">${ccNoSpace}</span><span class="stat-lbl">Chars (no spaces)</span></div>
              <div class="stat-pill"><span class="stat-num">${paragraphs}</span><span class="stat-lbl">Paragraphs</span></div>
              <div class="stat-pill"><span class="stat-num">${sentences}</span><span class="stat-lbl">Sentences</span></div>
              <div class="stat-pill"><span class="stat-num">${wordsPerSentence}</span><span class="stat-lbl">Avg Words/Sentence</span></div>
            </div>
            <hr style="margin:16px 0; border:0; border-top:1px solid var(--border-color);">
            <div style="font-size:13px; line-height:1.6;">
              <div>⏱️ <strong>Estimated Reading Time:</strong> ${readingMin} minute(s) (200 wpm)</div>
              <div>🎙️ <strong>Estimated Speaking Time:</strong> ${speakingMin} minute(s) (130 wpm)</div>
              <div>📖 <strong>Flesch Reading Ease:</strong> <strong>${flesch}/100</strong> (${grade})</div>
            </div>
          </div>
          <div class="office-modal-footer">
            <button class="toolbar-btn primary" onclick="document.getElementById('writer-stats-modal').remove()">Close</button>
          </div>
        </div>
      </div>
    `;
    const existing = document.getElementById('writer-stats-modal');
    if (existing) existing.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    return statsObj;
  }

  pickFormat() {
    const sel = window.getSelection();
    let target = this.editor;
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      target = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode;
    }
    const style = window.getComputedStyle(target);
    this.copiedFormat = {
      color: style.color,
      backgroundColor: style.backgroundColor,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      textDecoration: style.textDecoration
    };
    this.formatPainterActive = true;
    this.editor.style.cursor = 'crosshair';
    window.sigmaApp && window.sigmaApp.showNotification('Format copied! Select text to apply format.', 'info');

    const onApply = () => {
      this.applyFormat();
      this.editor.removeEventListener('mouseup', onApply);
    };
    this.editor.addEventListener('mouseup', onApply, { once: true });
  }

  applyFormat() {
    if (!this.copiedFormat) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      const span = document.createElement('span');
      Object.assign(span.style, this.copiedFormat);
      try {
        range.surroundContents(span);
      } catch (_) {
        const contents = range.extractContents();
        span.appendChild(contents);
        range.insertNode(span);
      }
      this.triggerAutoSave();
      window.sigmaApp && window.sigmaApp.showNotification('Format applied!', 'success');
    }
    this.formatPainterActive = false;
    this.editor.style.cursor = 'auto';
  }

  _esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  triggerAutoSave(immediate = false) {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const save = async () => {
      if (!window.storageEngine) return false;
      try {
        await window.storageEngine.saveDocument(this.toDocumentObject());
        return true;
      } catch (error) {
        console.error('Writer save failed:', error);
        window.sigmaApp && window.sigmaApp.showNotification('Writer could not save locally', 'info');
        return false;
      }
    };
    if (immediate) return save();
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      void save();
    }, 1500);
  }

  // --- Serialization ---
  toDocumentObject() {
    return {
      id: this.docId,
      type: 'writer',
      title: this.title,
      htmlContent: this.editor.innerHTML,
      plainText: this.editor.innerText,
      wordCount: this.getWordCount(),
      charCount: this.getCharacterCount(),
      updatedAt: Date.now()
    };
  }

  sanitizeDocumentHTML(html) {
    const allowedTags = new Set([
      'A', 'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DIV', 'EM', 'H1', 'H2', 'H3', 'H4',
      'HR', 'I', 'IMG', 'INPUT', 'LI', 'MARK', 'OL', 'P', 'PRE', 'S', 'SPAN',
      'STRIKE', 'STRONG', 'SUB', 'SUP', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD',
      'TR', 'U', 'UL'
    ]);
    const blockedTags = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH']);
    const allowedStyles = new Set([
      'background', 'background-color', 'border', 'border-left', 'border-radius', 'border-top',
      'color', 'cursor', 'display', 'font-family', 'font-size', 'font-style', 'font-weight',
      'height', 'line-height', 'margin', 'margin-top', 'max-width', 'min-width', 'overflow-x',
      'padding', 'padding-left', 'text-align', 'text-decoration', 'vertical-align', 'white-space', 'width'
    ]);
    const template = document.createElement('template');
    template.innerHTML = String(html || '');

    const cleanNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.nodeValue || '');
      if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();
      if (blockedTags.has(node.tagName)) return document.createDocumentFragment();

      if (!allowedTags.has(node.tagName)) {
        const unwrapped = document.createDocumentFragment();
        Array.from(node.childNodes).forEach(child => unwrapped.appendChild(cleanNode(child)));
        return unwrapped;
      }

      const clean = document.createElement(node.tagName.toLowerCase());
      for (const attribute of Array.from(node.attributes)) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value;
        if (name === 'class' && /^[\w\s-]{1,160}$/.test(value)) {
          clean.className = value;
        } else if (name === 'style') {
          const style = document.createElement('span').style;
          style.cssText = value;
          for (let i = style.length - 1; i >= 0; i--) {
            const property = style[i];
            const propertyValue = style.getPropertyValue(property);
            if (!allowedStyles.has(property) || /url\s*\(|expression\s*\(|behavior\s*:|-moz-binding/i.test(propertyValue)) {
              style.removeProperty(property);
            }
          }
          if (style.length) clean.setAttribute('style', style.cssText);
        } else if (['title', 'alt', 'colspan', 'rowspan', 'width', 'height'].includes(name)) {
          clean.setAttribute(name, value.slice(0, 500));
        } else if (name === 'id' && /^[A-Za-z][\w:-]{0,63}$/.test(value)) {
          clean.id = value;
        } else if (name === 'href' && node.tagName === 'A') {
          try {
            const url = new URL(value, document.baseURI);
            if (value.startsWith('#') || ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)) {
              clean.setAttribute('href', value);
            }
          } catch (_) { /* Ignore invalid links in imported content. */ }
        } else if (name === 'src' && node.tagName === 'IMG' &&
                   /^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(value)) {
          clean.setAttribute('src', value);
        } else if (name === 'type' && node.tagName === 'INPUT' && value.toLowerCase() === 'checkbox') {
          clean.type = 'checkbox';
        } else if (['checked', 'disabled'].includes(name) && node.tagName === 'INPUT') {
          clean.setAttribute(name, '');
        } else if (name === 'contenteditable' && value.toLowerCase() === 'false') {
          clean.contentEditable = 'false';
        } else if (name === 'target' && node.tagName === 'A' && value === '_blank') {
          clean.target = '_blank';
        }
      }

      if (node.tagName === 'A' && clean.target === '_blank') clean.rel = 'noopener noreferrer';
      Array.from(node.childNodes).forEach(child => clean.appendChild(cleanNode(child)));
      return clean;
    };

    const fragment = document.createDocumentFragment();
    Array.from(template.content.childNodes).forEach(child => fragment.appendChild(cleanNode(child)));
    return fragment;
  }

  loadDocumentObject(doc) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
    const html = typeof doc.htmlContent === 'string' ? doc.htmlContent : doc.html;
    if (html !== undefined && (typeof html !== 'string' || html.length > 5_000_000)) return false;
    if (typeof doc.id === 'string' && doc.id.length > 0 && doc.id.length <= 100) this.docId = doc.id;
    else {
      const uniqueId = globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      this.docId = `doc_${uniqueId}`;
    }
    if (typeof doc.title === 'string' && doc.title) this.title = doc.title.slice(0, 1000);
    if (html) {
      this.editor.replaceChildren(this.sanitizeDocumentHTML(html));
    } else {
      const paragraph = document.createElement('p');
      paragraph.textContent = typeof doc.plainText === 'string' ? doc.plainText.slice(0, 5_000_000) : '';
      this.editor.replaceChildren(paragraph);
    }
    this.updateStats();
    return true;
  }

  toWordCraftJSON() {
    return JSON.stringify({
      format: 'SigmaOS.WordCraft',
      version: '2.0',
      title: this.title,
      html: this.editor.innerHTML,
      text: this.editor.innerText,
      wordCount: this.getWordCount(),
      timestamp: Date.now()
    }, null, 2);
  }

  toHTML() {
    return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="UTF-8"><title>${this.title}</title><style>body{font-family:Georgia,serif;max-width:800px;margin:40px auto;line-height:1.7;color:#222;}h1,h2,h3{color:#111;}table{width:100%;border-collapse:collapse;}td,th{border:1px solid #ccc;padding:8px;}hr{border:none;border-top:2px solid #ccc;margin:20px 0;}</style></head>\n<body>\n${this.editor.innerHTML}\n</body></html>`;
  }

  toMarkdown() {
    let html = this.editor.innerHTML;
    return html
      .replace(/<h1[^>]*>(.*?)<\/h1>/gi, '# $1\n\n')
      .replace(/<h2[^>]*>(.*?)<\/h2>/gi, '## $1\n\n')
      .replace(/<h3[^>]*>(.*?)<\/h3>/gi, '### $1\n\n')
      .replace(/<b[^>]*>(.*?)<\/b>/gi, '**$1**')
      .replace(/<strong[^>]*>(.*?)<\/strong>/gi, '**$1**')
      .replace(/<i[^>]*>(.*?)<\/i>/gi, '*$1*')
      .replace(/<em[^>]*>(.*?)<\/em>/gi, '*$1*')
      .replace(/<u[^>]*>(.*?)<\/u>/gi, '_$1_')
      .replace(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, '[$2]($1)')
      .replace(/<li[^>]*>(.*?)<\/li>/gi, '- $1\n')
      .replace(/<p[^>]*>(.*?)<\/p>/gi, '$1\n\n')
      .replace(/<hr[^>]*>/gi, '\n---\n\n')
      .replace(/<br\s*[\/]?>/gi, '\n')
      .replace(/<[^>]+>/g, '');
  }

  toPlainText() {
    return this.editor.innerText;
  }

  async clearDocument() {
    const hasContent = Boolean(this.editor.innerText.trim() ||
      this.editor.querySelector('img,table,hr,ul,ol,blockquote,pre,h1,h2,h3,h4')) ||
      (this.editor.innerHTML.trim() !== '' && this.editor.innerHTML !== '<p><br></p>');
    let existingDocument = null;
    if (window.storageEngine) {
      try { existingDocument = await window.storageEngine.getDocument(this.docId); }
      catch (error) { console.error('Current Writer document could not be checked before creating a new document:', error); }
    }
    if (this._saveTimer || hasContent || existingDocument) {
      const saved = await this.triggerAutoSave(true);
      if (!saved && !window.confirm('The current document could not be saved. Create a new document anyway? The current edits may be lost.')) return false;
    }
    const uniqueId = globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    this.docId = `doc_${uniqueId}`;
    this.title = 'Untitled Document';
    this._versions = [];
    this.editor.innerHTML = '<p><br></p>';
    this.updateStats();
    this.triggerAutoSave();
    return true;
  }

  print() {
    const content = this.toHTML();
    const win = window.open('', '_blank');
    if (win) {
      win.document.write(content);
      win.document.close();
      win.print();
    }
  }

  async captureVersion(label = null) {
    const tag = label || `v${this._versions ? this._versions.length + 1 : 1} – ${new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}`;
    if (!this._versions) this._versions = [];
    const version = { tag, html: this.editor.innerHTML, title: this.title, ts: Date.now() };
    this._versions.push(version);
    if (this._versions.length > 20) this._versions.shift();
    if (window.storageEngine) {
      try {
        await window.storageEngine.createSnapshot(this.docId, tag, { html: version.html, title: version.title });
        const snapshots = await window.storageEngine.listSnapshots(this.docId);
        for (const snapshot of snapshots.slice(20)) await window.storageEngine.deleteSnapshot(snapshot.revId);
        this._versions = snapshots.slice(0, 20).reverse().map(snapshot => ({
          tag: snapshot.label,
          html: snapshot.data?.html || '',
          title: snapshot.data?.title || this.title,
          ts: snapshot.timestamp,
          revId: snapshot.revId
        }));
      } catch (error) {
        console.error('Writer version save failed:', error);
        window.sigmaApp?.showNotification('Writer version could not be saved locally', 'info');
        return false;
      }
    }
    window.sigmaApp && window.sigmaApp.showNotification(`Version "${tag}" saved`, 'success');
    return tag;
  }

  async showVersionHistory() {
    if (window.storageEngine) {
      try {
        const snapshots = await window.storageEngine.listSnapshots(this.docId);
        this._versions = snapshots.slice(0, 20).reverse().map(snapshot => ({
          tag: snapshot.label,
          html: snapshot.data?.html || '',
          title: snapshot.data?.title || this.title,
          ts: snapshot.timestamp,
          revId: snapshot.revId
        }));
      } catch (error) {
        console.error('Writer version history load failed:', error);
        window.sigmaApp?.showNotification('Writer version history could not be loaded', 'info');
        return;
      }
    }
    if (!this._versions || this._versions.length === 0) {
      window.sigmaApp && window.sigmaApp.showNotification('No saved versions yet. Use "📷 Snapshot" to save one.', 'info');
      return;
    }
    const existing = document.getElementById('writer-version-modal');
    if (existing) existing.remove();

    const rows = this._versions.slice().reverse().map((v, i) => `
      <tr>
        <td style="padding:8px 12px; border-bottom:1px solid var(--border-color); font-size:13px;">${this._esc(v.tag)}</td>
        <td style="padding:8px 12px; border-bottom:1px solid var(--border-color); font-size:11px; color:var(--text-muted);">${new Date(v.ts).toLocaleString()}</td>
        <td style="padding:8px 12px; border-bottom:1px solid var(--border-color);">
          <button class="toolbar-btn" onclick="window.writerApp._restoreVersion(${this._versions.length - 1 - i})">↩ Restore</button>
        </td>
      </tr>`).join('');

    document.body.insertAdjacentHTML('beforeend', `
      <div id="writer-version-modal" class="office-modal-backdrop">
        <div class="office-modal-card" style="min-width:520px;">
          <div class="office-modal-header">
            <h3>🕑 Version History</h3>
            <button class="office-modal-close" onclick="document.getElementById('writer-version-modal').remove()">✕</button>
          </div>
          <div class="office-modal-body">
            <table style="width:100%;border-collapse:collapse;">
              <thead><tr>
                <th style="text-align:left;padding:8px 12px;border-bottom:2px solid var(--accent);">Version</th>
                <th style="text-align:left;padding:8px 12px;border-bottom:2px solid var(--accent);">Date/Time</th>
                <th style="padding:8px 12px;border-bottom:2px solid var(--accent);"></th>
              </tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div class="office-modal-footer">
            <button class="toolbar-btn primary" onclick="document.getElementById('writer-version-modal').remove()">Close</button>
          </div>
        </div>
      </div>`);
  }

  async _restoreVersion(idx) {
    const v = this._versions[idx];
    if (!v) return;
    if (!await this.captureVersion('Before restore')) return;
    this.title = v.title || this.title;
    this.editor.replaceChildren(this.sanitizeDocumentHTML(v.html));
    this.updateStats();
    this.triggerAutoSave();
    document.getElementById('writer-version-modal')?.remove();
    window.sigmaApp && window.sigmaApp.showNotification(`Restored: "${v.tag}"`, 'success');
  }

  enableTrackChanges(author = 'Author') {
    this._trackChanges = true;
    this._trackAuthor = author;
    this._originalHTML = this.editor.innerHTML;
    window.sigmaApp && window.sigmaApp.showNotification('Track Changes: ON', 'info');
  }

  disableTrackChanges() {
    this._trackChanges = false;
    window.sigmaApp && window.sigmaApp.showNotification('Track Changes: OFF', 'info');
  }

  acceptAllChanges() {
    const marks = this.editor.querySelectorAll('.tracked-insertion');
    marks.forEach(m => {
      while (m.firstChild) m.parentNode.insertBefore(m.firstChild, m);
      m.remove();
    });
    this.editor.querySelectorAll('.tracked-deletion').forEach(m => m.remove());
    this._trackChanges = false;
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification('All changes accepted', 'success');
  }

  rejectAllChanges() {
    if (this._originalHTML !== undefined) {
      this.editor.innerHTML = this._originalHTML;
      this.updateStats();
      this.triggerAutoSave();
    }
    this._trackChanges = false;
    window.sigmaApp && window.sigmaApp.showNotification('All changes rejected', 'info');
  }

  insertTrackedText(text) {
    const span = document.createElement('span');
    span.className = 'tracked-insertion';
    span.title = `Inserted by ${this._trackAuthor || 'Author'}`;
    span.textContent = text;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      sel.getRangeAt(0).insertNode(span);
    } else {
      this.editor.appendChild(span);
    }
    this.triggerAutoSave();
  }

  insertPageBreak() {
    const hr = document.createElement('div');
    hr.className = 'page-break-marker';
    hr.contentEditable = 'false';
    hr.innerHTML = '<span>— Page Break —</span>';
    this.editor.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      range.collapse(false);
      range.insertNode(hr);
      range.setStartAfter(hr);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      this.editor.appendChild(hr);
    }
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification('Page break inserted', 'success');
  }

  enableAutoCorrect() {
    if (this._autoCorrectEnabled) return;
    this._autoCorrectEnabled = true;
    this._autoCorrectMap = {
      '(c)': '©', '(r)': '®', '(tm)': '™',
      '--': '—', '...': '…',
      ':)': '😊', ':D': '😄', ':P': '😛', ':(':  '😞'
    };
    this._autoCorrectHandler = (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        const node = range.startContainer;
        if (node.nodeType !== Node.TEXT_NODE) return;
        const text = node.textContent;
        for (const [trigger, replacement] of Object.entries(this._autoCorrectMap)) {
          if (text.slice(-trigger.length) === trigger) {
            node.textContent = text.slice(0, -trigger.length) + replacement;
            range.setStart(node, node.textContent.length);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            break;
          }
        }
      }
    };
    this.editor.addEventListener('keydown', this._autoCorrectHandler);
    window.sigmaApp && window.sigmaApp.showNotification('AutoCorrect: ON', 'info');
  }

  disableAutoCorrect() {
    if (this._autoCorrectHandler) {
      this.editor.removeEventListener('keydown', this._autoCorrectHandler);
    }
    this._autoCorrectEnabled = false;
    window.sigmaApp && window.sigmaApp.showNotification('AutoCorrect: OFF', 'info');
  }

  applyParagraphStyle(styleName) {
    const styles = {
      'Heading1':       { tag: 'h1', css: 'font-size:2em; font-weight:700; color:var(--accent);' },
      'Heading2':       { tag: 'h2', css: 'font-size:1.5em; font-weight:600; color:var(--text);' },
      'Heading3':       { tag: 'h3', css: 'font-size:1.2em; font-weight:600; color:var(--text);' },
      'Body':           { tag: 'p',  css: 'font-size:14px; line-height:1.7;' },
      'Preformatted':   { tag: 'pre', css: 'font-family:monospace; font-size:13px; background:var(--surface); padding:12px; border-radius:6px; overflow-x:auto;' },
      'Quote':          { tag: 'blockquote', css: 'border-left:4px solid var(--accent); padding:8px 16px; margin:8px 0; color:var(--text-muted); font-style:italic;' },
      'Caption':        { tag: 'p',  css: 'font-size:11px; color:var(--text-muted); text-align:center; font-style:italic;' }
    };
    const s = styles[styleName];
    if (!s) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const container = range.commonAncestorContainer;
    let block = container.nodeType === 3 ? container.parentElement : container;
    while (block && block !== this.editor && !['P','H1','H2','H3','H4','H5','H6','PRE','BLOCKQUOTE','DIV'].includes(block.tagName)) {
      block = block.parentElement;
    }
    if (!block || block === this.editor) return;
    const newEl = document.createElement(s.tag);
    newEl.style.cssText = s.css;
    newEl.innerHTML = block.innerHTML;
    block.parentNode.replaceChild(newEl, block);
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification(`Style applied: ${styleName}`, 'success');
  }
}

window.WriterWeb = WriterWeb;
