/**
 * Fully offline relational database, schema builder, SQL query engine & table viewer.
 * Principles: Zero Network Dependencies, Component Isolation, CQS, Safe Concurrency.
 */
class BaseWeb {
  constructor(containerElement) {
    this.container = containerElement;
    this.docId = 'db_primary';
    this.title = 'Untitled Database';
    this.tables = {
      contacts: {
        name: 'contacts',
        columns: [
          { name: 'id', type: 'INTEGER', primaryKey: true },
          { name: 'name', type: 'TEXT', primaryKey: false },
          { name: 'email', type: 'TEXT', primaryKey: false },
          { name: 'company', type: 'TEXT', primaryKey: false }
        ],
        rows: []
      }
    };
    this.activeTable = 'contacts';
    this.filterColumn = '';
    this.filterOp = '=';
    this.filterValue = '';
    this.viewMode = 'grid'; // 'grid' | 'form' | 'sql'
    this.activeRecordIndex = 0;
    this.queryResults = null;
    this.sqlInputText = 'SELECT * FROM contacts';
    this._saveTimer = null;
    this.render();
  }

  async init() {
    if (!window.storageEngine) return;
    try {
      const savedDatabases = await window.storageEngine.listDocuments('base');
      const saved = savedDatabases[0];
      if (saved) this.loadDataCraftJSON(saved);
    } catch (error) {
      console.error('Base database load failed:', error);
      window.sigmaApp?.showNotification('Database could not be loaded from this device', 'info');
    }
  }

  // --- Table Operations ---
  _isSafeIdentifier(value) {
    return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) &&
      !['__proto__', 'constructor', 'prototype'].includes(value);
  }

  _hasDuplicatePrimaryKey(table, candidate, excludeIndex = -1) {
    const primaryKey = table.columns.find(column => column.primaryKey);
    if (!primaryKey) return false;
    const value = candidate[primaryKey.name];
    return table.rows.some((row, index) => index !== excludeIndex &&
      String(row[primaryKey.name] ?? '') === String(value ?? ''));
  }

  createTable(name, columns = null) {
    const tableName = (name || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!this._isSafeIdentifier(tableName)) {
      window.sigmaApp?.showNotification('Table name must be 1–64 letters, digits, or underscores and start with a letter', 'info');
      return;
    }
    if (this.tables[tableName]) {
      window.sigmaApp && window.sigmaApp.showNotification('Table already exists', 'info');
      return;
    }
    this.tables[tableName] = {
      name: tableName,
      columns: columns || [
        { name: 'id', type: 'INTEGER', primaryKey: true },
        { name: 'item', type: 'TEXT', primaryKey: false },
        { name: 'value', type: 'REAL', primaryKey: false }
      ],
      rows: []
    };
    this.activeTable = tableName;
    this.render();
    this.triggerAutoSave();
    window.sigmaApp && window.sigmaApp.showNotification(`Table '${tableName}' created`, 'success');
  }

  deleteTable(name) {
    if (Object.keys(this.tables).length <= 1) {
      window.sigmaApp && window.sigmaApp.showNotification('Cannot delete last table', 'info');
      return;
    }
    delete this.tables[name];
    if (this.activeTable === name) {
      this.activeTable = Object.keys(this.tables)[0];
    }
    this.render();
    this.triggerAutoSave();
  }

  addColumn(name, type = 'TEXT') {
    const colName = (name || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const table = this.tables[this.activeTable];
    if (!this._isSafeIdentifier(colName) || !table) return;
    const columnType = String(type || 'TEXT').toUpperCase();
    if (!['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE'].includes(columnType)) {
      window.sigmaApp?.showNotification('Column type must be INTEGER, REAL, TEXT, BOOLEAN, or DATE', 'info');
      return;
    }
    if (table.columns.some(c => c.name === colName)) return;
    table.columns.push({ name: colName, type: columnType, primaryKey: false });
    // Default value for existing rows
    table.rows.forEach(r => {
      r[colName] = columnType === 'INTEGER' || columnType === 'REAL' ? 0 : columnType === 'BOOLEAN' ? false : '';
    });
    this.render();
    this.triggerAutoSave();
  }

  insertRow(rowObj = null) {
    const table = this.tables[this.activeTable];
    if (!table) return;
    const newRow = rowObj || {};
    table.columns.forEach(col => {
      if (newRow[col.name] === undefined) {
        if (col.primaryKey) {
          const maxId = table.rows.reduce((m, r) => Math.max(m, parseInt(r[col.name]) || 0), 0);
          newRow[col.name] = maxId + 1;
        } else {
          newRow[col.name] = col.type === 'INTEGER' || col.type === 'REAL' ? 0 : col.type === 'BOOLEAN' ? true : '';
        }
      }
    });
    if (this._hasDuplicatePrimaryKey(table, newRow)) {
      window.sigmaApp?.showNotification('That primary key is already in use', 'info');
      return false;
    }
    table.rows.push(newRow);
    this.render();
    this.triggerAutoSave();
    return true;
  }

  deleteRow(index) {
    const table = this.tables[this.activeTable];
    if (!table || index < 0 || index >= table.rows.length) return;
    table.rows.splice(index, 1);
    this.render();
    this.triggerAutoSave();
  }

  updateCell(rowIndex, colName, value) {
    const table = this.tables[this.activeTable];
    if (!table || !table.rows[rowIndex]) return;
    const col = table.columns.find(c => c.name === colName);
    if (!col) return;
    let parsedVal = value;
    if (col.type === 'INTEGER') parsedVal = parseInt(value) || 0;
    else if (col.type === 'REAL') parsedVal = parseFloat(value) || 0.0;
    else if (col.type === 'BOOLEAN') parsedVal = String(value).toLowerCase() === 'true';
    if (col.primaryKey && this._hasDuplicatePrimaryKey(table, { ...table.rows[rowIndex], [colName]: parsedVal }, rowIndex)) {
      window.sigmaApp?.showNotification('That primary key is already in use', 'info');
      this.render();
      return;
    }
    table.rows[rowIndex][colName] = parsedVal;
    this.triggerAutoSave();
  }

  // --- Query & Filtering ---
  getFilteredRows() {
    const table = this.tables[this.activeTable];
    if (!table) return [];
    if (!this.filterColumn || !this.filterValue) return table.rows;

    return table.rows.filter(r => {
      const v = r[this.filterColumn];
      const q = this.filterValue;
      if (this.filterOp === '=') return String(v).toLowerCase() === q.toLowerCase();
      if (this.filterOp === '!=') return String(v).toLowerCase() !== q.toLowerCase();
      if (this.filterOp === '>') return parseFloat(v) > parseFloat(q);
      if (this.filterOp === '<') return parseFloat(v) < parseFloat(q);
      if (this.filterOp === 'CONTAINS') return String(v).toLowerCase().includes(q.toLowerCase());
      if (this.filterOp === 'STARTS_WITH') return String(v).toLowerCase().startsWith(q.toLowerCase());
      return true;
    });
  }

  // --- Aggregates (Count, Sum, Avg, Min, Max) ---
  calculateAggregate(colName, func = 'SUM') {
    const rows = this.getFilteredRows();
    const nums = rows.map(r => parseFloat(r[colName])).filter(n => !isNaN(n));
    if (func === 'COUNT') return rows.length;
    if (nums.length === 0) return 0;
    if (func === 'SUM') return nums.reduce((a, b) => a + b, 0);
    if (func === 'AVG') return nums.reduce((a, b) => a + b, 0) / nums.length;
    if (func === 'MIN') return Math.min(...nums);
    if (func === 'MAX') return Math.max(...nums);
    return 0;
  }

  // --- Export & SQL Generation ---
  toSQL() {
    const table = this.tables[this.activeTable];
    if (!table) return '';
    let sql = `-- SigmaOS Base SQL Export: ${table.name}\n`;
    sql += `CREATE TABLE ${table.name} (\n`;
    const colDefs = table.columns.map(c => `  ${c.name} ${c.type}${c.primaryKey ? ' PRIMARY KEY' : ''}`);
    sql += colDefs.join(',\n') + '\n);\n\n';

    table.rows.forEach(r => {
      const vals = table.columns.map(c => {
        const v = r[c.name];
        if (c.type === 'TEXT' || c.type === 'DATE') return `'${String(v).replace(/'/g, "''")}'`;
        if (c.type === 'BOOLEAN') return v ? '1' : '0';
        return v !== undefined ? v : 'NULL';
      });
      sql += `INSERT INTO ${table.name} VALUES (${vals.join(', ')});\n`;
    });
    return sql;
  }

  toCSV() {
    const table = this.tables[this.activeTable];
    if (!table) return '';
    const headers = table.columns.map(c => window.CSVUtils.escapeCell(c.name)).join(',');
    const rows = table.rows.map(r => {
      return table.columns.map(c => window.CSVUtils.escapeCell(r[c.name])).join(',');
    });
    return [headers, ...rows].join('\n');
  }

  toDataCraftJSON() {
    return JSON.stringify({
      format: 'SigmaOS.DataCraft',
      version: '1.0',
      title: this.title,
      tables: this.tables,
      activeTable: this.activeTable,
      updatedAt: Date.now()
    }, null, 2);
  }

  loadDataCraftJSON(jsonStr) {
    try {
      const data = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
          (data.type !== 'base' && data.format !== 'SigmaOS.DataCraft') ||
          !data.tables || typeof data.tables !== 'object' || Array.isArray(data.tables)) return false;

      const tableEntries = Object.entries(data.tables);
      if (tableEntries.length === 0 || tableEntries.length > 100) return false;
      const safeTables = Object.create(null);
      const allowedTypes = new Set(['INTEGER', 'REAL', 'TEXT', 'BOOLEAN', 'DATE']);
      for (const [tableName, source] of tableEntries) {
        if (!this._isSafeIdentifier(tableName) || !source || typeof source !== 'object' ||
            !Array.isArray(source.columns) || source.columns.length === 0 || source.columns.length > 250 ||
            !Array.isArray(source.rows) || source.rows.length > 5000) return false;
        const columnNames = new Set();
        const columns = [];
        for (const column of source.columns) {
          if (!column || typeof column !== 'object' || !this._isSafeIdentifier(column.name) || columnNames.has(column.name)) return false;
          columnNames.add(column.name);
          const type = typeof column.type === 'string' ? column.type.toUpperCase() : 'TEXT';
          columns.push({
            name: column.name,
            type: allowedTypes.has(type) ? type : 'TEXT',
            primaryKey: Boolean(column.primaryKey)
          });
        }
        const rows = source.rows.map(sourceRow => {
          if (!sourceRow || typeof sourceRow !== 'object' || Array.isArray(sourceRow)) return null;
          const row = {};
          for (const column of columns) {
            const value = sourceRow[column.name];
            if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
              row[column.name] = typeof value === 'string' ? value.slice(0, 100000) : value;
            } else if (value === undefined) {
              row[column.name] = '';
            } else {
              row[column.name] = JSON.stringify(value).slice(0, 100000);
            }
          }
          return row;
        });
        if (rows.includes(null)) return false;
        safeTables[tableName] = { name: tableName, columns, rows };
      }

      this.tables = safeTables;
      this.activeTable = Object.prototype.hasOwnProperty.call(safeTables, data.activeTable)
        ? data.activeTable : Object.keys(safeTables)[0];
      this.title = typeof data.title === 'string' && data.title ? data.title.slice(0, 1000) : 'Untitled Database';
      this.docId = typeof data.id === 'string' && data.id ? data.id : `db_${Date.now()}`;
      this.render();
      this.triggerAutoSave();
      return true;
    } catch (e) {
      console.error('DataCraft parse error:', e);
      return false;
    }
  }

  defineRelationship(fromTable, fromCol, toTable, toCol, type = 'many-to-one') {
    if (!this._relationships) this._relationships = [];
    const rel = { id: 'rel_' + Date.now(), fromTable, fromCol, toTable, toCol, type };
    this._relationships.push(rel);
    window.sigmaApp && window.sigmaApp.showNotification(`Relationship: ${fromTable}.${fromCol} → ${toTable}.${toCol} (${type})`, 'success');
    return rel.id;
  }

  removeRelationship(id) {
    if (!this._relationships) return;
    this._relationships = this._relationships.filter(r => r.id !== id);
    window.sigmaApp && window.sigmaApp.showNotification('Relationship removed', 'info');
  }

  showRelationshipsPanel() {
    if (!this._relationships) this._relationships = [];
    const rels = this._relationships;
    const rows = rels.length === 0
      ? '<tr><td colspan="4" style="padding:12px;text-align:center;color:var(--text-muted);">No relationships defined</td></tr>'
      : rels.map(r => `
          <tr>
            <td style="padding:8px 12px;">${this._esc(r.fromTable)}.${this._esc(r.fromCol)}</td>
            <td style="padding:8px 12px;">→</td>
            <td style="padding:8px 12px;">${this._esc(r.toTable)}.${this._esc(r.toCol)}</td>
            <td style="padding:8px 12px;">${this._esc(r.type)}</td>
            <td style="padding:8px 12px;"><button class="toolbar-btn" onclick="window.baseApp.removeRelationship('${r.id}');document.getElementById('base-rel-modal').remove();window.baseApp.showRelationshipsPanel();">🗑</button></td>
          </tr>`).join('');

    const tableNames = Object.keys(this.tables);
    const tableOptions = tableNames.map(n => `<option value="${this._esc(n)}">${this._esc(n)}</option>`).join('');

    document.getElementById('base-rel-modal')?.remove();
    document.body.insertAdjacentHTML('beforeend', `
      <div id="base-rel-modal" class="office-modal-backdrop">
        <div class="office-modal-card" style="min-width:560px;">
          <div class="office-modal-header">
            <h3>🔗 Table Relationships</h3>
            <button class="office-modal-close" onclick="document.getElementById('base-rel-modal').remove()">✕</button>
          </div>
          <div class="office-modal-body">
            <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;align-items:center;">
              <select id="rel-from-table" class="toolbar-select" title="From Table">${tableOptions}</select>
              <input id="rel-from-col" class="fr-input" placeholder="From column" style="width:120px;">
              <span>→</span>
              <select id="rel-to-table" class="toolbar-select" title="To Table">${tableOptions}</select>
              <input id="rel-to-col" class="fr-input" placeholder="To column" style="width:120px;">
              <select id="rel-type" class="toolbar-select">
                <option value="many-to-one">Many→One</option>
                <option value="one-to-one">One→One</option>
                <option value="one-to-many">One→Many</option>
              </select>
              <button class="toolbar-btn primary" onclick="window.baseApp.defineRelationship(document.getElementById('rel-from-table').value,document.getElementById('rel-from-col').value,document.getElementById('rel-to-table').value,document.getElementById('rel-to-col').value,document.getElementById('rel-type').value);document.getElementById('base-rel-modal').remove();window.baseApp.showRelationshipsPanel();">+ Add</button>
            </div>
            <table style="width:100%;border-collapse:collapse;">
              <thead><tr>
                <th style="text-align:left;padding:8px 12px;border-bottom:2px solid var(--accent);">From</th>
                <th style="padding:8px 12px;border-bottom:2px solid var(--accent);"></th>
                <th style="text-align:left;padding:8px 12px;border-bottom:2px solid var(--accent);">To</th>
                <th style="text-align:left;padding:8px 12px;border-bottom:2px solid var(--accent);">Type</th>
                <th style="padding:8px 12px;border-bottom:2px solid var(--accent);"></th>
              </tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div class="office-modal-footer">
            <button class="toolbar-btn primary" onclick="document.getElementById('base-rel-modal').remove()">Close</button>
          </div>
        </div>
      </div>`);
  }

  joinQuery(leftTable, rightTable, leftKey, rightKey, selectCols = null) {
    const lt = this.tables[leftTable];
    const rt = this.tables[rightTable];
    if (!lt || !rt) {
      window.sigmaApp && window.sigmaApp.showNotification('One or both tables not found', 'error');
      return [];
    }
    const results = [];
    lt.rows.forEach(lrow => {
      rt.rows.forEach(rrow => {
        if (String(lrow[leftKey]) === String(rrow[rightKey])) {
          const merged = {};
          lt.columns.forEach(c => { merged[`${leftTable}.${c.name}`] = lrow[c.name]; });
          rt.columns.forEach(c => { merged[`${rightTable}.${c.name}`] = rrow[c.name]; });
          if (selectCols && selectCols.length > 0) {
            const filtered = {};
            selectCols.forEach(col => { if (merged[col] !== undefined) filtered[col] = merged[col]; });
            results.push(filtered);
          } else {
            results.push(merged);
          }
        }
      });
    });

    this.queryResults = results;
    this.viewMode = 'sql';
    this.render();
    window.sigmaApp && window.sigmaApp.showNotification(`JOIN: ${results.length} result(s) from ${leftTable} ⋈ ${rightTable}`, 'success');
    return results;
  }

  promptJoinQuery() {
    const tables = Object.keys(this.tables);
    if (tables.length < 2) {
      window.sigmaApp && window.sigmaApp.showNotification('Need at least 2 tables to JOIN', 'info');
      return;
    }
    const left  = prompt(`JOIN: Left table (${tables.join(', ')}):`, tables[0]);
    const right = prompt(`JOIN: Right table:`, tables[1] || tables[0]);
    if (!left || !right) return;
    const leftKey  = prompt(`Left key column from "${left}":`, 'id');
    const rightKey = prompt(`Right key column from "${right}":`, 'id');
    if (!leftKey || !rightKey) return;
    this.joinQuery(left, right, leftKey, rightKey);
  }

  buildFormView(tableName = null) {
    const tn = tableName || this.activeTable;
    const table = this.tables[tn];
    if (!table) return;

    const rowData = table.rows[this.activeRecordIndex] || {};
    const fields = table.columns.map(col => {
      const val = rowData[col.name] !== undefined ? rowData[col.name] : '';
      const inputType = col.type === 'INTEGER' || col.type === 'REAL' ? 'number'
        : col.type === 'BOOLEAN' ? 'checkbox'
        : col.type === 'DATE' ? 'date'
        : 'text';

      if (inputType === 'checkbox') {
        return `
          <div class="form-field-row">
            <label class="form-field-label">${this._esc(col.name)} <span style="font-size:10px;color:var(--text-muted);">(${col.type}${col.primaryKey ? ' 🔑' : ''})</span></label>
            <input type="checkbox" class="form-field-checkbox" ${val ? 'checked' : ''} data-col="${this._esc(col.name)}">
          </div>`;
      }
      return `
        <div class="form-field-row">
          <label class="form-field-label">${this._esc(col.name)} <span style="font-size:10px;color:var(--text-muted);">(${col.type}${col.primaryKey ? ' 🔑' : ''})</span></label>
          <input type="${inputType}" class="form-field-input" value="${this._esc(String(val))}" data-col="${this._esc(col.name)}" ${col.primaryKey && this.activeRecordIndex < table.rows.length ? 'readonly' : ''}>
        </div>`;
    }).join('');

    const isNew = this.activeRecordIndex >= table.rows.length;
    document.getElementById('base-form-modal')?.remove();
    document.body.insertAdjacentHTML('beforeend', `
      <div id="base-form-modal" class="office-modal-backdrop">
        <div class="office-modal-card" style="min-width:440px;">
          <div class="office-modal-header">
            <h3>📋 Form View: ${this._esc(tn)} – Record ${this.activeRecordIndex + 1} / ${table.rows.length} ${isNew ? '(New)' : ''}</h3>
            <button class="office-modal-close" onclick="document.getElementById('base-form-modal').remove()">✕</button>
          </div>
          <div class="office-modal-body" id="base-form-fields" style="display:flex;flex-direction:column;gap:8px;">
            ${fields}
          </div>
          <div class="office-modal-footer" style="justify-content:space-between;">
            <div style="display:flex;gap:6px;">
              <button class="toolbar-btn" onclick="window.baseApp.activeRecordIndex=Math.max(0,window.baseApp.activeRecordIndex-1);window.baseApp.buildFormView();document.getElementById('base-form-modal').remove();">◀ Prev</button>
              <button class="toolbar-btn" onclick="window.baseApp.activeRecordIndex=Math.min(window.baseApp.tables[window.baseApp.activeTable].rows.length-1,window.baseApp.activeRecordIndex+1);window.baseApp.buildFormView();document.getElementById('base-form-modal').remove();">Next ▶</button>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="toolbar-btn primary" onclick="window.baseApp._saveFormView('${tn}',${this.activeRecordIndex})">💾 Save</button>
              <button class="toolbar-btn" onclick="document.getElementById('base-form-modal').remove()">Close</button>
            </div>
          </div>
        </div>
      </div>`);
  }

  _saveFormView(tableName, rowIdx) {
    const table = this.tables[tableName];
    if (!table) return;
    const inputs = document.querySelectorAll('#base-form-fields .form-field-input, #base-form-fields .form-field-checkbox');
    const rowObj = rowIdx < table.rows.length ? { ...table.rows[rowIdx] } : {};
    inputs.forEach(inp => {
      const col = inp.dataset.col;
      const colDef = table.columns.find(c => c.name === col);
      if (!colDef) return;
      let val;
      if (inp.type === 'checkbox') val = inp.checked;
      else if (colDef.type === 'INTEGER') val = parseInt(inp.value) || 0;
      else if (colDef.type === 'REAL') val = parseFloat(inp.value) || 0;
      else val = inp.value;
      rowObj[col] = val;
    });
    if (rowIdx < table.rows.length) {
      if (this._hasDuplicatePrimaryKey(table, rowObj, rowIdx)) {
        window.sigmaApp?.showNotification('That primary key is already in use', 'info');
        return;
      }
      table.rows[rowIdx] = rowObj;
    } else {
      if (!this.insertRow(rowObj)) return;
      document.getElementById('base-form-modal')?.remove();
      window.sigmaApp?.showNotification('Record saved via form', 'success');
      return;
    }
    this.render();
    this.triggerAutoSave();
    document.getElementById('base-form-modal')?.remove();
    window.sigmaApp && window.sigmaApp.showNotification('Record saved via form', 'success');
  }

  addDataMacro(name, tableName, trigger, actionFn) {
    if (!this._macros) this._macros = {};
    this._macros[name] = { tableName, trigger, action: actionFn };
    window.sigmaApp && window.sigmaApp.showNotification(`Macro "${name}" registered for ${tableName} on ${trigger}`, 'info');
  }

  runMacro(name) {
    if (!this._macros || !this._macros[name]) {
      window.sigmaApp && window.sigmaApp.showNotification(`No macro named "${name}"`, 'info');
      return;
    }
    const macro = this._macros[name];
    const table = this.tables[macro.tableName];
    if (!table) return;
    try {
      macro.action(table, this);
      this.render();
      this.triggerAutoSave();
      window.sigmaApp && window.sigmaApp.showNotification(`Macro "${name}" executed`, 'success');
    } catch (e) {
      window.sigmaApp && window.sigmaApp.showNotification(`Macro error: ${e.message}`, 'error');
    }
  }

  triggerAutoSave(immediate = false) {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const save = async () => {
      if (!window.storageEngine) return false;
      try {
        await window.storageEngine.saveDocument({
          id: this.docId,
          type: 'base',
          title: this.title,
          tables: this.tables,
          activeTable: this.activeTable,
          updatedAt: Date.now()
        });
        return true;
      } catch (error) {
        console.error('Base save failed:', error);
        window.sigmaApp && window.sigmaApp.showNotification('Base could not save locally', 'info');
        return false;
      }
    };
    if (immediate) return save();
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      void save();
    }, 1500);
  }

  // --- View Mode & Navigation ---
  setViewMode(mode) {
    this.viewMode = mode;
    this.render();
  }

  firstRecord() {
    this.activeRecordIndex = 0;
    this.render();
  }

  prevRecord() {
    const table = this.tables[this.activeTable];
    if (!table) return;
    this.activeRecordIndex = Math.max(0, this.activeRecordIndex - 1);
    this.render();
  }

  nextRecord() {
    const table = this.tables[this.activeTable];
    if (!table) return;
    this.activeRecordIndex = Math.min(table.rows.length - 1, this.activeRecordIndex + 1);
    this.render();
  }

  lastRecord() {
    const table = this.tables[this.activeTable];
    if (!table) return;
    this.activeRecordIndex = Math.max(0, table.rows.length - 1);
    this.render();
  }

  _splitSQLList(source) {
    const parts = [];
    let current = '';
    let quote = '';
    for (let index = 0; index < source.length; index++) {
      const character = source[index];
      if (quote) {
        current += character;
        if (character === quote && source[index + 1] === quote) current += source[++index];
        else if (character === quote) quote = '';
      } else if (character === "'" || character === '"') {
        quote = character;
        current += character;
      } else if (character === ',') {
        parts.push(current.trim());
        current = '';
      } else current += character;
    }
    if (quote) throw new Error('SQL contains an unclosed string literal');
    parts.push(current.trim());
    return parts;
  }

  _splitSQLKeyword(source, keyword) {
    const parts = [];
    let start = 0;
    let quote = '';
    for (let index = 0; index < source.length; index++) {
      const character = source[index];
      if (quote) {
        if (character === quote && source[index + 1] === quote) index++;
        else if (character === quote) quote = '';
        continue;
      }
      if (character === "'" || character === '"') { quote = character; continue; }
      if ((index === 0 || /\s/.test(source[index - 1])) &&
          source.slice(index, index + keyword.length).toUpperCase() === keyword &&
          (index + keyword.length === source.length || /\s/.test(source[index + keyword.length]))) {
        parts.push(source.slice(start, index).trim());
        start = index + keyword.length;
        index += keyword.length - 1;
      }
    }
    parts.push(source.slice(start).trim());
    return parts;
  }

  _findSQLKeyword(source, keyword) {
    let quote = '';
    for (let index = 0; index <= source.length - keyword.length; index++) {
      const character = source[index];
      if (quote) {
        if (character === quote && source[index + 1] === quote) index++;
        else if (character === quote) quote = '';
        continue;
      }
      if (character === "'" || character === '"') { quote = character; continue; }
      if ((index === 0 || /\s/.test(source[index - 1])) &&
          source.slice(index, index + keyword.length).toUpperCase() === keyword &&
          (index + keyword.length === source.length || /\s/.test(source[index + keyword.length]))) return index;
    }
    return -1;
  }

  _parseSQLLiteral(source) {
    const value = source.trim();
    if (/^NULL$/i.test(value)) return null;
    if (/^(?:TRUE|FALSE)$/i.test(value)) return /^TRUE$/i.test(value);
    if (/^'(?:[^']|'')*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
    if (/^"(?:[^"]|"")*"$/.test(value)) return value.slice(1, -1).replace(/""/g, '"');
    if (/^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:e[+-]?\d+)?$/i.test(value)) {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    throw new Error(`Unsupported SQL value: ${value.slice(0, 80)}`);
  }

  _sqlValueForColumn(value, column) {
    if (value === null) return null;
    if (column.type === 'INTEGER') {
      const number = Number(value);
      if (Number.isSafeInteger(number)) return number;
      throw new Error(`Column '${column.name}' requires an integer`);
    }
    if (column.type === 'REAL') {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
      throw new Error(`Column '${column.name}' requires a number`);
    }
    if (column.type === 'BOOLEAN') {
      if (typeof value === 'boolean') return value;
      if (value === 1 || value === '1') return true;
      if (value === 0 || value === '0') return false;
      throw new Error(`Column '${column.name}' requires TRUE or FALSE`);
    }
    return String(value);
  }

  _sqlPredicate(where, table) {
    if (where.length > 2000) throw new Error('SQL WHERE clause is too long');
    const groups = this._splitSQLKeyword(where, 'OR').map(group =>
      this._splitSQLKeyword(group, 'AND').map(condition => this._sqlAtomicPredicate(condition, table))
    );
    if (groups.some(group => group.length === 0)) throw new Error('SQL WHERE clause contains an empty condition');
    return row => groups.some(group => group.every(predicate => predicate(row)));
  }

  _sqlAtomicPredicate(where, table) {
    const match = where.match(/^\s*([a-z][a-z0-9_]*)\s*(IS\s+NOT\s+NULL|IS\s+NULL|>=|<=|<>|!=|=|>|<|LIKE)\s*(.*?)\s*$/i);
    if (!match) throw new Error('Supported WHERE form: column operator literal');
    const [, columnName, rawOperator, rawValue] = match;
    const column = table.columns.find(item => item.name === columnName.toLowerCase());
    if (!column) throw new Error(`Column '${columnName}' not found`);
    const operator = rawOperator.toUpperCase().replace(/\s+/g, ' ');
    if (operator === 'IS NULL') return row => row[column.name] === null || row[column.name] === undefined || row[column.name] === '';
    if (operator === 'IS NOT NULL') return row => row[column.name] !== null && row[column.name] !== undefined && row[column.name] !== '';
    const value = this._parseSQLLiteral(rawValue);
    if (operator === 'LIKE') {
      if (typeof value !== 'string') throw new Error('LIKE requires a quoted text value');
      const pattern = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
      const expression = new RegExp(`^${pattern}$`, 'i');
      return row => expression.test(String(row[column.name] ?? ''));
    }
    return row => {
      const current = row[column.name];
      if (current === null || current === undefined || value === null) return false;
      const numeric = typeof current === 'number' && typeof value === 'number';
      const left = numeric ? current : String(current).toLowerCase();
      const right = numeric ? value : String(value).toLowerCase();
      if (operator === '=' || operator === '==') return left === right;
      if (operator === '!=' || operator === '<>') return left !== right;
      if (operator === '>') return left > right;
      if (operator === '<') return left < right;
      if (operator === '>=') return left >= right;
      return left <= right;
    };
  }

  _executeSQLMutation(statement) {
    if (statement.length > 100000) throw new Error('SQL statement exceeds the 100 KB limit');
    const sql = statement.replace(/;\s*$/, '').trim();
    const insertMatch = sql.match(/^INSERT\s+INTO\s+([a-z][a-z0-9_]*)(?:\s*\(([^)]*)\))?\s+VALUES\s*\((.*)\)$/i);
    if (insertMatch) {
      const [, tableName, columnList, valuesText] = insertMatch;
      const table = this._isSafeIdentifier(tableName.toLowerCase()) ? this.tables[tableName.toLowerCase()] : null;
      if (!table) throw new Error(`Table '${tableName}' not found`);
      if (table.rows.length >= 5000) throw new Error('Table reached its 5,000 row limit');
      const columns = columnList
        ? this._splitSQLList(columnList).map(name => table.columns.find(column => column.name === name.toLowerCase()))
        : table.columns;
      if (columns.some(column => !column) || new Set(columns.map(column => column.name)).size !== columns.length) {
        throw new Error('INSERT contains an unknown or duplicate column');
      }
      const values = this._splitSQLList(valuesText).map(value => this._parseSQLLiteral(value));
      if (columns.length !== values.length) throw new Error('INSERT column and value counts differ');
      const row = {};
      columns.forEach((column, index) => { row[column.name] = this._sqlValueForColumn(values[index], column); });
      table.columns.forEach(column => {
        if (row[column.name] === undefined) {
          if (column.primaryKey && column.type === 'INTEGER') {
            row[column.name] = table.rows.reduce((max, current) => Math.max(max, Number(current[column.name]) || 0), 0) + 1;
          } else row[column.name] = column.type === 'BOOLEAN' ? false : column.type === 'INTEGER' || column.type === 'REAL' ? 0 : '';
        }
      });
      const primaryKey = table.columns.find(column => column.primaryKey);
      if (primaryKey && table.rows.some(current => current[primaryKey.name] === row[primaryKey.name])) {
        throw new Error(`Duplicate primary key in '${primaryKey.name}'`);
      }
      table.rows.push(row);
      return { message: '1 row inserted', affected: 1 };
    }

    const deleteMatch = sql.match(/^DELETE\s+FROM\s+([a-z][a-z0-9_]*)\s+WHERE\s+([\s\S]+)$/i);
    if (deleteMatch) {
      const [, tableName, where] = deleteMatch;
      const table = this._isSafeIdentifier(tableName.toLowerCase()) ? this.tables[tableName.toLowerCase()] : null;
      if (!table) throw new Error(`Table '${tableName}' not found`);
      const matches = this._sqlPredicate(where, table);
      const remaining = table.rows.filter(row => !matches(row));
      const affected = table.rows.length - remaining.length;
      table.rows = remaining;
      return { message: `${affected} row${affected === 1 ? '' : 's'} deleted`, affected };
    }

    const updateMatch = sql.match(/^UPDATE\s+([a-z][a-z0-9_]*)\s+SET\s+([\s\S]+)$/i);
    if (updateMatch) {
      const [, tableName, setAndWhere] = updateMatch;
      const whereIndex = this._findSQLKeyword(setAndWhere, 'WHERE');
      if (whereIndex < 0) throw new Error('UPDATE requires a WHERE clause');
      const setText = setAndWhere.slice(0, whereIndex).trim();
      const whereText = setAndWhere.slice(whereIndex + 'WHERE'.length).trim();
      const table = this._isSafeIdentifier(tableName.toLowerCase()) ? this.tables[tableName.toLowerCase()] : null;
      if (!table) throw new Error(`Table '${tableName}' not found`);
      const assignments = this._splitSQLList(setText).map(part => {
        const assignment = part.match(/^\s*([a-z][a-z0-9_]*)\s*=\s*([\s\S]+)$/i);
        if (!assignment) throw new Error('UPDATE assignments must use column = literal');
        const column = table.columns.find(item => item.name === assignment[1].toLowerCase());
        if (!column) throw new Error(`Column '${assignment[1]}' not found`);
        return [column, this._sqlValueForColumn(this._parseSQLLiteral(assignment[2]), column)];
      });
      if (new Set(assignments.map(([column]) => column.name)).size !== assignments.length) {
        throw new Error('UPDATE contains a duplicate column');
      }
      const matches = this._sqlPredicate(whereText, table);
      const changed = table.rows.filter(matches).map(row => ({
        original: row,
        updated: { ...row, ...Object.fromEntries(assignments.map(([column, value]) => [column.name, value])) }
      }));
      const primaryKey = table.columns.find(column => column.primaryKey);
      if (primaryKey) {
        for (let index = 0; index < changed.length; index++) {
          const key = changed[index].updated[primaryKey.name];
          if (table.rows.some(row => !matches(row) && row[primaryKey.name] === key) ||
              changed.some((row, other) => other !== index && row.updated[primaryKey.name] === key)) {
            throw new Error(`UPDATE would create a duplicate primary key in '${primaryKey.name}'`);
          }
        }
      }
      let updateIndex = 0;
      table.rows = table.rows.map(row => matches(row) ? changed[updateIndex++].updated : row);
      return { message: `${changed.length} row${changed.length === 1 ? '' : 's'} updated`, affected: changed.length };
    }
    return null;
  }

  querySQL(sqlStr) {
    const raw = (sqlStr || this.sqlInputText || '').trim();
    this.sqlInputText = raw;
    if (!raw) return [];
    if (raw.length > 100000) {
      window.sigmaApp?.showNotification('SQL statement exceeds the 100 KB limit', 'info');
      return [];
    }

    try {
      const mutation = this._executeSQLMutation(raw);
      if (mutation) {
        this.queryResults = { columns: ['Result'], rows: [{ Result: mutation.message }] };
        this.render();
        if (mutation.affected) this.triggerAutoSave();
        window.sigmaApp && window.sigmaApp.showNotification(mutation.message, 'success');
        return mutation;
      }
    } catch (error) {
      window.sigmaApp && window.sigmaApp.showNotification(error.message || 'SQL statement could not be executed', 'info');
      return [];
    }

    // Simple parser: SELECT [cols] FROM [table] [WHERE col op val] [ORDER BY col [ASC|DESC]] [LIMIT n]
    const selectMatch = raw.replace(/;\s*$/, '').match(/SELECT\s+(.+?)\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER\s+BY\s+(.+?))?(?:\s+LIMIT\s+(\d+))?$/i);
    if (!selectMatch) {
      window.sigmaApp && window.sigmaApp.showNotification('SQL supports SELECT, INSERT, UPDATE, and DELETE statements', 'info');
      return [];
    }

    const [, colsPart, tableName, wherePart, orderPart, limitPart] = selectMatch;
    const normalizedTableName = tableName.toLowerCase();
    const table = this._isSafeIdentifier(normalizedTableName) ? this.tables[normalizedTableName] : null;
    if (!table) {
      window.sigmaApp && window.sigmaApp.showNotification(`Table '${tableName}' not found`, 'info');
      return [];
    }

    let rows = [...table.rows];

    // Filter WHERE
    if (wherePart) {
      try { rows = rows.filter(this._sqlPredicate(wherePart, table)); }
      catch (error) {
        window.sigmaApp?.showNotification(error.message || 'Unsupported SQL WHERE clause', 'info');
        return [];
      }
    }

    // ORDER BY
    if (orderPart) {
      const order = orderPart.trim().match(/^([a-z][a-z0-9_]*)(?:\s+(ASC|DESC))?$/i);
      if (!order || !table.columns.some(column => column.name === order[1].toLowerCase())) {
        window.sigmaApp?.showNotification('ORDER BY requires a known column and optional ASC or DESC', 'info');
        return [];
      }
      const orderCol = order[1].toLowerCase();
      const isDesc = order[2]?.toUpperCase() === 'DESC';
      rows.sort((a, b) => {
        const va = a[orderCol], vb = b[orderCol];
        const na = parseFloat(va), nb = parseFloat(vb);
        let cmp = 0;
        if (!isNaN(na) && !isNaN(nb)) cmp = na - nb;
        else cmp = String(va || '').localeCompare(String(vb || ''));
        return isDesc ? -cmp : cmp;
      });
    }

    // LIMIT
    if (limitPart) {
      rows = rows.slice(0, parseInt(limitPart));
    }

    // Projection
    let columns = table.columns.map(c => c.name);
    if (colsPart.trim() !== '*') {
      const reqCols = colsPart.split(',').map(c => c.trim());
      if (reqCols.some(column => !table.columns.some(item => item.name === column.toLowerCase()))) {
        window.sigmaApp?.showNotification('SELECT contains an unknown column', 'info');
        return [];
      }
      for (let index = 0; index < reqCols.length; index++) reqCols[index] = reqCols[index].toLowerCase();
      columns = reqCols;
      rows = rows.map(r => {
        const rowObj = {};
        reqCols.forEach(c => { rowObj[c] = r[c]; });
        return rowObj;
      });
    }

    this.queryResults = { columns, rows };
    this.render();
    window.sigmaApp && window.sigmaApp.showNotification(`Query returned ${rows.length} rows`, 'success');
    return rows;
  }

  exportQueryCSV() {
    if (!this.queryResults || !this.queryResults.rows.length) return;
    const { columns, rows } = this.queryResults;
    const header = columns.map(c => window.CSVUtils.escapeCell(c)).join(',');
    const body = rows.map(r => columns.map(c => window.CSVUtils.escapeCell(r[c])).join(',')).join('\n');
    const csv = `${header}\n${body}`;
    if (window.storageEngine) {
      window.storageEngine.saveFileToDisk(csv, `query_result.csv`, 'text/csv');
      window.sigmaApp && window.sigmaApp.showNotification('Query CSV exported', 'success');
    }
  }

  // --- CSV Import ---
  importCSV(csvText, newTableName = 'imported_data') {
    try {
      const parsed = window.CSVUtils.parse(csvText, {
        maxRows: 5001, maxColumns: 250, maxFieldLength: 100000, maxTextLength: 25000000
      });
      if (parsed.length < 2) throw new Error('CSV must contain a header and at least one row');
      const header = parsed[0].map((name, index) =>
        name.replace(/^\uFEFF/, '').trim().replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase() || `col_${index + 1}`
      );
      const columns = header.map((name, index) => {
        const values = parsed.slice(1).map(row => String(row[index] ?? '').trim()).filter(Boolean);
        let type = 'TEXT';
        if (values.length && values.every(value => /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)))) type = 'INTEGER';
        else if (values.length && values.every(value => /^-?(?:\d+\.\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)))) type = 'REAL';
        else if (values.length && values.every(value => /^(?:true|false)$/i.test(value))) type = 'BOOLEAN';
        return { name, type, primaryKey: index === 0 };
      });
      if (columns.some(column => !this._isSafeIdentifier(column.name)) ||
          new Set(columns.map(column => column.name)).size !== columns.length) {
        throw new Error('CSV headers contain invalid or duplicate column names');
      }
      if (parsed.slice(1).some(row => row.length > columns.length)) throw new Error('CSV rows contain more values than the header');

      const rows = parsed.slice(1).map(values => {
        const row = {};
        columns.forEach((column, index) => {
          const value = String(values[index] ?? '');
          if (column.type === 'INTEGER') row[column.name] = value.trim() ? Number(value) : 0;
          else if (column.type === 'REAL') row[column.name] = value.trim() ? Number(value) : 0;
          else if (column.type === 'BOOLEAN') row[column.name] = value.trim().toLowerCase() === 'true';
          else row[column.name] = value;
        });
        return row;
      });
      const primaryKey = columns.find(column => column.primaryKey);
      if (primaryKey) {
        const keys = new Set();
        for (const row of rows) {
          const key = row[primaryKey.name];
          if (keys.has(key)) throw new Error(`CSV contains duplicate primary keys in '${primaryKey.name}'`);
          keys.add(key);
        }
      }
      const tName = String(newTableName || '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      if (!this._isSafeIdentifier(tName) || this.tables[tName]) {
        throw new Error('Imported table name is invalid or already in use');
      }
      this.tables[tName] = { name: tName, columns, rows };
      this.activeTable = tName;
      this.render();
      this.triggerAutoSave();
      window.sigmaApp?.showNotification(`Imported ${rows.length} rows into '${tName}'`, 'success');
    } catch (error) {
      window.sigmaApp?.showNotification(error.message || 'CSV import failed', 'info');
    }
  }

  // --- UI Rendering ---
  render() {
    if (!this.container) return;
    const table = this.tables[this.activeTable];
    const tableNames = Object.keys(this.tables);
    const rows = this.getFilteredRows();

    // Guard activeRecordIndex
    if (table && table.rows.length > 0) {
      if (this.activeRecordIndex >= table.rows.length) this.activeRecordIndex = table.rows.length - 1;
      if (this.activeRecordIndex < 0) this.activeRecordIndex = 0;
    }

    let viewContent = '';
    if (this.viewMode === 'grid') {
      viewContent = `
        <!-- Filter & Search Bar -->
        <div class="base-filter-bar">
          <span style="font-size:12px; font-weight:700; color:var(--text-muted);">Filter:</span>
          <select id="base-filter-col" class="toolbar-select">
            <option value="">(All Columns)</option>
            ${table ? table.columns.map(c => `<option value="${c.name}" ${c.name === this.filterColumn ? 'selected' : ''}>${c.name}</option>`).join('') : ''}
          </select>
          <select id="base-filter-op" class="toolbar-select toolbar-select-sm">
            <option value="=" ${this.filterOp === '=' ? 'selected' : ''}>=</option>
            <option value="!=" ${this.filterOp === '!=' ? 'selected' : ''}>!=</option>
            <option value="CONTAINS" ${this.filterOp === 'CONTAINS' ? 'selected' : ''}>Contains</option>
            <option value=">" ${this.filterOp === '>' ? 'selected' : ''}>&gt;</option>
            <option value="<" ${this.filterOp === '<' ? 'selected' : ''}>&lt;</option>
          </select>
          <input id="base-filter-val" class="fr-input" placeholder="Query term…" value="${this._esc(this.filterValue)}">
          <button class="toolbar-btn" onclick="window.baseApp.applyFilter()">Apply</button>
          <button class="toolbar-btn" onclick="window.baseApp.clearFilter()">Clear</button>
          <span style="margin-left:auto; font-size:12px; color:var(--text-muted);">${rows.length} records</span>
        </div>

        <!-- Data Grid -->
        <div class="base-grid-wrap">
          <table class="base-table">
            <thead>
              <tr>
                <th style="width:40px; text-align:center;">#</th>
                ${table ? table.columns.map(c => `
                  <th>
                    <span>${c.name}</span>
                    <span class="col-type-tag">${c.type}</span>
                  </th>
                `).join('') : ''}
                <th style="width:50px;">Act</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((r, rIdx) => `
                <tr>
                  <td style="text-align:center; color:var(--text-muted); font-size:11px;">${rIdx + 1}</td>
                  ${table.columns.map(c => `
                    <td contenteditable="true" onblur="window.baseApp.updateCell(${table.rows.indexOf(r)}, '${c.name}', this.innerText.trim())">
                      ${this._esc(r[c.name] !== undefined ? r[c.name] : '')}
                    </td>
                  `).join('')}
                  <td>
                    <button class="btn-del-record" onclick="window.baseApp.deleteRow(${table.rows.indexOf(r)})" title="Delete record">🗑</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else if (this.viewMode === 'form') {
      const activeRecord = table && table.rows[this.activeRecordIndex] ? table.rows[this.activeRecordIndex] : null;
      viewContent = `
        <div class="base-form-view-container">
          <div class="base-form-nav">
            <button class="toolbar-btn" onclick="window.baseApp.firstRecord()" title="First Record">⏮ First</button>
            <button class="toolbar-btn" onclick="window.baseApp.prevRecord()" title="Previous Record">◀ Prev</button>
            <span class="form-record-indicator">Record ${table && table.rows.length > 0 ? this.activeRecordIndex + 1 : 0} of ${table ? table.rows.length : 0}</span>
            <button class="toolbar-btn" onclick="window.baseApp.nextRecord()" title="Next Record">Next ▶</button>
            <button class="toolbar-btn" onclick="window.baseApp.lastRecord()" title="Last Record">Last ⏭</button>
            <div class="toolbar-divider"></div>
            <button class="toolbar-btn primary" onclick="window.baseApp.insertRow()" title="Add New Record">+ New Record</button>
            <button class="toolbar-btn" onclick="window.baseApp.deleteRow(window.baseApp.activeRecordIndex)" title="Delete This Record">🗑 Delete</button>
          </div>
          ${activeRecord ? `
            <div class="base-form-card">
              <h3 style="margin-bottom:14px; color:#81c784;">Record Details (${table.name})</h3>
              <div class="base-form-fields">
                ${table.columns.map(col => `
                  <div class="base-form-group">
                    <label class="base-form-label">${col.name} <span class="col-type-tag">${col.type}</span>${col.primaryKey ? ' 🔑' : ''}</label>
                    <input class="base-form-input" value="${this._esc(activeRecord[col.name] !== undefined ? activeRecord[col.name] : '')}"
                      onchange="window.baseApp.updateCell(${this.activeRecordIndex}, '${col.name}', this.value)">
                  </div>
                `).join('')}
              </div>
            </div>
          ` : `<div style="padding:40px; text-align:center; color:var(--text-muted);">No records in table. Click '+ New Record' to add one.</div>`}
        </div>
      `;
    } else if (this.viewMode === 'sql') {
      const qCols = this.queryResults ? this.queryResults.columns : [];
      const qRows = this.queryResults ? this.queryResults.rows : [];
      viewContent = `
        <div class="base-sql-container">
          <div class="base-sql-editor-box">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <div><strong style="color:#81c784; font-size:13px;">SQL Console</strong>
                <div style="color:var(--text-muted);font-size:11px;margin-top:3px;">SELECT, INSERT, UPDATE, DELETE · WHERE supports AND and OR · UPDATE and DELETE require WHERE</div></div>
              <div>
                <button class="toolbar-btn primary" onclick="window.baseApp.querySQL(document.getElementById('base-sql-input').value)">▶ Run SQL</button>
                <button class="toolbar-btn" onclick="window.baseApp.exportQueryCSV()">Export CSV</button>
              </div>
            </div>
            <textarea id="base-sql-input" class="base-sql-textarea" rows="3" spellcheck="false">${this._esc(this.sqlInputText)}</textarea>
          </div>
          <div class="base-sql-results">
            <h4 style="margin:8px 0; color:var(--text-muted); font-size:13px;">Results (${qRows.length} rows)</h4>
            ${qRows.length > 0 ? `
              <div class="base-grid-wrap">
                <table class="base-table">
                  <thead>
                    <tr>${qCols.map(c => `<th>${this._esc(c)}</th>`).join('')}</tr>
                  </thead>
                  <tbody>
                    ${qRows.map(r => `
                      <tr>${qCols.map(c => `<td>${this._esc(r[c] !== undefined ? r[c] : '')}</td>`).join('')}</tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            ` : `<div style="padding:20px; color:var(--text-muted); font-size:13px;">Execute a SELECT query above to view results.</div>`}
          </div>
        </div>
      `;
    } else if (this.viewMode === 'relations') {
      // Visual ER / Table Relationships Diagram (MS Access inspired)
      viewContent = `
        <div class="base-relations-container" style="flex:1; padding:20px; overflow:auto; background:var(--bg-dark);">
          <div style="margin-bottom:14px; display:flex; justify-content:space-between; align-items:center;">
            <h3 style="color:#81c784; font-size:15px;">🔗 Visual Schema Relationships (ER Diagram)</h3>
            <span style="font-size:12px; color:var(--text-muted);">${tableNames.length} tables in database</span>
          </div>
          <div class="base-relations-grid" style="display:flex; flex-wrap:wrap; gap:20px;">
            ${tableNames.map(tName => {
              const tbl = this.tables[tName];
              return `
                <div class="base-relation-card" style="width:240px; background:var(--bg-panel); border:1px solid var(--border-color); border-radius:6px; overflow:hidden; box-shadow:0 4px 12px rgba(0,0,0,0.3);">
                  <div style="background:#2e7d32; color:#ffffff; padding:8px 12px; font-weight:700; font-size:13px;">📁 ${tbl.name}</div>
                  <div style="padding:8px 12px;">
                    ${tbl.columns.map(c => `
                      <div style="display:flex; justify-content:space-between; padding:4px 0; border-bottom:1px solid #282838; font-size:12px;">
                        <span>${c.primaryKey ? '🔑 ' : '• '}${c.name}</span>
                        <span style="color:#81c784; font-size:10px; font-family:monospace;">${c.type}</span>
                      </div>
                    `).join('')}
                  </div>
                  <div style="background:var(--bg-sidebar); padding:6px 12px; font-size:11px; color:var(--text-muted); text-align:right;">${tbl.rows.length} records</div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    } else if (this.viewMode === 'report') {
      const numCols = table ? table.columns.filter(c => c.type === 'INTEGER' || c.type === 'REAL') : [];
      viewContent = `
        <div class="base-report-container" style="flex:1; padding:24px; overflow:auto; background:#ffffff; color:#11111b;">
          <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid #2e7d32; padding-bottom:12px; margin-bottom:20px;">
            <div>
              <h2 style="color:#2e7d32; font-size:20px; margin:0;">SigmaOS Executive Table Report</h2>
              <div style="font-size:13px; color:#555;">Table: <strong>${table ? table.name : ''}</strong> · Generated: ${new Date().toLocaleString()}</div>
            </div>
            <button class="toolbar-btn primary" onclick="window.print()">🖨️ Print Report</button>
          </div>
          <div style="display:flex; gap:16px; margin-bottom:20px;">
            <div style="flex:1; background:#f4fbf4; border:1px solid #c8e6c9; border-radius:6px; padding:12px; text-align:center;">
              <div style="font-size:12px; color:#555;">Total Records</div>
              <div style="font-size:24px; font-weight:bold; color:#2e7d32;">${table ? table.rows.length : 0}</div>
            </div>
            <div style="flex:1; background:#f4fbf4; border:1px solid #c8e6c9; border-radius:6px; padding:12px; text-align:center;">
              <div style="font-size:12px; color:#555;">Columns</div>
              <div style="font-size:24px; font-weight:bold; color:#2e7d32;">${table ? table.columns.length : 0}</div>
            </div>
            ${numCols.slice(0, 2).map(c => `
              <div style="flex:1; background:#f4fbf4; border:1px solid #c8e6c9; border-radius:6px; padding:12px; text-align:center;">
                <div style="font-size:12px; color:#555;">Sum of ${c.name}</div>
                <div style="font-size:24px; font-weight:bold; color:#2e7d32;">${Math.round(this.calculateAggregate(c.name, 'SUM') * 100) / 100}</div>
              </div>
            `).join('')}
          </div>
          <table style="width:100%; border-collapse:collapse; margin-top:12px; font-size:13px;">
            <thead>
              <tr style="background:#2e7d32; color:#ffffff;">
                <th style="padding:8px; border:1px solid #ccc; text-align:left;">#</th>
                ${table ? table.columns.map(c => `<th style="padding:8px; border:1px solid #ccc; text-align:left;">${c.name}</th>`).join('') : ''}
              </tr>
            </thead>
            <tbody>
              ${rows.slice(0, 50).map((r, rIdx) => `
                <tr style="border-bottom:1px solid #eee;">
                  <td style="padding:6px 8px; border:1px solid #ddd; color:#888;">${rIdx + 1}</td>
                  ${table.columns.map(c => `<td style="padding:6px 8px; border:1px solid #ddd;">${this._esc(r[c.name] !== undefined ? r[c.name] : '')}</td>`).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    let html = `
      <div class="base-container">
        <!-- Tables Ribbon -->
        <div class="base-ribbon">
          <div class="base-tables-list">
            ${tableNames.map(t => `
              <button class="base-table-btn ${t === this.activeTable ? 'active' : ''}" onclick="window.baseApp.switchTable('${t}')">
                📁 ${t}
              </button>
            `).join('')}
            <button class="base-table-btn new-table" onclick="window.baseApp.promptNewTable()">+ Table</button>
          </div>
          <div class="base-actions">
            <div class="base-mode-toggle">
              <button class="toolbar-btn ${this.viewMode === 'grid' ? 'primary' : ''}" onclick="window.baseApp.setViewMode('grid')" title="Table Grid View">📊 Grid</button>
              <button class="toolbar-btn ${this.viewMode === 'form' ? 'primary' : ''}" onclick="window.baseApp.setViewMode('form')" title="Single Record Form View">📝 Form</button>
              <button class="toolbar-btn ${this.viewMode === 'sql' ? 'primary' : ''}" onclick="window.baseApp.setViewMode('sql')" title="SQL Query Console">🔍 SQL</button>
              <button class="toolbar-btn ${this.viewMode === 'relations' ? 'primary' : ''}" onclick="window.baseApp.setViewMode('relations')" title="Visual Relationships Diagram">🔗 Relations</button>
              <button class="toolbar-btn ${this.viewMode === 'report' ? 'primary' : ''}" onclick="window.baseApp.setViewMode('report')" title="Executive Summary Report">📄 Report</button>
            </div>
            <div class="toolbar-divider"></div>
            <button class="toolbar-btn" onclick="window.baseApp.promptNewColumn()">+ Column</button>
            <button class="toolbar-btn primary" onclick="window.baseApp.insertRow()">+ Add Record</button>
            <button class="toolbar-btn" onclick="window.baseApp.promptImportCSV()">Import CSV</button>
            <button class="toolbar-btn" onclick="window.baseApp.exportSQL()">Export .sql</button>
            <button class="toolbar-btn" onclick="window.baseApp.exportCSV()">Export .csv</button>
            <button class="toolbar-btn" onclick="window.baseApp.exportDBCF()">Save .dbcf</button>
          </div>
        </div>
        ${viewContent}
      </div>
    `;

    this.container.innerHTML = html;
  }

  promptImportCSV() {
    const csv = prompt('Paste RFC 4180 CSV contents here:');
    if (csv) {
      const name = prompt('New Table Name:', 'imported_table') || 'imported_table';
      this.importCSV(csv, name);
    }
  }

  switchTable(name) {
    if (this.tables[name]) {
      this.activeTable = name;
      this.activeRecordIndex = 0;
      this.filterColumn = '';
      this.filterValue = '';
      this.render();
    }
  }

  promptNewTable() {
    const name = prompt('Table name:');
    if (name) this.createTable(name);
  }

  promptNewColumn() {
    const name = prompt('Column name:');
    if (!name) return;
    const type = prompt('Type (TEXT, INTEGER, REAL, BOOLEAN, DATE):', 'TEXT');
    this.addColumn(name, type || 'TEXT');
  }

  applyFilter() {
    const col = document.getElementById('base-filter-col')?.value;
    const op = document.getElementById('base-filter-op')?.value;
    const val = document.getElementById('base-filter-val')?.value;
    this.filterColumn = col || '';
    this.filterOp = op || '=';
    this.filterValue = val || '';
    this.render();
  }

  clearFilter() {
    this.filterColumn = '';
    this.filterValue = '';
    this.render();
  }

  exportSQL() {
    const sql = this.toSQL();
    if (window.storageEngine) {
      window.storageEngine.saveFileToDisk(sql, `${this.activeTable}.sql`, 'application/sql');
      window.sigmaApp && window.sigmaApp.showNotification('SQL export saved', 'success');
    }
  }

  exportCSV() {
    const csv = this.toCSV();
    if (window.storageEngine) {
      window.storageEngine.saveFileToDisk(csv, `${this.activeTable}.csv`, 'text/csv');
      window.sigmaApp && window.sigmaApp.showNotification('CSV export saved', 'success');
    }
  }

  exportDBCF() {
    const json = this.toDataCraftJSON();
    if (window.storageEngine) {
      window.storageEngine.saveFileToDisk(json, `${this.title || 'database'}.dbcf`, 'application/json');
      window.sigmaApp && window.sigmaApp.showNotification('DataCraft .dbcf saved', 'success');
    }
  }

  _esc(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}

window.BaseWeb = BaseWeb;
