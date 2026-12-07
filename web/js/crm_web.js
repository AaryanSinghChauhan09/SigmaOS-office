/** Local-first lead and opportunity tracker for the SigmaOS Office workspace. */
class CRMWeb {
  constructor(root, storage) {
    this.root = root;
    this.storage = storage;
    this.docId = 'sigmaos-crm-workspace';
    this.title = 'CRM Workspace';
    this.records = [];
    this.currency = 'USD';
    this.search = '';
    this._saveTimer = null;
    this.render();
  }

  async init() {
    try {
      const saved = await this.storage.getDocument(this.docId);
      if (saved && Array.isArray(saved.records)) {
        if (['USD', 'INR', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'].includes(saved.currency)) {
          this.currency = saved.currency;
        }
        this.records = saved.records
          .filter(record => record && typeof record.id === 'string' && typeof record.name === 'string')
          .slice(0, 10000)
          .map(record => ({
            id: record.id.slice(0, 100),
            name: record.name.slice(0, 200),
            company: typeof record.company === 'string' ? record.company.slice(0, 200) : '',
            email: typeof record.email === 'string' ? record.email.slice(0, 320) : '',
            amount: this._amount(record.amount),
            stage: this._stage(record.stage),
            nextAction: typeof record.nextAction === 'string' ? record.nextAction.slice(0, 500) : '',
            updatedAt: Number.isFinite(Number(record.updatedAt)) ? Number(record.updatedAt) : Date.now()
          }));
      }
    } catch (error) {
      console.error('CRM workspace load failed:', error);
      window.sigmaApp?.showNotification('CRM workspace could not be loaded', 'info');
    }
    this.render();
  }

  _stage(stage) {
    const value = String(stage || '').trim().toLowerCase();
    const match = ['New', 'Qualified', 'Proposal', 'Won', 'Lost']
      .find(candidate => candidate.toLowerCase() === value);
    if (match) return match;
    if (/^(?:closed\s+)?won$/.test(value)) return 'Won';
    if (/^(?:closed\s+)?(?:lost|dead)$/.test(value)) return 'Lost';
    if (/proposal|quote/.test(value)) return 'Proposal';
    if (/qualif|discovery/.test(value)) return 'Qualified';
    return 'New';
  }

  _amount(amount) {
    const value = Number(amount);
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 1_000_000_000_000) : 0;
  }

  _formatMoney(amount) {
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency: this.currency, maximumFractionDigits: this.currency === 'JPY' ? 0 : 2
    }).format(amount);
  }

  render() {
    if (!this.root) return;
    this.root.replaceChildren();
    const shell = document.createElement('div');
    shell.className = 'crm-shell';
    shell.innerHTML = `
      <header class="crm-header">
        <div>
          <p class="crm-eyebrow">CUSTOMER RELATIONSHIPS</p>
          <h1>Sales pipeline</h1>
          <p class="crm-subtitle">Private workspace · Saved on this device · Works offline</p>
        </div>
        <div class="crm-header-actions">
          <label class="crm-currency-label">Currency
            <select data-action="currency" aria-label="Pipeline currency">
              <option value="USD">USD</option><option value="INR">INR</option><option value="EUR">EUR</option>
              <option value="GBP">GBP</option><option value="CAD">CAD</option><option value="AUD">AUD</option><option value="JPY">JPY</option>
            </select>
          </label>
          <button class="toolbar-btn" data-action="import">Import CSV</button>
          <button class="toolbar-btn" data-action="export">Export CSV</button>
          <button class="toolbar-btn primary" data-action="add">＋ Add lead</button>
        </div>
      </header>
      <section class="crm-summary" aria-label="Pipeline summary">
        <article><span>Open opportunities</span><strong data-summary="open">0</strong></article>
        <article><span>Pipeline value</span><strong data-summary="value">$0</strong></article>
        <article><span>Won this workspace</span><strong data-summary="won">0</strong></article>
      </section>
      <div class="crm-tools">
        <label class="crm-search-label" for="crm-search">Search leads</label>
        <input id="crm-search" class="fr-input" type="search" placeholder="Name, company, or email">
        <span class="crm-local-note">All amounts use the selected currency · No account or network connection required</span>
      </div>
      <section class="crm-board" aria-label="Sales stages"></section>
      <dialog class="crm-dialog">
        <form method="dialog" class="crm-form">
          <h2>Add a lead</h2>
          <label>Name <input name="name" maxlength="200" required autocomplete="name"></label>
          <label>Company <input name="company" maxlength="200" autocomplete="organization"></label>
          <label>Email <input name="email" type="email" maxlength="320" autocomplete="email"></label>
          <label>Opportunity value (selected currency) <input name="amount" type="number" min="0" step="0.01" value="0"></label>
          <label>Stage <select name="stage"><option>New</option><option>Qualified</option><option>Proposal</option><option>Won</option><option>Lost</option></select></label>
          <label>Next action <input name="nextAction" maxlength="500" placeholder="e.g. Send a proposal"></label>
          <div class="crm-form-actions">
            <button class="toolbar-btn" value="cancel">Cancel</button>
            <button class="toolbar-btn primary" value="save">Save lead</button>
          </div>
        </form>
      </dialog>`;
    this.root.appendChild(shell);

    const searchInput = shell.querySelector('#crm-search');
    searchInput.value = this.search;
    searchInput.addEventListener('input', () => {
      this.search = searchInput.value;
      this.renderBoard(shell);
    });
    shell.querySelector('[data-action="add"]').addEventListener('click', () => this.addLead(shell));
    shell.querySelector('[data-action="import"]').addEventListener('click', () => this.importCSV());
    shell.querySelector('[data-action="export"]').addEventListener('click', () => this.exportCSV());
    const currencySelect = shell.querySelector('[data-action="currency"]');
    currencySelect.value = this.currency;
    currencySelect.addEventListener('change', () => {
      this.currency = ['USD', 'INR', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'].includes(currencySelect.value) ? currencySelect.value : 'USD';
      this.renderBoard(shell);
      this.triggerAutoSave();
    });
    this.renderBoard(shell);
  }

  renderBoard(shell = this.root) {
    if (!shell) return;
    const active = this.records.filter(record => !['Won', 'Lost'].includes(record.stage));
    shell.querySelector('[data-summary="open"]').textContent = String(active.length);
    shell.querySelector('[data-summary="value"]').textContent = this._formatMoney(active.reduce((total, record) => total + record.amount, 0));
    shell.querySelector('[data-summary="won"]').textContent = String(this.records.filter(record => record.stage === 'Won').length);

    const query = this.search.trim().toLocaleLowerCase();
    const stages = ['New', 'Qualified', 'Proposal', 'Won', 'Lost'];
    const board = shell.querySelector('.crm-board');
    board.replaceChildren();
    for (const stage of stages) {
      const lane = document.createElement('section');
      lane.className = `crm-lane crm-lane-${stage.toLowerCase()}`;
      const laneRecords = this.records.filter(record => record.stage === stage &&
        (!query || `${record.name} ${record.company} ${record.email}`.toLocaleLowerCase().includes(query)));
      const heading = document.createElement('header');
      const label = document.createElement('h2');
      label.textContent = stage;
      const count = document.createElement('span');
      count.textContent = String(laneRecords.length);
      heading.append(label, count);
      lane.appendChild(heading);
      if (laneRecords.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'crm-empty-lane';
        empty.textContent = query ? 'No matches' : 'No leads yet';
        lane.appendChild(empty);
      }
      laneRecords.slice(0, 300).forEach(record => lane.appendChild(this.createCard(record)));
      if (laneRecords.length > 300) {
        const note = document.createElement('p');
        note.className = 'crm-overflow-note';
        note.textContent = `Showing 300 of ${laneRecords.length}; search to narrow the list`;
        lane.appendChild(note);
      }
      board.appendChild(lane);
    }
  }

  createCard(record) {
    const card = document.createElement('article');
    card.className = 'crm-card';
    const identity = document.createElement('div');
    identity.className = 'crm-card-identity';
    const name = document.createElement('h3');
    name.textContent = record.name;
    const company = document.createElement('p');
    company.textContent = record.company || 'No company';
    identity.append(name, company);
    const amount = document.createElement('strong');
    amount.className = 'crm-card-amount';
    amount.textContent = this._formatMoney(record.amount);
    const email = document.createElement('a');
    email.className = 'crm-card-email';
    email.textContent = record.email || 'No email';
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email)) {
      email.href = `mailto:${record.email}`;
      email.rel = 'nofollow';
    }
    const next = document.createElement('p');
    next.className = 'crm-card-next';
    next.textContent = record.nextAction ? `Next: ${record.nextAction}` : 'No next action';
    const controls = document.createElement('div');
    controls.className = 'crm-card-controls';
    const stageSelect = document.createElement('select');
    stageSelect.setAttribute('aria-label', `Stage for ${record.name}`);
    ['New', 'Qualified', 'Proposal', 'Won', 'Lost'].forEach(stage => {
      const option = document.createElement('option');
      option.value = stage;
      option.textContent = stage;
      option.selected = record.stage === stage;
      stageSelect.appendChild(option);
    });
    stageSelect.addEventListener('change', () => {
      record.stage = this._stage(stageSelect.value);
      record.updatedAt = Date.now();
      this.render();
      this.triggerAutoSave();
    });
    const task = document.createElement('button');
    task.className = 'btn-action';
    task.textContent = 'Task';
    task.title = 'Create or update this lead’s follow-up task';
    task.setAttribute('aria-label', `Create follow-up task for ${record.name}`);
    task.addEventListener('click', () => {
      const created = window.tasksApp?.createFromLead(record);
      if (!created) return;
      document.querySelector('.nav-tab[data-target="panel-tasks"]')?.click();
    });
    const edit = document.createElement('button');
    edit.className = 'btn-action';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => this.editLead(record));
    const remove = document.createElement('button');
    remove.className = 'btn-action';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => {
      if (!window.confirm(`Delete ${record.name}?`)) return;
      this.records = this.records.filter(item => item.id !== record.id);
      this.render();
      this.triggerAutoSave();
    });
    controls.append(stageSelect, task, edit, remove);
    card.append(identity, amount, email, next, controls);
    return card;
  }

  addLead(shell = this.root) {
    const dialog = shell.querySelector('.crm-dialog');
    const form = dialog.querySelector('form');
    form.reset();
    dialog.returnValue = '';
    dialog.showModal();
    dialog.addEventListener('close', () => {
      if (dialog.returnValue !== 'save') return;
      const values = new FormData(form);
      const name = String(values.get('name') || '').trim();
      if (!name) return;
      this.records.unshift({
        id: globalThis.crypto?.randomUUID?.() || `lead_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: name.slice(0, 200),
        company: String(values.get('company') || '').trim().slice(0, 200),
        email: String(values.get('email') || '').trim().slice(0, 320),
        amount: this._amount(values.get('amount')),
        stage: this._stage(values.get('stage')),
        nextAction: String(values.get('nextAction') || '').trim().slice(0, 500),
        updatedAt: Date.now()
      });
      this.render();
      this.triggerAutoSave();
      window.sigmaApp?.showNotification('Lead saved locally', 'success');
    }, { once: true });
  }

  editLead(record) {
    const name = window.prompt('Name:', record.name);
    if (name === null) return;
    const company = window.prompt('Company:', record.company);
    if (company === null) return;
    const email = window.prompt('Email:', record.email);
    if (email === null) return;
    const amount = window.prompt(`Opportunity value (${this.currency}):`, String(record.amount));
    if (amount === null) return;
    const nextAction = window.prompt('Next action:', record.nextAction);
    if (nextAction === null) return;
    record.name = name.trim().slice(0, 200) || record.name;
    record.company = company.trim().slice(0, 200);
    record.email = email.trim().slice(0, 320);
    record.amount = this._amount(amount);
    record.nextAction = nextAction.trim().slice(0, 500);
    record.updatedAt = Date.now();
    this.render();
    this.triggerAutoSave();
  }

  async importCSV() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      if (file.size > 25_000_000) {
        window.sigmaApp?.showNotification('CSV file is too large to import', 'info');
        return;
      }
      try {
        const rows = this._parseCSV(await file.text());
        if (rows.length < 2 || rows.length > 10001) throw new Error('CSV must contain a header and at most 10,000 leads');
        const headers = rows[0].map(value => value.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]/g, ''));
        const column = (...names) => headers.findIndex(header => names.includes(header));
        const nameIndex = column('name', 'leadname', 'contactname', 'fullname');
        if (nameIndex < 0) throw new Error('CSV needs a Name or Lead Name column');
        const companyIndex = column('company', 'organization', 'account', 'accountname');
        const emailIndex = column('email', 'emailaddress');
        const amountIndex = column('opportunityvalue', 'amount', 'value', 'dealvalue', 'expectedrevenue');
        const stageIndex = column('stage', 'status', 'pipeline', 'leadstatus');
        const actionIndex = column('nextaction', 'nextstep', 'followup');
        const byEmail = new Map(this.records.filter(record => record.email).map(record => [record.email.toLowerCase(), record]));
        let imported = 0;
        for (const row of rows.slice(1)) {
          const name = String(row[nameIndex] || '').trim().slice(0, 200);
          if (!name) continue;
          const email = emailIndex >= 0 ? String(row[emailIndex] || '').trim().slice(0, 320) : '';
          let record = email ? byEmail.get(email.toLowerCase()) : null;
          if (!record) {
            record = { id: `lead_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`, createdAt: Date.now() };
            this.records.unshift(record);
            if (email) byEmail.set(email.toLowerCase(), record);
          }
          record.name = name;
          record.company = companyIndex >= 0 ? String(row[companyIndex] || '').trim().slice(0, 200) : '';
          record.email = email;
          record.amount = amountIndex >= 0 ? this._amount(String(row[amountIndex] || '').replace(/[$₹€£¥,\s]/g, '')) : 0;
          record.stage = stageIndex >= 0 ? this._stage(String(row[stageIndex] || '').trim()) : 'New';
          record.nextAction = actionIndex >= 0 ? String(row[actionIndex] || '').trim().slice(0, 500) : '';
          record.updatedAt = Date.now();
          imported++;
        }
        this.render();
        this.triggerAutoSave();
        window.sigmaApp?.showNotification(`Imported ${imported} leads from CSV`, 'success');
      } catch (error) {
        console.error('CRM CSV import failed:', error);
        window.sigmaApp?.showNotification(error.message || 'Could not import CSV', 'info');
      }
    }, { once: true });
    input.hidden = true;
    input.addEventListener('cancel', () => input.remove(), { once: true });
    document.body.appendChild(input);
    input.click();
  }

  _parseCSV(text) {
    const rows = [];
    let parsedRows = 0;
    let row = [];
    let field = '';
    let quoted = false;
    const append = value => {
      field += value;
      if (field.length > 50000) throw new Error('CSV field is too long');
    };
    const pushField = () => {
      if (row.length >= 50) throw new Error('CSV supports at most 50 columns');
      row.push(field);
      field = '';
    };
    const pushRow = () => {
      pushField();
      if (++parsedRows > 10001) throw new Error('CSV contains too many rows');
      if (row.some(value => value.length > 0)) rows.push(row);
      row = [];
    };
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (quoted) {
        if (char === '"' && text[index + 1] === '"') { append('"'); index++; }
        else if (char === '"') quoted = false;
        else append(char);
      } else if (char === '"' && field.length === 0) quoted = true;
      else if (char === ',') pushField();
      else if (char === '\n' || char === '\r') {
        if (char === '\r' && text[index + 1] === '\n') index++;
        pushRow();
      } else append(char);
    }
    if (quoted) throw new Error('CSV contains an unclosed quoted field');
    pushRow();
    return rows;
  }

  exportCSV() {
    const lines = [['Name', 'Company', 'Email', `Opportunity Value (${this.currency})`, 'Stage', 'Next Action', 'Updated']]
      .concat(this.records.map(record => [record.name, record.company, record.email, record.amount, record.stage, record.nextAction, new Date(record.updatedAt).toISOString()]));
    this.storage.downloadBlob(lines.map(row => row.map(value => window.CSVUtils.escapeCell(value)).join(',')).join('\r\n'), 'sigmaos-crm-leads.csv', 'text/csv');
  }

  triggerAutoSave(immediate = false) {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const save = async () => {
      try {
        await this.storage.saveDocument({
          id: this.docId, type: 'crm', title: this.title,
          records: this.records, currency: this.currency, updatedAt: Date.now()
        });
        return true;
      } catch (error) {
        console.error('CRM save failed:', error);
        window.sigmaApp?.showNotification('CRM could not save locally', 'info');
        return false;
      }
    };
    if (immediate) return save();
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      void save();
    }, 500);
  }
}

window.CRMWeb = CRMWeb;
