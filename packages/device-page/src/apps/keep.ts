// Files an app keeps on the device: in the browser's own store (IndexedDB), and where a browser gives none (some private
// windows) in memory, for as long as the page is there.

const DB = 'fractonica.apps';
const FILES = 'files';

export interface Kept {
  type: string;
  bytes: ArrayBuffer;
}
export interface Keep {
  get(key: string): Promise<Kept | null>;
  /** False: there is no room for it. */
  put(key: string, file: Kept): Promise<boolean>;
  keys(): Promise<string[]>;
  drop(key: string): Promise<void>;
}

const done = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error ?? new Error('the store refused'));
  });

let opening: Promise<IDBDatabase | null> | null = null;
function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((ok) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(FILES);
      r.onsuccess = () => {
        r.result.onclose = () => (opening = null); // the browser took it away: opened again when it is needed
        r.result.onversionchange = () => {
          r.result.close();
          opening = null;
        };
        ok(r.result);
      };
      r.onerror = () => ok(null);
      r.onblocked = () => ok(null);
    } catch {
      ok(null);
    }
  });
  return opening;
}

/** The files of one app. */
export function keepOf(app: string): Keep {
  const memory = new Map<string, Kept>();
  const name = (key: string) => `${app}/${key}`;
  const store = async (mode: IDBTransactionMode) => (await open())?.transaction(FILES, mode).objectStore(FILES) ?? null;
  return {
    async get(key) {
      const s = await store('readonly').catch(() => null);
      return (s ? ((await done(s.get(name(key))).catch(() => undefined)) as Kept | undefined) : undefined) ?? memory.get(key) ?? null;
    },
    async put(key, file) {
      const s = await store('readwrite').catch(() => null);
      if (!s) {
        memory.set(key, file);
        return true;
      }
      return new Promise((ok) => {
        // Only the end of the transaction says that there was room.
        s.transaction.oncomplete = () => ok(true);
        s.transaction.onabort = () => ok(false);
        s.transaction.onerror = () => ok(false);
        try {
          s.put(file, name(key));
        } catch {
          ok(false);
        }
      });
    },
    async keys() {
      const s = await store('readonly').catch(() => null);
      const all = s ? await done(s.getAllKeys(IDBKeyRange.bound(name(''), name('\uffff')))).catch(() => []) : [];
      return [...new Set([...all.map((k) => String(k).slice(app.length + 1)), ...memory.keys()])];
    },
    async drop(key) {
      memory.delete(key);
      const s = await store('readwrite').catch(() => null);
      if (s) {
        await done(s.delete(name(key))).catch(() => undefined);
      }
    },
  };
}

/** This hub is forgotten, and with it what its apps kept. */
export async function dropAll(): Promise<void> {
  const db = await open();
  if (db) {
    await done(db.transaction(FILES, 'readwrite').objectStore(FILES).clear()).catch(() => undefined);
  }
}

/** The files of apps the hub does not have any more. */
export async function dropOthers(apps: readonly string[] | undefined): Promise<void> {
  const db = apps && (await open());
  if (db) {
    const files = db.transaction(FILES, 'readwrite').objectStore(FILES);
    const all = await done(files.getAllKeys()).catch(() => []);
    all.filter((k) => !apps.includes(String(k).split('/')[0]!)).forEach((k) => files.delete(k));
  }
}
