// Opening and closing the data folder: lock file, heartbeat, backups, conflict copies, and
// picking up changes that arrive through folder sync from the other computer.
import { Store, DB_FILE } from './store.js';
import {
  otherActiveLock, writeLock, touchLock, releaseLock, findConflicts, dailyBackup, backupNow, HEARTBEAT_MS,
} from './datafolder.js';
import { seedDatabase } from './seed.js';
import { Emitter, newId } from './util.js';

export class Session extends Emitter {
  constructor(host, SQL, { heartbeatMs = HEARTBEAT_MS } = {}) {
    super();
    this.host = host;
    this.SQL = SQL;
    this.heartbeatMs = heartbeatMs;
    this.store = null;
    this.info = null;
    this.config = null;
    this.me = null;
    this.timer = null;
    this.conflicts = [];
    this.takenOverBy = null;
  }

  // -> { state: 'setup' } | { state: 'locked', lock } | { state: 'ready' }
  async start() {
    this.info = await this.host.info();
    this.config = await this.host.configGet();
    if (!this.config.dataDir) return { state: 'setup', info: this.info };
    return this.open();
  }

  async setup({ dataDir, deviceName }) {
    this.config = { ...this.config, dataDir, deviceName: deviceName || this.info.hostname };
    await this.host.configSet(this.config);
    return this.open();
  }

  async open({ force = false } = {}) {
    const dir = await this.host.setDataDir(this.config.dataDir);
    this.config.dataDir = dir;
    this.me = { hostname: this.info.hostname, device: this.config.deviceName || this.info.hostname, session: this.me?.session || newId() };
    const folderSync = !this.host.mobile;
    if (folderSync && !force) {
      const lock = await otherActiveLock(this.host, this.me);
      if (lock) return { state: 'locked', lock };
    }
    if (folderSync) {
      await writeLock(this.host, this.me);
      this.conflicts = await findConflicts(this.host);
    }
    this.store = await new Store(this.host, this.SQL).open();
    seedDatabase(this.store);
    await this.store.flush();
    if (folderSync) {
      await dailyBackup(this.host).catch((e) => console.warn('backup failed', e));
      this.timer = setInterval(() => this.tick().catch((e) => console.warn(e)), this.heartbeatMs);
      if (this.timer && this.timer.unref) this.timer.unref(); // node tests: don't keep the process alive
    }
    return { state: 'ready' };
  }

  // Every minute: keep our lock fresh and notice if another computer opened the folder.
  async tick() {
    if (!this.store || this.takenOverBy) return;
    const other = await touchLock(this.host, this.me);
    if (other) {
      this.takenOverBy = other;
      this.store.readOnly = true;
      this.emit('taken-over', other);
      return;
    }
    await this.checkExternalChanges();
  }

  // Called on window focus and from tick(). If the database file was replaced by folder sync,
  // load it. If we also have unsaved changes (should be rare: the apps are never open at the same
  // time), keep a copy of the incoming file in Backups and keep ours.
  async checkExternalChanges() {
    if (!this.store || this.store.readOnly) return false;
    if (!(await this.store.changedOnDisk())) return false;
    if (this.store.dirty) {
      const name = await backupNow(this.host, 'from-other-computer');
      await this.store.flush();
      this.emit('kept-local', name);
      return false;
    }
    await this.store.reloadFromDisk();
    seedDatabase(this.store);
    this.emit('reloaded');
    return true;
  }

  async refreshConflicts() {
    this.conflicts = await findConflicts(this.host);
    return this.conflicts;
  }

  // Replace the database with a backup (the current one is backed up first).
  async restore(backupPath) {
    await this.store.flush();
    await backupNow(this.host, 'before-restore');
    await this.host.copy(backupPath, DB_FILE);
    await this.store.reloadFromDisk();
    seedDatabase(this.store);
  }

  // Open another computer's conflict copy as the main database (current one is backed up).
  async useConflictCopy(name) {
    await this.restore(name);
    await this.host.rename(name, `Backups/${name}`);
    await this.refreshConflicts();
  }

  async dismissConflictCopy(name) {
    await this.host.rename(name, `Backups/${name}`);
    await this.refreshConflicts();
  }

  async close() {
    clearInterval(this.timer);
    if (this.store) await this.store.close();
    if (!this.host.mobile && this.me && !this.takenOverBy) await releaseLock(this.host, this.me).catch(() => {});
    this.store = null;
  }

  // Switch to a different data folder (Settings).
  async switchFolder(dataDir) {
    await this.close();
    this.takenOverBy = null;
    this.config = { ...this.config, dataDir };
    await this.host.configSet(this.config);
    return this.open();
  }
}
