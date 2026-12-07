/** Offline task board stored in the same local workspace as office documents. */
class TasksWeb {
  constructor(root, storage) {
    this.root = root;
    this.storage = storage;
    this.docId = 'sigmaos-tasks-workspace';
    this.title = 'Tasks';
    this.tasks = [];
    this.filter = 'all';
    this.query = '';
    this._saveTimer = null;
    this.render();
  }

  async init() {
    this.tasks = [];
    try {
      const saved = await this.storage.getDocument(this.docId);
      if (Array.isArray(saved?.tasks)) {
        this.tasks = saved.tasks.filter(task => task && typeof task.id === 'string' && typeof task.title === 'string')
          .slice(0, 5000).map(task => ({
            id: task.id.slice(0, 100), title: task.title.slice(0, 300),
            description: typeof task.description === 'string' ? task.description.slice(0, 3000) : '',
            project: typeof task.project === 'string' ? task.project.slice(0, 100) : '',
            sourceId: typeof task.sourceId === 'string' ? task.sourceId.slice(0, 100) : '',
            status: ['todo', 'doing', 'done'].includes(task.status) ? task.status : 'todo',
            priority: ['low', 'normal', 'high', 'urgent'].includes(task.priority) ? task.priority : 'normal',
            dueDate: /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate || '') ? task.dueDate : '',
            updatedAt: Number.isFinite(Number(task.updatedAt)) ? Number(task.updatedAt) : Date.now()
          }));
      }
    } catch (error) {
      console.error('Tasks load failed:', error);
      window.sigmaApp?.showNotification('Tasks could not be loaded', 'info');
    }
    this.render();
  }

  render() {
    if (!this.root) return;
    this.root.replaceChildren();
    const shell = document.createElement('div');
    shell.className = 'tasks-shell';
    shell.innerHTML = `
      <header class="tasks-header"><div><p class="tasks-eyebrow">PRIVATE · LOCAL · OFFLINE</p><h1>Tasks</h1>
        <p class="tasks-subtitle">Plan work and track deadlines. Tasks are saved on this device and included in workspace backups.</p></div>
        <div class="tasks-header-actions"><button class="toolbar-btn" data-action="import">Import CSV</button>
          <button class="toolbar-btn" data-action="export">Export CSV</button>
          <button class="toolbar-btn primary" data-action="add">＋ New task</button></div></header>
      <section class="tasks-summary" aria-label="Task summary">
        <article><span>To do</span><strong data-count="todo">0</strong></article>
        <article><span>In progress</span><strong data-count="doing">0</strong></article>
        <article><span>Completed</span><strong data-count="done">0</strong></article>
        <article><span>Overdue</span><strong data-count="overdue">0</strong></article>
      </section>
      <div class="tasks-tools"><label class="tasks-search">Search tasks<input type="search" data-action="search" placeholder="Title, project, or description"></label>
        <label class="tasks-filter">Show<select data-action="filter"><option value="all">All tasks</option><option value="active">Active</option><option value="overdue">Overdue</option><option value="done">Completed</option></select></label>
        <span class="tasks-local-note">No account or network connection required</span></div>
      <section class="tasks-board" aria-label="Task board"></section>
      <dialog class="tasks-dialog"><form method="dialog" class="tasks-form">
        <h2 data-form-title>New task</h2>
        <label>Task title<input name="title" maxlength="300" required></label>
        <label>Project<input name="project" maxlength="100" placeholder="Optional"></label>
        <div class="tasks-fields"><label>Due date<input name="dueDate" type="date"></label>
          <label>Priority<select name="priority"><option value="low">Low</option><option value="normal" selected>Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
          <label>Status<select name="status"><option value="todo">To do</option><option value="doing">In progress</option><option value="done">Completed</option></select></label></div>
        <label>Description<textarea name="description" maxlength="3000" rows="4"></textarea></label>
        <div class="tasks-form-actions"><button class="toolbar-btn" value="cancel">Cancel</button><button class="toolbar-btn primary" value="save">Save task</button></div>
      </form></dialog>`;
    this.root.appendChild(shell);
    const search = shell.querySelector('[data-action="search"]');
    search.value = this.query;
    search.addEventListener('input', () => { this.query = search.value.trim().toLocaleLowerCase(); this.renderBoard(shell); });
    const filter = shell.querySelector('[data-action="filter"]');
    filter.value = this.filter;
    filter.addEventListener('change', () => { this.filter = filter.value; this.renderBoard(shell); });
    shell.querySelector('[data-action="add"]').addEventListener('click', () => this.openDialog(shell));
    shell.querySelector('[data-action="import"]').addEventListener('click', () => this.importCSV());
    shell.querySelector('[data-action="export"]').addEventListener('click', () => this.exportCSV());
    this.renderBoard(shell);
  }

  async importCSV() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.hidden = true;
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      try {
        if (file.size > 25_000_000) throw new Error('CSV file exceeds the 25 MB import limit');
        const rows = window.CSVUtils.parse(await file.text(), { maxRows: 5001, maxColumns: 20 });
        if (rows.length < 2) throw new Error('CSV must contain a header and at least one task');
        const headers = rows[0].map(value => value.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
        const column = (...names) => headers.findIndex(header => names.includes(header));
        const titleIndex = column('title', 'task', 'tasktitle', 'name');
        if (titleIndex < 0) throw new Error('CSV needs a Title or Task column');
        const projectIndex = column('project', 'category');
        const dueIndex = column('duedate', 'deadline', 'due');
        const priorityIndex = column('priority');
        const statusIndex = column('status', 'state');
        const descriptionIndex = column('description', 'details', 'notes');
        const sourceIndex = column('sourceid', 'crmleadid');
        const prepared = rows.slice(1).map(row => ({
          title: String(row[titleIndex] || '').trim().slice(0, 300),
          project: projectIndex >= 0 ? String(row[projectIndex] || '').trim().slice(0, 100) : '',
          dueDate: dueIndex >= 0 ? this._validDate(String(row[dueIndex] || '').trim()) : '',
          priority: priorityIndex >= 0 && ['low', 'normal', 'high', 'urgent'].includes(String(row[priorityIndex]).trim().toLowerCase())
            ? String(row[priorityIndex]).trim().toLowerCase() : 'normal',
          status: statusIndex >= 0 ? this._status(String(row[statusIndex] || '').trim()) : 'todo',
          description: descriptionIndex >= 0 ? String(row[descriptionIndex] || '').trim().slice(0, 3000) : '',
          sourceId: sourceIndex >= 0 ? String(row[sourceIndex] || '').trim().slice(0, 100) : ''
        })).filter(task => task.title);
        if (!prepared.length) throw new Error('CSV contains no rows with a task title');
        const knownSources = new Set(this.tasks.map(task => task.sourceId).filter(Boolean));
        const incomingSources = new Set();
        let newTasks = 0;
        for (const task of prepared) {
          if (!task.sourceId || (!knownSources.has(task.sourceId) && !incomingSources.has(task.sourceId))) newTasks++;
          if (task.sourceId) incomingSources.add(task.sourceId);
        }
        if (this.tasks.length + newTasks > 5000) throw new Error('Import would exceed the 5,000 task limit');
        let imported = 0;
        for (const data of prepared) {
          let task = data.sourceId ? this.tasks.find(item => item.sourceId === data.sourceId) : null;
          if (!task) {
            task = { id: globalThis.crypto?.randomUUID?.() || `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` };
            this.tasks.push(task);
          }
          Object.assign(task, data, { updatedAt: Date.now() });
          imported++;
        }
        this.renderBoard();
        this.triggerAutoSave();
        window.sigmaApp?.showNotification(`Imported ${imported} tasks from CSV`, 'success');
      } catch (error) {
        window.sigmaApp?.showNotification(error.message || 'Could not import task CSV', 'info');
      }
    }, { once: true });
    input.addEventListener('cancel', () => input.remove(), { once: true });
    document.body.appendChild(input);
    input.click();
  }

  exportCSV() {
    const headers = ['Title', 'Project', 'Due Date', 'Priority', 'Status', 'Description', 'CRM Lead ID', 'Updated'];
    const rows = this.tasks.map(task => [
      task.title, task.project, task.dueDate, task.priority, task.status,
      task.description, task.sourceId, new Date(task.updatedAt).toISOString()
    ]);
    const csv = [headers, ...rows].map(row => row.map(value => window.CSVUtils.escapeCell(value)).join(',')).join('\r\n');
    this.storage.downloadBlob(csv, 'sigmaos-tasks.csv', 'text/csv');
  }

  _status(value) {
    const status = String(value || '').trim().toLowerCase();
    if (['done', 'complete', 'completed', 'closed'].includes(status)) return 'done';
    if (['doing', 'in progress', 'in-progress', 'active'].includes(status)) return 'doing';
    return 'todo';
  }

  _validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
    const date = new Date(`${value}T00:00:00`);
    const normalized = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return normalized === value ? value : '';
  }

  _today() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  createFromLead(lead) {
    if (!lead || typeof lead.id !== 'string' || !lead.id) return false;
    const existing = this.tasks.find(task => task.sourceId === lead.id);
    if (!existing && this.tasks.length >= 5000) {
      window.sigmaApp?.showNotification('Task list reached its 5,000 task limit', 'info');
      return false;
    }
    const task = existing || {
      id: globalThis.crypto?.randomUUID?.() || `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      sourceId: lead.id,
      status: 'todo',
      priority: 'normal',
      dueDate: ''
    };
    const nextAction = String(lead.nextAction || '').trim();
    task.title = (nextAction || `Follow up with ${lead.name}`).slice(0, 300);
    task.project = String(lead.company || 'CRM follow-up').slice(0, 100);
    task.description = [
      `CRM lead: ${lead.name}`,
      lead.company ? `Company: ${lead.company}` : '',
      lead.email ? `Email: ${lead.email}` : ''
    ].filter(Boolean).join('\n').slice(0, 3000);
    task.updatedAt = Date.now();
    if (!existing) this.tasks.unshift(task);
    this.renderBoard();
    this.triggerAutoSave();
    window.sigmaApp?.showNotification(existing ? 'CRM follow-up task updated' : 'CRM follow-up task created', 'success');
    return task;
  }

  _visibleTasks() {
    return this.tasks.filter(task => {
      const haystack = `${task.title} ${task.project} ${task.description}`.toLocaleLowerCase();
      if (this.query && !haystack.includes(this.query)) return false;
      if (this.filter === 'active' && task.status === 'done') return false;
      if (this.filter === 'done' && task.status !== 'done') return false;
      if (this.filter === 'overdue' && !(task.dueDate && task.dueDate < this._today() && task.status !== 'done')) return false;
      return true;
    }).sort((a, b) => {
      const priority = { urgent: 0, high: 1, normal: 2, low: 3 };
      return (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || priority[a.priority] - priority[b.priority] || b.updatedAt - a.updatedAt;
    });
  }

  renderBoard(shell = this.root.querySelector('.tasks-shell')) {
    if (!shell) return;
    const today = this._today();
    const counts = {
      todo: this.tasks.filter(task => task.status === 'todo').length,
      doing: this.tasks.filter(task => task.status === 'doing').length,
      done: this.tasks.filter(task => task.status === 'done').length,
      overdue: this.tasks.filter(task => task.dueDate && task.dueDate < today && task.status !== 'done').length
    };
    for (const [key, count] of Object.entries(counts)) shell.querySelector(`[data-count="${key}"]`).textContent = String(count);
    const board = shell.querySelector('.tasks-board');
    board.replaceChildren();
    const visible = this._visibleTasks();
    const labels = { todo: 'To do', doing: 'In progress', done: 'Completed' };
    for (const status of Object.keys(labels)) {
      const lane = document.createElement('section');
      lane.className = `tasks-lane tasks-lane-${status}`;
      const heading = document.createElement('header');
      const title = document.createElement('h2');
      title.textContent = labels[status];
      const number = document.createElement('span');
      number.textContent = String(visible.filter(task => task.status === status).length);
      heading.append(title, number);
      lane.appendChild(heading);
      const laneTasks = visible.filter(task => task.status === status);
      if (!laneTasks.length) {
        const empty = document.createElement('p');
        empty.className = 'tasks-empty';
        empty.textContent = this.tasks.length ? 'No matching tasks' : 'Nothing here yet';
        lane.appendChild(empty);
      }
      for (const task of laneTasks) lane.appendChild(this._taskCard(task));
      board.appendChild(lane);
    }
  }

  _taskCard(task) {
    const card = document.createElement('article');
    card.className = `tasks-card priority-${task.priority}`;
    const title = document.createElement('h3');
    title.textContent = task.title;
    card.appendChild(title);
    if (task.project) {
      const project = document.createElement('p');
      project.className = 'tasks-project';
      project.textContent = task.project;
      card.appendChild(project);
    }
    if (task.description) {
      const description = document.createElement('p');
      description.className = 'tasks-description';
      description.textContent = task.description;
      card.appendChild(description);
    }
    const meta = document.createElement('div');
    meta.className = 'tasks-meta';
    const priority = document.createElement('span');
    priority.className = `tasks-priority priority-${task.priority}`;
    priority.textContent = task.priority;
    meta.appendChild(priority);
    if (task.dueDate) {
      const due = document.createElement('time');
      due.dateTime = task.dueDate;
      due.textContent = `Due ${new Date(`${task.dueDate}T12:00:00`).toLocaleDateString()}`;
      if (task.dueDate < this._today() && task.status !== 'done') due.className = 'overdue';
      meta.appendChild(due);
    }
    card.appendChild(meta);
    const controls = document.createElement('div');
    controls.className = 'tasks-card-actions';
    const status = document.createElement('select');
    status.setAttribute('aria-label', `Status for ${task.title}`);
    for (const [value, label] of [['todo', 'To do'], ['doing', 'In progress'], ['done', 'Completed']]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      status.appendChild(option);
    }
    status.value = task.status;
    status.addEventListener('change', () => { task.status = status.value; task.updatedAt = Date.now(); this.renderBoard(); this.triggerAutoSave(); });
    if (task.dueDate) {
      const schedule = document.createElement('button');
      schedule.className = 'btn-action';
      schedule.textContent = 'Calendar';
      schedule.title = 'Add or update this deadline in Calendar';
      schedule.addEventListener('click', () => {
        const calendar = window.calendarApp;
        if (!calendar) return;
        const id = `task-due-${task.id.slice(0, 80)}`;
        const start = new Date(`${task.dueDate}T09:00:00`);
        const end = new Date(`${task.dueDate}T09:30:00`);
        const event = { id, title: task.title, start: start.toISOString(), end: end.toISOString(), location: '', description: task.description };
        const index = calendar.events.findIndex(item => item.id === id);
        if (index >= 0) calendar.events[index] = event;
        else if (calendar.events.length >= 5000) {
          window.sigmaApp?.showNotification('Calendar is at its 5,000 event limit', 'info');
          return;
        } else calendar.events.push(event);
        calendar.selectedDate = task.dueDate;
        calendar.visibleMonth = new Date(start.getFullYear(), start.getMonth(), 1);
        calendar.render();
        calendar.triggerAutoSave();
        document.querySelector('.nav-tab[data-target="panel-calendar"]')?.click();
        window.sigmaApp?.showNotification('Task deadline added to Calendar', 'success');
      });
      controls.appendChild(schedule);
    }
    const edit = document.createElement('button');
    edit.className = 'btn-action';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => this.openDialog(this.root.querySelector('.tasks-shell'), task));
    const remove = document.createElement('button');
    remove.className = 'btn-action';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => {
      if (!window.confirm(`Delete “${task.title}”?`)) return;
      this.tasks = this.tasks.filter(item => item.id !== task.id);
      this.renderBoard();
      this.triggerAutoSave();
    });
    controls.append(status, edit, remove);
    card.appendChild(controls);
    return card;
  }

  openDialog(shell, task = null) {
    const dialog = shell.querySelector('.tasks-dialog');
    const form = dialog.querySelector('form');
    form.reset();
    dialog.returnValue = '';
    dialog.querySelector('[data-form-title]').textContent = task ? 'Edit task' : 'New task';
    if (task) for (const key of ['title', 'project', 'dueDate', 'priority', 'status', 'description']) form.elements[key].value = task[key] || (key === 'status' ? 'todo' : key === 'priority' ? 'normal' : '');
    dialog.addEventListener('close', () => {
      if (dialog.returnValue !== 'save') return;
      if (!task && this.tasks.length >= 5000) {
        window.sigmaApp?.showNotification('Task list reached its 5,000 task limit', 'info');
        return;
      }
      const title = form.elements.title.value.trim();
      if (!title) return;
      const record = task || { id: globalThis.crypto?.randomUUID?.() || `task_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` };
      record.title = title.slice(0, 300);
      record.description = form.elements.description.value.trim().slice(0, 3000);
      record.project = form.elements.project.value.trim().slice(0, 100);
      record.dueDate = form.elements.dueDate.value;
      record.priority = form.elements.priority.value;
      record.status = form.elements.status.value;
      record.updatedAt = Date.now();
      if (!task) this.tasks.push(record);
      this.renderBoard();
      this.triggerAutoSave();
    }, { once: true });
    dialog.showModal();
  }

  triggerAutoSave(immediate = false) {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const save = async () => {
      try {
        await this.storage.saveDocument({ id: this.docId, type: 'tasks', title: this.title, tasks: this.tasks, updatedAt: Date.now() });
      } catch (error) {
        console.error('Tasks save failed:', error);
        window.sigmaApp?.showNotification('Tasks could not save locally', 'info');
      }
    };
    if (immediate) return save();
    this._saveTimer = setTimeout(() => { this._saveTimer = null; void save(); }, 400);
  }
}

window.TasksWeb = TasksWeb;
