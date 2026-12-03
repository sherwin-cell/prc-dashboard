// In-memory stand-in for the Firestore functions the admin services use, so
// workflows (confirm/decline/donate, matched status) can be tested without
// Firebase. Only the functions the services call are replaced; tests merge
// these over the real module with vi.mock("firebase/firestore", ...).

export const TS = "SERVER_TIMESTAMP";

export function createFakeFirestore() {
  const docs = new Map(); // "a/b/c/d" -> data
  const hooks = { beforeTransaction: null };

  const pathOf = (segments) => segments.join("/");
  const snapshot = (path) => ({
    id: path.split("/").pop(),
    ref: { path },
    exists: () => docs.has(path),
    data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
  });

  function applyUpdate(path, fields) {
    if (!docs.has(path)) throw new Error(`No document to update: ${path}`);
    const next = { ...docs.get(path) };
    for (const [key, value] of Object.entries(fields)) {
      if (key.includes(".")) {
        // Dotted field path ("prcStock.reservedUnits"): set the nested value.
        const parts = key.split(".");
        let target = next;
        for (const part of parts.slice(0, -1)) {
          target[part] = { ...(target[part] || {}) };
          target = target[part];
        }
        target[parts.at(-1)] = value;
        continue;
      }
      if (value && value.__arrayUnion) {
        const current = Array.isArray(next[key]) ? next[key] : [];
        next[key] = [...current, ...value.__arrayUnion.filter((v) => !current.includes(v))];
      } else if (value && value.__delete) {
        delete next[key];
      } else {
        next[key] = value;
      }
    }
    docs.set(path, next);
  }

  const api = {
    doc: (_db, ...segments) => ({ path: pathOf(segments) }),
    collection: (_db, ...segments) => ({ path: pathOf(segments) }),
    serverTimestamp: () => TS,
    arrayUnion: (...values) => ({ __arrayUnion: values }),
    deleteField: () => ({ __delete: true }),
    getDoc: async (ref) => snapshot(ref.path),
    writeBatch: () => {
      const ops = [];
      return {
        update: (ref, fields) => ops.push(() => applyUpdate(ref.path, fields)),
        set: (ref, data) => ops.push(() => docs.set(ref.path, { ...data })),
        commit: async () => ops.forEach((op) => op()),
      };
    },
    // query(collection, where(...), ...): only "==" and "in" filters,
    // on top-level or dotted fields.
    where: (field, op, value) => ({ __where: { field, op, value } }),
    query: (ref, ...filters) => ({ path: ref.path, filters: filters.filter((f) => f && f.__where).map((f) => f.__where) }),
    getDocs: async (ref) => {
      const prefix = `${ref.path}/`;
      const read = (data, field) => field.split(".").reduce((v, k) => (v == null ? undefined : v[k]), data);
      const children = [...docs.keys()]
        .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
        .filter((p) =>
          (ref.filters || []).every(({ field, op, value }) => {
            const v = read(docs.get(p), field);
            return op === "in" ? value.includes(v) : v === value;
          })
        );
      return { docs: children.map(snapshot), size: children.length };
    },
    deleteDoc: async (ref) => {
      docs.delete(ref.path);
    },
    setDoc: async (ref, data) => {
      docs.set(ref.path, { ...data });
    },
    addDoc: async (ref, data) => {
      let n = docs.size + 1;
      while (docs.has(`${ref.path}/auto${n}`)) n += 1;
      const path = `${ref.path}/auto${n}`;
      docs.set(path, { ...data });
      return { id: path.split("/").pop(), path };
    },
    updateDoc: async (ref, fields) => applyUpdate(ref.path, fields),
    runTransaction: async (_db, fn) => {
      // Lets a test change data between a service's pre-reads and its transaction.
      if (hooks.beforeTransaction) await hooks.beforeTransaction();
      return fn({
        get: async (ref) => snapshot(ref.path),
        set: (ref, data, options) => {
          docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) || {}), ...data } : { ...data });
        },
        update: (ref, fields) => applyUpdate(ref.path, fields),
      });
    },
  };

  return {
    api,
    hooks,
    reset: () => {
      docs.clear();
      hooks.beforeTransaction = null;
    },
    seed: (path, data) => docs.set(path, structuredClone(data)),
    read: (path) => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
  };
}
