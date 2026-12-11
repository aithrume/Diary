// 기기 안 저장소(IndexedDB). 인터넷이 없어도 일기를 읽고 쓸 수 있습니다.
// 버전 2: 메모(memos) 칸, 버전 3: 첨부 파일(files) 칸 추가. 이미 있는 칸은 그대로 둡니다.
const DB = (() => {
  const STORES = [['entries', 'date'], ['photos', 'id'], ['memos', 'id'], ['files', 'id']];
  let handle;
  const open = () => handle ||= new Promise((ok, fail) => {
    const req = indexedDB.open('my-diary', 3);
    req.onupgradeneeded = () => {
      for (const [name, keyPath] of STORES) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath });
      }
    };
    // 예전 버전 일기장이 다른 창에 열려 있으면 새 칸을 만들 수 없음
    req.onblocked = () => alert('다른 창이나 탭에 열려 있는 일기장을 모두 닫은 뒤 다시 열어 주세요.');
    req.onsuccess = () => {
      const db = req.result;
      // 다른 창에서 더 새 버전으로 바꾸려 하면 이 창은 비켜 주고 새로 읽음
      db.onversionchange = () => { db.close(); location.reload(); };
      ok(db);
    };
    req.onerror = () => { handle = null; fail(req.error); };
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
