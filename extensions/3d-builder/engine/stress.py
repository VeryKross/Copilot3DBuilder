"""Linear static stress estimate for one part, using the Gmsh and CalculiX that ship with FreeCAD."""
import os
import subprocess
import sys
import tempfile

import FreeCAD
import numpy as np

from edits import face_at

V = FreeCAD.Vector
G = 9.81
MAX_NODES = 110_000

# Typical values for printed parts. strength is across the layers, the weak direction. MPa.
MATERIALS = {
    "PLA": {"stiffness": 2400, "poisson": 0.35, "strength": 30},
    "PETG": {"stiffness": 1700, "poisson": 0.38, "strength": 23},
    "ABS": {"stiffness": 2000, "poisson": 0.37, "strength": 26},
    "ASA": {"stiffness": 2200, "poisson": 0.37, "strength": 28},
    "TPU": {"stiffness": 25, "poisson": 0.45, "strength": 20},
    "Wood": {"stiffness": 9000, "poisson": 0.35, "strength": 30},
}


def tool(name):
    folder = os.path.dirname(os.path.abspath(sys.executable))
    for candidate in (name + ".exe", name):
        path = os.path.join(folder, candidate)
        if os.path.exists(path):
            return path
    raise ValueError(f"This FreeCAD doesn't include {name}, which stress tests need")


def run(args, cwd, timeout):
    env = {**os.environ, "OMP_NUM_THREADS": str(max(1, (os.cpu_count() or 2) - 1))}
    flags = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    done = subprocess.run(args, cwd=cwd, env=env, timeout=timeout, capture_output=True, text=True, errors="replace", **flags)
    return done.stdout + done.stderr


def analyse(part, held, pushed, kg, direction):
    if not held or not pushed:
        raise ValueError("Choose at least one held face and one pushed face")
    shape, faces = part.shape, part.shape.Faces
    index = {f.hashCode(): i + 1 for i, f in enumerate(faces)}
    held_ids = sorted({index[face_at(shape, *_point(h)).hashCode()] for h in held})
    push_ids = sorted({index[face_at(shape, *_point(h)).hashCode()] for h in pushed})
    if set(held_ids) & set(push_ids):
        raise ValueError("The same face can't be both held and pushed")
    pull = np.array(direction, float)
    if not np.linalg.norm(pull):
        raise ValueError("The load needs a direction")
    force = pull / np.linalg.norm(pull) * kg * G

    material = MATERIALS.get(part.material, MATERIALS["PLA"])
    thickness = 2 * shape.Volume / shape.Area
    diagonal = shape.BoundBox.DiagonalLength
    size = max(min(diagonal / 12, thickness * 1.5), diagonal / 90)
    with tempfile.TemporaryDirectory(prefix="3db-stress-") as folder:
        for _ in range(4):
            nodes, tets, groups = mesh(shape, held_ids, push_ids, size, folder)
            if len(nodes) <= MAX_NODES:
                break
            size *= 1.4
        for ids, tris in ((held_ids, groups["held"]), (push_ids, groups["pushed"])):
            check_faces(faces, ids, nodes, tris)
        disp, stress = solve(nodes, tets, groups, force, material, folder)

    # Stress spikes without limit right at a clamped or loaded edge, so read the peak just outside them.
    edge = np.zeros(len(nodes), bool)
    edge[np.unique(np.concatenate([groups["held"].ravel(), groups["pushed"].ravel()]))] = True
    used = np.zeros(len(nodes), bool)
    used[tets.ravel()] = True
    inside = np.where(used & ~edge)[0]
    top = inside[np.argmax(stress[inside])]
    peak = float(stress[top])
    skin = surface(tets)
    keep, tri = np.unique(skin, return_inverse=True)
    return {
        "nodes": nodes[keep], "tris": tri.reshape(-1), "disp": disp[keep], "stress": stress[keep],
        "peak": peak, "peakAt": nodes[top].tolist(), "bend": float(np.linalg.norm(disp, axis=1).max()),
        "strength": material["strength"], "factor": material["strength"] / max(peak, 1e-9),
        "elements": len(tets), "flexible": part.material == "TPU",
    }


def _point(h):
    return (h["point"], h.get("normal")) if isinstance(h, dict) else (h, None)


def mesh(shape, held, pushed, size, folder):
    shape.exportBrep(os.path.join(folder, "part.brep"))
    groups = "".join(f'Physical Surface("{n}") = {{{", ".join(map(str, ids))}}};\n'
                     for n, ids in (("held", held), ("pushed", pushed)))
    with open(os.path.join(folder, "part.geo"), "w") as f:
        f.write('SetFactory("OpenCASCADE");\nMerge "part.brep";\n'
                f"Mesh.MeshSizeMax = {size};\nMesh.MeshSizeMin = {size / 5};\nMesh.MeshSizeFromCurvature = 10;\n"
                "Mesh.ElementOrder = 2;\nMesh.HighOrderOptimize = 1;\nMesh.SaveAll = 0;\n"
                f'{groups}Physical Volume("body") = {{1}};\n')
    log = run([tool("gmsh"), "part.geo", "-3", "-format", "inp", "-o", "mesh.inp"], folder, 240)
    path = os.path.join(folder, "mesh.inp")
    if not os.path.exists(path):
        raise ValueError(f"This shape couldn't be meshed for a stress test. {log.strip().splitlines()[-1:]}")

    nodes, tris, tets, sets = {}, {}, [], {}
    mode, name = None, None
    with open(path) as f:
        for line in f:
            if line.startswith("*"):
                head = line.upper()
                name = line.split("ELSET=")[-1].split(",")[0].strip() if "ELSET=" in head else None
                mode = "node" if head.startswith("*NODE") else "tri" if "CPS6" in head else \
                    "tet" if "C3D10" in head else "set" if head.startswith("*ELSET") else None
                continue
            v = [x for x in line.replace(" ", "").strip().split(",") if x]
            if mode == "node":
                nodes[int(v[0])] = [float(x) for x in v[1:4]]
            elif mode == "tri":
                tris[int(v[0])] = [int(x) for x in v[1:7]]
            elif mode == "tet":
                row = [int(x) for x in v]
                while len(row) < 11:
                    row += [int(x) for x in next(f).replace(" ", "").strip().split(",") if x]
                tets.append(row[1:11])
            elif mode == "set":
                sets.setdefault(name, []).extend(int(x) for x in v)
    if not tets:
        raise ValueError("This shape couldn't be filled with elements for a stress test")
    order = {tag: i for i, tag in enumerate(nodes)}
    renumber = np.vectorize(order.__getitem__)
    faces = {n: renumber(np.array([tris[e] for e in sets.get(n, []) if e in tris])) for n in ("held", "pushed")}
    return np.array(list(nodes.values())), renumber(np.array(tets)), faces


def check_faces(faces, ids, nodes, tris):
    """Guard against Gmsh numbering faces differently from FreeCAD."""
    a, b, c = (nodes[tris[:, k]] for k in range(3))
    got = np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() / 2
    want = sum(faces[i - 1].Area for i in ids)
    if abs(got - want) > want * 0.1:
        raise ValueError("The chosen faces couldn't be matched on the stress mesh")


def solve(nodes, tets, groups, force, material, folder):
    load = np.zeros((len(nodes), 3))
    t = groups["pushed"]
    a, b, c = (nodes[t[:, k]] for k in range(3))
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1) / 2
    for k in (3, 4, 5):  # an even push on a 6-node triangle acts at its edge midpoints
        np.add.at(load, t[:, k], (area / area.sum() / 3)[:, None] * force)
    fixed = np.unique(groups["held"]) + 1
    with open(os.path.join(folder, "job.inp"), "w") as f:
        f.write("*NODE, NSET=ALL\n")
        f.writelines(f"{i},{x:.9g},{y:.9g},{z:.9g}\n" for i, (x, y, z) in enumerate(nodes, 1))
        f.write("*ELEMENT, TYPE=C3D10, ELSET=BODY\n")
        f.writelines(f"{i},{','.join(map(str, row + 1))}\n" for i, row in enumerate(tets, 1))
        f.write("*NSET, NSET=HELD\n")
        f.writelines(f"{n},\n" for n in fixed)
        f.write(f"*MATERIAL, NAME=M\n*ELASTIC\n{material['stiffness']},{material['poisson']}\n"
                "*SOLID SECTION, ELSET=BODY, MATERIAL=M\n*STEP\n*STATIC\n*BOUNDARY\nHELD,1,3\n*CLOAD\n")
        for i in np.where(np.abs(load).sum(1) > 0)[0]:
            f.writelines(f"{i + 1},{k + 1},{load[i, k]:.9g}\n" for k in range(3) if load[i, k])
        f.write("*NODE FILE\nU\n*EL FILE\nS\n*END STEP\n")
    log = run([tool("ccx"), "job"], folder, 600)
    result = os.path.join(folder, "job.frd")
    values = read_frd(result, len(nodes)) if os.path.exists(result) else {}
    if "DISP" not in values or "STRESS" not in values:
        raise ValueError(f"The stress solver gave no answer. {' '.join(log.strip().splitlines()[-2:])}")
    s = values["STRESS"]
    xx, yy, zz, xy, yz, zx = s.T
    mises = np.sqrt(((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) / 2 + 3 * (xy ** 2 + yz ** 2 + zx ** 2))
    return values["DISP"][:, :3], mises


def read_frd(path, count):
    out, block, width = {}, None, 0
    with open(path) as f:
        for line in f:
            tag = line[:5]
            if tag == " -4  ":
                name = line[5:13].strip()
                block, width = name, {"DISP": 3, "STRESS": 6}.get(name, 0)
                if width:
                    out[name] = np.zeros((count, width))
            elif line.startswith(" -3"):
                block = None
            elif line.startswith(" -1") and block and width:
                out[block][int(line[3:13]) - 1] = [float(line[13 + 12 * k:25 + 12 * k]) for k in range(width)]
    return out


def surface(tets):
    """Outer triangles, each quadratic face split into four."""
    corners = [(0, 2, 1, 6, 5, 4), (0, 1, 3, 4, 8, 7), (1, 2, 3, 5, 9, 8), (0, 3, 2, 7, 9, 6)]
    faces = np.concatenate([tets[:, list(c)] for c in corners])
    key = np.sort(faces[:, :3], axis=1)
    _, first, count = np.unique(key, axis=0, return_index=True, return_counts=True)
    a, b, c, ab, bc, ca = faces[first[count == 1]].T
    return np.stack([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], axis=1).reshape(-1, 3)
