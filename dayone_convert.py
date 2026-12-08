"""Day One JSON 내보내기(zip) → 일기장 앱 백업 파일.

사용법:  python dayone_convert.py "내보낸파일.zip" 2026-12-01 2026-12-31
날짜는 일기를 쓴 지역의 시간 기준이며 시작일과 끝일을 모두 포함합니다.
Pillow 필요 (pip install pillow)
"""
import base64, io, json, re, sys, zipfile
from datetime import datetime, timedelta, timezone
from PIL import Image, ImageOps

MOMENT = re.compile(r'!\[[^\]]*\]\(dayone-moment:/*(?:[a-zA-Z]+/)?([0-9A-Fa-f]+)\)')


def local_time(entry):
    utc = datetime.fromisoformat(entry['creationDate'].replace('Z', '+00:00'))
    try:
        from zoneinfo import ZoneInfo
        return utc.astimezone(ZoneInfo(entry.get('timeZone') or 'Asia/Seoul'))
    except Exception:  # 시간대 정보가 없는 PC에서는 한국 시간
        return utc.astimezone(timezone(timedelta(hours=9)))


def clean(text):
    text = MOMENT.sub('', text)
    text = re.sub(r'\\([\\`*_{}\[\]()#+\-.!>~|])', r'\1', text)  # Day One의 \. \- 표시 제거
    return re.sub(r'\n{3,}', '\n\n', text).strip()


def shrink(raw):
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert('RGB')
    img.thumbnail((1600, 1600))
    out = io.BytesIO()
    img.save(out, 'JPEG', quality=85)  # 위치정보 등 EXIF는 저장하지 않음
    return 'data:image/jpeg;base64,' + base64.b64encode(out.getvalue()).decode()


def main(path, start, end):
    z = zipfile.ZipFile(path)
    names = set(z.namelist())
    picked = []
    for name in names:
        if name.endswith('.json') and '/' not in name:
            for e in json.loads(z.read(name)).get('entries', []):
                t = local_time(e)
                if start <= t.date().isoformat() <= end:
                    picked.append((t, e))
    picked.sort(key=lambda x: x[0])

    days, photos, missing, skipped = {}, {}, 0, 0
    for t, e in picked:
        raw = e.get('text', '')
        order = [m.upper() for m in MOMENT.findall(raw)]  # 글에 나온 순서 = 사진 순서
        items = sorted(e.get('photos', []), key=lambda p: (
            order.index(p['identifier'].upper()) if p.get('identifier', '').upper() in order else len(order),
            p.get('orderInEntry', 0)))
        ids = []
        for p in items:
            file = f"photos/{p.get('md5')}.{p.get('type')}"
            pid = 'dayone-' + p.get('identifier', p.get('md5', ''))
            try:
                if file not in names:
                    raise FileNotFoundError(file)
                photos[pid] = shrink(z.read(file))
                ids.append(pid)
            except Exception:
                missing += 1
        skipped += sum(len(e.get(k, [])) for k in ('videos', 'audios', 'pdfAttachments'))

        text, title = clean(raw), ''
        first, _, rest = text.partition('\n')
        if first.startswith('#'):
            title, text = first.lstrip('#').strip()[:100], rest.strip()
        date = t.date().isoformat()
        if date not in days:
            days[date] = {'date': date, 'title': title, 'text': text, 'photos': ids,
                          'updatedAt': int(t.timestamp() * 1000)}
        else:  # 하루에 여러 건이면 시간 표시를 붙여 하나로 합침
            d = days[date]
            part = '\n'.join(x for x in (title, text) if x)
            d['text'] = f"{d['text']}\n\n----- {t:%H:%M} -----\n{part}".strip()
            d['title'] = d['title'] or title
            d['photos'] += ids

    out = f'diary-backup-dayone-{start}_{end}.json'
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'entries': list(days.values()), 'photos': photos}, f, ensure_ascii=False)
    print(f'원본 {len(picked)}건 → 날짜 {len(days)}일, 사진 {len(photos)}장 (실패 {missing}), 제외한 동영상·음성·PDF {skipped}개')
    for d in days.values():
        print(' ', d['date'], f"글 {len(d['text'])}자, 사진 {len(d['photos'])}장")
    print('만든 파일:', out)


if __name__ == '__main__':
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
