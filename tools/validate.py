"""Check the production kit's packaged data and referenced assets."""
import json
import re
import unicodedata
import wave
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree

KIT = Path(__file__).resolve().parent.parent


def load(name):
    return json.loads((KIT / 'data' / name).read_text(encoding='utf-8'))


def normalize(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text)).strip()


def asset_exists(path):
    assert not Path(path).is_absolute() and '..' not in Path(path).parts, path
    assert (KIT / path).is_file(), path


def main():
    data = load('questions.json')
    questions = data['questions']
    categories = load('categories.json')
    sources = load('sources.json')
    credits = load('image-credits.json')
    ranks = load('ranks.json')
    assert data['schemaVersion'] == 1 and data['dataVersion']
    assert len(questions) == 2000
    assert Counter(q['category'] for q in questions) == {
        group['name']: group['targetCount'] for group in categories
    }
    assert Counter(q['difficulty'] for q in questions) == {1: 400, 2: 700, 3: 600, 4: 300}
    geography = [q for q in questions if q['category'] == '地名・都道府県']
    assert Counter(q['subcategory'] for q in geography) == {
        '九州の地名': 250, '九州以外の有名地名': 80, 'ナンバープレート': 70
    }
    assert Counter(q['prefecture'] for q in geography if q['subcategory'] == '九州の地名') == {
        '福岡県': 40, '佐賀県': 25, '長崎県': 30, '熊本県': 40,
        '大分県': 35, '宮崎県': 45, '鹿児島県': 35
    }
    assert Counter(q['subcategory'] for q in questions if q['category'] == '鉄道・交通') == {
        '九州の鉄道・交通': 35, '九州以外の鉄道・交通': 15
    }
    assert len(set(q['id'] for q in questions)) == len(questions)
    assert len(set(q['factKey'] for q in questions)) == len(questions)
    prompts = set()
    used = set()
    required = set()
    for question in questions:
        ident = question['id']
        assert re.fullmatch(r'[a-z0-9-]+', ident)
        for k in ('question', 'speechText', 'explanation', 'sourceLocator'):
            assert isinstance(question[k], str) and question[k].strip(), (ident, k)
        assert question['sourceIds'] and set(question['sourceIds']) <= sources.keys(), ident
        required.update(question['sourceIds'])
        options = question['options']
        assert len(options) == 4 and {x['id'] for x in options} == set('abcd'), ident
        assert len({normalize(o['text']) for o in options}) == 4, ident
        assert all(o['text'].strip() and o['speechText'].strip() for o in options), ident
        assert len([o for o in options if o['id'] == question['correctOptionId']]) == 1, ident
        image = question['image']
        assert question['type'] == ('image' if image else 'text'), ident
        key = (normalize(question['question']), image['path'] if image else None)
        assert key not in prompts, (ident, key)
        prompts.add(key)
        if image:
            path = image['path']
            asset_exists(path)
            assert path in credits and image['sourceId'] == credits[path]['sourceId'], ident
            assert image['sourceId'] in sources and image['alt'].strip(), ident
            assert set(image) == {'path', 'alt', 'sourceId'}, ident
            used.add(path)
    actual_images = {p.relative_to(KIT).as_posix() for p in (KIT / 'assets' / 'questions').rglob('*') if p.is_file()}
    assert used == credits.keys() == actual_images
    for path, item in credits.items():
        assert path == item['path']
        assert item['sourceId'] in sources
        for field in ('subject', 'author', 'sourceUrl', 'license', 'licenseUrl', 'credit', 'modifications'):
            assert item[field].strip(), (path, field)
        if not item['licenseUrl'].startswith('http'):
            asset_exists(item['licenseUrl'])
    for key, value in sources.items():
        assert key == value['id'] and value['url'].startswith('https://'), key
    assert [r['requiredUniqueCorrect'] for r in ranks] == [0, 50, 150, 300, 500, 800, 1200, 1600, 2000]
    for rank in ranks:
        asset_exists(rank['icon'])
    for svg in (KIT / 'assets').rglob('*.svg'):
        ElementTree.parse(svg)
    sounds = list((KIT / 'assets' / 'sounds').glob('*.wav'))
    assert len(sounds) == 6
    for file in sounds:
        with wave.open(str(file), 'rb') as sound:
            assert sound.getnchannels() == 1 and sound.getsampwidth() == 2
            assert 0 < sound.getnframes() < sound.getframerate()
    assert len(list((KIT / 'mockups').glob('*.png'))) == 7
    print(f'{len(questions)} questions, {len(used)} question images, {len(sources)} source entries')
    print('All structural checks passed.')


if __name__ == '__main__':
    main()
