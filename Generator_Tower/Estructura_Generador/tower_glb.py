"""Deterministic single-mesh glTF 2.0 binary export. No external libraries."""
import json
import math
import struct
from collections import defaultdict

from structure_engine import corner_normals


def write_glb(mesh, path):
    positions = mesh['vertices']
    normals, ids = corner_normals(mesh)
    # Signed distance from a face tangent plane to adjacent edges.
    # Only inward corners darken. Evaluate before UV and normal splits.
    neighbors = defaultdict(set)
    for face in mesh['faces']:
        for a, b in zip(face, face[1:] + face[:1]):
            neighbors[a].add(b)
            neighbors[b].add(a)

    def ambient(i, n):
        shade = 0
        for j in neighbors[i]:
            edge = [b-a for a,b in zip(positions[i], positions[j])]
            length = math.hypot(*edge)
            if length:
                shade = max(shade, sum(a*b for a,b in zip(edge,n))/length * min(1, length/0.15))
        return (1 - 0.24 * shade,) * 3

    views, accessors, materials, primitives = [], [], [], []
    buffer = bytearray()

    def emit(rows, indices=False, bounds=False):
        size = len(rows[0])
        fmt = struct.Struct('<' + ('I' if indices else 'f') * size)
        start = len(buffer)
        for row in rows:
            buffer.extend(fmt.pack(*row))
        accessor = dict(bufferView=len(views), componentType=5125 if indices else 5126,
                        count=len(rows), type={1:'SCALAR',2:'VEC2',3:'VEC3'}[size])
        if bounds:
            accessor.update(min=list(map(min,zip(*rows))), max=list(map(max,zip(*rows))))
        views.append(dict(buffer=0, byteOffset=start, byteLength=len(buffer)-start,
                          target=34963 if indices else 34962))
        accessors.append(accessor)
        return len(accessors)-1

    for name in sorted(set(mesh['materials'])):
        pool, vertices, ns, uv, colors, indices = {}, [], [], [], [], []
        for fi, face in enumerate(mesh['faces']):
            if mesh['materials'][fi] != name:
                continue
            corners = []
            tint = mesh['tonos'][fi] if mesh.get('tonos') and mesh['tonos'][fi] else (1, 1, 1)   # optional colour per face (Biblioteca_Modular)
            for k, i in enumerate(face):
                ni, tex = ids[fi][k], mesh['uv'][fi][k]
                key = (i, ni, *tex, *tint)
                if key not in pool:
                    pool[key] = len(vertices)
                    vertices.append(positions[i])
                    ns.append(normals[ni])
                    uv.append((tex[0], 1-tex[1]))
                    colors.append(tuple(a * b for a, b in zip(ambient(i, normals[ni]), tint)))
                corners.append(pool[key])
            for k in range(1,len(face)-1):
                indices.extend([(corners[0],), (corners[k],), (corners[k+1],)])
        attributes = dict(POSITION=emit(vertices,bounds=True), NORMAL=emit(ns),
                          TEXCOORD_0=emit(uv), COLOR_0=emit(colors))
        primitives.append(dict(attributes=attributes, indices=emit(indices,True), material=len(materials)))
        materials.append(dict(name=name, pbrMetallicRoughness=dict(metallicFactor=0,roughnessFactor=1)))
    doc = dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0)],
               meshes=[dict(primitives=primitives)], materials=materials, accessors=accessors,
               bufferViews=views, buffers=[dict(byteLength=len(buffer))])
    meta = json.dumps(doc,separators=(',',':')).encode()
    meta += b' ' * (-len(meta) % 4)
    path.write_bytes(struct.pack('<4sIIII', b'glTF',2,28+len(meta)+len(buffer),len(meta),0x4e4f534a)
                     + meta + struct.pack('<II',len(buffer),0x004e4942) + buffer)
