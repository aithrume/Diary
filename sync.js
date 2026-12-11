// 구글 드라이브 동기화. 앱 전용 숨김 폴더(appDataFolder)만 접근합니다.
const Sync = (() => {
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const CAL_SCOPES = ['https://www.googleapis.com/auth/calendar.events.readonly',  // 일정 읽기만
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly'];             // 캘린더 목록 읽기만
  const SCOPE = [DRIVE_SCOPE, ...CAL_SCOPES].join(' ');
  const CAL_API = 'https://www.googleapis.com/calendar/v3';
  const API = 'https://www.googleapis.com/drive/v3/files';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
  const CONFLICT = '\n\n----- 다른 기기에서 쓴 내용 -----\n';
  const ORPHAN_AGE = 30 * 24 * 3600 * 1000;

  const clientId = () => (localStorage.getItem('clientId') || window.DIARY_CONFIG.clientId || '').trim();
  const saved = () => JSON.parse(localStorage.getItem('token') || 'null');
  const token = () => { const t = saved(); return t && t.expires > Date.now() ? t.value : null; };
  // 구글이 거절한 토큰은 만료된 것으로 표시 (지우지 않아야 자동 재연결 대상이 됨)
  const expireToken = () => { const t = saved(); if (t) localStorage.setItem('token', JSON.stringify({ ...t, expires: 0 })); };

  const loadGoogle = () => new Promise((ok, fail) => {
    if (window.google?.accounts) return ok();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = ok;
    s.onerror = () => { s.remove(); fail(new Error('구글에 연결할 수 없어요')); };
    document.head.append(s);
  });

  // 로그인 창은 버튼을 눌렀을 때만 띄울 수 있습니다.
  // quiet: 이미 허락한 권한으로 다시 받기만 함 (동의 화면 없이 창이 잠깐 떴다 닫힘)
  async function signIn(quiet = false) {
    await loadGoogle();
    await new Promise((ok, fail) => {
      google.accounts.oauth2.initTokenClient({
        client_id: clientId(),
        scope: SCOPE,
        ...(quiet && { prompt: '' }),
        callback: r => {
          if (r.error) return fail(new Error(r.error));
          localStorage.setItem('token', JSON.stringify({
            value: r.access_token, expires: Date.now() + (r.expires_in - 60) * 1000, scope: r.scope || '',
          }));
          ok();
        },
        error_callback: e => fail(new Error(e.type)),
      }).requestAccessToken();
    });
  }

  async function call(url, options = {}) {
    const res = await fetch(url, { ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token() } });
    if (res.status === 401) { expireToken(); throw new Error('다시 연결해 주세요'); }
    if (!res.ok) throw new Error('드라이브 오류 ' + res.status);
    return res;
  }

  async function list() {
    const files = [];
    let page = '';
    do {
      const q = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '1000',
        fields: 'nextPageToken,files(id,name,md5Checksum,createdTime)' });
      if (page) q.set('pageToken', page);
      const data = await (await call(`${API}?${q}`)).json();
      files.push(...data.files);
      page = data.nextPageToken || '';
    } while (page);
    return files;
  }

  async function upload(name, blob, id) {
    const meta = id ? {} : { name, parents: ['appDataFolder'] };
    const body = new FormData();
    body.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    body.append('file', blob);
    const url = `${UPLOAD}${id ? '/' + id : ''}?uploadType=multipart&fields=id,md5Checksum`;
    return (await call(url, { method: id ? 'PATCH' : 'POST', body })).json();
  }

  const download = id => call(`${API}/${id}?alt=media`);
  const remove = id => call(`${API}/${id}`, { method: 'DELETE' });
  // 저장·비교할 내용 (기기 전용 표시 hash·dirty만 빼고 그대로 둠. 나중에 칸이 늘어도 잃지 않도록)
  const content = ({ hash, dirty, ...e }) => ({ ...e, deleted: !!e.deleted });
  const fileIds = e => (e.files || []).map(f => f.id).join();
  const same = (a, b) => a.deleted === b.deleted && a.title === b.title && a.text === b.text
    && a.photos.join() === b.photos.join() && fileIds(a) === fileIds(b) && !!a.pinned === !!b.pinned;

  // 두 기기에서 같은 일기(또는 메모)를 고쳤을 때: 어느 쪽 글도 버리지 않고 합칩니다.
  function merge(a, b) {
    if (a.deleted) return b;
    if (b.deleted) return a;
    if (same(a, b)) return a;
    const text = a.text === b.text || a.text.includes(b.text) ? a.text
      : b.text.includes(a.text) ? b.text : a.text + CONFLICT + b.text;
    const title = [...new Set([a.title, b.title].filter(Boolean))].join(' / ');
    const pinned = 'pinned' in a || 'pinned' in b ? { pinned: !!(a.pinned || b.pinned) } : {};
    const files = [...new Map([...(a.files || []), ...(b.files || [])].map(f => [f.id, f])).values()];
    return { ...b, ...a, title, text, deleted: false, ...pinned, ...(files.length && { files }),
      photos: [...new Set([...a.photos, ...b.photos])], updatedAt: Math.max(a.updatedAt, b.updatedAt) };
  }

  // 드라이브에 저장하는 종류: 일기는 날짜별 entry-날짜.json, 메모는 memo-번호.json
  const KINDS = [
    { store: 'entries', key: 'date', prefix: 'entry-', pattern: /^entry-(\d{4}-\d{2}-\d{2})\.json$/, label: '일기' },
    { store: 'memos', key: 'id', prefix: 'memo-', pattern: /^memo-([\w-]+)\.json$/, label: '메모' },
  ];

  // 일기와 메모에 쓰이는 사진·첨부 파일 번호 전부
  async function used() {
    const items = (await Promise.all(['entries', 'memos'].map(s => DB.all(s)))).flat().filter(e => !e.deleted);
    return { photos: new Set(items.flatMap(e => e.photos)), files: new Set(items.flatMap(e => (e.files || []).map(f => f.id))) };
  }
  // 드라이브에 그대로 올리는 것: 사진은 photo-번호.jpg, 첨부 파일은 file-번호 (원본 그대로)
  const BLOBS = [
    { store: 'photos', name: id => `photo-${id}.jpg`, pattern: /^photo-(.+)\.jpg$/, label: '사진' },
    { store: 'files', name: id => `file-${id}`, pattern: /^file-(.+)$/, label: '파일' },
  ];

  async function syncKind(kind, byName, progress, pct) {
    const local = new Map((await DB.all(kind.store)).map(e => [e[kind.key], e]));
    const keys = new Set(local.keys());
    for (const name of byName.keys()) {
      const m = name.match(kind.pattern);
      if (m) keys.add(m[1]);
    }

    let done = 0;
    for (const k of keys) {
      if (done++ % 20 === 0) progress(`${kind.label} 맞추는 중 ` + pct(done - 1, keys.size));
      const name = `${kind.prefix}${k}.json`;
      const [file, ...extra] = (byName.get(name) || []).sort((a, b) => a.id.localeCompare(b.id));
      const mine = local.get(k);
      const remoteChanged = file && (!mine || mine.hash !== file.md5Checksum || extra.length);
      if (!remoteChanged && !mine?.dirty && file) continue;

      let result = mine && content(mine);
      let push = !file || !!mine?.dirty;
      if (remoteChanged) {
        let remote = await (await download(file.id)).json();
        for (const f of extra) remote = merge(remote, await (await download(f.id)).json());
        if (mine?.dirty) { result = merge(result, remote); push = !same(result, remote) || extra.length > 0; }
        else { result = remote; push = extra.length > 0; }
      }

      let id = file?.id, hash = file?.md5Checksum;
      if (push) {
        const out = await upload(name, new Blob([JSON.stringify(result)], { type: 'application/json' }), id);
        hash = out.md5Checksum;
      }
      for (const f of extra) await remove(f.id);

      // 동기화 도중에 사용자가 또 고쳤다면 덮어쓰지 않고 다음 번에 처리
      const now = await DB.get(kind.store, k);
      if ((now?.updatedAt ?? null) !== (mine?.updatedAt ?? null)) {
        // 방금 올린 것이 내 이전 내용 그대로라면, 올린 사실만 기록해 가짜 충돌을 막음
        if (now && mine && same(result, content(mine))) await DB.put(kind.store, { ...now, hash });
        continue;
      }
      await DB.put(kind.store, { ...result, hash, dirty: false });
    }
  }

  // progress: 진행 상황 문구를 받는 함수 (상태 줄에 표시)
  async function syncAll(progress = () => {}) {
    const pct = (i, n) => `${i}/${n} (${Math.floor(i / n * 100)}%)`;
    progress('드라이브 목록 확인 중…');
    const files = await list();
    const byName = new Map();
    for (const f of files) byName.set(f.name, [...(byName.get(f.name) || []), f]);

    // 1) 새 사진·파일 올리기 (일기·메모보다 먼저 올려야 다른 기기에서 빈칸이 안 생깁니다)
    const inUse = await used();
    for (const kind of BLOBS) {
      const ids = inUse[kind.store];
      const fresh = (await DB.all(kind.store)).filter(p => ids.has(p.id) && !byName.has(kind.name(p.id)));
      for (const [i, p] of fresh.entries()) {
        progress(`${kind.label} 올리는 중 ` + pct(i, fresh.length));
        byName.set(kind.name(p.id), [await upload(kind.name(p.id), p.blob)]);
      }
    }

    // 2) 일기와 메모 맞추기
    for (const kind of KINDS) await syncKind(kind, byName, progress, pct);

    // 3) 어느 일기·메모에도 쓰이지 않는 오래된 사진·파일 정리
    progress('마무리 중…');
    const keep = await used();
    for (const [name, group] of byName) {
      for (const kind of BLOBS) {
        const m = name.match(kind.pattern);
        if (!m || keep[kind.store].has(m[1])) continue;
        for (const f of group) {
          if (f.createdTime && Date.now() - Date.parse(f.createdTime) > ORPHAN_AGE) {
            await remove(f.id);
            await DB.del(kind.store, m[1]);
          }
        }
      }
    }
  }

  // 이 기기에 없는 사진은 볼 때 내려받습니다.
  async function photo(id) {
    const local = await DB.get('photos', id);
    if (local) return local.blob;
    if (!token()) return null;
    const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='photo-${id}.jpg'`, fields: 'files(id)' });
    const { files } = await (await call(`${API}?${q}`)).json();
    if (!files.length) return null;
    const blob = await (await download(files[0].id)).blob();
    await DB.put('photos', { id, blob });
    return blob;
  }

  // 첨부 파일도 이 기기에 없으면 열 때 내려받습니다. type: 파일 종류(일기에 적어 둔 것)
  async function file(id, type = '') {
    const local = await DB.get('files', id);
    if (local) return local.blob;
    if (!token()) return null;
    const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='file-${id}'`, fields: 'files(id)' });
    const { files } = await (await call(`${API}?${q}`)).json();
    if (!files.length) return null;
    const blob = new Blob([await (await download(files[0].id)).blob()], { type });
    await DB.put('files', { id, blob });
    return blob;
  }

  // 사용자가 캘린더 권한을 허락했는지 (예전에 연결한 기기는 다시 연결해야 함)
  const hasCalendar = () => !!token() && CAL_SCOPES.every(x => (saved().scope || '').split(' ').includes(x));

  async function calendarGet(url) {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token() } });
    if (res.status === 401) { expireToken(); throw new Error('다시 연결해 주세요'); }
    if (!res.ok) throw new Error('캘린더 오류 ' + res.status);
    return res.json();
  }

  // 내 캘린더: 직접 쓸 수 있는 캘린더만 (공휴일·남이 공유한 읽기 전용·생일 제외. Tasks는 원래 목록에 없음)
  let calendars = null, calendarsAt = 0;
  async function myCalendars() {
    if (calendars && Date.now() - calendarsAt < 3600 * 1000) return calendars;
    const q = new URLSearchParams({ minAccessRole: 'writer', maxResults: '250',
      fields: 'items(id,summary,summaryOverride,backgroundColor,primary,deleted)' });
    const { items = [] } = await calendarGet(`${CAL_API}/users/me/calendarList?${q}`);
    calendars = items.filter(c => !c.deleted && !/#(contacts|holiday|weeknum)@/.test(c.id));
    calendarsAt = Date.now();
    return calendars;
  }

  // 그날(이 기기의 시간대 기준) 일정을 모든 내 캘린더에서 모아 종일 → 시간순으로 정렬
  async function events(date) {
    const [y, m, d] = date.split('-').map(Number);
    const q = new URLSearchParams({
      timeMin: new Date(y, m - 1, d).toISOString(), timeMax: new Date(y, m - 1, d + 1).toISOString(),
      singleEvents: 'true', orderBy: 'startTime', maxResults: '100',
      fields: 'items(id,status,summary,start,end,htmlLink)',
    });
    const cals = await myCalendars();
    const results = await Promise.allSettled(cals.map(async c => {
      const { items = [] } = await calendarGet(`${CAL_API}/calendars/${encodeURIComponent(c.id)}/events?${q}`);
      return items.filter(e => e.status !== 'cancelled')
        .map(e => ({ ...e, color: c.backgroundColor, calendar: c.summaryOverride || c.summary }));
    }));
    const failed = results.filter(r => r.status === 'rejected');
    if (failed.length && failed.length === results.length) throw failed[0].reason;  // 하나라도 되면 된 것만 보여줌
    const start = e => e.start.date ? '0' + e.start.date : '1' + new Date(e.start.dateTime).toISOString();
    return results.flatMap(r => r.value || []).sort((a, b) => start(a).localeCompare(start(b)));
  }

  function disconnect() {
    const t = token();
    if (t && window.google?.accounts) google.accounts.oauth2.revoke(t, () => {});
    localStorage.removeItem('token');
  }

  // 예전에 연결했다가 시간이 지나 끊긴 상태 (연결 해제를 누른 경우는 아님)
  const expired = () => !!saved() && !token();

  return { clientId, token, expired, signIn, syncAll, photo, file, disconnect, loadGoogle, merge, hasCalendar, events };
})();
