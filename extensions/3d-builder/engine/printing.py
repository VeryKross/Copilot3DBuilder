"""How parts print: what needs supports, how they share a bed, and the files a slicer reads. It only knows triangles, so it suits either program."""
import math
import re
import zipfile
from xml.sax.saxutils import escape, quoteattr

import numpy as np

import shapes

OVERHANG_DEG = 45
MIN_OVERHANG = 40      # mm² of a patch that hangs free; less than this droops harmlessly
MAX_BRIDGE = 10        # flat ceilings no wider than this between two walls do too
MIN_START = 0.05       # mm; lower starts than this vanish into one layer
LEVEL_DEG = 30         # undersides closer to level than this can't be printed as a slope
MAX_ARM = 8            # mm; longer level arms droop before they reach anything
PLATE_GAP = 6
PLATE_MARGIN = 8
ZONE_GAP = 2            # space left around areas the printer can't print on


# ---------- what needs supports ----------

def normals_of(tris):
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    length = np.linalg.norm(n, axis=1)
    keep = length > 1e-9
    return tris[keep], n[keep] / length[keep, None], length[keep] / 2


def thinnest_wall(tris, rays=1500):
    """Smallest straight-through thickness between roughly parallel faces."""
    tris, n, area = normals_of(tris)
    pick = np.argsort(-area)[:rays]
    origin, direction = tris[pick].mean(axis=1), -n[pick]
    e1, e2 = tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]
    best = np.inf
    for k in range(0, len(pick), 100):
        o, d = origin[k:k + 100, None], direction[k:k + 100, None]
        h = np.cross(d, e2[None])
        a = (e1[None] * h).sum(-1)
        with np.errstate(divide="ignore", invalid="ignore"):
            f = 1 / a
            s = o - tris[None, :, 0]
            u = f * (s * h).sum(-1)
            q = np.cross(s, e1[None])
            v = f * (d * q).sum(-1)
            t = f * (e2[None] * q).sum(-1)
            opposite = (d * n[None]).sum(-1) > 0.95
            hit = (np.abs(a) > 1e-12) & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-3) & opposite
        best = min(best, float(np.where(hit, t, np.inf).min()))
    return None if math.isinf(best) else best


def overhang_area(skins, solid):
    """Steep underside in mm², leaving out patches that hardly matter. skins has the triangles of each surface, and solid all of them."""
    found, sizes, slopes = [], [], []
    walls = {}
    for tris in skins:
        t, n, area = normals_of(tris)
        steep = n[:, 2] < -math.sin(math.radians(OVERHANG_DEG)) - 0.02
        on_bed = t[:, :, 2].max(axis=1) < 0.05
        hanging = steep & ~on_bed
        if not hanging.any():
            continue
        if (n[hanging][:, 2] < -0.999).all():     # a flat ceiling, which may be a bridge
            h = round(float(t[hanging][:, :, 2].mean()) - 0.15, 3)   # just below it
            if h not in walls:
                walls[h] = outline_at(solid, h)
            spots, each = sample(t[hanging])
            area = area * float(each[~bridged(spots, walls[h])].sum() / each.sum())
        found.append(t[hanging])
        sizes.append(area[hanging])
        slopes.append(-n[hanging][:, 2])
    if not found:
        return 0.0
    size, slope = np.concatenate(sizes), np.concatenate(slopes)
    # The layers below hold up a 45 degree slope, so only what reaches out past one hangs free.
    free = size * (slope - np.sqrt(np.clip(1 - slope ** 2, 0, None)))
    level = size * (slope > math.cos(math.radians(LEVEL_DEG)))
    # A patch can run over many faces, as on an STL.
    return sum(float(size[p].sum()) for p in patches(np.concatenate(found)) if max(free[p].sum(), level[p].sum()) > MIN_OVERHANG)


def patches(tris):
    """Which triangles join up, as a list of index arrays."""
    pts, at = np.unique(tris.reshape(-1, 3).round(4), axis=0, return_inverse=True)
    f = at.reshape(-1, 3)
    find, join = groups(len(pts))
    for a, b, c in f.tolist():
        join(a, b)
        join(b, c)
    out = {}
    for i, a in enumerate(f[:, 0].tolist()):
        out.setdefault(find(a), []).append(i)
    return [np.array(p) for p in out.values()]


def welded(tris):
    """Triangles as shared points and indices, without any that have collapsed."""
    pts, at = np.unique(tris.reshape(-1, 3).round(4), axis=0, return_inverse=True)
    f = at.reshape(-1, 3)
    return pts, f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 2] != f[:, 0])]


def groups(n):
    """Union-find over n items: find(a), and join(a, b) which makes b's group take in a's."""
    parent = list(range(n))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def join(a, b):
        parent[find(a)] = find(b)
    return find, join


def mid_air_starts(tris):
    """Places where printing would begin with nothing underneath, as [(x, y, z)].

    Fills the shape from the bed up. Every low point starts a new pool; one that begins above
    the bed with solid above it has nothing to rest on until it meets another pool.
    """
    pts, f = welded(tris)
    t, z = pts[f], pts[:, 2]
    facing = np.zeros(len(pts))
    for i in range(3):
        np.add.at(facing, f[:, i], np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])[:, 2])
    rank = np.empty(len(pts), int)
    rank[np.argsort(z, kind="stable")] = np.arange(len(pts))
    edges = np.unique(np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1), axis=0)
    upper = np.where(rank[edges[:, 0]] > rank[edges[:, 1]], edges[:, 0], edges[:, 1])
    lower = edges.sum(axis=1) - upper
    order = np.argsort(rank[upper], kind="stable")
    find, join = groups(len(pts))
    out = []
    for hi, lo in zip(upper[order].tolist(), lower[order].tolist()):
        a, b = find(hi), find(lo)
        if a == b:
            continue
        if rank[a] < rank[b]:
            a, b = b, a                                    # a is the pool that started higher
        if z[hi] - z[a] > MIN_START and z[a] - z.min() > MIN_START and facing[a] < 0:
            out.append(tuple(pts[a].round(1).tolist()))
        join(a, b)
    return out


def level_arms(tris):
    """Long, nearly level undersides that climb from one end to the other, as [(length, (x, y, z))].

    Flat ceilings and the tops of round holes don't climb along their length, so they're left to
    overhang_area, which knows about bridges.
    """
    tris, n, _ = normals_of(tris)
    level = (n[:, 2] < -math.cos(math.radians(LEVEL_DEG))) & (tris[:, :, 2].max(axis=1) - tris[:, :, 2].min() > MIN_START)
    tris, out = tris[level], []
    for patch in patches(tris):
        p = np.unique(tris[patch].reshape(-1, 3).round(4), axis=0)
        flat = p[:, :2] - p[:, :2].mean(axis=0)
        along = flat @ np.linalg.eigh(flat.T @ flat)[1][:, 1]
        length = float(np.ptp(along))
        near, far = along < along.min() + length / 4, along > along.max() - length / 4
        climb = abs(float(p[near, 2].mean() - p[far, 2].mean()))
        if length >= MAX_ARM and climb > length * 0.05:
            out.append((round(length, 1), tuple(p.mean(axis=0).round(1).tolist())))
    return sorted(out, reverse=True)


def outline_at(tris, h):
    """Where a mesh crosses height h, as 2D line segments."""
    d = tris[:, :, 2] - h
    d = np.where(d == 0, 1e-9, d)
    keep = (d.min(axis=1) < 0) & (d.max(axis=1) > 0)
    t, d = tris[keep], d[keep]
    ends, crossed = [], []
    for i, j in ((0, 1), (1, 2), (2, 0)):
        with np.errstate(divide="ignore", invalid="ignore"):
            k = (d[:, i] / (d[:, i] - d[:, j]))[:, None]
            ends.append(t[:, i, :2] + (t[:, j, :2] - t[:, i, :2]) * k)
        crossed.append(d[:, i] * d[:, j] < 0)
    return np.stack(ends, axis=1)[np.stack(crossed, axis=1)].reshape(-1, 2, 2)


def sample(tris):
    """Split triangles until they're small, and return each one's centre and area."""
    limit = min(max(math.sqrt(normals_of(tris)[2].sum()) / 10, 1.5), 10)
    while np.linalg.norm(tris - np.roll(tris, 1, axis=1), axis=2).max() > limit:
        a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
        ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
        tris = np.concatenate([np.stack(q, axis=1) for q in ((a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca))])
    tris, _, area = normals_of(tris)
    return tris.mean(axis=1)[:, :2], area


def bridged(spots, walls):
    """Which spots have a wall on two opposite sides, close enough together to bridge between."""
    ok = np.zeros(len(spots), bool)
    if not len(walls):
        return ok
    along = walls[:, 1] - walls[:, 0]
    for start in range(0, len(spots), 500):
        gap = walls[None, :, 0] - spots[start:start + 500, None]
        for angle in np.arange(8) * math.pi / 8:
            u = np.array([math.cos(angle), math.sin(angle)])
            with np.errstate(divide="ignore", invalid="ignore"):
                cross = u[0] * along[:, 1] - u[1] * along[:, 0]
                far = (gap[..., 0] * along[:, 1] - gap[..., 1] * along[:, 0]) / cross
                at = (gap[..., 0] * u[1] - gap[..., 1] * u[0]) / cross
                hit = (np.abs(cross) > 1e-9) & (at >= 0) & (at <= 1)
            ahead = np.where(hit & (far > 0), far, np.inf).min(axis=1)
            behind = np.where(hit & (far < 0), -far, np.inf).min(axis=1)
            ok[start:start + 500] |= ahead + behind <= MAX_BRIDGE
    return ok


# ---------- plates ----------

def plates(design, bed, spools=None, split=False, avoid=(), reach=None, tower=None):
    """Pack printed parts onto as few beds as needed.

    spools  part id -> filament and colour; with split, different ones never share a bed
    avoid   [x0, y0, x1, y1] areas of the bed the printer can't use
    reach   furthest X every nozzle can get to, for the purge tower
    tower   what decides the purge tower's size, or None for Bambu Studio's
    Returns [([(part, x, y, turned), ...], tower), ...], where tower is None or where it stands, [x, y].
    """
    spools = spools or {}
    printed = [p for p in design.parts if p.make == "print"]
    if not printed:
        return []
    groups = {}
    for part in printed:
        groups.setdefault(spools.get(part.id) if split else None, []).append(part)
    return [plate for group in groups.values() for plate in pack(group, bed, avoid, spools, reach or bed[0], tower)]


def pack(parts, bed, avoid, spools, reach, tower=None):
    """Fill beds a few different ways and keep the one that needs the fewest."""
    boxes = {p.id: shapes.print_placement(p)[1] for p in parts}
    sizes = {id: box[:2] for id, box in boxes.items()}
    spot = tower_spot(len({spools.get(p.id) for p in parts}), bed, reach, tower, max(b[2] for b in boxes.values()))
    zone, stand = spot or (None, None)
    orders = (lambda p: sizes[p.id][0] * sizes[p.id][1], lambda p: max(sizes[p.id]))
    tries = [fill_beds(sorted(parts, key=o, reverse=True), sizes, bed, avoid, spools, zone, by_depth, hold)
             for o in orders for by_depth in (True, False) for hold in ((False, True) if zone else (False,))]
    return [(placed, stand if zone else None) for placed, zone in min(tries, key=len)]


def tower_spot(count, bed, reach, tower, height):
    """The back right corner to keep clear when filaments share a plate, and where in it the tower stands."""
    if count < 2 or (tower and not tower["used"]):
        return None
    x, y = reach - PLATE_MARGIN, bed[1] - PLATE_MARGIN
    if not tower:
        side = 28 + 4 * (count - 1)     # measured in Bambu Studio: 24 mm across for 2 filaments, 44 mm for 8
        return [x - side, y - side, x, y], [x - side + 2, y - side + 4]
    purged = tower["swap"] * (count - 1)
    # Tall towers are made deeper so they don't topple: 20 mm at 100 mm tall, 40 mm at 250 mm, and so on.
    steady = 5 + height * 0.16 if height < 100 else 20 + (height - 100) * 0.14 if height < 250 else min(60, 40 + (height - 250) * 0.2)
    if tower["rib"]:     # a square with a diagonal rib through each corner
        thick, extra = tower["rib"]
        w = d = max(math.sqrt(purged) + thick / math.sqrt(2), steady / math.sqrt(2)) + (thick + extra) / math.sqrt(2) + 3
    else:
        w, d = tower["width"], max(purged / tower["width"], steady) + 3
    foot = 2 * height * math.tan(math.radians(tower["cone"] / 2))      # a cone's base can be wider than the tower itself
    brim = (min(8, height * 0.08) if tower["brim"] < 0 else tower["brim"]) + 2
    grow = tower.get("grow", 1)
    zone_w, zone_d = (max(side, foot) * grow + 2 * brim for side in (w, d))
    return [x - zone_w, y - zone_d, x, y], [x - zone_w + brim + max(0, foot - w) / 2, y - zone_d + brim + max(0, foot - d) / 2]


def fill_beds(parts, sizes, bed, avoid, spools, tower, by_depth, hold):
    """A bed only loses the tower's corner once it holds a second filament.

    hold keeps the corner free from the start, which can let more filaments share a bed.
    """
    clear = [*avoid, tower] if tower else avoid
    beds = []
    for part in parts:
        w, d = sizes[part.id]
        spool = spools.get(part.id)
        for placed in beds:
            mixed = any(spools.get(i[0].id) != spool for i in placed)
            if mixed and tower and any(blocks(i, tower) for i in placed):
                continue
            spot = find_spot(w, d, placed, bed, clear if mixed or hold else avoid, by_depth)
            if spot:
                break
        else:
            placed = []
            beds.append(placed)
            # Too big for the bed: centre it anyway, and let the checks say so.
            spot = (hold and find_spot(w, d, placed, bed, clear, by_depth)) or \
                find_spot(w, d, placed, bed, avoid, by_depth) or \
                ((bed[0] - w) / 2, (bed[1] - d) / 2, w, d, False)
        placed.append((part, *spot))
    out = []
    for placed in beds:
        mixed = len({spools.get(i[0].id) for i in placed}) > 1
        out.append((centre(placed, bed, clear if mixed else avoid), tower if mixed else None))
    return out


def blocks(item, zone):
    _, x, y, w, d, _ = item
    return touching(x, y, w, d, zone[0], zone[1], zone[2] - zone[0], zone[3] - zone[1], ZONE_GAP)


def find_spot(w, d, placed, bed, avoid, by_depth):
    """The snuggest free corner for a part, as (x, y, width, depth, turned), or None."""
    m = PLATE_MARGIN
    corners = [(m, m)]
    for _, _, x1, y1 in avoid:
        corners += [(max(m, x1 + ZONE_GAP), m), (m, max(m, y1 + ZONE_GAP))]
    for _, x, y, pw, pd, _ in placed:
        right, back = x + pw + PLATE_GAP, y + pd + PLATE_GAP
        corners += [(right, y), (x, back), (right, m), (m, back)]
    best = None
    for turned in (False, True):
        a, b = (d, w) if turned else (w, d)
        for x, y in corners:
            if not usable(x, y, a, b, bed, avoid):
                continue
            if any(touching(x, y, a, b, px, py, pw, pd, PLATE_GAP) for _, px, py, pw, pd, _ in placed):
                continue
            score = (y + b, x + a) if by_depth else (x + a, y + b)
            if best is None or score < best[0]:
                best = score, (x, y, a, b, turned)
    return best and best[1]


def touching(x, y, w, d, px, py, pw, pd, gap):
    gap -= 1e-6
    return x < px + pw + gap and px < x + w + gap and y < py + pd + gap and py < y + d + gap


def usable(x, y, w, d, bed, avoid):
    m = PLATE_MARGIN - 1e-6
    return (x >= m and y >= m and x + w <= bed[0] - m and y + d <= bed[1] - m
            and not any(blocks((None, x, y, w, d, None), zone) for zone in avoid))


def centre(placed, bed, avoid):
    """Slide everything to the middle of the bed, as far as the unusable areas allow."""
    dx = (bed[0] - min(i[1] for i in placed) - max(i[1] + i[3] for i in placed)) / 2
    dy = (bed[1] - min(i[2] for i in placed) - max(i[2] + i[4] for i in placed)) / 2
    for mx, my in ((dx, dy), (dx, 0), (0, dy), (0, 0)):
        if all(usable(x + mx, y + my, w, d, bed, avoid) for _, x, y, w, d, _ in placed):
            break
    return [(part, x + mx, y + my, turned) for part, x, y, _, _, turned in placed]


# ---------- files ----------

def write_3mf(path, entries, title):
    """entries: [(name, color, material, (points, triangles))]"""
    res, items = [], []
    for i, (name, color, material, (pts, tris)) in enumerate(entries):
        mid, oid = i * 2 + 1, i * 2 + 2
        res.append(f'<basematerials id="{mid}"><base name={quoteattr(material)} '
                   f'displaycolor="{color.upper()}FF"/></basematerials>')
        verts = "".join(f'<vertex x="{x:.5f}" y="{y:.5f}" z="{z:.5f}"/>' for x, y, z in pts.tolist())
        faces = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris.tolist())
        res.append(f'<object id="{oid}" name={quoteattr(name)} type="model" pid="{mid}" pindex="0">'
                   f'<mesh><vertices>{verts}</vertices><triangles>{faces}</triangles></mesh></object>')
        items.append(f'<item objectid="{oid}"/>')
    head = '<?xml version="1.0" encoding="UTF-8"?>\n'
    model = (f'{head}<model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
             f'<metadata name="Title">{escape(title)}</metadata>'
             f'<resources>{"".join(res)}</resources><build>{"".join(items)}</build></model>')
    package = "http://schemas.openxmlformats.org/package/2006"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml",
                   f'{head}<Types xmlns="{package}/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
                   '</Types>')
        z.writestr("_rels/.rels",
                   f'{head}<Relationships xmlns="{package}/relationships">'
                   '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
                   'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        z.writestr("3D/3dmodel.model", model)


def write_stl(path, points, tris):
    corners = points[tris].astype("<f4")
    way = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    out = np.zeros(len(tris), dtype=[("way", "<f4", 3), ("corners", "<f4", (3, 3)), ("extra", "<u2")])
    out["way"] = way / np.maximum(np.linalg.norm(way, axis=1), 1e-12)[:, None]
    out["corners"] = corners
    with open(path, "wb") as f:
        f.write(b"3D Builder".ljust(80) + np.uint32(len(tris)).tobytes() + out.tobytes())


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "part"
