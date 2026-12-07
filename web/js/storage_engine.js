/**
 * SigmaOS Office Storage Engine
 * Provides persistent offline storage via IndexedDB and Chromium File System Access API.
 */
class OfficeStorageEngine {
  static ENCRYPTED_BACKUP_FORMAT = 'SigmaOS.EncryptedWorkspaceBundle';
  static ENCRYPTED_BACKUP_VERSION = '1.0.0';
  static BACKUP_KDF_ITERATIONS = 600_000;
  static MAX_BACKUP_PLAINTEXT_BYTES = 64_000_000;
  static MAX_ENCRYPTED_BACKUP_BYTES = 96_000_000;

  constructor() {
    this.dbName = 'SigmaOfficeDB';
    this.version = 1;
    this.db = null;
  }

  async init() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.version);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('documents')) {
          const docStore = db.createObjectStore('documents', { keyPath: 'id' });
          docStore.createIndex('type', 'type', { unique: false });
          docStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('revisions')) {
          db.createObjectStore('revisions', { keyPath: 'revId', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
      };

      request.onsuccess = (event) => {
        this.db = event.target.result;
        window.dispatchEvent(new Event('sigmaos-storage-ready'));
        resolve(this);
      };

      request.onerror = (event) => {
        console.error('IndexedDB error:', event.target.error);
        reject(event.target.error);
      };
    });
  }

  async saveDocument(doc) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['documents'], 'readwrite');
      const store = tx.objectStore('documents');
      const savedDocument = { ...doc, updatedAt: Date.now() };
      store.put(savedDocument);
      tx.oncomplete = () => resolve(savedDocument);
      tx.onabort = () => reject(tx.error || new Error('Document save was aborted'));
      tx.onerror = () => reject(tx.error || new Error('Document save failed'));
    });
  }

  async getDocument(id) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['documents'], 'readonly');
      const store = tx.objectStore('documents');
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async listDocuments(type = null) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['documents'], 'readonly');
      const store = tx.objectStore('documents');
      const req = store.getAll();
      req.onsuccess = () => {
        let docs = req.result || [];
        if (type) {
          docs = docs.filter(d => d.type === type);
        }
        docs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(docs);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getSetting(key) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['settings'], 'readonly');
      const request = tx.objectStore('settings').get(key);
      request.onsuccess = () => resolve(request.result?.value);
      request.onerror = () => reject(request.error || new Error('Workspace setting could not be read'));
    });
  }

  async setSetting(key, value) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['settings'], 'readwrite');
      tx.objectStore('settings').put({ key, value, updatedAt: Date.now() });
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => reject(tx.error || new Error('Workspace setting save was aborted'));
      tx.onerror = () => reject(tx.error || new Error('Workspace setting save failed'));
    });
  }

  async deleteDocument(id) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['documents', 'revisions'], 'readwrite');
      tx.objectStore('documents').delete(id);
      const revisions = tx.objectStore('revisions');
      const request = revisions.getAll();
      request.onsuccess = () => {
        for (const revision of request.result || []) {
          if (revision.docId === id) revisions.delete(revision.revId);
        }
      };
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => reject(tx.error || new Error('Document delete was aborted'));
      tx.onerror = () => reject(tx.error || new Error('Document delete failed'));
    });
  }

  // --- Revisions / Document Snapshots ---
  async createSnapshot(docId, label, data) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['revisions'], 'readwrite');
      const store = tx.objectStore('revisions');
      const entry = {
        docId: docId,
        label: label || `Snapshot ${new Date().toLocaleTimeString()}`,
        timestamp: Date.now(),
        data: data
      };
      const req = store.add(entry);
      req.onsuccess = () => { entry.revId = req.result; };
      tx.oncomplete = () => resolve(entry);
      tx.onabort = () => reject(tx.error || new Error('Snapshot save was aborted'));
      tx.onerror = () => reject(tx.error || new Error('Snapshot save failed'));
    });
  }

  async listSnapshots(docId) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['revisions'], 'readonly');
      const store = tx.objectStore('revisions');
      const req = store.getAll();
      req.onsuccess = () => {
        let revs = (req.result || []).filter(r => r.docId === docId);
        revs.sort((a, b) => b.timestamp - a.timestamp);
        resolve(revs);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async deleteSnapshot(revId) {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['revisions'], 'readwrite');
      const store = tx.objectStore('revisions');
      store.delete(revId);
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => reject(tx.error || new Error('Snapshot delete was aborted'));
      tx.onerror = () => reject(tx.error || new Error('Snapshot delete failed'));
    });
  }

  // --- Workspace Backup / Restore ---
  async exportWorkspaceBundle() {
    if (!this.db) await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(['documents', 'revisions', 'settings'], 'readonly');
      const documentsRequest = tx.objectStore('documents').getAll();
      const revisionsRequest = tx.objectStore('revisions').getAll();
      const settingsRequest = tx.objectStore('settings').getAll();
      tx.oncomplete = () => {
        const bundle = {
          format: 'SigmaOS.WorkspaceBundle',
          version: '2.6.0',
          exportedAt: Date.now(),
          documents: (documentsRequest.result || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
          revisions: revisionsRequest.result || [],
          settings: settingsRequest.result || []
        };
        try {
          const serialized = JSON.stringify(bundle, null, 2);
          if (new Blob([serialized]).size > 100_000_000) {
            throw new Error('Workspace backup exceeds the 100 MB export limit');
          }
          resolve(serialized);
        } catch (error) {
          reject(error);
        }
      };
      tx.onabort = () => reject(tx.error || new Error('Workspace backup read was aborted'));
      tx.onerror = () => reject(tx.error || new Error('Workspace backup read failed'));
    });
  }

  static _backupAad(envelope) {
    return new TextEncoder().encode([
      envelope.format, envelope.version, envelope.algorithm, envelope.kdf, envelope.iterations
    ].join('\n'));
  }

  static _bytesToBase64(bytes) {
    const chunks = [];
    const chunkSize = 0x6000; // divisible by three so only the final chunk receives padding
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const binary = String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
      chunks.push(btoa(binary));
    }
    return chunks.join('');
  }

  static _base64ToBytes(value, maxBytes) {
    if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 ||
        value.length > Math.ceil(maxBytes / 3) * 4 + 4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
      throw new Error('Encrypted backup contains invalid encoded data');
    }
    const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
    const decodedLength = value.length / 4 * 3 - padding;
    if (decodedLength > maxBytes) throw new Error('Encrypted backup data exceeds the size limit');
    const bytes = new Uint8Array(decodedLength);
    const chunkSize = 0x8000; // base64 quartet boundary
    let outputOffset = 0;
    try {
      for (let offset = 0; offset < value.length; offset += chunkSize) {
        const binary = atob(value.slice(offset, offset + chunkSize));
        for (let index = 0; index < binary.length; index++) bytes[outputOffset++] = binary.charCodeAt(index);
      }
    } catch (_) {
      throw new Error('Encrypted backup contains invalid encoded data');
    }
    if (outputOffset !== decodedLength) throw new Error('Encrypted backup contains invalid encoded data');
    return bytes;
  }

  static _validateBackupPassphrase(passphrase, creating = false) {
    if (typeof passphrase !== 'string' || [...passphrase].length > 1024 ||
        (creating && [...passphrase].length < 12) || (!creating && passphrase.length === 0)) {
      throw new Error(creating ? 'Use a backup passphrase with at least 12 characters' : 'Enter the backup passphrase');
    }
  }

  static async _deriveBackupKey(passphrase, salt, usage) {
    if (!globalThis.crypto?.subtle) throw new Error('Encrypted backups require Web Crypto in a secure browser context');
    const passwordBytes = new TextEncoder().encode(passphrase);
    let material;
    try { material = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey']); }
    finally { passwordBytes.fill(0); }
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: this.BACKUP_KDF_ITERATIONS, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage]
    );
  }

  async encryptWorkspaceBundle(passphrase) {
    OfficeStorageEngine._validateBackupPassphrase(passphrase, true);
    if (!globalThis.crypto?.subtle) throw new Error('Encrypted backups require Web Crypto in a secure browser context');
    const serialized = await this.exportWorkspaceBundle();
    const plaintext = new TextEncoder().encode(serialized);
    if (plaintext.length > OfficeStorageEngine.MAX_BACKUP_PLAINTEXT_BYTES) {
      plaintext.fill(0);
      throw new Error('Encrypted backup content exceeds the 64 MB limit');
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const envelope = {
      format: OfficeStorageEngine.ENCRYPTED_BACKUP_FORMAT,
      version: OfficeStorageEngine.ENCRYPTED_BACKUP_VERSION,
      algorithm: 'AES-256-GCM',
      kdf: 'PBKDF2-HMAC-SHA-256',
      iterations: OfficeStorageEngine.BACKUP_KDF_ITERATIONS,
      salt: OfficeStorageEngine._bytesToBase64(salt),
      iv: OfficeStorageEngine._bytesToBase64(iv),
      ciphertext: ''
    };
    try {
      const key = await OfficeStorageEngine._deriveBackupKey(passphrase, salt, 'encrypt');
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: OfficeStorageEngine._backupAad(envelope), tagLength: 128 },
        key,
        plaintext
      );
      envelope.ciphertext = OfficeStorageEngine._bytesToBase64(new Uint8Array(ciphertext));
    } finally {
      plaintext.fill(0);
      salt.fill(0);
      iv.fill(0);
    }
    const result = JSON.stringify(envelope);
    if (result.length > OfficeStorageEngine.MAX_ENCRYPTED_BACKUP_BYTES) {
      throw new Error('Encrypted backup exceeds the 96 MB file limit');
    }
    return result;
  }

  inspectEncryptedWorkspaceBundle(input) {
    if (typeof input === 'string' && input.length > OfficeStorageEngine.MAX_ENCRYPTED_BACKUP_BYTES) {
      const encrypted = input.slice(0, 256).includes(OfficeStorageEngine.ENCRYPTED_BACKUP_FORMAT);
      return { encrypted, valid: false, reason: 'Encrypted backup exceeds the 96 MB import limit' };
    }
    let envelope;
    try {
      envelope = typeof input === 'string' ? JSON.parse(input) : input;
    } catch (_) {
      return { encrypted: false, valid: false, reason: 'Workspace backup is not valid JSON' };
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
        envelope.format !== OfficeStorageEngine.ENCRYPTED_BACKUP_FORMAT) {
      return { encrypted: false, valid: false };
    }
    const invalid = reason => ({ encrypted: true, valid: false, reason });
    if (envelope.version !== OfficeStorageEngine.ENCRYPTED_BACKUP_VERSION ||
        envelope.algorithm !== 'AES-256-GCM' || envelope.kdf !== 'PBKDF2-HMAC-SHA-256' ||
        envelope.iterations !== OfficeStorageEngine.BACKUP_KDF_ITERATIONS) {
      return invalid('Unsupported encrypted backup version or cryptographic parameters');
    }
    try {
      const salt = OfficeStorageEngine._base64ToBytes(envelope.salt, 16);
      const iv = OfficeStorageEngine._base64ToBytes(envelope.iv, 12);
      if (salt.length !== 16 || iv.length !== 12) return invalid('Encrypted backup metadata is malformed');
      const maxCiphertextBytes = OfficeStorageEngine.MAX_BACKUP_PLAINTEXT_BYTES + 16;
      if (typeof envelope.ciphertext !== 'string' || envelope.ciphertext.length < 24 ||
          envelope.ciphertext.length % 4 !== 0 ||
          envelope.ciphertext.length > Math.ceil(maxCiphertextBytes / 3) * 4 + 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope.ciphertext)) {
        return invalid('Encrypted backup data is malformed or exceeds the size limit');
      }
    } catch (error) {
      return invalid(error.message || 'Encrypted backup metadata is malformed');
    }
    return { encrypted: true, valid: true, envelope };
  }

  async decryptWorkspaceBundle(input, passphrase) {
    OfficeStorageEngine._validateBackupPassphrase(passphrase, false);
    const inspection = this.inspectEncryptedWorkspaceBundle(input);
    if (!inspection.encrypted || !inspection.valid) throw new Error(inspection.reason || 'File is not an encrypted workspace backup');
    const envelope = inspection.envelope;
    const salt = OfficeStorageEngine._base64ToBytes(envelope.salt, 16);
    const iv = OfficeStorageEngine._base64ToBytes(envelope.iv, 12);
    const ciphertext = OfficeStorageEngine._base64ToBytes(envelope.ciphertext, OfficeStorageEngine.MAX_BACKUP_PLAINTEXT_BYTES + 16);
    let plaintext;
    try {
      const key = await OfficeStorageEngine._deriveBackupKey(passphrase, salt, 'decrypt');
      plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: OfficeStorageEngine._backupAad(envelope), tagLength: 128 },
        key,
        ciphertext
      );
    } catch (_) {
      throw new Error('Could not decrypt this backup. Check the passphrase or file integrity.');
    } finally {
      salt.fill(0);
      iv.fill(0);
      ciphertext.fill(0);
    }
    const plaintextBytes = new Uint8Array(plaintext);
    try {
      if (plaintextBytes.length > OfficeStorageEngine.MAX_BACKUP_PLAINTEXT_BYTES) throw new Error('Decrypted backup exceeds the 64 MB limit');
      let bundleText;
      try { bundleText = new TextDecoder('utf-8', { fatal: true }).decode(plaintextBytes); }
      catch (_) { throw new Error('Decrypted backup content is not valid UTF-8'); }
      const bundle = this.inspectWorkspaceBundle(bundleText);
      if (!bundle.valid) throw new Error(bundle.reason);
      return bundle;
    } finally {
      plaintextBytes.fill(0);
    }
  }

  inspectWorkspaceBundle(input) {
    if (typeof input === 'string' && input.length > 100_000_000) {
      return { valid: false, reason: 'Workspace backup exceeds the 100 MB import limit' };
    }
    let bundle;
    try {
      bundle = typeof input === 'string' ? JSON.parse(input) : input;
    } catch (_) {
      return { valid: false, reason: 'Workspace backup is not valid JSON' };
    }
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) ||
        bundle.format !== 'SigmaOS.WorkspaceBundle' ||
        typeof bundle.version !== 'string' || !/^2\.\d+\.\d+$/.test(bundle.version) ||
        !Array.isArray(bundle.documents) || !Array.isArray(bundle.revisions)) {
      return { valid: false, reason: 'Unsupported or malformed workspace backup' };
    }
    if (bundle.documents.length > 10000 || bundle.revisions.length > 100000) {
      return { valid: false, reason: 'Workspace backup contains too many records' };
    }
    const settings = bundle.settings === undefined ? [] : bundle.settings;
    if (!Array.isArray(settings) || settings.length > 1000) {
      return { valid: false, reason: 'Workspace backup contains invalid settings' };
    }
    const settingKeys = new Set();
    for (const setting of settings) {
      if (!setting || typeof setting !== 'object' || Array.isArray(setting) ||
          typeof setting.key !== 'string' || setting.key.length === 0 || setting.key.length > 256 ||
          !Object.hasOwn(setting, 'value') || settingKeys.has(setting.key)) {
        return { valid: false, reason: 'Workspace backup contains an invalid or duplicate setting' };
      }
      settingKeys.add(setting.key);
    }
    const documentIds = new Set();
    for (const doc of bundle.documents) {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc) ||
          typeof doc.id !== 'string' || doc.id.length === 0 || doc.id.length > 512 ||
          typeof doc.type !== 'string' || doc.type.length === 0 || doc.type.length > 64 ||
          (doc.title !== undefined && (typeof doc.title !== 'string' || doc.title.length > 1000)) ||
          (doc.updatedAt !== undefined && !Number.isFinite(Number(doc.updatedAt))) ||
          documentIds.has(doc.id)) {
        return { valid: false, reason: 'Workspace backup contains an invalid or duplicate document' };
      }
      documentIds.add(doc.id);
    }
    const revisionIds = new Set();
    for (const revision of bundle.revisions) {
      if (!revision || typeof revision !== 'object' || Array.isArray(revision) ||
          typeof revision.docId !== 'string' || revision.docId.length === 0 || revision.docId.length > 512 ||
          (revision.revId !== undefined && (!Number.isSafeInteger(revision.revId) || revision.revId <= 0)) ||
          (revision.revId !== undefined && revisionIds.has(revision.revId)) ||
          (revision.label !== undefined && (typeof revision.label !== 'string' || revision.label.length > 1000)) ||
          (revision.timestamp !== undefined && !Number.isFinite(Number(revision.timestamp))) ||
          !Object.hasOwn(revision, 'data')) {
        return { valid: false, reason: 'Workspace backup contains an invalid or duplicate snapshot' };
      }
      if (revision.revId !== undefined) revisionIds.add(revision.revId);
    }
    return {
      valid: true,
      version: bundle.version,
      documentCount: bundle.documents.length,
      revisionCount: bundle.revisions.length,
      bundle
    };
  }

  async importWorkspaceBundle(jsonStr) {
    if (!this.db) await this.init();
    try {
      const bundle = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      if (!this.inspectWorkspaceBundle(bundle).valid) return false;

      // Replace the local workspace atomically so a restore is an exact snapshot.
      return await new Promise((resolve, reject) => {
        const tx = this.db.transaction(['documents', 'revisions', 'settings'], 'readwrite');
        const documents = tx.objectStore('documents');
        const revisions = tx.objectStore('revisions');
        const settings = tx.objectStore('settings');
        documents.clear();
        revisions.clear();
        settings.clear();
        for (const doc of bundle.documents) {
          const updatedAt = Number(doc.updatedAt);
          documents.put({
            ...doc,
            updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now()
          });
        }
        for (const rev of bundle.revisions) {
          if (rev.revId !== undefined) revisions.put(rev);
          else revisions.add(rev);
        }
        for (const setting of bundle.settings || []) settings.put(setting);
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => reject(tx.error || new Error('Workspace restore was aborted'));
        tx.onerror = () => reject(tx.error || new Error('Workspace restore failed'));
      });
    } catch (err) {
      console.error('Workspace import error:', err);
      return false;
    }
  }

  // Chromium File System Access API
  async pickAndOpenFile(types = []) {
    if ('showOpenFilePicker' in window) {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: types.length ? types : [
            {
              description: 'Office Documents',
              accept: {
                'application/json': ['.wcf', '.gcf', '.dcf', '.vcf', '.dbcf', '.json'],
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
                'application/vnd.oasis.opendocument.spreadsheet': ['.ods'],
                'application/vnd.oasis.opendocument.presentation': ['.odp'],
                'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
                'application/vnd.oasis.opendocument.text': ['.odt'],
                'text/csv': ['.csv'],
                'text/markdown': ['.md'],
                'text/plain': ['.txt'],
                'text/html': ['.html'],
                'image/svg+xml': ['.svg'],
                'application/sql': ['.sql'],
                'text/calendar': ['.ics']
              }
            }
          ]
        });
        const file = await handle.getFile();
        if (file.size > 100_000_000) {
          window.sigmaApp?.showNotification('Selected file exceeds the 100 MB import limit', 'info');
          return null;
        }
        const content = /\.(?:xlsx|docx|pptx|odt|ods|odp)$/i.test(file.name)
          ? new Uint8Array(await file.arrayBuffer())
          : await file.text();
        return { name: file.name, content: content };
      } catch (err) {
        if (err.name !== 'AbortError') console.error('File pick error:', err);
        return null;
      }
    } else {
      // Fallback for standard input
      return this._fallbackFileInput(types);
    }
  }

  async saveFileToDisk(content, filename, mimeType = 'text/plain') {
    if ('showSaveFilePicker' in window) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: 'Office File', accept: { [mimeType]: ['.' + filename.split('.').pop()] } }]
        });
        const writable = await handle.createWritable();
        await writable.write(content);
        await writable.close();
        return true;
      } catch (err) {
        if (err.name !== 'AbortError') console.error('Save file error:', err);
        return false;
      }
    } else {
      // Fallback download blob
      this.downloadBlob(content, filename, mimeType);
      return true;
    }
  }

  downloadBlob(content, filename, mimeType = 'text/plain') {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  _fallbackFileInput(types = []) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = types.flatMap(type => Object.values(type.accept || {}).flat()).join(',');
      input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) { resolve(null); return; }
        if (file.size > 100_000_000) {
          window.sigmaApp?.showNotification('Selected file exceeds the 100 MB import limit', 'info');
          resolve(null);
          return;
        }
        if (/\.(?:xlsx|docx|pptx|odt|ods|odp)$/i.test(file.name)) {
          file.arrayBuffer().then(buffer => resolve({ name: file.name, content: new Uint8Array(buffer) })).catch(() => resolve(null));
        } else {
          const reader = new FileReader();
          reader.onload = (re) => resolve({ name: file.name, content: re.target.result });
          reader.onerror = () => resolve(null);
          reader.readAsText(file);
        }
      };
      input.click();
    });
  }
}

window.storageEngine = new OfficeStorageEngine();
