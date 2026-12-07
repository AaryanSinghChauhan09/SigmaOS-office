/** Offline calendar with local event storage and iCalendar import/export. */
class CalendarWeb {
  constructor(root, storage) {
    this.root = root;
    this.storage = storage;
    this.docId = 'sigmaos-calendar-workspace';
    this.title = 'Calendar';
    this.events = [];
    this.visibleMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    this.selectedDate = this._dateKey(new Date());
    this._saveTimer = null;
    this.render();
  }

  async init() {
    this.events = [];
    try {
      const saved = await this.storage.getDocument(this.docId);
      if (saved && Array.isArray(saved.events)) {
        this.events = saved.events.filter(event => event && typeof event.id === 'string' &&
          typeof event.title === 'string' && Number.isFinite(Date.parse(event.start)) &&
          Number.isFinite(Date.parse(event.end)) && Date.parse(event.end) > Date.parse(event.start))
          .slice(0, 5000)
          .map(event => ({
            id: event.id.slice(0, 100),
            title: event.title.slice(0, 300),
            start: new Date(event.start).toISOString(),
            end: new Date(event.end).toISOString(),
            location: typeof event.location === 'string' ? event.location.slice(0, 500) : '',
            description: typeof event.description === 'string' ? event.description.slice(0, 5000) : ''
          }));
      }
    } catch (error) {
      console.error('Calendar load failed:', error);
      window.sigmaApp?.showNotification('Calendar could not be loaded', 'info');
    }
    this.render();
  }

  _dateKey(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  _localInput(iso) {
    const date = new Date(iso);
    return `${this._dateKey(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  _monthLabel() {
    return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(this.visibleMonth);
  }

  render() {
    if (!this.root) return;
    this.root.replaceChildren();
    const shell = document.createElement('div');
    shell.className = 'calendar-shell';
    shell.innerHTML = `
      <header class="calendar-header">
        <div><p class="calendar-eyebrow">PRIVATE · LOCAL · OFFLINE</p><h1>Calendar</h1>
          <p class="calendar-subtitle">Events stay in this browser. Import or export .ics files to share them.</p></div>
        <div class="calendar-actions">
          <button class="toolbar-btn" data-action="import">Import .ics</button>
          <button class="toolbar-btn" data-action="export">Export .ics</button>
          <button class="toolbar-btn primary" data-action="add">＋ New event</button>
        </div>
      </header>
      <div class="calendar-layout">
        <section class="calendar-month-panel">
          <div class="calendar-month-header">
            <button class="btn-action" data-action="previous" aria-label="Previous month">‹</button>
            <h2 data-month-label></h2>
            <button class="btn-action" data-action="next" aria-label="Next month">›</button>
          </div>
          <div class="calendar-weekdays" aria-hidden="true"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
          <div class="calendar-days" role="grid" aria-label="Month calendar"></div>
        </section>
        <aside class="calendar-day-panel">
          <h2 data-day-title></h2>
          <div class="calendar-event-list"></div>
          <button class="toolbar-btn" data-action="add-day">＋ Add event on this day</button>
        </aside>
      </div>
      <dialog class="calendar-dialog">
        <form method="dialog" class="calendar-form">
          <h2 data-form-title>New event</h2>
          <label>Event title <input name="title" maxlength="300" required></label>
          <div class="calendar-date-fields">
            <label>Starts <input name="start" type="datetime-local" required></label>
            <label>Ends <input name="end" type="datetime-local" required></label>
          </div>
          <label>Location <input name="location" maxlength="500"></label>
          <label>Description <textarea name="description" maxlength="5000" rows="4"></textarea></label>
          <div class="calendar-form-actions">
            <button class="toolbar-btn" value="cancel">Cancel</button>
            <button class="toolbar-btn primary" value="save">Save event</button>
          </div>
        </form>
      </dialog>`;
    this.root.appendChild(shell);
    shell.querySelector('[data-action="previous"]').addEventListener('click', () => {
      this.visibleMonth = new Date(this.visibleMonth.getFullYear(), this.visibleMonth.getMonth() - 1, 1);
      this.render();
    });
    shell.querySelector('[data-action="next"]').addEventListener('click', () => {
      this.visibleMonth = new Date(this.visibleMonth.getFullYear(), this.visibleMonth.getMonth() + 1, 1);
      this.render();
    });
    shell.querySelector('[data-action="add"]').addEventListener('click', () => this.openEventDialog(shell));
    shell.querySelector('[data-action="add-day"]').addEventListener('click', () => this.openEventDialog(shell, null, this.selectedDate));
    shell.querySelector('[data-action="export"]').addEventListener('click', () => this.exportICS());
    shell.querySelector('[data-action="import"]').addEventListener('click', () => this.importICS());
    this.renderMonth(shell);
    this.renderDay(shell);
  }

  renderMonth(shell) {
    shell.querySelector('[data-month-label]').textContent = this._monthLabel();
    const grid = shell.querySelector('.calendar-days');
    grid.replaceChildren();
    const firstDay = new Date(this.visibleMonth.getFullYear(), this.visibleMonth.getMonth(), 1);
    const mondayOffset = (firstDay.getDay() + 6) % 7;
    const start = new Date(firstDay.getFullYear(), firstDay.getMonth(), 1 - mondayOffset);
    const today = this._dateKey(new Date());
    for (let index = 0; index < 42; index++) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
      const key = this._dateKey(day);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'calendar-date';
      if (day.getMonth() !== this.visibleMonth.getMonth()) button.classList.add('outside-month');
      if (key === today) button.classList.add('today');
      if (key === this.selectedDate) button.classList.add('selected');
      button.setAttribute('role', 'gridcell');
      button.setAttribute('aria-label', `${new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(day)}${this._eventsForDate(key).length ? `, ${this._eventsForDate(key).length} events` : ''}`);
      const number = document.createElement('span');
      number.textContent = String(day.getDate());
      button.appendChild(number);
      const count = this._eventsForDate(key).length;
      if (count) {
        const marker = document.createElement('small');
        marker.textContent = count > 9 ? '9+' : String(count);
        button.appendChild(marker);
      }
      button.addEventListener('click', () => {
        this.selectedDate = key;
        this.render();
      });
      grid.appendChild(button);
    }
  }

  _eventsForDate(dateKey) {
    const dayStart = new Date(`${dateKey}T00:00:00`).getTime();
    const dayEnd = dayStart + 24 * 60 * 60 * 1000;
    return this.events.filter(event => Date.parse(event.start) < dayEnd && Date.parse(event.end) > dayStart)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  }

  renderDay(shell) {
    const date = new Date(`${this.selectedDate}T12:00:00`);
    shell.querySelector('[data-day-title]').textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(date);
    const list = shell.querySelector('.calendar-event-list');
    list.replaceChildren();
    const events = this._eventsForDate(this.selectedDate);
    if (!events.length) {
      const empty = document.createElement('p');
      empty.className = 'calendar-empty';
      empty.textContent = 'Nothing scheduled';
      list.appendChild(empty);
    }
    for (const event of events) {
      const card = document.createElement('article');
      card.className = 'calendar-event';
      const title = document.createElement('h3');
      title.textContent = event.title;
      const time = document.createElement('p');
      time.textContent = `${new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(event.start))} – ${new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(event.end))}`;
      const details = document.createElement('p');
      details.textContent = [event.location, event.description].filter(Boolean).join(' · ');
      const actions = document.createElement('div');
      actions.className = 'calendar-event-actions';
      const edit = document.createElement('button');
      edit.className = 'btn-action';
      edit.textContent = 'Edit';
      edit.addEventListener('click', () => this.openEventDialog(this.root.querySelector('.calendar-shell'), event));
      const remove = document.createElement('button');
      remove.className = 'btn-action';
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => {
        if (!window.confirm(`Delete “${event.title}”?`)) return;
        this.events = this.events.filter(item => item.id !== event.id);
        this.render();
        this.triggerAutoSave();
      });
      actions.append(edit, remove);
      card.append(title, time);
      if (event.location) {
        const location = document.createElement('p');
        location.textContent = event.location;
        card.appendChild(location);
      }
      if (event.description) {
        const description = document.createElement('p');
        description.textContent = event.description;
        card.appendChild(description);
      }
      card.appendChild(actions);
      list.appendChild(card);
    }
  }

  openEventDialog(shell, event = null, dateKey = this.selectedDate) {
    const dialog = shell.querySelector('.calendar-dialog');
    const form = dialog.querySelector('form');
    form.reset();
    dialog.returnValue = '';
    dialog.querySelector('[data-form-title]').textContent = event ? 'Edit event' : 'New event';
    const start = event ? this._localInput(event.start) : `${dateKey}T09:00`;
    const end = event ? this._localInput(event.end) : `${dateKey}T10:00`;
    form.elements.start.value = start;
    form.elements.end.value = end;
    if (event) {
      form.elements.title.value = event.title;
      form.elements.location.value = event.location;
      form.elements.description.value = event.description;
    }
    dialog.addEventListener('close', () => {
      if (dialog.returnValue !== 'save') return;
      if (!event && this.events.length >= 5000) {
        window.sigmaApp?.showNotification('Calendar is at its 5,000 event limit', 'info');
        return;
      }
      const startDate = new Date(form.elements.start.value);
      const endDate = new Date(form.elements.end.value);
      const title = form.elements.title.value.trim();
      if (!title || !Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime()) || endDate <= startDate) {
        window.sigmaApp?.showNotification('Enter a title and a valid end time after the start', 'info');
        return;
      }
      const record = event || { id: globalThis.crypto?.randomUUID?.() || `event_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` };
      record.title = title.slice(0, 300);
      record.start = startDate.toISOString();
      record.end = endDate.toISOString();
      record.location = form.elements.location.value.trim().slice(0, 500);
      record.description = form.elements.description.value.trim().slice(0, 5000);
      if (!event) this.events.push(record);
      this.selectedDate = this._dateKey(startDate);
      this.visibleMonth = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
      this.render();
      this.triggerAutoSave();
    }, { once: true });
    dialog.showModal();
  }

  async importICS() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.ics,text/calendar';
    input.hidden = true;
    input.addEventListener('cancel', () => input.remove(), { once: true });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      if (file.size > 10_000_000) {
        window.sigmaApp?.showNotification('Calendar file is too large to import', 'info');
        return;
      }
      try {
        const imported = this._parseICS(await file.text());
        if (imported.length === 0) throw new Error('No supported calendar events were found');
        const existing = new Set(this.events.map(event => event.id));
        const additions = imported.slice(0, Math.max(0, 5000 - this.events.length));
        for (const event of additions) {
          if (existing.has(event.id)) event.id = `event_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          existing.add(event.id);
          this.events.push(event);
        }
        if (additions.length) {
          this.selectedDate = this._dateKey(additions[0].start);
          const firstDate = new Date(additions[0].start);
          this.visibleMonth = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);
        }
        this.render();
        this.triggerAutoSave();
        window.sigmaApp?.showNotification(`Imported ${additions.length} calendar events`, 'success');
      } catch (error) {
        console.error('Calendar import failed:', error);
        window.sigmaApp?.showNotification(error.message || 'Could not import calendar file', 'info');
      }
    }, { once: true });
    document.body.appendChild(input);
    input.click();
  }

  _parseICS(text) {
    const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
    const events = [];
    let current = null;
    const unescape = value => value.replace(/\\n/gi, '\n').replace(/\\([\\,;])/g, '$1');
    const parseDate = value => {
      const date = value.trim();
      if (/^\d{8}$/.test(date)) return new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T00:00:00`);
      const match = date.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
      if (!match) return new Date(NaN);
      if (match[7]) return new Date(Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]));
      return new Date(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]);
    };
    for (const line of lines) {
      if (line === 'BEGIN:VEVENT') { current = {}; continue; }
      if (line === 'END:VEVENT') {
        if (current && events.length < 5000) {
          const start = parseDate(current.start || '');
          const end = parseDate(current.end || '');
          if (current.title && Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end > start) {
            events.push({
              id: (current.uid || `event_${Date.now()}_${events.length}`).slice(0, 100),
              title: current.title.slice(0, 300), start: start.toISOString(), end: end.toISOString(),
              location: (current.location || '').slice(0, 500), description: (current.description || '').slice(0, 5000)
            });
          }
        }
        current = null;
        continue;
      }
      if (!current) continue;
      const property = line.match(/^([A-Z-]+)(?:;[^:]*)?:(.*)$/i);
      if (!property) continue;
      const key = property[1].toUpperCase();
      if (key === 'UID') current.uid = unescape(property[2]);
      else if (key === 'SUMMARY') current.title = unescape(property[2]);
      else if (key === 'DTSTART') current.start = property[2];
      else if (key === 'DTEND') current.end = property[2];
      else if (key === 'LOCATION') current.location = unescape(property[2]);
      else if (key === 'DESCRIPTION') current.description = unescape(property[2]);
    }
    return events;
  }

  exportICS() {
    const escape = value => String(value || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
    const formatDate = value => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SigmaOS//Offline Calendar//EN', 'CALSCALE:GREGORIAN'];
    for (const event of this.events) {
      const uid = event.id.includes('@') ? event.id : `${event.id}@sigmaos.local`;
      lines.push('BEGIN:VEVENT', `UID:${escape(uid)}`, `DTSTAMP:${formatDate(new Date().toISOString())}`,
        `DTSTART:${formatDate(event.start)}`, `DTEND:${formatDate(event.end)}`,
        `SUMMARY:${escape(event.title)}`, `LOCATION:${escape(event.location)}`, `DESCRIPTION:${escape(event.description)}`, 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    this.storage.downloadBlob(lines.join('\r\n') + '\r\n', 'sigmaos-calendar.ics', 'text/calendar');
  }

  triggerAutoSave(immediate = false) {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const save = async () => {
      try {
        await this.storage.saveDocument({ id: this.docId, type: 'calendar', title: this.title, events: this.events, updatedAt: Date.now() });
        return true;
      } catch (error) {
        console.error('Calendar save failed:', error);
        window.sigmaApp?.showNotification('Calendar could not save locally', 'info');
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

window.CalendarWeb = CalendarWeb;
