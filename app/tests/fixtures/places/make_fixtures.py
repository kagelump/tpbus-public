"""Rebuilds the places fixtures from a tpbus-geodata checkout and the downloaded release files.

    python3 make_fixtures.py <tpbus-geodata checkout> <dir with v2-20261211 files, .tar undone from .br>

Needs osm.LIE.addresses.tar, osm.LIE.pois.tar and osm.TW.admin.tar. The expected decodes come from the reference decoder
(scripts/addrpack.py), so the TypeScript reader is checked against it. Data: © OpenStreetMap contributors (ODbL).
"""

import io
import json
import sys
import tarfile
from pathlib import Path

here = Path(__file__).parent
geodata, release = Path(sys.argv[1]), Path(sys.argv[2])
sys.path.insert(0, str(geodata / 'scripts'))
import addrpack  # noqa: E402


def member(tar: Path, name: str) -> bytes:
    with tarfile.open(tar) as t:
        return t.extractfile(name).read()


def write_tar(path: Path, files: dict[str, bytes]) -> None:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w', format=tarfile.USTAR_FORMAT) as t:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    path.write_bytes(buf.getvalue())


def expected(blob: bytes) -> dict:
    header, doors = addrpack.decode(blob)
    return {'header': header, 'doors': [list(d) for d in doors]}


# 1. A real county file (Lienchiang, the smallest), as released.
lie = release / 'osm.LIE.addresses.tar'
(here / 'osm.LIE.addresses.tar').write_bytes(lie.read_bytes())
(here / 'osm.LIE.addresses.json').write_text(json.dumps(expected(member(lie, 'addresses.bin')), ensure_ascii=False) + '\n')

# 2. A synthetic file with every case: prefixes, subs, both parities, full-width digits, dashes, duplicates, irregular numbers.
streets = ['臺北市\t中正區\t重慶南路一段', '臺北市\t中正區\t重慶南路一段10巷', '新北市\t板橋區\t文化路一段']
doors = [
    (0, '122號', 2504000, 12151200),
    (0, '120', 2504010, 12151190),
    (0, '124', 2504030, 12151170),
    (0, '110', 2503900, 12151290),
    (0, '1', 2503800, 12151400),
    (0, '5', 2503850, 12151350),
    (0, '5之2', 2503851, 12151349),
    (0, '5-1', 2503852, 12151348),
    (0, '５號之３', 2503853, 12151347),
    (0, '臨7', 2503860, 12151340),
    (0, '建9之1', 2503870, 12151330),
    (0, '122', 2509999, 12159999),  # duplicate identity: the first point is kept
    (1, '2', 2504100, 12151100),
    (1, '76;78', 2504110, 12151090),
    (2, '188', 2501400, 12146300),
    (2, '200', 2501500, 12146400),
    (2, '65之10之1號', 2501300, 12146200),
]
blob, _ = addrpack.encode(doors, len(streets), {'layer': 'osm', 'region': 'TPE'})
write_tar(here / 'synthetic.addresses.tar', {'streets.tsv': ('\n'.join(streets) + '\n').encode(), 'addresses.bin': blob})
(here / 'synthetic.addresses.json').write_text(json.dumps(expected(blob), ensure_ascii=False) + '\n')

# 2b. The same street from a county's own data (the gov layer): 116 exists here, and 122 has another point.
gov_streets = ['臺北市\t中正區\t重慶南路一段']
gov_doors = [(0, '116', 2503970, 12151225), (0, '122', 2504002, 12151203), (0, '110', 2503901, 12151291)]
blob, _ = addrpack.encode(gov_doors, len(gov_streets), {'layer': 'gov', 'region': 'TPE'})
write_tar(here / 'synthetic-gov.addresses.tar', {'streets.tsv': ('\n'.join(gov_streets) + '\n').encode(), 'addresses.bin': blob})

# 2c. One street name in two counties and both layers: 中正路 in 彰化縣員林市 (listed first), and in 新北市板橋區 and
# 新莊區, where the county's own data also has 板橋's. 100 is exact in 員林, 新莊 and the gov 板橋, and only estimated in the OSM 板橋.
amb_streets = {
    ('osm', 'CHA'): ['彰化縣\t員林市\t中正路'],
    ('osm', 'NWT'): ['新北市\t板橋區\t中正路', '新北市\t新莊區\t中正路'],
    ('gov', 'NWT'): ['新北市\t板橋區\t中正路'],
}
amb_doors = {
    ('osm', 'CHA'): [(0, '98', 2395790, 12057390), (0, '100', 2395800, 12057400), (0, '102', 2395810, 12057410)],
    ('osm', 'NWT'): [
        (0, '90', 2501420, 12146710),
        (0, '110', 2501440, 12146730),
        (1, '100', 2503600, 12144300),
        (1, '102', 2503610, 12144310),
    ],
    ('gov', 'NWT'): [(0, '100', 2501431, 12146721), (0, '90', 2501421, 12146711)],
}
for (layer, region), names in amb_streets.items():
    blob, _ = addrpack.encode(amb_doors[(layer, region)], len(names), {'layer': layer, 'region': region})
    write_tar(
        here / f'ambiguous.{layer}.{region}.addresses.tar', {'streets.tsv': ('\n'.join(names) + '\n').encode(), 'addresses.bin': blob}
    )

# 3. 40 POIs of Lienchiang (the first 30, and 10 with both Chinese and English aliases), with all categories.
pois = release / 'osm.LIE.pois.tar'
every = member(pois, 'pois.tsv').decode().splitlines(keepends=True)
both = [line for line in every[30:] if line.split('\t')[7] and line.split('\t')[8].strip()]
lines = every[:30] + both[:10]
write_tar(here / 'osm.LIE.pois.tar', {'cats.tsv': member(pois, 'cats.tsv'), 'pois.tsv': ''.join(lines).encode()})

# 4. Taipei and Keelung with their districts (no villages), and those outlines.
admin = release / 'osm.TW.admin.tar'
rows = member(admin, 'gazetteer.tsv').decode().splitlines()
counties = {r.split('\t')[0] for r in rows if r.split('\t')[2] in ('TPE', 'KEE')}
keep = [r for r in rows if r.split('\t')[0] in counties or (r.split('\t')[3] in counties and r.split('\t')[1] != '9')]
ids = {r.split('\t')[0] for r in keep}
out, on = [], False
for line in member(admin, 'polygons-100m.txt').decode().splitlines():
    if line.startswith('#'):
        on = line[1:] in ids
    if on:
        out.append(line)
write_tar(
    here / 'osm.admin.tar',
    {'gazetteer.tsv': ('\n'.join(keep) + '\n').encode(), 'polygons-100m.txt': ('\n'.join(out) + '\n').encode()},
)
