/**
 * SigmaOS Office Shell Application Controller.
 * Features: command palette (Ctrl+K), toast notifications, theme toggle (dark/light),
 *           keyboard shortcut help modal (?), auto-detected file-type open,
 *           multi-format export, print support, IndexedDB recent docs.
 */
document.addEventListener('DOMContentLoaded', async () => {
  let localStorageReady = false;
  // 1. Register Service Worker for Offline PWA
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      console.log('SigmaOS Office ServiceWorker registered:', reg.scope);
    } catch (err) {
      console.warn('ServiceWorker registration error:', err);
    }
  }

  // 2. Initialize Storage Engine
  if (window.storageEngine) {
    try {
      await window.storageEngine.init();
      localStorageReady = true;
      refreshDocumentList();
      const savedTheme = await window.storageEngine.getSetting('theme');
      if (savedTheme === 'dark' || savedTheme === 'light') document.body.dataset.theme = savedTheme;
    } catch (error) {
      console.error('Local storage initialization failed:', error);
    }
  }

  // 3. Network status indicator
  const statusEl = document.getElementById('offline-status');
  const updateOnlineStatus = () => {
    if (!statusEl) return;
    if (navigator.onLine) {
      statusEl.innerText = 'ONLINE (Cached)';
      statusEl.className = 'status-badge online';
    } else {
      statusEl.innerText = 'OFFLINE MODE';
      statusEl.className = 'status-badge offline';
    }
  };
  window.addEventListener('online',  updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  updateOnlineStatus();
  const storageStatusEl = document.getElementById('storage-status');
  const renderStorageStatus = () => {
    if (!storageStatusEl) return;
    storageStatusEl.textContent = localStorageReady ? 'LOCAL SAVING ON' : 'SAVING UNAVAILABLE';
    storageStatusEl.className = `status-badge ${localStorageReady ? 'storage-ready' : 'storage-unavailable'}`;
    storageStatusEl.title = localStorageReady
      ? 'Documents and workspace data are saved in this browser'
      : 'Local storage could not be opened; edits cannot be saved on this device';
  };
  const updateStorageStatus = () => {
    localStorageReady = true;
    renderStorageStatus();
  };
  renderStorageStatus();
  window.addEventListener('sigmaos-storage-ready', updateStorageStatus);

  // 4. Initialize Sub-Engines
  window.writerApp  = new WriterWeb(document.getElementById('writer-editor'), {});
  window.calcApp    = new CalcWeb(
    document.getElementById('calc-grid'),
    document.getElementById('calc-formula-bar'),
    document.getElementById('calc-active-cell')
  );
  window.impressApp = new ImpressWeb(
    document.getElementById('impress-thumbnails'),
    document.getElementById('impress-stage'),
    document.getElementById('impress-notes')
  );
  window.drawApp    = new DrawWeb(document.getElementById('draw-canvas'));
  window.mathApp    = new MathWeb(
    document.getElementById('math-latex-input'),
    document.getElementById('math-preview')
  );
  await window.mathApp.init();
  window.baseApp    = new BaseWeb(document.getElementById('base-container'));
  await window.baseApp.init();
  window.crmApp     = new CRMWeb(document.getElementById('crm-root'), window.storageEngine);
  await window.crmApp.init();
  window.calendarApp = new CalendarWeb(document.getElementById('calendar-root'), window.storageEngine);
  await window.calendarApp.init();
  window.tasksApp = new TasksWeb(document.getElementById('tasks-root'), window.storageEngine);
  await window.tasksApp.init();

  const flushPendingSaves = () => {
    const pending = [];
    [window.writerApp, window.calcApp, window.impressApp, window.drawApp, window.baseApp, window.crmApp, window.calendarApp, window.tasksApp]
      .forEach(engine => {
        if (engine?._saveTimer) pending.push(engine.triggerAutoSave(true));
      });
    if (window.mathApp?._savePromise) pending.push(window.mathApp._savePromise);
    return Promise.all(pending);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingSaves();
  });
  window.addEventListener('pagehide', flushPendingSaves);

  // 5. Tab Switching
  const tabs   = document.querySelectorAll('.nav-tab');
  const panels = document.querySelectorAll('.app-panel');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      panels.forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      const activePanel = document.getElementById(tab.dataset.target);
      if (activePanel) activePanel.classList.add('active');
      if (tab.dataset.target === 'panel-storage') refreshDocumentList();
    });
  });
  const requestedApp = new URLSearchParams(window.location.search).get('app');
  const requestedPanels = {
    writer: 'panel-writer', calc: 'panel-calc', impress: 'panel-impress',
    draw: 'panel-draw', base: 'panel-base', crm: 'panel-crm', calendar: 'panel-calendar', tasks: 'panel-tasks'
  };
  if (requestedPanels[requestedApp]) switchTab(requestedPanels[requestedApp]);

  window.sigmaApp = {
    showNotification(message, type = 'info') {
      const container = document.getElementById('toast-container');
      if (!container) return;
      const toast = document.createElement('div');
      toast.className = `toast toast-${type}`;
      toast.textContent = message;
      container.appendChild(toast);
      setTimeout(() => toast.classList.add('visible'), 10);
      setTimeout(() => {
        toast.classList.remove('visible');
        setTimeout(() => container.removeChild(toast), 300);
      }, 3000);
    }
  };
  if (!localStorageReady) {
    window.sigmaApp.showNotification('Local storage is unavailable. You can continue editing, but changes cannot be saved on this device.', 'info');
  }

  // 7. Theme toggle (dark ↔ light)
  const themeBtn = document.getElementById('btn-theme-toggle');
  if (themeBtn) {
    let isDark = document.body.dataset.theme !== 'light';
    themeBtn.textContent = isDark ? '🌙' : '☀️';
    themeBtn.addEventListener('click', () => {
      isDark = !isDark;
      document.body.dataset.theme = isDark ? 'dark' : 'light';
      themeBtn.textContent = isDark ? '🌙' : '☀️';
      window.storageEngine?.setSetting('theme', isDark ? 'dark' : 'light').catch(error => {
        console.error('Theme preference save failed:', error);
        window.sigmaApp.showNotification('Theme preference could not be saved', 'info');
      });
      window.sigmaApp.showNotification(isDark ? 'Dark theme' : 'Light theme', 'info');
    });
  }

  // 8. Command palette (Ctrl+K)
  const cmdPalette  = document.getElementById('command-palette');
  const cmdInput    = document.getElementById('cmd-input');
  const cmdResults  = document.getElementById('cmd-results');

  const COMMANDS = [
    { label: 'Writer – New Document',   action: async () => { if (await window.writerApp.clearDocument()) switchTab('panel-writer'); } },
    { label: 'Writer – Split Markdown', action: () => { switchTab('panel-writer'); window.writerApp.toggleSplitView(); } },
    { label: 'Writer – Generate TOC',   action: () => { switchTab('panel-writer'); window.writerApp.generateTOC(); } },
    { label: 'Writer – Insert Callout', action: () => { switchTab('panel-writer'); window.writerApp.insertCallout('NOTE'); } },
    { label: 'Writer – Insert Code',    action: () => { switchTab('panel-writer'); window.writerApp.insertCodeBlock(); } },
    { label: 'Calc – New Spreadsheet',  action: async () => { if (await window.calcApp.newWorkbook()) switchTab('panel-calc'); } },
    { label: 'Calc – Generate Chart',   action: () => { switchTab('panel-calc'); showChartModal(); } },
    { label: 'Calc – Pivot Table',      action: () => { switchTab('panel-calc'); showPivotModal(); } },
    { label: 'Calc – Sort Ascending',   action: () => { switchTab('panel-calc'); window.calcApp.sortRange('A1:C10', 0, true); } },
    { label: 'Calc – Sort Descending',  action: () => { switchTab('panel-calc'); window.calcApp.sortRange('A1:C10', 0, false); } },
    { label: 'Impress – New Presentation', action: async () => { if (await window.impressApp.newPresentation()) switchTab('panel-impress'); } },
    { label: 'Impress – Add Slide',     action: () => { switchTab('panel-impress'); window.impressApp.addSlide(); } },
    { label: 'Impress – Presenter View',action: () => { switchTab('panel-impress'); window.impressApp.startPresenterMode(); } },
    { label: 'Draw – New Drawing',      action: async () => { if (await window.drawApp.newDrawing()) switchTab('panel-draw'); } },
    { label: 'Draw – Sticky Note',      action: () => { switchTab('panel-draw'); window.drawApp.setTool('sticky'); } },
    { label: 'Draw – Highlighter',      action: () => { switchTab('panel-draw'); window.drawApp.setTool('highlighter'); } },
    { label: 'Draw – Smart Connector',  action: () => { switchTab('panel-draw'); window.drawApp.setTool('connector'); } },
    { label: 'Draw – Clear Canvas',     action: () => { switchTab('panel-draw'); window.drawApp.clearCanvas(); } },
    { label: 'Draw – Copy to Clipboard',action: () => { switchTab('panel-draw'); window.drawApp.copyToClipboard(); } },
    { label: 'Math – Copy MathML',      action: () => { switchTab('panel-math'); window.mathApp.copyMathML(); } },
    { label: 'Math – Insert in Writer', action: () => { window.mathApp.insertIntoWriter(); } },
    { label: 'Base – Open Database',    action: () => switchTab('panel-base') },
    { label: 'Base – Form View',        action: () => { switchTab('panel-base'); window.baseApp.setViewMode('form'); } },
    { label: 'Base – SQL Console',      action: () => { switchTab('panel-base'); window.baseApp.setViewMode('sql'); } },
    { label: 'Base – Add Record',       action: () => { switchTab('panel-base'); window.baseApp.insertRow(); } },
    { label: 'Workspace – Encrypted Backup', action: () => backupWorkspace() },
    { label: 'Workspace – Readable JSON Backup', action: () => backupWorkspacePlain() },
    { label: 'Open Documents',          action: () => switchTab('panel-storage') },
    { label: 'Print Writer Document',   action: () => window.writerApp.print() },
    { label: 'Export Writer HTML',      action: () => { const h = window.writerApp.toHTML(); window.storageEngine.saveFileToDisk(h, 'document.html', 'text/html'); } },
    { label: 'Export Impress HTML',     action: () => { const h = window.impressApp.exportToHTML(); window.storageEngine.saveFileToDisk(h, 'presentation.html', 'text/html'); } },
    { label: 'Export Draw PNG',         action: () => window.drawApp.exportPNG() },
    { label: 'Toggle Grid Snap (Draw)', action: () => window.drawApp.toggleGrid() },
    { label: 'Undo (Draw)',             action: () => window.drawApp.undo() },
    { label: 'Redo (Draw)',             action: () => window.drawApp.redo() },
    { label: 'Find & Replace (Writer)', action: () => window.writerApp.toggleFindReplace() },
    { label: 'Add Sheet (Calc)',        action: () => window.calcApp.addSheet() },
    { label: 'Open CRM Pipeline',       action: () => switchTab('panel-crm') },
    { label: 'Open Calendar',           action: () => switchTab('panel-calendar') },
    { label: 'Open Tasks',              action: () => switchTab('panel-tasks') },
    { label: 'Copy Math Formula',       action: () => window.mathApp.copyToClipboard() },
    { label: 'Keyboard Shortcuts Help', action: showShortcutHelp },
    { label: 'Toggle Dark/Light Theme', action: () => themeBtn && themeBtn.click() },
  ];

  function switchTab(panelId) {
    const tab = document.querySelector(`.nav-tab[data-target="${panelId}"]`);
    if (tab) tab.click();
  }

  if (cmdPalette && cmdInput && cmdResults) {
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'k') {
        e.preventDefault();
        cmdPalette.style.display = 'flex';
        cmdInput.value = '';
        cmdInput.focus();
        renderCmdResults('');
      }
      if (e.key === 'Escape' && cmdPalette.style.display !== 'none') {
        cmdPalette.style.display = 'none';
      }
      if (e.key === '?' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
        showShortcutHelp();
      }
    });
    cmdPalette.addEventListener('click', (e) => { if (e.target === cmdPalette) cmdPalette.style.display = 'none'; });
    cmdInput.addEventListener('input', (e) => renderCmdResults(e.target.value));
  }

  function renderCmdResults(query) {
    if (!cmdResults) return;
    const q = query.toLowerCase();
    const filtered = q ? COMMANDS.filter(c => c.label.toLowerCase().includes(q)) : COMMANDS;
    cmdResults.innerHTML = '';
    filtered.slice(0, 8).forEach(cmd => {
      const btn = document.createElement('button');
      btn.className = 'cmd-result-btn';
      btn.textContent = cmd.label;
      btn.onclick = () => { cmd.action(); cmdPalette.style.display = 'none'; };
      cmdResults.appendChild(btn);
    });
    if (filtered.length === 0) {
      cmdResults.innerHTML = '<div class="cmd-no-result">No commands found</div>';
    }
  }

  // 9. Keyboard shortcut modal
  function showShortcutHelp() {
    const modal = document.getElementById('shortcut-modal');
    if (modal) modal.style.display = 'flex';
  }
  document.getElementById('shortcut-modal')?.addEventListener('click', (e) => {
    if (e.target === document.getElementById('shortcut-modal')) {
      document.getElementById('shortcut-modal').style.display = 'none';
    }
  });

  // 10. Export / Import handlers
  document.getElementById('btn-export-writer-wcf')?.addEventListener('click', () => {
    const json = window.writerApp.toWordCraftJSON();
    window.storageEngine.saveFileToDisk(json, 'document.wcf', 'application/json');
    window.sigmaApp.showNotification('Saved as .wcf', 'success');
  });

  document.getElementById('btn-export-writer-md')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.writerApp.toMarkdown(), 'document.md', 'text/markdown');
    window.sigmaApp.showNotification('Exported as Markdown', 'success');
  });

  document.getElementById('btn-export-writer-html')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.writerApp.toHTML(), 'document.html', 'text/html');
    window.sigmaApp.showNotification('Exported as HTML', 'success');
  });

  document.getElementById('btn-export-writer-docx')?.addEventListener('click', async () => {
    try {
      const file = DOCXAdapter.write(window.writerApp.editor.innerHTML, window.writerApp.title);
      const safeTitle = (window.writerApp.title || 'document').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
      const saved = await window.storageEngine.saveFileToDisk(file, `${safeTitle}.docx`, DOCXAdapter.MIME);
      if (saved) window.sigmaApp.showNotification('DOCX exported; images, comments, change tracking, and advanced layout are omitted', 'info');
    } catch (error) {
      console.error('DOCX export failed:', error);
      window.sigmaApp.showNotification(error.message || 'Could not export DOCX document', 'info');
    }
  });

  document.getElementById('btn-export-writer-odt')?.addEventListener('click', async () => {
    try {
      const result = ODTAdapter.write(window.writerApp.editor.innerHTML, window.writerApp.title);
      const safeTitle = (window.writerApp.title || 'document').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
      const saved = await window.storageEngine.saveFileToDisk(result.blob, `${safeTitle}.odt`, ODTAdapter.MIME);
      if (saved) {
        const omissions = result.omissions.length ? `; omitted ${result.omissions.join(', ')}` : '';
        window.sigmaApp.showNotification(`ODT exported${omissions}`, 'info');
      }
    } catch (error) {
      console.error('ODT export failed:', error);
      window.sigmaApp.showNotification(error.message || 'Could not export OpenDocument text', 'info');
    }
  });

  document.getElementById('btn-print-writer')?.addEventListener('click', () => window.writerApp.print());

  document.getElementById('btn-writer-find-replace')?.addEventListener('click', () => window.writerApp.toggleFindReplace());

  // Find/Replace panel controls
  document.getElementById('btn-fr-replace')?.addEventListener('click', () => {
    const f = document.getElementById('fr-find-input')?.value || '';
    const r = document.getElementById('fr-replace-input')?.value || '';
    const n = window.writerApp.findReplace(f, r, false);
    window.sigmaApp.showNotification(`Replaced 1 occurrence`, 'info');
  });
  document.getElementById('btn-fr-replace-all')?.addEventListener('click', () => {
    const f = document.getElementById('fr-find-input')?.value || '';
    const r = document.getElementById('fr-replace-input')?.value || '';
    const n = window.writerApp.findReplace(f, r, true);
    window.sigmaApp.showNotification(`Replaced occurrences`, 'info');
  });

  // Insert Link
  document.getElementById('btn-insert-link')?.addEventListener('click', () => {
    const url  = prompt('URL:', 'https://');
    const text = prompt('Link text (leave blank to use URL):', '');
    if (url) { window.writerApp.insertLink(url, text || url); }
  });

  // Insert Image
  document.getElementById('btn-insert-image')?.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => window.writerApp.insertImage(ev.target.result);
      reader.readAsDataURL(file);
    };
    input.click();
  });

  document.getElementById('btn-export-calc-csv')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.calcApp.toCSV(), 'sheet.csv', 'text/csv');
    window.sigmaApp.showNotification('Exported as CSV', 'success');
  });

  document.getElementById('btn-export-calc-xlsx')?.addEventListener('click', async () => {
    try {
      const workbook = XLSXAdapter.write(window.calcApp.sheets, window.calcApp.title);
      const safeTitle = (window.calcApp.title || 'spreadsheet').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
      const saved = await window.storageEngine.saveFileToDisk(workbook, `${safeTitle}.xlsx`, XLSXAdapter.MIME);
      if (saved) window.sigmaApp.showNotification('XLSX workbook exported', 'success');
    } catch (error) {
      console.error('XLSX export failed:', error);
      window.sigmaApp.showNotification(error.message || 'Could not export XLSX workbook', 'info');
    }
  });

  document.getElementById('btn-export-calc-ods')?.addEventListener('click', async () => {
    try {
      const result = ODSAdapter.write(window.calcApp.sheets, window.calcApp.title);
      const safeTitle = (window.calcApp.title || 'spreadsheet').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
      const saved = await window.storageEngine.saveFileToDisk(result.blob, `${safeTitle}.ods`, ODSAdapter.MIME);
      if (saved) window.sigmaApp.showNotification(`ODS exported; omitted ${result.omissions.join(', ')}`, 'info');
    } catch (error) {
      console.error('ODS export failed:', error);
      window.sigmaApp.showNotification(error.message || 'Could not export OpenDocument spreadsheet', 'info');
    }
  });

  document.getElementById('btn-export-calc-gcf')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.calcApp.toGridCraftJSON(), 'sheet.gcf', 'application/json');
    window.sigmaApp.showNotification('Saved as .gcf', 'success');
  });

  document.getElementById('btn-export-impress-dcf')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.impressApp.toDeckCraftJSON(), 'presentation.dcf', 'application/json');
    window.sigmaApp.showNotification('Saved as .dcf', 'success');
  });

  document.getElementById('btn-export-impress-pptx')?.addEventListener('click', async () => {
    try {
      const deck = { slides: window.impressApp.slides };
      const file = PPTXAdapter.write(deck);
      const safeTitle = (window.impressApp.title || 'presentation').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
      const saved = await window.storageEngine.saveFileToDisk(file, `${safeTitle}.pptx`, PPTXAdapter.MIME);
      if (saved) window.sigmaApp.showNotification('PPTX exported; images, charts, notes, animations, and advanced layout are omitted', 'info');
    } catch (error) {
      console.error('PPTX export failed:', error);
      window.sigmaApp.showNotification(error.message || 'Could not export presentation', 'info');
    }
  });

  document.getElementById('btn-export-impress-odp')?.addEventListener('click', async () => {
    try {
      const result = ODPAdapter.write({ title: window.impressApp.title, slides: window.impressApp.slides });
      const safeTitle = (window.impressApp.title || 'presentation').replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
      const saved = await window.storageEngine.saveFileToDisk(result.blob, `${safeTitle}.odp`, ODPAdapter.MIME);
      if (saved) window.sigmaApp.showNotification(`ODP exported; omitted ${result.omissions.join(', ')}`, 'info');
    } catch (error) {
      console.error('ODP export failed:', error);
      window.sigmaApp.showNotification(error.message || 'Could not export OpenDocument presentation', 'info');
    }
  });

  document.getElementById('btn-export-impress-html')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.impressApp.exportToHTML(), 'presentation.html', 'text/html');
    window.sigmaApp.showNotification('Exported as HTML', 'success');
  });

  document.getElementById('btn-export-draw-svg')?.addEventListener('click', () => {
    window.storageEngine.saveFileToDisk(window.drawApp.exportSVG(), 'drawing.svg', 'image/svg+xml');
    window.sigmaApp.showNotification('Exported as SVG', 'success');
  });

  document.getElementById('btn-export-draw-png')?.addEventListener('click', () => {
    window.drawApp.exportPNG();
  });

  document.getElementById('btn-draw-undo')?.addEventListener('click', () => window.drawApp.undo());
  document.getElementById('btn-draw-redo')?.addEventListener('click', () => window.drawApp.redo());
  document.getElementById('btn-draw-delete')?.addEventListener('click', () => window.drawApp.deleteSelected());
  document.getElementById('btn-draw-duplicate')?.addEventListener('click', () => window.drawApp.duplicate());
  document.getElementById('btn-draw-front')?.addEventListener('click', () => window.drawApp.bringToFront());
  document.getElementById('btn-draw-back')?.addEventListener('click', () => window.drawApp.sendToBack());
  document.getElementById('btn-draw-grid')?.addEventListener('click', () => {
    window.drawApp.toggleGrid();
    window.sigmaApp.showNotification('Grid snap ' + (window.drawApp.gridSnap ? 'ON' : 'OFF'), 'info');
  });

  // Draw color pickers
  document.getElementById('draw-stroke-color')?.addEventListener('input', (e) => window.drawApp.setStrokeColor(e.target.value));
  document.getElementById('draw-fill-color')?.addEventListener('input',   (e) => window.drawApp.setFillColor(e.target.value));
  document.getElementById('draw-stroke-width')?.addEventListener('input', (e) => {
    window.drawApp.setStrokeWidth(e.target.value);
    const label = document.getElementById('draw-width-label');
    if (label) label.textContent = e.target.value + 'px';
  });

  // Writer font controls
  document.getElementById('writer-font-family')?.addEventListener('change', (e) => window.writerApp.setFontFamily(e.target.value));
  document.getElementById('writer-font-size')?.addEventListener('change',   (e) => window.writerApp.setFontSize(e.target.value));
  document.getElementById('writer-text-color')?.addEventListener('input',   (e) => window.writerApp.setTextColor(e.target.value));
  document.getElementById('writer-highlight-color')?.addEventListener('input', (e) => window.writerApp.setHighlight(e.target.value));

  // Impress slide background
  document.getElementById('impress-slide-bg')?.addEventListener('input', (e) => {
    window.impressApp.setSlideBackground(window.impressApp.activeSlideIdx, e.target.value);
  });

  // 11. Open file from disk or from an operating-system PWA file launch.
  async function openOfficeFile(sourceFile) {
    if (!sourceFile || typeof sourceFile.name !== 'string') return false;
    let content;
    try {
      if (/\.(?:xlsx|docx|pptx|odt|ods|odp)$/i.test(sourceFile.name)) {
        const input = sourceFile.content ?? await sourceFile.arrayBuffer();
        content = input instanceof Uint8Array ? input : new Uint8Array(input);
      } else {
        content = typeof sourceFile.content === 'string' ? sourceFile.content : await sourceFile.text();
      }
    } catch (_) {
      window.sigmaApp.showNotification('Could not read the selected file', 'info');
      return false;
    }
    if ((typeof content === 'string' ? content.length : content.byteLength) > 25_000_000) {
      window.sigmaApp.showNotification('File is too large to open in the offline editor', 'info');
      return false;
    }
    const file = { name: sourceFile.name, content };
    const name = file.name.toLowerCase();
    if (name.endsWith('.sosbackup')) {
      await restoreWorkspace(file);
      return true;
    }
    if (name.endsWith('.wcf')) {
      let documentData;
      try { documentData = JSON.parse(file.content); } catch (_) {
        window.sigmaApp.showNotification('Invalid WordCraft file', 'info');
        return;
      }
      if (!window.writerApp.loadDocumentObject(documentData)) {
        window.sigmaApp.showNotification('Invalid WordCraft file', 'info');
        return;
      }
      switchTab('panel-writer');
    }
    else if (name.endsWith('.md')) {
      if (!window.writerApp.loadDocumentObject({ title: file.name, htmlContent: window.writerApp.markdownToHTML(file.content) })) {
        window.sigmaApp.showNotification('Could not open Markdown file', 'info');
        return;
      }
      switchTab('panel-writer');
    }
    else if (name.endsWith('.txt')) {
      if (!window.writerApp.loadDocumentObject({ title: file.name, plainText: file.content })) {
        window.sigmaApp.showNotification('Could not open text file', 'info');
        return;
      }
      switchTab('panel-writer');
    }
    else if (name.endsWith('.html')) {
      if (!window.writerApp.loadDocumentObject({ title: file.name, htmlContent: file.content })) {
        window.sigmaApp.showNotification('Could not open HTML file', 'info');
        return;
      }
      switchTab('panel-writer');
    }
    else if (name.endsWith('.docx')) {
      try {
        const imported = await DOCXAdapter.read(file.content, file.name.replace(/\.docx$/i, ''));
        if (!window.writerApp.loadDocumentObject({ title: imported.title, htmlContent: imported.html })) {
          throw new Error('Converted document exceeds Writer content limits');
        }
        switchTab('panel-writer');
        const details = imported.omissions.length ? `; conversion omits ${imported.omissions.join(', ')}` : '';
        window.sigmaApp.showNotification(`DOCX opened${details}`, 'info');
        return true;
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not open DOCX document', 'info');
        return;
      }
    }
    else if (name.endsWith('.odt')) {
      try {
        const imported = await ODTAdapter.read(file.content, file.name.replace(/\.odt$/i, ''));
        if (!window.writerApp.loadDocumentObject({ title: imported.title, htmlContent: imported.html })) {
          throw new Error('Converted document exceeds the Writer content limit');
        }
        switchTab('panel-writer');
        window.sigmaApp.showNotification(`ODT opened; conversion omits ${imported.omissions.join(', ')}`, 'info');
        return true;
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not open OpenDocument text', 'info');
        return;
      }
    }
    else if (name.endsWith('.pptx')) {
      try {
        const deck = await PPTXAdapter.read(file.content, file.name.replace(/\.pptx$/i, ''));
        if (!window.impressApp.loadDocumentObject(deck)) throw new Error('Presentation exceeds the supported slide limits');
        switchTab('panel-impress');
        window.sigmaApp.showNotification(`PPTX opened; conversion omits ${deck.omissions.join(', ')}`, 'info');
        return true;
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not open PPTX presentation', 'info');
        return;
      }
    }
    else if (name.endsWith('.odp')) {
      try {
        const deck = await ODPAdapter.read(file.content, file.name.replace(/\.odp$/i, ''));
        if (!window.impressApp.loadDocumentObject(deck)) throw new Error('ODP exceeds the supported slide limits');
        switchTab('panel-impress');
        window.sigmaApp.showNotification(`ODP opened; conversion omits ${deck.omissions.join(', ')}`, 'info');
        return true;
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not open OpenDocument presentation', 'info');
        return;
      }
    }
    else if (name.endsWith('.xlsx')) {
      try {
        const workbook = await XLSXAdapter.read(file.content, file.name.replace(/\.xlsx$/i, ''));
        if (!window.calcApp.loadDocumentObject(workbook)) throw new Error('Workbook dimensions or sheet names are outside the supported grid limits');
        window.calcApp.title = workbook.title;
        switchTab('panel-calc');
        window.sigmaApp.showNotification('Workbook opened; unsupported formulas show errors, and styles, charts, and macros are omitted', 'info');
        return true;
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not open XLSX workbook', 'info');
        return;
      }
    }
    else if (name.endsWith('.ods')) {
      try {
        const workbook = await ODSAdapter.read(file.content, file.name.replace(/\.ods$/i, ''));
        if (!window.calcApp.loadDocumentObject(workbook)) throw new Error('ODS exceeds the supported sheet, cell, or dimension limits');
        window.calcApp.title = workbook.title;
        switchTab('panel-calc');
        window.sigmaApp.showNotification(`ODS opened; conversion omits ${workbook.omissions.join(', ')}`, 'info');
        return true;
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not open OpenDocument spreadsheet', 'info');
        return;
      }
    }
    else if (name.endsWith('.csv')) {
      if (!window.calcApp.fromCSV(file.content)) {
        window.sigmaApp.showNotification('CSV exceeds the supported spreadsheet grid limits or is malformed', 'info');
        return;
      }
      window.calcApp.title = file.name.replace(/\.csv$/i, '').slice(0, 1000) || 'Imported Spreadsheet';
      switchTab('panel-calc');
    }
    else if (name.endsWith('.gcf'))  {
      let sheet;
      try { sheet = JSON.parse(file.content); } catch (_) {
        window.sigmaApp.showNotification('Invalid GridCraft file', 'info');
        return;
      }
      if (!window.calcApp.loadDocumentObject(sheet)) {
        window.sigmaApp.showNotification('Invalid GridCraft file', 'info');
        return;
      }
      switchTab('panel-calc');
    }
    else if (name.endsWith('.dcf'))  {
      let deck;
      try { deck = JSON.parse(file.content); } catch (_) {
        window.sigmaApp.showNotification('Invalid DeckCraft file', 'info');
        return;
      }
      if (!window.impressApp.loadDocumentObject(deck)) {
        window.sigmaApp.showNotification('Invalid DeckCraft file', 'info');
        return;
      }
      switchTab('panel-impress');
    }
    else if (name.endsWith('.svg'))  {
      if (!window.drawApp.loadSVG(file.content)) {
        window.sigmaApp.showNotification('Invalid or unsupported SVG file', 'info');
        return;
      }
      window.drawApp.title = file.name;
      switchTab('panel-draw');
    }
    else if (name.endsWith('.vcf'))  {
      if (!window.drawApp.fromVectorCraftJSON(file.content)) {
        window.sigmaApp.showNotification('Invalid VectorCraft file', 'info');
        return;
      }
      if (window.drawApp.title === 'Untitled Drawing') window.drawApp.title = file.name;
      switchTab('panel-draw');
    }
    else if (name.endsWith('.ics')) {
      try {
        const imported = window.calendarApp._parseICS(file.content);
        if (!imported.length) throw new Error('No supported calendar events were found');
        const ids = new Set(window.calendarApp.events.map(event => event.id));
        const additions = imported.slice(0, Math.max(0, 5000 - window.calendarApp.events.length));
        for (const event of additions) {
          if (ids.has(event.id)) event.id = `event_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          ids.add(event.id);
          window.calendarApp.events.push(event);
        }
        if (additions.length) {
          window.calendarApp.selectedDate = window.calendarApp._dateKey(additions[0].start);
          const firstDate = new Date(additions[0].start);
          window.calendarApp.visibleMonth = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);
        }
        window.calendarApp.render();
        window.calendarApp.triggerAutoSave();
        switchTab('panel-calendar');
        window.sigmaApp.showNotification(`Imported ${additions.length} calendar events`, 'success');
      } catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not import calendar file', 'info');
        return;
      }
    }
    else if (name.endsWith('.dbcf')) {
      if (!window.baseApp.loadDataCraftJSON(file.content)) {
        window.sigmaApp.showNotification('Invalid DataCraft file', 'info');
        return;
      }
      switchTab('panel-base');
    }
    else if (name.endsWith('.sql')) {
      window.baseApp.sqlInputText = file.content;
      window.baseApp.setViewMode('sql');
      switchTab('panel-base');
    }
    else {
      window.sigmaApp.showNotification('Unsupported file format', 'info');
      return;
    }
    window.sigmaApp.showNotification('File opened: ' + file.name, 'success');
    return true;
  }

  document.getElementById('btn-open-file')?.addEventListener('click', async () => {
    const file = await window.storageEngine.pickAndOpenFile();
    if (file) await openOfficeFile(file);
  });

  if ('launchQueue' in window && window.launchQueue?.setConsumer) {
    window.launchQueue.setConsumer(async launchParams => {
      const handles = launchParams.files || [];
      if (handles.length === 0) return;
      try {
        const file = await handles[0].getFile();
        if (file.name.toLowerCase().endsWith('.sosbackup')) {
          await restoreWorkspace(file);
          return;
        }
        await openOfficeFile(file);
        if (handles.length > 1) {
          window.sigmaApp.showNotification(`Opened ${file.name}; open additional files one at a time`, 'info');
        }
      } catch (_) {
        window.sigmaApp.showNotification('Could not open the launched file', 'info');
      }
    });
  }

  // Chart Generator Modal
  function showChartModal() {
    const type = prompt('Chart type (bar, line, pie):', 'bar') || 'bar';
    const lRange = prompt('Label range (e.g. A1:A5):', 'A1:A5') || 'A1:A5';
    const dRange = prompt('Data range (e.g. B1:B5):', 'B1:B5') || 'B1:B5';
    const svgChart = window.calcApp.generateSVGChart(type, lRange, dRange, 'SigmaOS Chart');

    const modal = document.getElementById('chart-modal');
    const container = document.getElementById('chart-preview-container');
    if (modal && container) {
      container.innerHTML = svgChart;
      modal.style.display = 'flex';
    }
  }

  document.getElementById('btn-calc-chart')?.addEventListener('click', showChartModal);

  // Pivot Modal & Generation
  function showPivotModal() {
    const modal = document.getElementById('pivot-modal');
    if (modal) modal.style.display = 'flex';
  }
  document.getElementById('btn-calc-pivot')?.addEventListener('click', showPivotModal);
  document.getElementById('btn-pivot-generate')?.addEventListener('click', () => {
    const r = document.getElementById('pivot-range')?.value || 'A1:C10';
    const rowOffset = parseInt(document.getElementById('pivot-row-offset')?.value || '0');
    const valOffset = parseInt(document.getElementById('pivot-val-offset')?.value || '2');
    const agg = document.getElementById('pivot-agg-func')?.value || 'SUM';
    window.calcApp.generatePivotTable(r, rowOffset, valOffset, agg);
    document.getElementById('pivot-modal').style.display = 'none';
  });

  // Range Sorting & Conditional Formatting
  document.getElementById('btn-calc-sort-asc')?.addEventListener('click', () => {
    const r = prompt('Range to sort (e.g. A1:C10):', 'A1:C10');
    if (r) window.calcApp.sortRange(r, 0, true);
  });
  document.getElementById('btn-calc-sort-desc')?.addEventListener('click', () => {
    const r = prompt('Range to sort (e.g. A1:C10):', 'A1:C10');
    if (r) window.calcApp.sortRange(r, 0, false);
  });
  document.getElementById('btn-calc-cond-fmt')?.addEventListener('click', () => {
    const r = prompt('Target range (e.g. B1:B10):', 'B1:B10');
    if (!r) return;
    const op = prompt('Condition operator (>, <, =, CONTAINS):', '>') || '>';
    const val = prompt('Threshold value:', '100') || '100';
    window.calcApp.applyConditionalFormat(r, op, val);
  });

  // Text to Columns Wizard & Goal Seek & Data Validation
  document.getElementById('btn-calc-text-to-cols')?.addEventListener('click', () => {
    const colStr = prompt('Source Column Letter (e.g. A):', 'A') || 'A';
    const delim = prompt('Delimiter (comma, tab, semicolon, space):', ',') || ',';
    const colIdx = colStr.toUpperCase().charCodeAt(0) - 65;
    window.calcApp.textToColumns(colIdx, delim);
  });

  document.getElementById('btn-calc-goal-seek')?.addEventListener('click', () => {
    const targetCell = prompt('Set Cell (formula coordinate, e.g. B5):', 'B5');
    if (!targetCell) return;
    const targetVal = prompt('To Target Value:', '100');
    if (!targetVal) return;
    const changeCell = prompt('By Changing Cell (e.g. B1):', 'B1');
    if (!changeCell) return;
    window.calcApp.goalSeek(targetCell, targetVal, changeCell);
  });

  document.getElementById('btn-calc-validation')?.addEventListener('click', () => {
    const coord = prompt('Cell Coordinate (e.g. C2):', window.calcApp.activeCoord || 'C2');
    if (!coord) return;
    const opts = prompt('Allowed options (comma separated):', 'Approved,Pending,Rejected') || 'Approved,Pending,Rejected';
    window.calcApp.setDataValidation(coord, opts.split(',').map(s => s.trim()));
  });

  // Writer Mail Merge
  document.getElementById('btn-writer-merge')?.addEventListener('click', () => {
    const raw = prompt('Enter tokens (key=val,key=val):', 'name=Alice,role=Engineer,company=SigmaOS');
    if (!raw) return;
    const dict = {};
    if (raw.startsWith('{')) {
      try { Object.assign(dict, JSON.parse(raw)); } catch (_) {}
    } else {
      raw.split(',').forEach(pair => {
        const [k, v] = pair.split('=');
        if (k) dict[k.trim()] = (v || '').trim();
      });
    }
    window.writerApp.mailMerge(dict);
  });

  // Workspace Backup & Restore
  function requestWorkspacePassphrase(mode) {
    const dialog = document.getElementById('workspace-password-dialog');
    const form = dialog?.querySelector('form');
    if (!dialog || !form || typeof dialog.showModal !== 'function') {
      return Promise.reject(new Error('Secure passphrase entry is unavailable in this browser'));
    }
    const creating = mode === 'create';
    const passphrase = form.elements.passphrase;
    const confirmation = form.elements.confirmPassphrase;
    const confirmLabel = dialog.querySelector('[data-password-confirm-label]');
    form.reset();
    dialog.returnValue = '';
    dialog.querySelector('[data-password-title]').textContent = creating ? 'Encrypt workspace backup' : 'Unlock workspace backup';
    dialog.querySelector('[data-password-description]').textContent = creating
      ? 'Use a long passphrase and keep it safe. SigmaOS cannot recover it if you forget it.'
      : 'Enter the passphrase that was used to create this backup.';
    dialog.querySelector('[data-password-error]').textContent = '';
    confirmLabel.hidden = !creating;
    passphrase.minLength = creating ? 12 : 1;
    passphrase.autocomplete = creating ? 'new-password' : 'current-password';
    confirmation.required = creating;
    confirmation.minLength = 12;
    confirmation.autocomplete = 'new-password';

    return new Promise((resolve, reject) => {
      const submit = event => {
        if (event.submitter?.value !== 'accept' || !creating) return;
        if ([...passphrase.value].length < 12) {
          event.preventDefault();
          dialog.querySelector('[data-password-error]').textContent = 'Use at least 12 characters.';
          passphrase.focus();
        } else if (passphrase.value !== confirmation.value) {
          event.preventDefault();
          dialog.querySelector('[data-password-error]').textContent = 'The passphrases do not match.';
          confirmation.focus();
        }
      };
      const close = () => {
        form.removeEventListener('submit', submit);
        const accepted = dialog.returnValue === 'accept';
        const value = accepted ? passphrase.value : null;
        form.reset();
        resolve(value);
      };
      form.addEventListener('submit', submit);
      dialog.addEventListener('close', close, { once: true });
      try {
        dialog.showModal();
        passphrase.focus();
      } catch (error) {
        form.removeEventListener('submit', submit);
        dialog.removeEventListener('close', close);
        reject(error);
      }
    });
  }

  async function backupWorkspace() {
    if (!window.storageEngine) return;
    try {
      const passphrase = await requestWorkspacePassphrase('create');
      if (!passphrase) return;
      await flushPendingSaves();
      const encrypted = await window.storageEngine.encryptWorkspaceBundle(passphrase);
      const saved = await window.storageEngine.saveFileToDisk(
        encrypted, 'sigmaos-workspace-backup.sosbackup', 'application/vnd.sigmaos.workspace-backup+json'
      );
      if (saved) window.sigmaApp.showNotification('Encrypted workspace backup exported', 'success');
    } catch (error) {
      console.error('Workspace backup failed:', error);
      window.sigmaApp.showNotification(error.message || 'Encrypted workspace backup could not be created', 'info');
    }
  }

  async function backupWorkspacePlain() {
    if (!window.storageEngine) return;
    try {
      await flushPendingSaves();
      const bundle = await window.storageEngine.exportWorkspaceBundle();
      const saved = await window.storageEngine.saveFileToDisk(bundle, 'sigmaos-workspace-backup.json', 'application/json');
      if (saved) window.sigmaApp.showNotification('Readable JSON workspace backup exported', 'success');
    } catch (error) {
      console.error('Workspace backup failed:', error);
      window.sigmaApp.showNotification(error.message || 'Workspace backup could not be created', 'info');
    }
  }

  async function restoreWorkspace(sourceFile = null) {
    if (!window.storageEngine) return;
    const file = sourceFile || await window.storageEngine.pickAndOpenFile([{
      description: 'Workspace Backups',
      accept: {
        'application/json': ['.json'],
        'application/vnd.sigmaos.workspace-backup+json': ['.sosbackup']
      }
    }]);
    if (!file) return;
    let backupContent;
    try {
      if (typeof file.size === 'number' && file.size > 100_000_000) throw new Error('Workspace backup exceeds the 100 MB import limit');
      backupContent = typeof file.content === 'string' ? file.content : await file.text();
    } catch (error) {
      window.sigmaApp.showNotification(error.message || 'Could not read workspace backup', 'info');
      return;
    }
    const encrypted = window.storageEngine.inspectEncryptedWorkspaceBundle(backupContent);
    let inspection;
    if (encrypted.encrypted) {
      if (!encrypted.valid) {
        window.sigmaApp.showNotification(encrypted.reason || 'Encrypted workspace backup is malformed', 'info');
        return;
      }
      let passphrase;
      try { passphrase = await requestWorkspacePassphrase('restore'); }
      catch (error) {
        window.sigmaApp.showNotification(error.message || 'Secure passphrase entry is unavailable', 'info');
        return;
      }
      if (!passphrase) return;
      try { inspection = await window.storageEngine.decryptWorkspaceBundle(encrypted.envelope, passphrase); }
      catch (error) {
        window.sigmaApp.showNotification(error.message || 'Could not decrypt workspace backup', 'info');
        return;
      }
    } else {
      inspection = window.storageEngine.inspectWorkspaceBundle(backupContent);
    }
    if (!inspection.valid) {
      window.sigmaApp.showNotification(inspection.reason, 'info');
      return;
    }
    const settingCount = inspection.bundle.settings?.length || 0;
    const confirmMessage = `Restore ${inspection.documentCount} documents, ${inspection.revisionCount} snapshots, and ${settingCount} preferences? This replaces all workspace data currently stored by SigmaOS Office on this device.`;
    if (!window.confirm(confirmMessage)) return;
    await flushPendingSaves();
    const ok = await window.storageEngine.importWorkspaceBundle(inspection.bundle);
    if (ok) {
      window.sigmaApp.showNotification('Workspace restored. Reloading…', 'success');
      window.setTimeout(() => window.location.reload(), 250);
    } else {
      window.sigmaApp.showNotification('Failed to restore workspace', 'info');
    }
  }

  document.getElementById('btn-backup-workspace')?.addEventListener('click', backupWorkspace);
  document.getElementById('btn-backup-workspace-plain')?.addEventListener('click', backupWorkspacePlain);
  document.getElementById('btn-restore-workspace')?.addEventListener('click', restoreWorkspace);

  // 12. Documents panel
  async function refreshDocumentList() {
    const listEl = document.getElementById('doc-list-body');
    if (!listEl || !window.storageEngine) return;
    let docs;
    try {
      docs = await window.storageEngine.listDocuments();
    } catch (error) {
      console.error('Document list could not be loaded:', error);
      listEl.replaceChildren();
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 4;
      cell.textContent = 'Local storage is unavailable. Saved documents cannot be listed.';
      row.appendChild(cell);
      listEl.appendChild(row);
      return;
    }
    listEl.innerHTML = '';
    if (docs.length === 0) {
      listEl.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:24px;color:var(--text-muted);">No saved documents. Files are stored locally in IndexedDB — no cloud required.</td></tr>';
      return;
    }
    docs.forEach(doc => {
      const tr = document.createElement('tr');
      const titleCell = document.createElement('td');
      const title = document.createElement('strong');
      title.textContent = doc.title || 'Untitled';
      titleCell.appendChild(title);

      const typeCell = document.createElement('td');
      const typeTag = document.createElement('span');
      const documentType = ['writer', 'calc', 'impress', 'draw', 'base', 'crm', 'calendar', 'tasks'].includes(doc.type) ? doc.type : 'doc';
      typeTag.className = `type-tag ${documentType}`;
      typeTag.textContent = documentType.toUpperCase();
      typeCell.appendChild(typeTag);

      const updatedCell = document.createElement('td');
      const updatedAt = Number(doc.updatedAt);
      updatedCell.textContent = Number.isFinite(updatedAt) && updatedAt > 0
        ? new Date(updatedAt).toLocaleString()
        : 'Unknown';

      const actionsCell = document.createElement('td');
      const openButton = document.createElement('button');
      openButton.className = 'btn-action open';
      openButton.textContent = 'Open';
      openButton.addEventListener('click', () => openDoc(doc));
      const deleteButton = document.createElement('button');
      deleteButton.className = 'btn-action delete';
      deleteButton.textContent = 'Delete';
      deleteButton.addEventListener('click', async () => {
        if (!window.confirm(`Delete “${doc.title || 'Untitled'}” and its saved snapshots from this device?`)) return;
        deleteButton.disabled = true;
        const openEngine = [window.writerApp, window.calcApp, window.impressApp, window.drawApp,
          window.baseApp, window.crmApp, window.calendarApp, window.tasksApp]
          .find(engine => engine?.docId === doc.id);
        if (openEngine?._saveTimer) clearTimeout(openEngine._saveTimer);
        if (openEngine) openEngine._saveTimer = null;
        try {
          await window.storageEngine.deleteDocument(doc.id);
          if (openEngine) {
            window.sigmaApp.showNotification('Document deleted', 'success');
            window.location.reload();
            return;
          }
          await refreshDocumentList();
          window.sigmaApp.showNotification('Document deleted', 'success');
        } catch (error) {
          deleteButton.disabled = false;
          console.error('Document delete failed:', error);
          window.sigmaApp.showNotification('Document could not be deleted', 'info');
        }
      });
      actionsCell.append(openButton, deleteButton);
      tr.append(titleCell, typeCell, updatedCell, actionsCell);
      listEl.appendChild(tr);
    });
  }

  async function openDoc(doc) {
    if (doc.type === 'writer')  {
      if (!window.writerApp.loadDocumentObject(doc)) {
        window.sigmaApp.showNotification('Could not open document', 'info');
        return;
      }
      switchTab('panel-writer');
    }
    else if (doc.type === 'calc')   {
      if (!window.calcApp.loadDocumentObject(doc)) {
        window.sigmaApp.showNotification('Could not open spreadsheet', 'info');
        return;
      }
      switchTab('panel-calc');
    } else if (doc.type === 'impress') {
      if (!window.impressApp.loadDocumentObject(doc)) {
        window.sigmaApp.showNotification('Could not open presentation', 'info');
        return;
      }
      switchTab('panel-impress');
    } else if (doc.type === 'draw') {
      if (!window.drawApp.loadDocumentObject(doc)) {
        window.sigmaApp.showNotification('Could not open drawing', 'info');
        return;
      }
      switchTab('panel-draw');
    } else if (doc.type === 'base') {
      if (!window.baseApp.loadDataCraftJSON(doc)) {
        window.sigmaApp.showNotification('Could not open database', 'info');
        return;
      }
      switchTab('panel-base');
    } else if (doc.type === 'crm') {
      if (doc.id !== window.crmApp.docId) {
        window.sigmaApp.showNotification('Unknown CRM workspace', 'info');
        return;
      }
      switchTab('panel-crm');
    } else if (doc.type === 'calendar') {
      if (doc.id !== window.calendarApp.docId) {
        window.sigmaApp.showNotification('Unknown calendar workspace', 'info');
        return;
      }
      await window.calendarApp.init();
      switchTab('panel-calendar');
    } else if (doc.type === 'tasks') {
      if (doc.id !== window.tasksApp.docId) {
        window.sigmaApp.showNotification('Unknown task workspace', 'info');
        return;
      }
      await window.tasksApp.init();
      switchTab('panel-tasks');
    }
    window.sigmaApp.showNotification('Opened: ' + (doc.title || 'Untitled'), 'success');
  }
});
