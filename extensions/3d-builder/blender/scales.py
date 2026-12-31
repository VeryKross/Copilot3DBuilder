"""Overlapping scales for a sculpt: where each one goes, so that rows stay even over a whole creature, and its shape. Sculpt.scales in kit.py uses this."""
import math

import numpy as np
import openvdb as vdb
from mathutils.kdtree import KDTree

ROW = 0.56             # how far apart rows are, for scales 1 wide


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


def slopes(a, step, i):
    """Which way is out at these grid points."""
    x, y, z = np.clip(i, 1, np.array(a.shape) - 2).T
    return unit(np.stack([a[x + 1, y, z] - a[x - 1, y, z], a[x, y + 1, z] - a[x, y - 1, z], a[x, y, z + 1] - a[x, y, z - 1]], 1).astype(float) / step)


def follow(paths):
    """Asks which way the scales lie at a point, from lines through the body: each point goes with the lines it's nearest, for how thick they are."""
    from kit import curve
    lines = [curve(p, 48) for p in paths]
    way = np.vstack([unit(np.gradient(c[:, :3], axis=0)) for c in lines])
    thick = np.concatenate([np.maximum(c[:, 3], 0.1) if c.shape[1] > 3 else np.full(len(c), 10.0) for c in lines])
    c = np.vstack([c[:, :3] for c in lines])

    def ask(x, y, z):
        p, out = np.stack([x, y, z], 1), np.empty((len(x), 3))
        for i in range(0, len(p), 50_000):
            d = np.sqrt(((p[i:i + 50_000, None] - c[None]) ** 2).sum(-1)) / thick
            out[i:i + 50_000] = np.exp(-7 * (d - d.min(1, keepdims=True))) @ way
        return out.T
    return ask


def net(a, low, step, gap):
    """Points spread evenly over the surface, which way is out at each, and pairs of neighbours."""
    k = max(1, round(gap / step))
    small = a.copy()
    for axis in range(3):                                   # blurred first, so a coarse net doesn't jump between small forms
        q = np.moveaxis(small, axis, 0)
        for _ in range(k):
            q[1:-1] = (q[:-2] + 2 * q[1:-1] + q[2:]) / 4
    edge = 3 * step * k
    grid = vdb.FloatGrid(edge)
    grid.copyFromArray(np.clip(small[::k, ::k, ::k], -edge, edge).copy())
    p, q = grid.convertToQuads(0.0)
    p, q = p.astype(float), q.astype(int)
    pairs = np.sort(np.vstack([q[:, [0, 1]], q[:, [1, 2]], q[:, [2, 3]], q[:, [3, 0]], q[:, [0, 2]], q[:, [1, 3]]]), axis=1)
    return p * step * k + low, slopes(small, step, np.round(p * k).astype(int)), np.unique(pairs[pairs[:, 0] != pairs[:, 1]], axis=0)


def neighbours(pairs, count, most=8):
    """Each point's neighbours as rows of a table, filled up with the point itself."""
    both = np.vstack([pairs, pairs[:, ::-1]])
    both = both[np.argsort(both[:, 0], kind="stable")]
    slot = np.arange(len(both)) - np.searchsorted(both[:, 0], np.arange(count))[both[:, 0]]
    out, ok = np.repeat(np.arange(count)[:, None], most, 1), slot < most
    out[both[ok, 0], slot[ok]] = both[ok, 1]
    return out


def nearest_step(d, t, b, w):
    """The step from one scale to another, in staggered rows, that comes closest to d."""
    x, y, long = (d * t).sum(1), (d * b).sum(1), 2 * ROW * w
    x0, y0 = np.round(x / long) * long, np.round(y / w) * w
    x1, y1 = (np.floor(x / long) + 0.5) * long, (np.floor(y / w) + 0.5) * w
    near = (x - x0) ** 2 + (y - y0) ** 2 <= (x - x1) ** 2 + (y - y1) ** 2
    return t * np.where(near, x0, x1)[:, None] + b * np.where(near, y0, y1)[:, None]


def lay(p, n, pairs, way, w, rng):
    """For each point, the middle of the scale it belongs to. Neighbours agree on that from coarse to fine, so rows run on across the whole body."""
    levels, gap = [(p, n, way, w, pairs, None)], 1.6 * np.median(np.linalg.norm(p[pairs[:, 0]] - p[pairs[:, 1]], axis=1))
    while len(levels[-1][0]) > 300 and len(levels) < 10:
        q, m, f, k, e, _ = levels[-1]
        gap *= 1.7
        facing = np.abs(m).argmax(1)
        _, up = np.unique(np.c_[np.floor(q / gap), facing * 2 + (m[np.arange(len(m)), facing] > 0)].astype(int), axis=0, return_inverse=True)
        up = up.reshape(-1)
        size = np.bincount(up)[:, None]

        def mean(v):
            return np.stack([np.bincount(up, c) for c in v.T], 1) / size
        levels[-1] = q, m, f, k, e, up
        e = np.unique(np.sort(up[e], axis=1), axis=0)
        levels.append((mean(q), unit(mean(m)), mean(f), mean(k[:, None])[:, 0], e[e[:, 0] != e[:, 1]], None))
    o = None
    for q, m, f, k, e, up in reversed(levels):
        t = unit(f - m * (f * m).sum(1, keepdims=True))
        b, near = np.cross(m, t), neighbours(e, len(q))
        o = q + t * rng.uniform(-1, 1, (len(q), 1)) + b * rng.uniform(-1, 1, (len(q), 1)) if o is None else o[up]
        for _ in range(30 if len(q) < 5000 else 14):
            for i in np.array_split(rng.permutation(len(q)), 4):
                now, weight = o[i], np.zeros((len(i), 1))
                for j in near[i].T:
                    middle = (q[i] + q[j]) / 2
                    theirs = o[j] + nearest_step(middle - o[j], t[j], b[j], k[j])
                    mine = now + nearest_step(theirs - now, t[i], b[i], k[i])
                    use = ((j != i) & ((m[i] * m[j]).sum(1) > 0.3))[:, None]
                    now = np.where(use, (mine * weight + theirs) / (weight + 1), now)
                    weight += use
                    now = now - m[i] * ((now - q[i]) * m[i]).sum(1, keepdims=True)
                o[i] = now + nearest_step(q[i] - now, t[i], b[i], k[i])
    return o, t


def gather(o, t, n, w):
    """One scale for each middle that several points agreed on, as (middle, tip's direction, out, width)."""
    tree = KDTree(len(o))
    for i, q in enumerate(o.tolist()):
        tree.insert(q, i)
    tree.balance()
    free, out = np.ones(len(o), bool), []
    votes = np.array([len(tree.find_range(q, 0.22 * k)) for q, k in zip(o.tolist(), w.tolist())])
    for i in np.argsort(-votes, kind="stable"):
        if free[i] and votes[i] > 1:
            near = np.array([j for _, j, _ in tree.find_range(o[i], 0.52 * w[i])])
            fresh = near[free[near]]
            free[near] = False
            out.append((o[fresh].mean(0), unit(t[fresh].mean(0)), unit(n[fresh].mean(0)), w[i]))
    return out


def cover(s, lie, width, raised, where, keel, seed):
    """How far to raise a Sculpt at each point of its grid, to cover it in scales."""
    def asked(what, p, fill=None):
        v = what(*p.T) if callable(what) else what
        return np.broadcast_to(np.asarray(fill if v is None else v, float), len(p)).copy()

    def height(p, w):
        return asked(raised, p, np.clip(0.2 * w, 0.4, 1.2)) * np.clip(asked(where, p, 1), 0, 1)
    if callable(lie):
        way = lie
    elif np.ndim(lie[0]) == 0:
        way = lambda x, y, z: np.broadcast_to(np.asarray(lie, float)[:, None], (3, len(x)))      # noqa: E731
    else:
        way = follow(lie if np.ndim(lie[0][0]) else [lie])
    skin = np.argwhere(np.abs(s.a) < s.step)
    skin = skin[::max(1, len(skin) // 50_000)] * s.step + s.low
    if not len(skin):
        raise ValueError("Add the body before its scales")
    w = asked(width, skin)
    w = w[height(skin, w) > 0.02]
    if not len(w):
        raise ValueError("There's nowhere for the scales to go: where, or raised, is 0 all over")
    small = float(np.percentile(w, 5))
    if small < 5 * s.step:
        raise ValueError(f"Scales {small:.1f} mm wide need a finer sculpt: a detail of {small / 6:.2f} or less")

    p, n, pairs = net(s.a, s.low, s.step, small * 0.27)
    w = asked(width, p)
    o, t = lay(p, n, pairs, np.stack(np.broadcast_arrays(*way(*p.T)), 1).astype(float), w, np.random.default_rng(seed))
    on = height(p, w) > 0.02
    placed = gather(o[on], t[on], n[on], w[on])
    high = height(np.array([q[0] for q in placed]).reshape(-1, 3), np.array([q[3] for q in placed]))
    up = np.zeros(s.a.shape, np.float32)
    for (middle, t, n, w), h in zip(placed, high.tolist()):
        if h < 0.03:
            continue
        t = unit(t - n * (t @ n))
        low, top = s._window(middle - 0.95 * w, middle + 0.95 * w)
        if (top - low < 3).any():
            continue
        here = tuple(slice(i, j) for i, j in zip(low, top))
        near = [g - np.float32(c) for g, c in zip(s._grid(low, top), middle)]
        along, across, out = (sum(g * np.float32(c) for g, c in zip(near, d)) / np.float32(w) for d in (t, np.cross(n, t), n))
        u = (along + ROW * 0.95) / (ROW * 1.95)             # 0 at the hidden root, 1 at the tip
        half = 0.53 * np.sqrt(np.clip(1 - np.clip((u - 0.42) / 0.58, 0, 1) ** 2.1, 0, 1))      # rounded, and a little pointed
        rim = np.clip((half - np.abs(across)) * w / (1.7 * s.step), 0, 1) * (u > 0) * (np.abs(out) * w < 1.6)
        rim = rim * rim * (3 - 2 * rim)
        faces = sum(np.gradient(s.a[here], axis=k) * np.float32(c) for k, c in enumerate(n)) > 0        # not the far side of something thin
        rise = 0.12 + 0.62 * np.clip(u, 0, 1) + 0.26 * (1 - (across / 0.53) ** 2) + keel * np.exp(-(across / 0.075) ** 2) * np.clip(1.15 - u, 0, 1)
        np.maximum(up[here], (rise * rim * faces * h).astype(np.float32), out=up[here])
    return up
