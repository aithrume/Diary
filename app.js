const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

let selected = key(new Date());
const extraMonths = new Set();   // 연월 선택으로 추가한 달
let draft = null;      // 편집 중인 내용
let memoId = null;     // 오른쪽에 열린 메모 (없으면 날짜의 일기)
let home = false;      // 오른쪽에 대시보드를 보여주는 중
let busy = false;      // 사진 처리 중
let syncing = null, again = false;
let importing = false;  // 백업 가져오는 중에는 동기화를 미룸

const isDirtyDraft = () => draft && ($('eTitle').value !== draft.origTitle || $('eText').value !== draft.origText || draft.changed);
const leaveOk = () => !isDirtyDraft() || confirm('저장하지 않은 내용이 있어요. 버릴까요?');
const setStatus = msg => $('status').textContent = msg;

// 달력 배경용 작은 사진 (원본을 그대로 쓰면 휴대폰이 느려짐)
const thumbs = new Map();
async function thumbUrl(id) {
  if (!thumbs.has(id)) {
    const blob = await Sync.photo(id);
    if (!blob) return null;
    const img = await createImageBitmap(blob);
    const side = Math.min(img.width, img.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 240;
    canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 240, 240);
    img.close();
    thumbs.set(id, canvas.toDataURL('image/jpeg', 0.8));
  }
  return thumbs.get(id);
}

// 화면 가까이에 온 날짜만 사진을 불러옴 (몇 년치를 한꺼번에 읽지 않도록)
let watcher;
async function addThumb(cell) {
  const url = await thumbUrl(cell.dataset.photo).catch(() => null);
  if (!url || cell.querySelector('.thumb')) return;
  const img = new Image(); img.src = url; img.alt = ''; img.className = 'thumb';
  cell.classList.add('photo-day');
  cell.prepend(img);
}

const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

function monthNode(y, m, entries) {
  const section = document.createElement('section');
  section.className = 'month'; section.dataset.month = `${y}-${pad(m + 1)}`;
  const title = document.createElement('h4'); title.textContent = `${m + 1}월 ${y}`;
  const days = document.createElement('div'); days.className = 'days';
  for (let i = 0; i < new Date(y, m, 1).getDay(); i++) days.append(document.createElement('span'));
  for (let n = 1; n <= new Date(y, m + 1, 0).getDate(); n++) {
    const d = new Date(y, m, n), k = key(d), entry = entries.get(k);
    const b = document.createElement('button');
    b.className = ['day', entry && 'has', k === selected && 'selected', k === key(new Date()) && 'today',
      d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat'].filter(Boolean).join(' ');
    b.dataset.date = k;
    b.setAttribute('aria-label', k + (entry ? ' 일기 있음' : ''));
    const num = document.createElement('span'); num.className = 'num'; num.textContent = n;
    b.append(num);
    if (entry?.photos[0]) b.dataset.photo = entry.photos[0];
    b.onclick = () => select(k);
    days.append(b);
  }
  section.append(title, days);
  return section;
}

// 첫 일기가 있는 달(최소 1년 전)부터 두 달 뒤까지 이어서 보여줌
async function renderCalendar() {
  const entries = new Map((await DB.all('entries')).filter(e => !e.deleted).map(e => [e.date, e]));
  const now = new Date();
  const months = [monthKey(new Date(now.getFullYear() - 1, now.getMonth(), 1)),
    monthKey(new Date(now.getFullYear(), now.getMonth() + 2, 1)),
    ...[...entries.keys()].map(k => k.slice(0, 7)), ...extraMonths].sort();
  const [y, m] = months[0].split('-').map(Number);
  const last = months[months.length - 1];
  const grid = $('grid');
  const anchor = topMonth();
  const offset = anchor ? anchor.offsetTop - grid.scrollTop : 0;
  const nodes = [];
  for (let d = new Date(y, m - 1, 1); monthKey(d) <= last; d.setMonth(d.getMonth() + 1)) {
    nodes.push(monthNode(d.getFullYear(), d.getMonth(), entries));
  }
  watcher?.disconnect();
  grid.replaceChildren(...nodes);
  if (anchor) grid.scrollTop = findMonth(anchor.dataset.month).offsetTop - offset;
  watcher = new IntersectionObserver(list => list.forEach(x => {
    if (x.isIntersecting) { watcher.unobserve(x.target); addThumb(x.target); }
  }), { root: grid, rootMargin: '300px' });
  grid.querySelectorAll('[data-photo]').forEach(b => watcher.observe(b));
  if (view === 'list') await renderList();
  else if (view === 'memo') await renderMemos();
}

// 목록 보기: 최근 일기부터, 달마다 제목줄. 기기마다 마지막으로 고른 보기를 기억
let view = ['list', 'memo'].includes(localStorage.getItem('view')) ? localStorage.getItem('view') : 'calendar';
const dayView = () => localStorage.getItem('dayView') === 'list' ? 'list' : 'calendar';  // 메모에서 일기로 돌아갈 보기
let listWatcher;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function listItem(e) {
  const [y, m, d] = e.date.split('-').map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  const b = document.createElement('button');
  b.className = 'litem' + (e.date === selected ? ' selected' : '');
  b.dataset.date = e.date;
  if (e.photos[0]) b.dataset.photo = e.photos[0];
  const date = document.createElement('span');
  date.className = 'ldate' + (wd === 0 ? ' sun' : wd === 6 ? ' sat' : '');
  const w = document.createElement('small'); w.textContent = WEEKDAYS[wd];
  const n = document.createElement('strong'); n.textContent = d + '일';
  date.append(w, n);
  // 제목이 없으면 본문 첫 줄을 제목처럼 보여줌
  const lines = e.text.trim().split('\n');
  const titleText = e.title || lines.shift() || (e.photos.length ? '사진' : e.files?.length ? e.files[0].name : '');
  const body = document.createElement('span'); body.className = 'lbody';
  const title = document.createElement('strong'); title.className = 'ltitle'; title.textContent = titleText;
  const snip = document.createElement('span'); snip.className = 'lsnip';
  snip.textContent = (e.title ? e.text : lines.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 200);
  body.append(title, snip);
  b.append(date, body);
  b.onclick = () => select(e.date);
  return b;
}

async function addListThumb(b) {
  const url = await thumbUrl(b.dataset.photo).catch(() => null);
  if (!url || b.querySelector('.lthumb')) return;
  const img = new Image(); img.src = url; img.alt = ''; img.className = 'lthumb';
  b.append(img);
}

async function renderList() {
  const box = $('list');
  const entries = (await DB.all('entries')).filter(e => !e.deleted).sort((a, b) => b.date.localeCompare(a.date));
  const top = box.scrollTop;
  const nodes = [];
  let month = '';
  for (const e of entries) {
    if (e.date.slice(0, 7) !== month) {
      month = e.date.slice(0, 7);
      const h = document.createElement('h4'); h.className = 'lmonth'; h.dataset.month = month;
      h.textContent = `${month.slice(0, 4)}년 ${Number(month.slice(5))}월`;
      nodes.push(h);
    }
    nodes.push(listItem(e));
  }
  if (!entries.length) {
    const p = document.createElement('p'); p.className = 'hint lempty'; p.textContent = '아직 쓴 일기가 없어요.';
    nodes.push(p);
  }
  listWatcher?.disconnect();
  box.replaceChildren(...nodes);
  box.scrollTop = top;
  listWatcher = new IntersectionObserver(list => list.forEach(x => {
    if (x.isIntersecting) { listWatcher.unobserve(x.target); addListThumb(x.target); }
  }), { root: box, rootMargin: '300px' });
  box.querySelectorAll('[data-photo]').forEach(b => listWatcher.observe(b));
}

function applyView() {
  document.body.classList.toggle('listview', view === 'list');
  document.body.classList.toggle('memoview', view === 'memo');
  $('viewCal').setAttribute('aria-pressed', view === 'calendar');
  $('viewList').setAttribute('aria-pressed', view === 'list');
  $('viewMemo').setAttribute('aria-pressed', view === 'memo');
}

async function setView(v) {
  // 일기 ↔ 메모를 오갈 때 오른쪽도 바꿈: 메모 보기는 빈 화면에서 시작, 일기 보기는 고른 날의 일기
  const switching = (v === 'memo') !== (view === 'memo');
  if (switching) {
    if (!leaveOk()) return;
    draft = null; memoId = null;
    $('memoList').querySelector('.selected')?.classList.remove('selected');
  }
  const leaveHome = home && v === 'memo';  // 달력 ↔ 목록만 바꿀 때는 대시보드를 그대로 둠
  if (switching || leaveHome) home = false;
  view = v;
  localStorage.setItem('view', v);
  if (v !== 'memo') localStorage.setItem('dayView', v);
  applyView();
  if (switching || leaveHome) renderPanel();
  if (v === 'memo') return renderMemos();
  const k = $('monthPick').value || selected.slice(0, 7);
  if (v === 'list') await renderList();
  await showMonth(k);
  if (v === 'list') $('list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
$('viewCal').onclick = () => setView('calendar');
$('viewList').onclick = () => setView('list');
$('viewMemo').onclick = () => setView('memo');
$('list').onscroll = () => {
  const box = $('list');
  const item = [...box.querySelectorAll('.litem')].find(b => b.offsetTop + b.offsetHeight > box.scrollTop + 30);
  if (item && document.activeElement !== $('monthPick')) $('monthPick').value = item.dataset.date.slice(0, 7);
};

const findMonth = k => $('grid').querySelector(`[data-month="${k}"]`);
const topMonth = () => [...$('grid').children].find(s => s.offsetTop + s.offsetHeight > $('grid').scrollTop + 60);

async function showMonth(k) {
  if (view === 'list') {  // 목록에서는 그 달(일기가 없으면 그 이전 달)로 이동
    // 달 제목줄은 위에 붙어 있는(sticky) 동안 offsetTop이 바뀌므로, 바로 아래 일기 위치로 계산
    const h = [...$('list').querySelectorAll('.lmonth')].find(h => h.dataset.month <= k);
    if (h) $('list').scrollTop = h.nextElementSibling.offsetTop - h.offsetHeight;
    $('monthPick').value = k;
    $('list').onscroll();  // 실제로 맨 위에 보이는 달로 맞춤 (연월 칸을 쓰는 중이면 그대로)
    return;
  }
  if (!findMonth(k)) { extraMonths.add(k); await renderCalendar(); }
  $('grid').scrollTop = findMonth(k).offsetTop;
  $('monthPick').value = k;
}

const narrow = () => matchMedia('(max-width: 799px)').matches;

async function select(date) {
  if (memoId) {  // 메모를 보고 있었으면 일기로 돌아옴
    if (!leaveOk()) return;
    draft = null; memoId = null;
    $('memoList').querySelector('.selected')?.classList.remove('selected');
  }
  if (date !== selected) {
    if (!leaveOk()) return;
    draft = null;
    selected = date;
  }
  home = false;
  $('grid').querySelector('.selected')?.classList.remove('selected');
  $('grid').querySelector(`[data-date="${date}"]`)?.classList.add('selected');
  $('list').querySelector('.selected')?.classList.remove('selected');
  $('list').querySelector(`[data-date="${date}"]`)?.classList.add('selected');
  if (narrow() && !document.body.classList.contains('open')) {
    document.body.classList.add('open');
    history.pushState({ panel: true }, '');
  }
  await renderPanel();
  document.querySelector('.content').scrollTop = 0;
}

// 폰·태블릿: 일기 화면을 왼쪽으로 넘기면 다음 날, 오른쪽으로 넘기면 전날 (쓰는 중에는 꺼 둠)
async function moveDay(step) {
  const [y, m, d] = selected.split('-').map(Number);
  const next = key(new Date(y, m - 1, d + step));
  if (!leaveOk()) return;
  draft = null;
  if (next.slice(0, 7) !== selected.slice(0, 7)) await showMonth(next.slice(0, 7));
  await select(next);
  const c = document.querySelector('.content');
  c.classList.remove('slide-l', 'slide-r');
  void c.offsetWidth;  // 애니메이션을 처음부터 다시
  c.classList.add(step > 0 ? 'slide-l' : 'slide-r');
}
let swipe = null;
$('panel').addEventListener('touchstart', e => {
  const t = e.touches[0];
  swipe = e.touches.length === 1 && !draft && !memoId && !home ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
}, { passive: true });
$('panel').addEventListener('touchend', e => {
  if (!swipe || draft || memoId || home) return;
  const t = e.changedTouches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
  const quick = Date.now() - swipe.at < 700;
  swipe = null;
  // 충분히 가로로, 빠르게 넘겼을 때만 (세로 스크롤·글자 선택과 구분)
  if (!quick || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || getSelection().toString()) return;
  moveDay(dx < 0 ? 1 : -1);
}, { passive: true });

// 휴대폰의 뒤로 가기 버튼으로 달력에 돌아오기
addEventListener('popstate', () => {
  if (!document.body.classList.contains('open')) return;
  if (!leaveOk()) return history.pushState({ panel: true }, '');
  draft = null;
  home = false;
  document.body.classList.remove('open');
  renderPanel();
});

// ───── 첨부 파일: 원본 그대로 저장. 다른 기기에서는 열 때 드라이브에서 받아 옴 ─────
const FILE_LIMIT = 20 * 1024 * 1024;
const sizeText = n => n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + 'KB' : (n / 1024 / 1024).toFixed(1) + 'MB';
const pcLike = () => matchMedia('(hover:hover) and (pointer:fine)').matches;

async function openFile(f) {
  setStatus(`${f.name} 여는 중…`);
  const blob = await Sync.file(f.id, f.type).catch(() => null);
  if (!blob) { setStatus(''); return alert('이 기기에 없는 파일이에요. 구글에 연결한 뒤 다시 눌러 주세요.'); }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // PC에서 PDF·그림·글자 파일은 새 탭으로 보기, 그 밖(폰 포함)은 내려받아 다른 앱으로 열기
  if (pcLike() && /^(application\/pdf|image\/|text\/)/.test(f.type)) a.target = '_blank';
  else a.download = f.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60 * 1000);
  setStatus('');
}

function fileNodes(files = [], onRemove) {
  return files.map(f => {
    const li = document.createElement('li');
    const b = document.createElement('button'); b.type = 'button'; b.className = 'fopen';
    const name = document.createElement('span'); name.className = 'fname'; name.textContent = '📎 ' + f.name;
    const size = document.createElement('span'); size.className = 'fsize'; size.textContent = sizeText(f.size);
    b.append(name, size);
    b.onclick = () => openFile(f);
    li.append(b);
    if (onRemove) {
      const x = document.createElement('button'); x.type = 'button'; x.className = 'fdel'; x.textContent = '✕';
      x.setAttribute('aria-label', f.name + ' 빼기'); x.onclick = () => onRemove(f);
      li.append(x);
    }
    return li;
  });
}

const urls = new Map();
async function photoNode(id, onRemove) {
  const box = document.createElement('div'); box.className = 'photo';
  let url = urls.get(id);
  if (!url) {
    const blob = await Sync.photo(id).catch(() => null);
    if (blob) urls.set(id, url = URL.createObjectURL(blob));
  }
  if (url) {
    const img = new Image(); img.src = url; img.alt = '첨부 사진';
    img.onclick = () => { $('viewerImg').src = url; $('viewer').showModal(); };
    box.append(img);
  } else {
    const s = document.createElement('span'); s.textContent = '구글에 연결하면 사진이 보여요';
    box.append(s);
  }
  if (onRemove) {
    const x = document.createElement('button');
    x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', '사진 빼기'); x.onclick = onRemove;
    box.append(x);
  }
  return box;
}

// 구글 캘린더(기본 캘린더)의 그날 일정. 읽기만 하고 일기에는 저장하지 않음
const agendaCache = new Map();   // 날짜 → { at, items }
const AGENDA_FRESH = 5 * 60 * 1000;
let agendaSeq = 0, agendaDate = null, agendaOpen = false;
const hm = t => t.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

function agendaMessage(text, button) {
  $('agenda').hidden = false;
  $('agendaList').replaceChildren();
  $('agendaMore').hidden = true;
  $('agendaMsg').hidden = false;
  $('agendaMsg').replaceChildren(text);
  if (button) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = button;
    b.onclick = () => Sync.signIn()
      .then(() => { agendaCache.clear(); renderAgenda(); sync(); })
      .catch(e => setStatus('연결 실패: ' + e.message));
    $('agendaMsg').append(b);
  }
}

function eventNode(ev, date) {
  const [y, m, d] = date.split('-').map(Number);
  const dayStart = new Date(y, m - 1, d), dayEnd = new Date(y, m - 1, d + 1);
  const time = document.createElement('span'); time.className = 'etime';
  if (ev.start.date) { time.textContent = '종일'; time.classList.add('allday'); }
  else {
    const s = new Date(ev.start.dateTime), e = new Date(ev.end.dateTime);
    time.textContent = s < dayStart ? `~${hm(e)}` : e > dayEnd ? `${hm(s)}~` : +s === +e ? hm(s) : `${hm(s)}–${hm(e)}`;
  }
  const title = document.createElement('span'); title.className = 'etitle';
  title.textContent = ev.summary || '(제목 없음)';
  const dot = document.createElement('span'); dot.className = 'edot';  // 구글 캘린더와 같은 캘린더 색
  dot.style.background = ev.color || 'var(--accent)';
  dot.title = ev.calendar || '';
  const a = document.createElement('a');
  a.href = ev.htmlLink; a.target = '_blank'; a.rel = 'noopener';
  a.append(dot, time, title);
  const li = document.createElement('li'); li.append(a);
  return li;
}

async function renderAgenda() {
  const date = selected, seq = ++agendaSeq;
  if (date !== agendaDate) { agendaDate = date; agendaOpen = false; }
  if (!Sync.clientId() || !Sync.token()) { $('agenda').hidden = true; return; }
  if (!Sync.hasCalendar()) return agendaMessage('구글 캘린더 일정을 보려면 구글을 다시 연결해 주세요.', '다시 연결');
  let cached = agendaCache.get(date);
  if (!cached || Date.now() - cached.at > AGENDA_FRESH) {
    if (!navigator.onLine) { if (!cached) return agendaMessage('오프라인이라 일정을 볼 수 없어요.'); }  // 오프라인이면 받아 둔 것을 그대로 보여줌
    else {
      try { cached = { at: Date.now(), items: await Sync.events(date) }; agendaCache.set(date, cached); }
      catch (e) { if (seq === agendaSeq) agendaMessage('일정을 불러오지 못했어요: ' + e.message); return; }
    }
  }
  if (seq !== agendaSeq) return;
  const items = [...cached.items.filter(e => e.start.date), ...cached.items.filter(e => !e.start.date)];
  if (!items.length) { $('agenda').hidden = true; return; }
  const base = narrow() ? 3 : 5;
  const shown = agendaOpen ? items : items.slice(0, base);
  $('agendaList').replaceChildren(...shown.map(e => eventNode(e, date)));
  $('agendaMsg').hidden = true;
  $('agendaMore').hidden = items.length <= base;
  $('agendaMore').textContent = agendaOpen ? '접기' : `+ ${items.length - base}개 더 보기`;
  $('agenda').hidden = false;
}
$('agendaMore').onclick = () => { agendaOpen = !agendaOpen; renderAgenda(); };

let renderSeq = 0;
// 한 날짜 안에서 글을 나누는 줄. 텍스트로 저장되므로 다른 기기·백업에서도 그대로 보이고, 수정 화면에서 지우면 합쳐짐
const PIECE = '────────';
function showText(el, text) {
  const parts = text.split(new RegExp(`\n*^${PIECE}$\n*`, 'm'));
  el.replaceChildren();
  parts.forEach((part, i) => {
    if (i) {
      const hr = document.createElement('hr'); hr.className = 'piece-line'; el.append(hr);
      const m = part.match(/^【(.+)】\n?/);  // 첫 줄이 【제목】이면 소제목으로
      if (m) {
        const h = document.createElement('h4'); h.className = 'piece-title'; h.textContent = m[1];
        el.append(h); part = part.slice(m[0].length);
      }
    }
    el.append(document.createTextNode(part));
  });
}

async function renderPanel() {
  const seq = ++renderSeq;
  const blank = view === 'memo' && !memoId && !home;  // 메모 보기인데 아직 고른 메모가 없음
  document.body.classList.toggle('home-mode', home);
  document.body.classList.toggle('memo-mode', !!memoId);
  document.body.classList.toggle('memo-blank', blank);
  if (home) return renderHome(seq);
  if (memoId) return renderMemoPanel(seq);
  if (blank) { $('dateTitle').textContent = '메모'; return; }
  $('eText').placeholder = '오늘 하루는 어땠나요?';
  renderAgenda();
  const entry = await DB.get('entries', selected);
  if (seq !== renderSeq) return;
  const exists = entry && !entry.deleted;
  const [y, m, d] = selected.split('-').map(Number);
  $('dateTitle').textContent = new Date(y, m - 1, d).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  $('empty').hidden = !!(draft || exists);
  $('reader').hidden = !!(draft || !exists);
  $('readActions').hidden = $('reader').hidden;
  $('editor').hidden = !draft;
  renderPast(seq);
  if (draft) return renderDraftPhotos();
  if (!exists) return;
  $('rTitle').textContent = entry.title;
  showText($('rText'), entry.text);
  $('rFiles').replaceChildren(...fileNodes(entry.files));
  const nodes = await Promise.all(entry.photos.map(id => photoNode(id)));
  if (seq === renderSeq) $('rPhotos').replaceChildren(...nodes);
}

// 지난 해 같은 월·일의 일기를 최근 해부터 본문과 사진까지 모두 보여줌 (쓰는 중에는 숨김)
async function renderPast(seq) {
  if (draft) { $('past').hidden = true; return; }
  const date = selected, md = date.slice(5), year = Number(date.slice(0, 4));
  const past = (await DB.all('entries'))
    .filter(e => !e.deleted && e.date.slice(5) === md && e.date < date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const nodes = await Promise.all(past.map(async e => {
    const [y, m, d] = e.date.split('-').map(Number);
    const item = document.createElement('article'); item.className = 'past-item';
    const go = document.createElement('button'); go.type = 'button'; go.className = 'past-date';
    go.textContent = `${year - y}년 전 · ` + new Date(y, m - 1, d).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
    go.title = '이 날로 가기';
    go.onclick = () => goDate(e.date);
    item.append(go);
    if (e.title) { const t = document.createElement('h4'); t.textContent = e.title; item.append(t); }
    const text = document.createElement('div'); text.className = 'past-text'; showText(text, e.text);
    const photos = document.createElement('div'); photos.className = 'past-photos';
    photos.append(...await Promise.all(e.photos.map(id => photoNode(id))));
    const files = document.createElement('ul'); files.className = 'files'; files.append(...fileNodes(e.files));
    item.append(text, files, photos);
    return item;
  }));
  if (seq !== renderSeq || date !== selected || draft) return;
  $('pastList').replaceChildren(...nodes);
  $('past').hidden = !nodes.length;
}

async function renderDraftPhotos() {
  const current = draft;
  const nodes = await Promise.all(current.photos.map(id => photoNode(id, () => {
    current.photos = current.photos.filter(p => p !== id);
    current.changed = true;
    renderDraftPhotos();
  })));
  if (draft !== current) return;
  $('ePhotos').replaceChildren(...nodes);
  $('eFiles').replaceChildren(...fileNodes(current.files, f => {
    current.files = current.files.filter(x => x.id !== f.id);
    current.changed = true;
    renderDraftPhotos();
  }));
}

async function startEdit() {
  const date = selected;
  const e = await DB.get('entries', date);
  if (date !== selected) return;
  const live = e && !e.deleted ? e : { title: '', text: '', photos: [] };
  draft = { date, photos: [...live.photos], files: [...(live.files || [])], origTitle: live.title, origText: live.text,
    baseUpdatedAt: e?.updatedAt ?? null, changed: false };
  $('eTitle').value = live.title;
  $('eText').value = live.text;
  $('ePhotos').replaceChildren();
  await renderPanel();
  $('eText').focus();
}

// 사진은 긴 변 1600px JPEG로 줄여 저장 (용량 절약, 촬영 위치정보도 제거됨)
async function shrink(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  return new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error('변환 실패')), 'image/jpeg', 0.85));
}

$('photoInput').onchange = async ev => {
  const current = draft, files = [...ev.target.files];
  ev.target.value = '';
  busy = true; $('saveBtn').disabled = true;
  let failed = 0;
  for (const f of files) {
    try {
      const id = crypto.randomUUID();
      await DB.put('photos', { id, blob: await shrink(f) });
      current.photos.push(id); current.changed = true;
    } catch { failed++; }
  }
  busy = false; $('saveBtn').disabled = false;
  if (failed) alert(`사진 ${failed}장은 읽지 못했어요. JPG나 PNG로 바꿔서 올려 주세요.`);
  if (draft === current) renderDraftPhotos();
};

$('fileInput').onchange = async ev => {
  const current = draft, files = [...ev.target.files];
  ev.target.value = '';
  const big = files.filter(f => f.size > FILE_LIMIT);
  busy = true; $('saveBtn').disabled = true;
  let failed = 0;
  for (const f of files.filter(f => f.size <= FILE_LIMIT)) {
    try {
      const id = crypto.randomUUID();
      await DB.put('files', { id, blob: new Blob([f], { type: f.type }) });
      current.files.push({ id, name: f.name, type: f.type || 'application/octet-stream', size: f.size });
      current.changed = true;
    } catch { failed++; }
  }
  busy = false; $('saveBtn').disabled = false;
  if (big.length) alert(`20MB보다 큰 파일은 넣을 수 없어요:\n${big.map(f => f.name).join('\n')}`);
  if (failed) alert(`파일 ${failed}개는 저장하지 못했어요. 기기 저장 공간을 확인해 주세요.`);
  if (draft === current) renderDraftPhotos();
};

$('editor').onsubmit = async ev => {
  ev.preventDefault();
  if (busy || !draft) return;
  if (draft.memo) return saveMemo();
  let entry = { date: draft.date, title: $('eTitle').value.trim(), text: $('eText').value,
    photos: draft.photos, files: draft.files, deleted: false, updatedAt: Date.now() };
  if (!entry.title && !entry.text.trim() && !entry.photos.length && !entry.files.length) return alert('내용을 입력해 주세요.');
  try {
    const prev = await DB.get('entries', draft.date);
    // 편집하는 사이 동기화로 내용이 바뀌었으면 합쳐서 보존
    if (prev && !prev.deleted && prev.updatedAt !== draft.baseUpdatedAt) entry = { ...Sync.merge(entry, prev), updatedAt: Date.now() };
    await DB.put('entries', { ...entry, hash: prev?.hash, dirty: true });
  } catch (e) {
    return alert('저장하지 못했어요. 기기 저장 공간을 확인해 주세요.\n' + e.message);
  }
  draft = null;
  navigator.storage?.persist?.();
  await renderCalendar(); await renderPanel();
  sync();
};

$('writeBtn').onclick = startEdit;
$('editBtn').onclick = () => memoId ? startMemoEdit(memoId) : startEdit();
$('cancelBtn').onclick = () => {
  if (!leaveOk()) return;
  const wasNew = draft?.memo && draft.isNew;
  draft = null;
  if (wasNew) return closeMemo();  // 새 메모를 쓰다 취소하면 메모를 닫음
  renderPanel();
};
$('deleteBtn').onclick = async () => {
  if (memoId) return deleteMemo();
  if (!confirm('이 날의 일기를 삭제할까요? 되돌릴 수 없어요.')) return;
  const prev = await DB.get('entries', selected);
  await DB.put('entries', { date: selected, title: '', text: '', photos: [], files: [], deleted: true,
    updatedAt: Date.now(), hash: prev?.hash, dirty: true });
  await renderCalendar(); await renderPanel();
  sync();
};

// ───── 대시보드: PC는 시작 화면, 폰·태블릿은 맨 위 제목을 누르면 열림 ─────
const HOME_STEP = 12;
let homeCount = HOME_STEP;

function cardNode(e, ago) {
  const [y, m, d] = e.date.split('-').map(Number);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'card';
  const add = (tag, cls, text) => { const x = document.createElement(tag); x.className = cls; x.textContent = text; b.append(x); };
  add('span', 'cdate', new Date(y, m - 1, d).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }));
  if (ago) add('span', 'cago', ago);
  if (e.title) add('strong', 'ctitle', e.title);
  const text = e.text.replace(/\s+/g, ' ').trim().slice(0, 150);
  if (text) add('span', 'csnip', text);
  b.onclick = () => goDate(e.date);
  if (e.photos[0]) thumbUrl(e.photos[0]).then(url => {  // 사진은 준비되는 대로 배경에 넣음
    if (!url) return;
    const img = new Image(); img.src = url; img.alt = '';
    b.classList.add('photo-card'); b.prepend(img);
  }).catch(() => {});
  return b;
}

async function renderHome(seq) {
  const entries = (await DB.all('entries')).filter(e => !e.deleted).sort((a, b) => b.date.localeCompare(a.date));
  if (seq !== renderSeq) return;
  const today = key(new Date()), year = Number(today.slice(0, 4));
  $('dateTitle').textContent = '대시보드';
  $('homeTotal').textContent = entries.length.toLocaleString('ko-KR');
  const thisYear = entries.filter(e => e.date.startsWith(today.slice(0, 4))).length;
  $('homeSub').textContent = entries.length
    ? `올해 ${thisYear}개 · 첫 일기 ${entries[entries.length - 1].date.replaceAll('-', '. ')}` : '아직 쓴 일기가 없어요.';
  const past = entries.filter(e => e.date < today && e.date.slice(5) === today.slice(5));
  $('homePastBox').hidden = !past.length;
  $('homePast').replaceChildren(...past.map(e => cardNode(e, `${year - Number(e.date.slice(0, 4))}년 전`)));
  const recent = entries.filter(e => e.date <= today);
  $('homeRecent').replaceChildren(...recent.slice(0, homeCount).map(e => cardNode(e)));
  $('homeMore').hidden = recent.length <= homeCount;
}
$('homeMore').onclick = () => { homeCount += HOME_STEP; renderPanel(); };

$('homeBtn').onclick = async () => {
  if (!leaveOk()) return;
  draft = null; memoId = null; home = true; homeCount = HOME_STEP;
  $('memoList').querySelector('.selected')?.classList.remove('selected');
  showPanel();
  await renderPanel();
  document.querySelector('.content').scrollTop = 0;
};

// ───── 메모: 날짜와 상관없이 적어 두는 글 (여행 계획, 할 일 등) ─────
const dayText = ms => new Date(ms).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
let memoWatcher;

// 일기 날짜로 이동 (메모 보기였으면 달력·목록 보기로 돌아감)
async function goDate(date) {
  if (!leaveOk()) return;
  draft = null;
  if (view === 'memo') await setView(dayView());
  await showMonth(date.slice(0, 7));
  await select(date);
}

function memoItem(m) {
  const b = document.createElement('button');
  b.className = 'litem mitem' + (m.id === memoId ? ' selected' : '');
  b.dataset.memo = m.id;
  if (m.photos[0]) b.dataset.photo = m.photos[0];
  const lines = m.text.trim().split('\n');
  const body = document.createElement('span'); body.className = 'lbody';
  const title = document.createElement('strong'); title.className = 'ltitle';
  title.textContent = m.title || lines.shift() || (m.photos.length ? '사진' : m.files?.length ? m.files[0].name : '(빈 메모)');
  if (m.pinned) title.dataset.pin = '📌 ';
  const snip = document.createElement('span'); snip.className = 'lsnip';
  snip.textContent = (m.title ? m.text : lines.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 200);
  const meta = document.createElement('span'); meta.className = 'mmeta';
  meta.textContent = dayText(m.updatedAt) + ' 고침';
  body.append(title, snip, meta);
  b.append(body);
  b.onclick = () => openMemo(m.id);
  return b;
}

// 고정한 메모를 맨 위에, 나머지는 최근에 고친 순서로
async function renderMemos() {
  const box = $('memoList');
  const memos = (await DB.all('memos')).filter(m => !m.deleted).sort((a, b) => b.updatedAt - a.updatedAt);
  const pinned = memos.filter(m => m.pinned), rest = memos.filter(m => !m.pinned);
  const header = text => { const h = document.createElement('h4'); h.className = 'lmonth'; h.textContent = text; return h; };
  const nodes = [];
  if (pinned.length) {
    nodes.push(header('📌 고정'), ...pinned.map(memoItem));
    if (rest.length) nodes.push(header('메모'));
  }
  nodes.push(...rest.map(memoItem));
  if (!memos.length) {
    const p = document.createElement('p'); p.className = 'hint lempty';
    p.textContent = '아직 메모가 없어요. ＋ 새 메모로 여행 계획이나 할 일을 적어 두세요.';
    nodes.push(p);
  }
  const top = box.scrollTop;
  memoWatcher?.disconnect();
  box.replaceChildren(...nodes);
  box.scrollTop = top;
  memoWatcher = new IntersectionObserver(list => list.forEach(x => {
    if (x.isIntersecting) { memoWatcher.unobserve(x.target); addListThumb(x.target); }
  }), { root: box, rootMargin: '300px' });
  box.querySelectorAll('[data-photo]').forEach(b => memoWatcher.observe(b));
}

function showPanel() {  // 폰에서는 오른쪽 화면을 전체로 열기
  if (narrow() && !document.body.classList.contains('open')) {
    document.body.classList.add('open');
    history.pushState({ panel: true }, '');
  }
}

async function openMemo(id) {
  if (id === memoId && draft) return;  // 고치는 중인 메모를 다시 누른 경우
  if (!leaveOk()) return;
  draft = null;
  home = false;
  memoId = id;
  $('memoList').querySelectorAll('.selected').forEach(x => x.classList.remove('selected'));
  $('memoList').querySelector(`[data-memo="${id}"]`)?.classList.add('selected');
  showPanel();
  await renderPanel();
  document.querySelector('.content').scrollTop = 0;
}

function closeMemo() {
  memoId = null;
  $('memoList').querySelectorAll('.selected').forEach(x => x.classList.remove('selected'));
  if (narrow() && document.body.classList.contains('open')) history.back();
  else renderPanel();
}

async function startMemoEdit(id, isNew = false) {
  const m = isNew ? null : await DB.get('memos', id);
  if (id !== memoId) return;
  const live = m && !m.deleted ? m : { title: '', text: '', photos: [] };
  draft = { memo: true, id, isNew: !m || !!m.deleted, photos: [...live.photos], files: [...(live.files || [])], origTitle: live.title,
    origText: live.text, baseUpdatedAt: m?.updatedAt ?? null, changed: false };
  $('eTitle').value = live.title;
  $('eText').value = live.text;
  $('ePhotos').replaceChildren();
  await renderPanel();
  (draft.isNew ? $('eTitle') : $('eText')).focus();
}

$('memoPickNew').onclick = () => $('newMemo').click();
$('newMemo').onclick = async () => {
  if (!leaveOk()) return;
  draft = null;
  home = false;
  memoId = crypto.randomUUID();
  $('memoList').querySelectorAll('.selected').forEach(x => x.classList.remove('selected'));
  showPanel();
  await startMemoEdit(memoId, true);
};

async function renderMemoPanel(seq) {
  const m = await DB.get('memos', memoId);
  if (seq !== renderSeq) return;
  const exists = m && !m.deleted;
  if (!exists && !draft) { memoId = null; return renderPanel(); }  // 다른 기기에서 지운 경우
  $('dateTitle').textContent = draft ? (draft.isNew ? '새 메모' : '메모 고치기') : '메모';
  $('eText').placeholder = '여행 계획, 할 일, 적어 두고 싶은 것…';
  $('empty').hidden = true;
  $('reader').hidden = !!draft;
  $('readActions').hidden = !!draft;
  $('editor').hidden = !draft;
  if (draft) return renderDraftPhotos();
  $('pinBtn').textContent = m.pinned ? '고정 해제' : '📌 고정';
  $('rTitle').textContent = m.title;
  showText($('rText'), m.text);
  $('rMeta').textContent = `만든 날 ${dayText(m.createdAt || m.updatedAt)} · 고친 날 ${dayText(m.updatedAt)}`;
  $('rFiles').replaceChildren(...fileNodes(m.files));
  const nodes = await Promise.all(m.photos.map(id => photoNode(id)));
  if (seq === renderSeq) $('rPhotos').replaceChildren(...nodes);
}

async function saveMemo() {
  const d = draft;
  let memo = { id: d.id, title: $('eTitle').value.trim(), text: $('eText').value, photos: d.photos, files: d.files,
    deleted: false, updatedAt: Date.now() };
  if (!memo.title && !memo.text.trim() && !memo.photos.length && !memo.files.length) return alert('내용을 입력해 주세요.');
  try {
    const prev = await DB.get('memos', d.id);
    const live = prev && !prev.deleted;
    memo.pinned = !!(live && prev.pinned);
    memo.createdAt = (live && prev.createdAt) || Date.now();
    // 고치는 사이 동기화로 내용이 바뀌었으면 합쳐서 보존
    if (live && prev.updatedAt !== d.baseUpdatedAt) memo = { ...Sync.merge(memo, prev), updatedAt: Date.now() };
    await DB.put('memos', { ...memo, hash: prev?.hash, dirty: true });
  } catch (e) {
    return alert('저장하지 못했어요. 기기 저장 공간을 확인해 주세요.\n' + e.message);
  }
  draft = null;
  navigator.storage?.persist?.();
  await renderMemos(); await renderPanel();
  sync();
}

async function deleteMemo() {
  if (!confirm('이 메모를 삭제할까요? 되돌릴 수 없어요.')) return;
  const prev = await DB.get('memos', memoId);
  await DB.put('memos', { id: memoId, title: '', text: '', photos: [], files: [], pinned: false, deleted: true,
    updatedAt: Date.now(), hash: prev?.hash, dirty: true });
  await renderMemos();
  closeMemo();
  sync();
}

$('pinBtn').onclick = async () => {
  const m = await DB.get('memos', memoId);
  if (!m || m.deleted) return;
  await DB.put('memos', { ...m, pinned: !m.pinned, updatedAt: Date.now(), dirty: true });
  await renderMemos(); await renderPanel();
  sync();
};

// 메모를 고른 날짜의 일기로 옮기기 (그날 일기가 있으면 아래에 이어 붙임)
$('toDiaryBtn').onclick = () => { $('toDiaryDate').value = key(new Date()); $('toDiary').showModal(); };
$('toDiaryCancel').onclick = () => $('toDiary').close();
$('toDiaryOk').onclick = async () => {
  const date = $('toDiaryDate').value;
  if (!date) return alert('날짜를 골라 주세요.');
  const m = await DB.get('memos', memoId);
  $('toDiary').close();
  if (!m || m.deleted) return;
  const prev = await DB.get('entries', date);
  const has = prev && !prev.deleted;
  // 그날 일기가 있으면 구분선 아래에 따로 쓴 글처럼 붙임 (메모 제목은 소제목으로)
  const memoPart = (m.title ? `【${m.title}】\n` : '') + m.text.trim();
  const entry = has
    ? { date, title: prev.title || m.title, text: prev.text.trimEnd() + `\n\n${PIECE}\n` + memoPart,
        photos: [...new Set([...prev.photos, ...m.photos])],
        files: [...new Map([...(prev.files || []), ...(m.files || [])].map(f => [f.id, f])).values()] }
    : { date, title: m.title, text: m.text, photos: [...m.photos], files: [...(m.files || [])] };
  await DB.put('entries', { ...entry, deleted: false, updatedAt: Date.now(), hash: prev?.hash, dirty: true });
  if (confirm('일기에 옮겼어요. 이 메모는 지울까요?\n(취소를 누르면 메모도 그대로 남아요)')) {
    // 사진은 일기에서 계속 쓰므로 메모만 지움
    await DB.put('memos', { id: m.id, title: '', text: '', photos: [], files: [], pinned: false, deleted: true,
      updatedAt: Date.now(), hash: m.hash, dirty: true });
  }
  memoId = null;
  await renderCalendar();
  await goDate(date);
  sync();
};

// 경계선을 끌어 달력 너비 조절 (칸이 정사각형이라 세로 높이도 함께 변함). 기기별로 기억
const splitter = $('splitter');
function setSide(px) {
  const w = Math.round(Math.max(260, Math.min(px, 640, innerWidth - 340)));
  document.documentElement.style.setProperty('--side', w + 'px');
  localStorage.setItem('sideWidth', w);
}
if (localStorage.getItem('sideWidth')) document.documentElement.style.setProperty('--side', localStorage.getItem('sideWidth') + 'px');
splitter.onpointerdown = e => { e.preventDefault(); splitter.setPointerCapture(e.pointerId); splitter.classList.add('dragging'); };
splitter.onpointermove = e => { if (splitter.hasPointerCapture(e.pointerId)) setSide(e.clientX); };
splitter.onlostpointercapture = () => splitter.classList.remove('dragging');
splitter.ondblclick = () => { localStorage.removeItem('sideWidth'); document.documentElement.style.removeProperty('--side'); };
splitter.onkeydown = e => {
  const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
  if (step) { e.preventDefault(); setSide(document.querySelector('aside').offsetWidth + step); }
};

$('closeBtn').onclick = () => history.back();
$('today').onclick = async () => { await showMonth(key(new Date()).slice(0, 7)); if (!narrow()) select(key(new Date())); };
$('monthPick').onchange = e => { if (e.target.value) showMonth(e.target.value); };
$('grid').onscroll = () => { const s = topMonth(); if (s && document.activeElement !== $('monthPick')) $('monthPick').value = s.dataset.month; };

function sync() {
  if (importing) return;
  if (!Sync.clientId()) return setStatus('이 기기에만 저장 중');
  if (!Sync.token()) { $('syncBtn').textContent = '구글 연결'; return setStatus('동기화하려면 연결하세요'); }
  if (syncing) { again = true; return syncing; }
  $('syncBtn').textContent = '동기화';
  setStatus('동기화 중…');
  syncing = Sync.syncAll(msg => setStatus(msg))
    .then(async () => {
      setStatus('동기화 완료 ' + new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }));
      await renderCalendar();
      if (!draft) await renderPanel();
    })
    .catch(e => setStatus('동기화 실패: ' + e.message))
    .finally(() => { syncing = null; if (again) { again = false; sync(); } });
  return syncing;
}

$('syncBtn').onclick = async () => {
  if (!Sync.clientId()) return $('settings').showModal();
  try { if (!Sync.token()) await Sync.signIn(); await sync(); }
  catch (e) { setStatus('연결 실패: ' + e.message); }
};

$('menuBtn').onclick = () => { $('clientId').value = Sync.clientId(); $('settings').showModal(); };
$('closeSettings').onclick = () => $('settings').close();
$('settings').onclose = () => {
  const v = $('clientId').value.trim();
  if (v && v !== window.DIARY_CONFIG.clientId) localStorage.setItem('clientId', v);
  else localStorage.removeItem('clientId');
  if (Sync.clientId()) Sync.loadGoogle().catch(() => {});
  sync();
  renderAgenda();
};
$('disconnectBtn').onclick = () => { Sync.disconnect(); $('settings').close(); };
$('viewer').onclick = () => $('viewer').close();

// 검색: 제목·본문에서 띄어 쓴 낱말이 모두 들어 있는 일기를 최근 것부터 보여줌
const SEARCH_LIMIT = 300;
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let searchSeq = 0, searchTimer;

// 찾은 낱말을 <mark>로 감싼 노드들 (innerHTML을 쓰지 않아 일기 내용이 코드로 해석되지 않음)
function highlight(str, re) {
  return str.split(re).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const m = document.createElement('mark'); m.textContent = part; return m;
  });
}

function snippet(text, re) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = re ? flat.search(new RegExp(re.source, 'i')) : -1;
  const start = Math.max(0, at - 30);
  const cut = flat.slice(start, start + 120);
  return (start > 0 ? '…' : '') + cut + (start + 120 < flat.length ? '…' : '');
}

function resultNode(e, re) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'result';
  const date = document.createElement('span'); date.className = 'rdate';
  if (e.memo) date.textContent = (e.pinned ? '📌 ' : '') + '메모 · ' + dayText(e.updatedAt) + ' 수정';
  else {
    const [y, m, d] = e.date.split('-').map(Number);
    date.textContent = new Date(y, m - 1, d).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  }
  date.textContent += (e.photos.length ? ` · 사진 ${e.photos.length}` : '') + (e.files?.length ? ` · 파일 ${e.files.length}` : '');
  b.append(date);
  if (e.title) { const t = document.createElement('strong'); t.append(...(re ? highlight(e.title, re) : [e.title])); b.append(t); }
  const s = document.createElement('span'); s.className = 'snip';
  const snip = snippet(e.text, re);
  s.append(...(re ? highlight(snip, re) : [snip]));
  b.append(s);
  b.onclick = async () => {
    if (!leaveOk()) return;
    draft = null;
    $('search').close();
    if (e.memo) { if (view !== 'memo') await setView('memo'); await openMemo(e.id); }
    else await goDate(e.date);
  };
  const li = document.createElement('li'); li.append(b);
  return li;
}

async function runSearch() {
  const seq = ++searchSeq;
  const words = $('q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const photoOnly = $('qPhoto').checked;
  if (!words.length && !photoOnly) { $('qInfo').textContent = ''; $('results').replaceChildren(); return; }
  // 메모를 먼저(최근 고친 순), 그다음 일기(최근 날짜 순)
  const memos = (await DB.all('memos')).map(m => ({ ...m, memo: true })).sort((a, b) => b.updatedAt - a.updatedAt);
  const entries = (await DB.all('entries')).sort((a, b) => b.date.localeCompare(a.date));
  if (seq !== searchSeq) return;
  const hits = [...memos, ...entries].filter(e => !e.deleted && (!photoOnly || e.photos.length) &&
    words.every(w => [e.title, e.text, ...(e.files || []).map(f => f.name)].join('\n').toLowerCase().includes(w)));
  const re = words.length ? new RegExp(`(${words.map(escapeRe).join('|')})`, 'gi') : null;
  $('qInfo').textContent = !hits.length ? '찾는 일기나 메모가 없어요.'
    : `${hits.length}건` + (hits.length > SEARCH_LIMIT ? ` (최근 ${SEARCH_LIMIT}건만 보여요)` : '');
  $('results').replaceChildren(...hits.slice(0, SEARCH_LIMIT).map(e => resultNode(e, re)));
  $('results').scrollTop = 0;
}

$('searchBtn').onclick = () => { $('search').showModal(); $('q').select(); runSearch(); };
$('closeSearch').onclick = () => $('search').close();
$('search').onclick = e => {  // 창 바깥(어두운 부분)을 누르면 닫기
  const r = $('search').getBoundingClientRect();
  if (e.target === $('search') && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) $('search').close();
};
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 200); };
$('qPhoto').onchange = runSearch;

const toDataUrl = blob => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });

$('exportBtn').onclick = async () => {
  const entries = (await DB.all('entries')).filter(e => !e.deleted);
  const memos = (await DB.all('memos')).filter(e => !e.deleted);
  const photos = {};
  let missing = 0;
  for (const id of new Set([...entries, ...memos].flatMap(e => e.photos))) {
    const blob = await Sync.photo(id).catch(() => null);
    if (blob) photos[id] = await toDataUrl(blob); else missing++;
  }
  const files = {};
  for (const f of new Map([...entries, ...memos].flatMap(e => e.files || []).map(f => [f.id, f])).values()) {
    const blob = await Sync.file(f.id, f.type).catch(() => null);
    if (blob) files[f.id] = await toDataUrl(blob); else missing++;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ entries, memos, photos, files })], { type: 'application/json' }));
  a.download = `diary-backup-${key(new Date())}.json`;
  a.click();
  if (missing) alert(`사진 ${missing}장은 이 기기에 없어 백업에서 빠졌어요. 구글에 연결한 뒤 다시 내보내 주세요.`);
};

async function importFile(file) {
  const data = JSON.parse(await file.text());
  for (const [id, url] of Object.entries(data.files || {})) {  // 예전 백업에는 첨부 파일이 없음
    if (url.startsWith('data:')) await DB.put('files', { id, blob: await (await fetch(url)).blob() });
  }
  for (const [id, url] of Object.entries(data.photos)) {
    if (!url.startsWith('data:image/')) continue;
    await DB.put('photos', { id, blob: await (await fetch(url)).blob() });
  }
  for (const e of data.entries) {
    const prev = await DB.get('entries', e.date);
    const incoming = { date: e.date, title: e.title, text: e.text, photos: e.photos, files: e.files || [], deleted: false, updatedAt: e.updatedAt };
    const merged = prev && !prev.deleted ? Sync.merge(prev, incoming) : incoming;
    await DB.put('entries', { ...merged, updatedAt: Date.now(), hash: prev?.hash, dirty: true });
  }
  const memos = data.memos || [];  // 예전 백업 파일에는 메모가 없음
  for (const m of memos) {
    const prev = await DB.get('memos', m.id);
    const incoming = { id: m.id, title: m.title, text: m.text, photos: m.photos, files: m.files || [], pinned: !!m.pinned,
      createdAt: m.createdAt, deleted: false, updatedAt: m.updatedAt };
    const merged = prev && !prev.deleted ? Sync.merge(prev, incoming) : incoming;
    await DB.put('memos', { ...merged, updatedAt: Date.now(), hash: prev?.hash, dirty: true });
  }
  return { entries: data.entries.length, memos: memos.length };
}

// 여러 백업 파일을 골라도 한 개씩 차례로 읽음 (큰 파일을 한꺼번에 메모리에 올리지 않도록)
$('importInput').onchange = async ev => {
  const files = [...ev.target.files].sort((a, b) => a.name.localeCompare(b.name));
  ev.target.value = '';
  if (!files.length) return;
  importing = true;
  $('settings').close();
  let count = 0, memoCount = 0;
  const failed = [];
  for (const [i, file] of files.entries()) {
    setStatus(`가져오는 중 ${i + 1}/${files.length}: ${file.name}`);
    try { const n = await importFile(file); count += n.entries; memoCount += n.memos; }
    catch (e) { failed.push(`${file.name} (${e.message})`); }
  }
  importing = false;
  navigator.storage?.persist?.();
  await renderCalendar(); await renderPanel();
  alert(`일기 ${count}건` + (memoCount ? `, 메모 ${memoCount}건` : '') + `을 가져왔어요.` + (failed.length ? `\n\n읽지 못한 파일:\n${failed.join('\n')}` : ''));
  sync();
};

addEventListener('beforeunload', e => { if (isDirtyDraft() || importing) e.preventDefault(); });
// 자동 재연결: 연결이 시간이 지나 끊겼으면, 화면을 누를 때 동의 화면 없이 다시 연결
// (구글 창은 사용자가 무언가를 누를 때만 띄울 수 있음. 실패하면 10분 동안은 다시 시도하지 않음)
let reconnecting = false, quietFailedAt = 0;
document.addEventListener('click', e => {
  if (reconnecting || !Sync.clientId() || !Sync.expired() || !navigator.onLine) return;
  if (Date.now() - quietFailedAt < 10 * 60 * 1000) return;
  if (e.target.closest('#syncBtn, #agendaMsg button, #disconnectBtn')) return;  // 직접 연결하는 버튼
  reconnecting = true;
  setStatus('구글에 다시 연결하는 중…');
  Sync.signIn(true)
    .then(() => { agendaCache.clear(); sync(); renderAgenda(); })
    .catch(() => { quietFailedAt = Date.now(); sync(); })
    .finally(() => { reconnecting = false; });
}, true);

addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (Sync.clientId()) Sync.loadGoogle().catch(() => {});
applyView();
home = pcLike() && !narrow();  // PC는 대시보드로 시작
renderCalendar().then(() => showMonth(selected.slice(0, 7))).then(renderPanel).then(sync);
