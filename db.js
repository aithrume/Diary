// 기기 안 저장소(IndexedDB). 인터넷이 없어도 일기를 읽고 쓸 수 있습니다.
const DB = (() => {
  let handle;
  const open = () => handle ||= new Promise((ok, fail) => {
    const req = indexedDB.open('my-diary', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('entries', { keyPath: 'date' });
      req.result.createObjectStore('photos', { keyPath: 'id' });
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
  async function run(store, mode, fn) {
    const db = await open();
    return new Promise((ok, fail) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => ok(req.result);
      tx.onerror = tx.onabort = () => fail(tx.error);
    });
  }
  return {
    get: (s, k) => run(s, 'readonly', o => o.get(k)),
    all: s => run(s, 'readonly', o => o.getAll()),
    put: (s, v) => run(s, 'readwrite', o => o.put(v)),
    del: (s, k) => run(s, 'readwrite', o => o.delete(k)),
  };
})();
