#!/usr/bin/env python3
"""Materiales de roca y madera de la biblioteca, hechos en Blender: nodos procedurales con controles, y las texturas que se hornean de ellos.
Todo parte de un mapa de altura esculpido (cantos comidos, desconchones, grietas, poros, veta); la normal, la oclusion y la suciedad de los huecos
salen de esa misma altura.

uso (Python normal: busca Blender y se relanza dentro):
  python materiales/materiales.py crear     crea materiales.blend. No pisa uno que ya exista, salvo con --rehacer
  python materiales/materiales.py hornear   lee materiales.blend y escribe texturas/ (color, normal, ORM y altura). Admite nombres: hornear wood.
                                            --borrador: a media resolucion, para probar deprisa
  python materiales/materiales.py vista     renderiza piezas reales con las texturas horneadas en vista/
  python materiales/materiales.py godot DIR copia texturas, shader y un material .tres por cada una en DIR/assets/materials (DIR contiene project.godot)

Para mejorar un material: abrir materiales.blend, mover los controles del nodo Roca o Madera, guardar y volver a hornear.
La variable de entorno BLENDER indica otro ejecutable.
"""
import glob
import importlib.util
import json
import math
import os
import random
import shutil
import subprocess
import sys
from pathlib import Path

AQUI = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location('aspecto', AQUI.parent / 'kit' / 'aspecto.py')
aspecto = importlib.util.module_from_spec(_spec)                 # el reparto del atlas de piedras y de las laminas de madera
_spec.loader.exec_module(aspecto)
try:
    import bpy
except ImportError:
    bpy = None

BLEND = AQUI / 'materiales.blend'
TEXTURAS = AQUI / 'texturas'
KIT = AQUI.parent / 'out'

C = lambda h: tuple(((int(h[i:i + 2], 16) / 255 + 0.055) / 1.055) ** 2.4 for i in (0, 2, 4)) + (1.0,)     # color sRGB en hexadecimal -> lineal

# Controles de cada grupo: (nombre, valor, minimo, maximo) o (nombre, color)
CONTROLES = {
    'Roca': [('Color claro', C('a39a86')), ('Color oscuro', C('5f5a4f')), ('Color fresco', C('b9a98a')), ('Color óxido', C('8a5a33')), ('Color costra', C('262521')),
             ('Color liquen', C('a5a88f')), ('Color musgo', C('363f1d')),
             ('Desgaste', 0.75, 0, 1), ('Desconchado', 0.5, 0, 1), ('Grietas', 0.5, 0, 1), ('Poros', 0.7, 0, 1), ('Estratos', 0.6, 0, 1), ('Labra', 0.0, 0, 1),
             ('Relieve', 1.0, 0, 3), ('Óxido', 0.3, 0, 1), ('Costra', 0.7, 0, 1), ('Líquenes', 0.6, 0, 1), ('Musgo', 0.25, 0, 1), ('Suciedad', 0.6, 0, 1), ('Rugosidad', 0.9, 0, 1)],
    'Madera': [('Color claro', C('8a6a49')), ('Color oscuro', C('3b2616')), ('Color gris', C('8d877c')), ('Color podrido', C('1d130c')), ('Color musgo', C('3a4320')),
               ('Envejecido', 0.75, 0, 1), ('Veta', 1.0, 0, 1), ('Nudos', 0.9, 0, 1), ('Fendas', 0.8, 0, 1), ('Podredumbre', 0.4, 0, 1), ('Clavos', 1.0, 0, 1),
               ('Musgo', 0.35, 0, 1), ('Suciedad', 0.6, 0, 1), ('Relieve', 1.0, 0, 3), ('Rugosidad', 0.85, 0, 1)],
}
# nombre: (grupo, metros que cubre (u, v), pixeles por metro, controles que cambian). Los nombres son los materiales de las mallas.
VARIANTES = {
    'sillar': ('Roca', aspecto.ATLAS, 1024, {}),
    'masonry_wall': ('Roca', (2.0, 2.0), 1024, {}),
    'cut_stone': ('Roca', (2.0, 2.0), 1024, {'Color claro': C('989487'), 'Desconchado': 0.35, 'Grietas': 0.3, 'Poros': 0.4, 'Estratos': 0.25, 'Labra': 0.35, 'Musgo': 0.2}),
    'fracture': ('Roca', (2.0, 2.0), 512, {'Color claro': C('b3a182'), 'Color oscuro': C('7a6a50'), 'Desconchado': 1.0, 'Costra': 0.15, 'Líquenes': 0.1, 'Musgo': 0.1, 'Relieve': 1.5}),
    'water_moss': ('Roca', (2.0, 2.0), 512, {'Musgo': 0.95, 'Costra': 0.9, 'Suciedad': 0.9}),
    'wood': ('Madera', aspecto.MADERA, 1024, {}),
}


def buscar_blender():
    if os.environ.get('BLENDER'):
        return os.environ['BLENDER']
    hallados = glob.glob(r'C:\Program Files\Blender Foundation\Blender *\blender.exe') + glob.glob('/Applications/Blender.app/Contents/MacOS/Blender')
    if hallados:
        return max(hallados, key=lambda p: [int(x) for x in ''.join(c if c.isdigit() else ' ' for c in p).split()])
    return 'blender'


# ------------------------------------------------------------------ nodos: `V` envuelve una salida y permite escribir la formula tal cual
class V:
    def __init__(self, g, s):
        self.g, self.s = g, s

    def _m(self, op, *o):
        return self.g.math(op, self, *o)

    __add__ = __radd__ = lambda a, b: a._m('ADD', b)
    __mul__ = __rmul__ = lambda a, b: a._m('MULTIPLY', b)
    __sub__ = lambda a, b: a._m('SUBTRACT', b)
    __rsub__ = lambda a, b: a.g.math('SUBTRACT', b, a)
    __truediv__ = lambda a, b: a._m('DIVIDE', b)
    __pow__ = lambda a, b: a._m('POWER', b)

    def fn(self, op, *o):
        return self._m(op, *o)

    def sat(self):
        return self._m('MAXIMUM', 0.0)._m('MINIMUM', 1.0)

    def paso(self, a, b):
        """Transicion suave de 0 (en a) a 1 (en b); a > b la invierte."""
        t = ((self - a) / (b - a)).sat()
        return t * t * (3.0 - 2.0 * t)


class Grafo:
    def __init__(self, tree):
        self.t, self.n = tree, 0

    def nodo(self, tipo, **props):
        n = self.t.nodes.new('ShaderNode' + tipo)
        n.location = (220 * (self.n // 6), -190 * (self.n % 6))
        self.n += 1
        for k, v in props.items():
            setattr(n, k, v)
        return n

    def pon(self, entrada, valor):
        if isinstance(valor, V):
            self.t.links.new(valor.s, entrada)
        else:
            entrada.default_value = valor

    def math(self, op, *args):
        n = self.nodo('Math', operation=op)
        for i, a in enumerate(args):
            self.pon(n.inputs[i], a)
        return V(self, n.outputs[0])

    def ruido(self, p, escala, detalle=4.0, rugosidad=0.5, color=False):
        n = self.nodo('TexNoise', noise_dimensions='4D')
        for k, v in (('Vector', p[0]), ('W', p[1]), ('Scale', escala), ('Detail', detalle), ('Roughness', rugosidad)):
            self.pon(n.inputs[k], v)
        return V(self, n.outputs['Color' if color else 'Factor'])

    def celdas(self, p, escala, tipo='F1'):
        """-> (distancia, azar por celda). La distancia va en unidades de celda (1 / escala metros)."""
        n = self.nodo('TexVoronoi', voronoi_dimensions='4D', feature=tipo)
        for k, v in (('Vector', p[0]), ('W', p[1]), ('Scale', escala)):
            self.pon(n.inputs[k], v)
        if tipo == 'DISTANCE_TO_EDGE':
            return V(self, n.outputs['Distance']), None
        sep = self.nodo('SeparateColor')
        self.t.links.new(n.outputs['Color'], sep.inputs[0])
        return V(self, n.outputs['Distance']), V(self, sep.outputs[0])

    def atributo(self, nombre):
        n = self.nodo('Attribute', attribute_name=nombre)
        return V(self, next(o for o in n.outputs if o.type == 'VALUE' and o.name in ('Factor', 'Fac')))

    def vec(self, x, y, z):
        n = self.nodo('CombineXYZ')
        for i, a in enumerate((x, y, z)):
            self.pon(n.inputs[i], a)
        return V(self, n.outputs[0])

    def mueve(self, v, d, k):
        """v + (d - 0,5) * k, con d un color de ruido."""
        a = self.nodo('VectorMath', operation='SUBTRACT'); self.pon(a.inputs[0], d); a.inputs[1].default_value = (0.5,) * 3
        b = self.nodo('VectorMath', operation='SCALE'); self.t.links.new(a.outputs[0], b.inputs[0]); self.pon(b.inputs['Scale'], k)
        c = self.nodo('VectorMath', operation='ADD'); self.pon(c.inputs[0], v); self.t.links.new(b.outputs[0], c.inputs[1])
        return V(self, c.outputs[0])

    def mezcla(self, f, a, b, modo='MIX'):
        n = self.nodo('Mix', data_type='RGBA', blend_type=modo, clamp_factor=True)
        ent = [i for i in n.inputs if i.enabled]
        for i, v in zip(ent, (f, a, b)):
            self.pon(i, v)
        return V(self, next(o for o in n.outputs if o.enabled))

    def angulos(self, uv, metros):
        """Fracciones de textura (u, v) en 0..1 y sus angulos. Recorrer la textura es dar una vuelta: todo lo que sale de aqui se repite sin costura."""
        s = self.nodo('SeparateXYZ'); self.pon(s.inputs[0], uv)
        u, v = V(self, s.outputs[0]) / metros[0], V(self, s.outputs[1]) / metros[1]
        return u, v, u * math.tau, v * math.tau

    def toro(self, au, av, ru, rv):
        """Punto 4D (vector, w) de un toro plano de radios ru y rv: con radio = metros / 2 pi las distancias son metros, sin deformacion."""
        return self.vec(au.fn('COSINE') * ru, au.fn('SINE') * ru, av.fn('COSINE') * rv), av.fn('SINE') * rv


# Entradas de geometria de cada grupo; las conecta material_procedural(). P = punto del toro: isotropo, estirado a lo ancho (H) y a lo alto (V)
ENTRADAS = {
    'Roca': [('P', None), ('W', 0.0), ('P horizontal', None), ('W horizontal', 0.0), ('P vertical', None), ('W vertical', 0.0),
             ('Borde', 1.0), ('Alto', 0.0), ('Rotura', 0.2), ('Musgo local', 0.0), ('Tono local', 0.5), ('Sin marcas', 0.0)],
    'Madera': [('UV', None)],
}


def nuevo_grupo(nombre):
    t = bpy.data.node_groups.new(nombre, 'ShaderNodeTree')
    t.use_fake_user = True
    for k, v in ENTRADAS[nombre]:
        s = t.interface.new_socket(k, in_out='INPUT', socket_type='NodeSocketVector' if v is None else 'NodeSocketFloat')
        if v is not None:
            s.default_value = v
        s.hide_value = True
    for c in CONTROLES[nombre]:
        color = isinstance(c[1], tuple)
        s = t.interface.new_socket(c[0], in_out='INPUT', socket_type='NodeSocketColor' if color else 'NodeSocketFloat')
        s.default_value = c[1]
        if not color:
            s.min_value, s.max_value = c[2], c[3]
    for n, k in (('Color', 'NodeSocketColor'), ('Rugosidad', 'NodeSocketFloat'), ('Altura', 'NodeSocketFloat')):
        t.interface.new_socket(n, in_out='OUTPUT', socket_type=k)
    g = Grafo(t)
    ent, sal = t.nodes.new('NodeGroupInput'), t.nodes.new('NodeGroupOutput')
    ent.location, sal.location = (-300, 0), (9000, 0)
    return g, {s.name: V(g, s) for s in ent.outputs if s.name}, sal


def grupo_roca():
    """Una piedra abandonada. `Borde` son los metros que faltan hasta su canto (1 = textura continua, sin cantos). Alturas en metros."""
    g, e, sal = nuevo_grupo('Roca')
    p, ph, pv = (e['P'], e['W']), (e['P horizontal'], e['W horizontal']), (e['P vertical'], e['W vertical'])
    q = (g.mueve(p[0], g.ruido(p, 3.5, 4, color=True), 0.14), p[1])                 # coordenadas deformadas: nada sale recto ni redondo
    bulto, medio, grano, arena = g.ruido(q, 2.4, 3), g.ruido(q, 8.0, 12, 0.62), g.ruido(p, 55.0, 6, 0.7), g.ruido(p, 260.0, 3, 0.6)
    zona, zona2 = g.ruido(p, 1.7, 3), g.ruido((p[0], p[1] + 7.3), 1.9, 4)
    # --- cantos: comidos por la lluvia (curva suave) y saltados a golpes (planos de rotura)
    d = e['Borde'] + (g.ruido(q, 13.0, 5) - 0.5) * 0.030 + (g.ruido(p, 60.0, 3) - 0.5) * 0.006
    canto = (1.0 - (d / 0.050).sat()) ** 2.4
    golpe = g.ruido(q, 6.5, 2) - 0.50 - d * (5.5 - e['Rotura'] * 4.0) + e['Rotura'] * 0.10 + (g.ruido(p, 34.0, 5, 0.6) - 0.5) * 0.05
    golpe = golpe * e['Desgaste']
    salto = golpe.paso(0.0, 0.018)
    astilla = g.ruido(q, 30.0, 7, 0.62)
    # --- desconchones: la costra exterior se cae por placas, en dos escalones
    placa = g.ruido(q, 2.7, 8, 0.58) + (e['Desconchado'] - 0.5) * 0.22
    capa1, capa2 = placa.paso(0.560, 0.572) * e['Desconchado'].paso(0.0, 0.1), placa.paso(0.625, 0.640) * e['Desconchado'].paso(0.0, 0.1)
    roto = (salto + capa1 * 0.75).sat()                                             # piedra a la vista, sin costra
    # --- poros, de tres tamanos y por zonas
    def poros(escala, a, b, m0, m1, w):
        dist, azar = g.celdas((q[0], q[1] + w), escala)
        return dist.paso(a, b) * azar.paso(0.35, 0.6) * g.ruido((p[0], p[1] + w), 5.0, 4).paso(m0, m1) * e['Poros']
    poro_g, poro_m, poro_f = poros(17.0, 0.55, 0.22, 0.48, 0.60, 1.0), poros(42.0, 0.58, 0.22, 0.43, 0.58, 2.0), poros(110.0, 0.58, 0.25, 0.38, 0.56, 3.0)
    # --- grietas: ramificadas, con anchura desigual
    curva = (g.mueve(g.mueve(p[0], g.ruido(p, 5.0, 3, color=True), 0.22), g.ruido(p, 24.0, 6, 0.65, color=True), 0.045), p[1])
    ancho = 0.006 + g.ruido(p, 9.0, 3).paso(0.4, 0.75) * 0.030
    hay = (zona2 + (e['Grietas'] - 0.5) * 0.25).paso(0.50, 0.54) * e['Grietas'].paso(0.0, 0.1) * (1.0 - e['Sin marcas'])
    raja = g.celdas(curva, 1.7, 'DISTANCE_TO_EDGE')[0]
    grieta = (1.0 - (raja / ancho).sat()) * hay
    fina = (1.0 - (g.celdas(curva, 6.0, 'DISTANCE_TO_EDGE')[0] / 0.022).sat()) * (zona + (e['Grietas'] - 0.5) * 0.2).paso(0.54, 0.60) * e['Grietas'] * (1.0 - e['Sin marcas'])
    # --- estratos de sedimento y labra
    estrato = g.ruido(ph, 15.0, 5, 0.55)
    surco = g.ruido(pv, 42.0, 2)
    labra = surco * g.ruido(p, 4.0, 4).paso(0.45, 0.6) * (1.0 - roto) * e['Labra']
    altura = ((bulto - 0.5) * 0.020 + (medio - 0.5) * 0.014 + (estrato - 0.5) * 0.012 * e['Estratos'] + (grano - 0.5) * 0.0040 + (arena - 0.5) * 0.0012) * e['Relieve']
    altura = altura - canto * 0.016 * e['Desgaste'] - (golpe * 0.10).fn('MAXIMUM', 0.0).fn('MINIMUM', 0.022) - salto * 0.0025 + salto * (astilla - 0.5) * 0.014
    altura = altura - capa1 * 0.0045 - capa2 * 0.0050 + capa1 * (astilla - 0.5) * 0.010 * e['Relieve']
    altura = altura - poro_g * 0.0080 - poro_m * 0.0038 - poro_f * 0.0015 - grieta * 0.012 - fina * 0.0035 + labra * 0.004
    # ---------------- color
    tono = (medio * 0.6 + bulto * 0.2 + estrato * 0.3 + (grano - 0.5) * 0.5 + (arena - 0.5) * 0.35 + (e['Tono local'] - 0.5) * 0.25 - 0.05).paso(0.22, 0.82)
    color = g.mezcla(tono, e['Color oscuro'], e['Color claro'])
    fresco = g.mezcla((astilla * 0.8 + grano * 0.3).paso(0.3, 0.8), g.mezcla(0.55, e['Color oscuro'], e['Color fresco']), e['Color fresco'])
    color = g.mezcla(roto * 0.75, color, fresco)
    oxido = g.ruido(q, 2.3, 7, 0.62).paso(0.50, 0.70) * (0.5 + estrato * 0.8) * e['Óxido']
    color = g.mezcla(oxido, color, e['Color óxido'])
    # costra negra: manchas y chorretones que bajan desde arriba; no agarra en lo recien roto
    chorro = g.ruido(pv, 16.0, 5, 0.55).paso(0.47, 0.62) * (e['Alto'] * 0.35 + 0.65).sat()
    mancha = g.ruido(p, 1.9, 10, 0.66).paso(0.43, 0.62)
    costra = ((mancha * 0.65 + chorro * 0.6) * (0.55 + grano * 0.9) * (1.0 - roto * 0.75) * e['Costra']).sat()
    color = g.mezcla(costra * 0.85, color, e['Color costra'])
    # liquenes: rosetas de tamano dispar, con el borde claro; unas pocas anaranjadas
    def rosetas(escala, w, cuantas):
        dist, azar = g.celdas((g.mueve(p[0], g.ruido(p, 38.0, 6, 0.7, color=True), 0.55 / escala), p[1] + w), escala)
        radio = (azar - (1.0 - cuantas)).sat() * (0.80 / cuantas)
        dentro = (radio - dist).paso(0.0, 0.05) * radio.paso(0.02, 0.06)
        return dentro, dentro * (radio - dist).paso(0.22, 0.05), azar
    grumo = g.ruido(p, 150.0, 4, 0.7)
    donde = g.ruido(p, 2.1, 4).paso(0.44, 0.58) * (1.0 - salto) * e['Líquenes'].paso(0.0, 0.7)
    a1, b1, _ = rosetas(13.0, 11.0, 0.45)
    a2, b2, _ = rosetas(31.0, 17.0, 0.40)
    a3, _, _ = rosetas(34.0, 23.0, 0.07)
    liquen = ((a1 * 0.6 + b1 * 0.4 + a2 * 0.8) * (0.35 + grumo * 1.1)).sat() * donde * (1.0 - e['Sin marcas'])
    color = g.mezcla(liquen * 0.8, color, g.mezcla(grumo.paso(0.35, 0.65), g.mezcla(0.45, e['Color liquen'], (0.05, 0.055, 0.035, 1)), e['Color liquen']))
    naranja = a3 * (0.3 + grumo) * donde * 0.75
    color = g.mezcla(naranja.sat(), color, C('8f6a38'))
    altura = altura + (liquen + naranja) * grumo * 0.0016
    # tierra en lo hundido
    hueco = (medio.paso(0.48, 0.30) * 0.45 + poro_g * 0.9 + poro_m * 0.7 + poro_f * 0.4 + grieta + fina * 0.6 + canto * 0.7).sat()
    sucio = (hueco * (0.6 + grano * 0.6) * e['Suciedad']).sat()
    color = g.mezcla(sucio * 0.85, color, C('2b251c'))
    # musgo: nace en la junta y en los huecos y se extiende por el pie y la cabeza de la piedra
    mata, hebra = g.ruido(q, 20.0, 7, 0.62), g.ruido(p, 210.0, 4, 0.75)
    cojin = 1.0 - g.celdas((g.mueve(p[0], g.ruido(p, 60.0, 4, color=True), 0.02), p[1]), 46.0)[0]
    cuanto = (e['Musgo'] + e['Musgo local'])
    gana = g.ruido(q, 3.0, 8, 0.62) * 1.1 + (mata - 0.5) * 0.45 + hueco * 0.16 + (1.0 - (d / 0.07).sat()) * 0.10 + (e['Alto'] * -1.0).paso(0.3, 1.0) * 0.09 + e['Alto'].paso(0.6, 1.0) * 0.05 + cuanto * 0.42
    musgo = gana.paso(0.93, 1.00) * cuanto.paso(0.02, 0.15)
    alga = gana.paso(0.74, 0.98) * cuanto.paso(0.02, 0.3) * 0.55                     # velo verde alrededor
    color = g.mezcla(alga, color, g.mezcla(0.5, e['Color musgo'], (0.02, 0.022, 0.012, 1)))
    verde = g.mezcla((hebra * 0.55 + cojin * 0.30 + mata * 0.35).paso(0.42, 0.85), g.mezcla(0.75, e['Color musgo'], (0.004, 0.006, 0.002, 1)), g.mezcla(0.45, e['Color musgo'], C('6d6a35')))
    verde = g.mezcla(g.ruido(p, 4.5, 5).paso(0.52, 0.66) * 0.6, verde, g.mezcla(hebra, C('2e2412'), C('77663a')))       # calvas secas
    color = g.mezcla(musgo, color, verde)
    altura = altura * (1.0 - musgo * 0.5) + musgo * (0.0015 + cojin * 0.0060 + (mata - 0.5) * 0.010 + (hebra - 0.5) * 0.0045)
    rug = (e['Rugosidad'] + (grano - 0.5) * 0.2 - costra * 0.12 + musgo * 0.1).sat()
    for k, s in (('Color', color), ('Rugosidad', rug), ('Altura', altura)):
        g.pon(sal.inputs[k], s)


NUDOS = ((0.09, 0.31, 0.024), (0.27, 0.78, 0.030), (0.47, 0.12, 0.016), (0.63, 0.55, 0.026), (0.83, 0.40, 0.014), (0.93, 0.86, 0.018), (0.05, 0.90, 0.012), (0.40, 0.62, 0.012))    # (u, v, radio en metros)


def grupo_madera():
    """Tablas y vigas viejas, una por lamina de aspecto.LAMINAS. Veta a lo largo de v."""
    g, e, sal = nuevo_grupo('Madera')
    MU, MV = aspecto.MADERA
    u, v, au, av = g.angulos(e['UV'], aspecto.MADERA)
    ru, rv = MU / math.tau, MV / math.tau
    x = u.fn('FRACT') * MU                                                            # metros a lo ancho
    # canto de la lamina y numero de lamina
    borde, lamina = 9.0, 0.0
    for a, w in aspecto.LAMINAS:
        borde = g.math('MINIMUM', borde, (x - a).fn('ABSOLUTE'))
        lamina = lamina + (x - a).fn('GREATER_THAN', 0.0)
    borde = borde.fn('MINIMUM', (x - MU).fn('ABSOLUTE'))
    def T(ku, kv, w=0.0):                                                             # kv pequeno: estirado a lo largo de la veta. Cada lamina, otra madera
        a, b = g.toro(au, av, ru * ku, rv * kv)
        return a, b + lamina * 5.17 + w
    iso, ancho, fibra, pelo = T(1.0, 1.0), T(1.0, 0.22), T(1.0, 0.035), T(1.0, 0.012)
    irreg = g.ruido(T(1.0, 0.6), 14.0, 4)
    desvio, nudo, anillo_nudo, raja_nudo = 0.0, 0.0, 0.0, 0.0
    for un, vn, r in NUDOS:
        lejos = lambda c, c0, m: ((c - c0 + 0.5).fn('FRACT') - 0.5) * m               # distancia por el camino corto: el nudo tambien cierra
        du, dv = lejos(u, un, MU), lejos(v, vn, MV)
        d = (du * du + dv * dv * 0.35).fn('SQRT') * (0.75 + irreg * 0.5)
        lado = (du / (r * 0.7)).fn('TANH')
        desvio = desvio + lado * ((d / (r * 2.8)) ** 2 * -1.0).fn('EXPONENT') * (r * 70.0)
        k = d.paso(r * 1.2, r * 0.75)
        nudo = nudo + k
        anillo_nudo = anillo_nudo + k * ((d * 800.0 + irreg * 20.0).fn('SINE') * 0.5 + 0.5)
        raja_nudo = raja_nudo + k * ((dv.fn('ARCTAN2', du) * 2.5 + irreg * 6.0).fn('SINE')).paso(0.86, 0.98)
    nudo, anillo_nudo, raja_nudo = (nudo * e['Nudos']).sat(), anillo_nudo * e['Nudos'], raja_nudo * e['Nudos']
    fase = u * MU * 50.0 + (g.ruido(ancho, 2.2, 2) - 0.5) * 36.0 + (g.ruido(fibra, 30.0, 3) - 0.5) * 1.0 - desvio * e['Nudos']
    f = fase.fn('FRACT')
    tardia = f ** 1.8 * f.paso(1.0, 0.8) * (g.ruido(T(1.0, 0.3), 5.0, 3).paso(0.3, 0.7) * 0.7 + 0.3)
    hebras, pelos = g.ruido(fibra, 95.0, 6, 0.65), g.ruido(pelo, 330.0, 3, 0.6)
    fenda = lambda esc, grueso, m0, m1, w: (1.0 - ((g.ruido(T(1.0, 0.028, w), esc, 4, 0.55) - 0.5).fn('ABSOLUTE') / grueso).sat()) * g.ruido(T(1.0, 0.45, w), 3.0, 3).paso(m0, m1) * e['Fendas']
    fendas = (fenda(8.0, 0.012, 0.47, 0.58, 1.0) + fenda(20.0, 0.022, 0.45, 0.60, 2.0) * 0.55 + fenda(46.0, 0.035, 0.42, 0.60, 3.0) * 0.30).fn('MINIMUM', 1.0)
    # canto: redondeado y mordido
    dc = borde + (g.ruido(T(1.0, 0.12), 24.0, 5, 0.6) - 0.5) * 0.030
    canto = (1.0 - (dc / 0.022).sat()) ** 2.0
    # podredumbre: se come el canto y las zonas humedas, y cuartea la madera en cubos
    pudre = (g.ruido(T(1.0, 0.35), 3.2, 7, 0.6) + (1.0 - (borde / 0.07).sat()) * 0.13 + (e['Podredumbre'] - 0.5) * 0.2).paso(0.58, 0.64) * e['Podredumbre'].paso(0.0, 0.1)
    cubos = (g.celdas((g.mueve(T(1.0, 0.30)[0], g.ruido(iso, 26.0, 6, 0.65, color=True), 0.035), T(1.0, 0.30)[1]), 48.0, 'DISTANCE_TO_EDGE')[0]).paso(0.13, 0.0) * g.ruido(iso, 9.0, 4).paso(0.36, 0.56)
    # clavos: dos por tabla cada metro, donde pasa la viga, con su chorreton de oxido
    clavo, cerco = 0.0, 0.0
    vm = ((v * MV + 0.5).fn('FRACT') - 0.5)
    for a, w in aspecto.LAMINAS[:4]:
        for k, desv in ((0.22, 0.012), (0.78, -0.015)):
            du, dv = x - (a + w * k), vm - desv
            clavo = clavo + (du * du + dv * dv).fn('SQRT').paso(0.0075, 0.0060)
            cerco = cerco + (du * du * 2.5 + dv * dv * 0.12).fn('SQRT').paso(0.034, 0.004) * (0.4 + hebras)
    clavo, cerco = clavo * e['Clavos'], (cerco * e['Clavos']).sat()
    # ---------------- color
    tono = (0.62 - tardia * 0.62 * e['Veta'] + (hebras - 0.5) * 1.3 + (g.ruido(ancho, 1.6, 4) - 0.5) * 0.6).sat()
    color = g.mezcla(tono, e['Color oscuro'], e['Color claro'])
    gris = ((g.ruido(T(1.0, 0.3), 3.0, 7, 0.6).paso(0.25, 0.62) * 0.55 + 0.5) * e['Envejecido']).sat()
    plata = g.mezcla((tono * 0.8 + (pelos - 0.5) * 0.9 + 0.1).sat(), g.mezcla(0.72, e['Color gris'], (0.02, 0.016, 0.012, 1)), e['Color gris'])
    color = g.mezcla(gris, color, plata)
    color = g.mezcla(nudo * (0.5 + anillo_nudo * 0.3), color, g.mezcla(0.45, e['Color oscuro'], (0.010, 0.006, 0.003, 1)))
    agua = g.ruido(T(1.0, 0.5), 2.0, 8, 0.62)
    color = g.mezcla((agua.paso(0.50, 0.60) * 0.45 + agua.paso(0.50, 0.515) * agua.paso(0.545, 0.52) * 0.35) * e['Suciedad'], color, (0.022, 0.017, 0.012, 1))      # cercos de agua
    color = g.mezcla(pudre * 0.8, color, g.mezcla((hebras * 0.9 + g.ruido(iso, 60.0, 4) * 0.3).paso(0.35, 0.8), e['Color podrido'], g.mezcla(0.45, e['Color podrido'], C('6a5138'))))
    color = g.mezcla((fendas + raja_nudo + pudre * cubos * 0.7 + canto * 0.6 * e['Suciedad']).sat() * 0.92, color, (0.006, 0.004, 0.003, 1))
    color = g.mezcla(cerco * 0.75, color, C('3a1c0e'))
    color = g.mezcla(clavo.sat(), color, g.mezcla(g.ruido(iso, 220.0, 3), C('1c1512'), C('5c3421')))
    altura = ((tardia - 0.3) * 0.0022 * e['Veta'] + (hebras - 0.5) * 0.0042 + (pelos - 0.5) * 0.0010 + (g.ruido(ancho, 3.0, 3) - 0.5) * 0.008) * e['Relieve']
    altura = altura - fendas * 0.0085 + nudo * 0.0025 - raja_nudo * 0.004 - canto * 0.0085 - pudre * (0.0050 + cubos * 0.0060 + (g.ruido(iso, 45.0, 5, 0.6) - 0.5) * 0.008)
    altura = altura * (1.0 - clavo) + clavo * 0.0012
    mata, hebra = g.ruido(iso, 26.0, 6, 0.62), g.ruido(iso, 210.0, 4, 0.75)
    gana = g.ruido(iso, 2.6, 8, 0.62) + (mata - 0.5) * 0.4 + (1.0 - (borde / 0.06).sat()) * 0.16 + fendas * 0.08 + pudre * 0.05 + e['Musgo'] * 0.22
    musgo = gana.paso(0.80, 0.87) * e['Musgo'].paso(0.0, 0.1)
    color = g.mezcla(gana.paso(0.66, 0.85) * e['Musgo'].paso(0.0, 0.1) * 0.4, color, g.mezcla(0.5, e['Color musgo'], (0.03, 0.035, 0.02, 1)))
    color = g.mezcla(musgo, color, g.mezcla((hebra * 0.7 + mata * 0.5).paso(0.4, 0.85), g.mezcla(0.75, e['Color musgo'], (0.004, 0.006, 0.002, 1)), g.mezcla(0.4, e['Color musgo'], C('6d6a35'))))
    altura = altura + musgo * (0.002 + (mata - 0.35) * 0.008 + (hebra - 0.5) * 0.004)
    rug = (e['Rugosidad'] + (hebras - 0.5) * 0.25 + pudre * 0.1 - nudo * 0.1 - clavo * 0.25).sat()
    for k, s in (('Color', color), ('Rugosidad', rug), ('Altura', altura)):
        g.pon(sal.inputs[k], s)


RESEMBRAR = {0: 27.9, 16: 5.6, 55: 11.3}   # celda: otra semilla, para las que salen con una marca que se reconoce a distancia


def malla_plana(nombre):
    """El plano que se hornea y que se ve en el .blend, en metros. El del atlas lleva por celda la distancia al canto (UV `celda` + medidas) y su estado."""
    metros = VARIANTES[nombre][1]
    V_, attr, celda = [], {k: [] for k in ('mx', 'my', 'rotura', 'musgo', 'tono', 'semilla')}, []
    if nombre == 'sillar':
        filas = sorted({c['y'] - c['h'] / 2 - aspecto.MARGEN for c in aspecto.CELDAS})
        rng = random.Random(7)
        for c in aspecto.CELDAS:
            fila = [d for d in aspecto.CELDAS if abs(d['y'] - c['y']) < 1e-6]
            x0, x1 = c['x'] - c['w'] / 2 - aspecto.MARGEN, c['x'] + c['w'] / 2 + aspecto.MARGEN
            y0, y1 = c['y'] - c['h'] / 2 - aspecto.MARGEN, c['y'] + c['h'] / 2 + aspecto.MARGEN
            if c is fila[-1]:
                x1 = metros[0]
            V_.append((x0, x1, y0, y1)); celda.append((c['x'], c['y']))
            for k, val in (('mx', c['w'] / 2), ('my', c['h'] / 2), ('rotura', 0.0 if c['h'] < 0.15 else 1.0 if c['estado'] == 'rota' else rng.uniform(0, 0.45)),
                           ('musgo', rng.uniform(0.22, 0.50) if c['estado'] == 'musgo' else 0.0), ('tono', 0.5 if c['pasante'] else rng.random()), ('semilla', RESEMBRAR.get(c['n'], rng.uniform(0, 40)))):
                attr[k].append(val)
        V_.append((0, metros[0], *aspecto.MORTERO)); celda.append((0, 0))                 # argamasa: lejos del canto, sin musgo
        for k, val in (('mx', -1), ('my', -1), ('rotura', 0), ('musgo', 0.1), ('tono', 0.5), ('semilla', 3.0)):
            attr[k].append(val)
    else:
        V_, celda = [(0, metros[0], 0, metros[1])], [(0, 0)]
    me = bpy.data.meshes.new(nombre)
    me.from_pydata([(x, y, 0) for a, b, c, d in V_ for x, y in ((a, c), (b, c), (b, d), (a, d))], [], [tuple(range(4 * k, 4 * k + 4)) for k in range(len(V_))])
    uv, uc, uh = me.uv_layers.new(name='UVMap'), me.uv_layers.new(name='celda'), me.uv_layers.new(name='horno')
    for i, (x, y, _) in enumerate(tuple(v.co) for v in me.vertices):
        cx, cy = celda[i // 4]
        uv.data[i].uv, uc.data[i].uv, uh.data[i].uv = (x, y), (x - cx, y - cy), (x / metros[0], y / metros[1])
    if nombre == 'sillar':
        for k, vals in attr.items():
            a = me.attributes.new(k, 'FLOAT', 'FACE')
            for d, val in zip(a.data, vals):
                d.value = val
    return me


# ------------------------------------------------------------------ materiales
def material_limpio(nombre):
    m = bpy.data.materials.new(nombre)
    if not m.node_tree:
        m.use_nodes = True
    m.node_tree.nodes.clear()
    return m, Grafo(m.node_tree)


def principled(g, color, rug, normal, tonos=True):
    b, s = g.nodo('BsdfPrincipled'), g.nodo('OutputMaterial')
    if tonos:
        vc = g.nodo('VertexColor')                   # tono de cada piedra y sombra de las juntas; viene en el GLB
        vc.layer_name = 'Color'
        color = g.mezcla(1.0, color, V(g, vc.outputs[0]), 'MULTIPLY')
    g.pon(b.inputs['Base Color'], color)
    g.pon(b.inputs['Roughness'], rug)
    b.inputs['Specular IOR Level'].default_value = 0.35
    g.pon(b.inputs['Normal'], normal)
    g.t.links.new(b.outputs[0], s.inputs[0])


def material_procedural(nombre):
    grupo, metros, _, valores = VARIANTES[nombre]
    m, g = material_limpio(nombre)
    uv = g.nodo('UVMap', uv_map='UVMap')
    n = g.nodo('Group')
    n.node_tree, n.name, n.width = bpy.data.node_groups[grupo], grupo, 260
    if grupo == 'Madera':
        g.t.links.new(uv.outputs[0], n.inputs['UV'])
    else:
        _, _, au, av = g.angulos(V(g, uv.outputs[0]), metros)
        semilla = g.atributo('semilla') if nombre == 'sillar' else 0.0
        for sufijo, ku, kv in (('', 1, 1), (' horizontal', 0.25, 1), (' vertical', 1, 0.13)):
            p, w = g.toro(au, av, metros[0] / math.tau * ku, metros[1] / math.tau * kv)
            g.pon(n.inputs['P' + sufijo], p); g.pon(n.inputs['W' + sufijo], w + semilla)
        if nombre == 'sillar':
            s = g.nodo('SeparateXYZ'); g.t.links.new(g.nodo('UVMap', uv_map='celda').outputs[0], s.inputs[0])
            mx, my = g.atributo('mx'), g.atributo('my')
            dx, dy = mx - V(g, s.outputs[0]).fn('ABSOLUTE'), my - V(g, s.outputs[1]).fn('ABSOLUTE')
            g.pon(n.inputs['Borde'], dx.fn('SMOOTH_MIN', dy, 0.05))                   # la esquina, redondeada
            g.pon(n.inputs['Alto'], (V(g, s.outputs[1]) / my).fn('MAXIMUM', -1.0).fn('MINIMUM', 1.0))
            # lo que cae junto a los cortes de una pasante se repite en todas (igualar_cortes): sin grietas ni liquenes, que se reconocen
            lejos = (V(g, s.outputs[0]).fn('ABSOLUTE') - aspecto.CENTRO / 2).fn('ABSOLUTE')
            g.pon(n.inputs['Sin marcas'], lejos.paso(0.15, 0.09) * mx.fn('GREATER_THAN', 0.62) * mx.fn('LESS_THAN', 0.63))
            for k, a in (('Rotura', 'rotura'), ('Musgo local', 'musgo'), ('Tono local', 'tono')):
                g.pon(n.inputs[k], g.atributo(a))
    for k, v in valores.items():
        n.inputs[k].default_value = v
    b = g.nodo('Bump')
    b.inputs['Strength'].default_value, b.inputs['Distance'].default_value = 1.0, 1.0           # la altura ya va en metros
    g.t.links.new(n.outputs['Altura'], b.inputs['Height'])
    principled(g, V(g, n.outputs['Color']), V(g, n.outputs['Rugosidad']), V(g, b.outputs[0]), False)
    m.use_fake_user = True
    m.asset_mark()
    m.asset_data.description = 'Biblioteca modular: UV en metros'
    return m


def material_horneado(nombre):
    """El mismo material que vera el juego: solo texturas."""
    metros = VARIANTES[nombre][1]
    m, g = material_limpio(nombre + '.textura')
    uv, mp = g.nodo('UVMap'), g.nodo('Mapping')
    g.t.links.new(uv.outputs[0], mp.inputs[0])
    mp.inputs['Scale'].default_value = (1 / metros[0], 1 / metros[1], 1)
    tex = {}
    for mapa, ext in MAPAS.items():
        t = g.nodo('TexImage')
        t.image = bpy.data.images.load(str(TEXTURAS / f'{nombre}_{mapa}.{ext}'), check_existing=True)
        t.image.colorspace_settings.name = 'sRGB' if mapa == 'color' else 'Non-Color'
        g.t.links.new(mp.outputs[0], t.inputs[0])
        tex[mapa] = V(g, t.outputs[0])
    s, nm = g.nodo('SeparateColor'), g.nodo('NormalMap')
    g.pon(s.inputs[0], tex['orm'])
    g.pon(nm.inputs['Color'], tex['normal'])
    # manchas grandes en coordenadas del mundo, como en abandonado.gdshader (aqui Z es arriba)
    geo = g.nodo('NewGeometry')
    P, N = ([V(g, o) for o in sep.outputs] for sep in (g.nodo('SeparateXYZ'), g.nodo('SeparateXYZ')))
    g.t.links.new(geo.outputs['Position'], P[0].s.node.inputs[0]); g.t.links.new(geo.outputs['True Normal'], N[0].s.node.inputs[0])
    tumbada, de_lado = N[2].fn('ABSOLUTE').fn('GREATER_THAN', 0.7), N[0].fn('ABSOLUTE').fn('GREATER_THAN', N[1].fn('ABSOLUTE'))
    a = (P[1] * de_lado + P[0] * (1.0 - de_lado)) * (1.0 - tumbada) + P[0] * tumbada
    b = P[2] * (1.0 - tumbada) + P[1] * tumbada
    def lee(ku, kv, canal):
        t = g.nodo('TexImage')
        t.image = bpy.data.images.load(str(TEXTURAS / 'manchas.jpg'), check_existing=True)
        t.image.colorspace_settings.name = 'Non-Color'
        g.pon(t.inputs[0], g.vec(a / ku, b / kv, 0.0))
        s = g.nodo('SeparateColor'); g.t.links.new(t.outputs[0], s.inputs[0])
        return V(g, s.outputs[canal])
    velo = (lee(11.0, 11.0, 0).paso(0.45, 0.85) * 0.6 + lee(7.0, 9.0, 1).paso(0.50, 0.85) * 0.6 * (1.0 - tumbada)).fn('MINIMUM', 0.85) * 0.6
    principled(g, g.mezcla(velo, tex['color'], (0, 0, 0, 1)), V(g, s.outputs[1]), V(g, nm.outputs[0]))
    return m


# ------------------------------------------------------------------ horneado
MAPAS = {'color': 'jpg', 'normal': 'png', 'orm': 'jpg', 'altura': 'png'}


def usar_gpu():
    esc = bpy.context.scene
    esc.render.engine = 'CYCLES'
    pref = bpy.context.preferences.addons['cycles'].preferences
    for t in ('OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI'):
        try:
            pref.compute_device_type = t
        except TypeError:
            continue
        ds = pref.get_devices_for_type(t)
        if any(d.type == t for d in ds):
            for d in ds:
                d.use = d.type == t
            esc.cycles.device = 'GPU'
            return t
    esc.cycles.device = 'CPU'
    return 'CPU'


def guardar(arr, ruta):
    """arr: alto x ancho x 3 en 0..1, ya en el espacio del archivo; la fila 0 es la de abajo."""
    import numpy as np
    h, w, _ = arr.shape
    im = bpy.data.images.new('salida', w, h, alpha=False)
    im.colorspace_settings.name = 'Non-Color'
    im.pixels.foreach_set(np.dstack([arr, np.ones((h, w))]).astype(np.float32).ravel())
    im.filepath_raw, im.file_format = str(ruta), 'PNG' if ruta.suffix == '.png' else 'JPEG'
    im.save(quality=93) if ruta.suffix == '.jpg' else im.save()
    bpy.data.images.remove(im)


def hornear_manchas():
    """manchas.jpg: humedad (R) y chorretones verticales (G) que el shader reparte por el mundo. Ruido periodico hecho por su espectro."""
    import numpy as np
    n, rng, capas = 1024, np.random.default_rng(5), []
    fx, fy = np.fft.rfftfreq(n, 1 / n), np.fft.fftfreq(n, 1 / n)[:, None]
    for ex, ey, corte, caida in ((1, 1, 2.0, 1.75), (1, 9, 7.0, 1.6)):
        k = np.sqrt((fx * ex) ** 2 + (fy * ey) ** 2)
        a = np.fft.irfft2(np.fft.rfft2(rng.standard_normal((n, n))) * (k > 0) / np.maximum(k, corte) ** caida, s=(n, n))
        lo, hi = np.percentile(a, (1, 99))
        capas.append(np.clip((a - lo) / (hi - lo), 0, 1))
    img = np.dstack([*capas, np.zeros((n, n))])
    guardar(img, TEXTURAS / 'manchas.jpg')
    guardar(img.reshape(n // 2, 2, n // 2, 2, 3).mean((1, 3)), TEXTURAS / 'web' / 'manchas.jpg')


CORTES = [(c, lado) for c in aspecto.PASANTES for lado in (-1, 1)]


def en_corte(m, c, lado, densidad, radio, modelo=CORTES[0]):
    """Lo que rodea al corte izquierdo (-1) o derecho (1) de la celda pasante c: filas, columnas, distancia al corte y su sitio en el corte `modelo`."""
    import numpy as np
    x, y = ((np.arange(n) + 0.5) / densidad for n in (m.shape[1], m.shape[0]))
    corte, c0 = c['x'] + lado * aspecto.CENTRO / 2, modelo[0]
    col, fil = np.flatnonzero(np.abs(x - corte) < radio), np.flatnonzero(np.abs(y - c['y']) < c['h'] / 2 + aspecto.MARGEN * 0.9)
    return fil, col, x[col] - corte, (y[fil] - c['y'] + c0['y']) * densidad - 0.5, (x[col] - corte + c0['x'] + modelo[1] * aspecto.CENTRO / 2) * densidad - 0.5


def lee_en(m, v, u):
    """Muestrea la imagen m en las filas v y columnas u (en pixeles, con decimales)."""
    import numpy as np
    a, b = np.floor(v).astype(int), np.floor(u).astype(int)
    fv, fu = (v - a)[:, None, None], (u - b)[None, :, None]
    p = lambda i, j: m[np.ix_(a + i, b + j)]
    return (p(0, 0) * (1 - fu) + p(0, 1) * fu) * (1 - fv) + (p(1, 0) * (1 - fu) + p(1, 1) * fu) * fv


def igualar_cortes(capas, densidad, radio=0.23, fino=0.09):
    """Junto a sus dos cortes, todas las piedras pasantes se funden con uno de ellos: asi casa cualquier mitad con cualquier otra. El modelo es el corte mas
    liso y uniforme, llevado al color medio, porque lo que haya en el se vera repetido en todas. El tono de fondo se funde despacio (`radio`) y el grano
    cerca del corte (`fino`) y con el borde irregular: asi no se ve donde empieza la franja."""
    import numpy as np

    def llamativo(corte):
        fil, col, *_ = en_corte(capas['Color'], *corte, densidad, fino)
        fil = fil[len(fil) // 8:-(len(fil) // 8)]                                   # sin los cantos, que son siempre irregulares
        color, alto = (capas[k][np.ix_(fil, col)] for k in ('Color', 'Altura'))
        return float(color.mean(2).std() / color.mean() + alto.std() / 0.01)

    def fondo(tira):
        """La tira sin su grano: media movil a lo ancho, dos pasadas."""
        n = max(1, round(0.03 * densidad))
        for _ in range(2):
            t = np.cumsum(np.pad(tira, ((0, 0), (n + 1, n), (0, 0)), mode='edge'), 1)
            tira = (t[:, 2 * n + 1:] - t[:, :-2 * n - 1]) / (2 * n + 1)
        return tira

    def suave(d, r0, r1):
        """1 hasta r0 y 0 desde r1."""
        f = np.clip((r1 - d) / (r1 - r0), 0, 1)
        return (f * f * (3 - 2 * f))[..., None]

    modelo, rng = min(CORTES, key=llamativo), np.random.default_rng(5)
    ondas = [[(f, rng.uniform(0, 2 * np.pi)) for f in (9, 21, 47)] for _ in range(2 * len(CORTES))]
    for nombre, m in capas.items():
        base = m.copy()
        medio = np.mean([base[np.ix_(*en_corte(base, *k, densidad, radio)[:2])].mean((0, 1)) for k in CORTES], 0)
        for k, (c, lado) in enumerate(CORTES):
            fil, col, d, v, u = en_corte(m, c, lado, densidad, radio, modelo)
            tira, propia = lee_en(base, v, u), base[np.ix_(fil, col)]
            if nombre == 'Color':
                tira = tira * medio / fondo(tira).mean(0, keepdims=True)
            y = (np.arange(len(fil)) / densidad)[:, None]
            borde = [fino * (0.72 + 0.28 * sum(np.sin(f * 2 * y + a) for f, a in o) / 3) for o in ondas[2 * k:2 * k + 2]]
            grano = suave(np.abs(d)[None, :], 0.012, np.where(d[None, :] < 0, *borde))
            tono = suave(np.abs(d)[None, :], 0.012, radio)
            a, b = fondo(propia), fondo(tira)
            m[np.ix_(fil, col)] = a + (b - a) * tono + (propia - a) * (1 - grano) + (tira - b) * grano


def salto_en_cortes(img, densidad):
    """Lo que cambia el color, como mucho, entre dos mitades cualesquiera justo en el corte (0..1)."""
    import numpy as np
    peor = 0.0
    for c, lado in CORTES:
        fil, col, _, v, u = en_corte(img, c, lado, densidad, 0.003)
        peor = max(peor, float(np.abs(img[np.ix_(fil, col)] - lee_en(img, v, u)).mean()))
    return round(peor, 4)


def hornear():
    import numpy as np
    if 'masonry_wall' in sys.argv:
        hornear_manchas()
    esc = bpy.data.scenes.new('hornear')
    bpy.context.window.scene = esc
    print('[materiales] dispositivo', usar_gpu())
    esc.cycles.samples, esc.render.bake.margin = 16, 0
    for nombre in [a for a in sys.argv if a in VARIANTES]:
        grupo, metros, densidad, _ = VARIANTES[nombre]
        densidad //= 2 if '--borrador' in sys.argv else 1
        w, h = int(metros[0] * densidad), int(metros[1] * densidad)
        ob = bpy.data.objects.new(nombre, malla_plana(nombre))
        esc.collection.objects.link(ob); ob.select_set(True); bpy.context.view_layer.objects.active = ob
        ob.data.uv_layers.active = ob.data.uv_layers['horno']
        mat = bpy.data.materials[nombre].copy()
        ob.data.materials.append(mat)
        t = mat.node_tree
        nodo = next(n for n in t.nodes if n.type == 'GROUP' and n.node_tree.name == grupo)
        em, salida = t.nodes.new('ShaderNodeEmission'), next(n for n in t.nodes if n.type == 'OUTPUT_MATERIAL')
        t.links.new(em.outputs[0], salida.inputs[0])
        img = bpy.data.images.new('horno', w, h, alpha=False, float_buffer=True)
        img.colorspace_settings.name = 'Non-Color'
        ti = t.nodes.new('ShaderNodeTexImage'); ti.image = img
        t.nodes.active = ti
        capas = {}
        for mapa in ('Color', 'Rugosidad', 'Altura'):
            t.links.new(nodo.outputs[mapa], em.inputs[0])
            bpy.ops.object.bake(type='EMIT', uv_layer='horno', margin=0)
            buf = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(buf)
            capas[mapa] = buf.reshape(h, w, 4)[..., :3].astype(np.float64)
        if nombre == 'sillar':
            igualar_cortes(capas, densidad)
        alt = capas['Altura'][..., 0]
        dx, dy = metros[0] / w, metros[1] / h
        nx = (np.roll(alt, 1, 1) - np.roll(alt, -1, 1)) / (2 * dx)
        ny = (np.roll(alt, 1, 0) - np.roll(alt, -1, 0)) / (2 * dy)              # Y+ arriba (OpenGL): el convenio de Godot, glTF y Blender
        N = np.dstack([nx, ny, np.ones_like(nx)]); N /= np.linalg.norm(N, axis=2, keepdims=True)
        # Lo que queda por debajo de la media de su alrededor, a varias escalas, es hueco: oclusion y suciedad. Lo que sobresale, arista gastada.
        # Con FFT el alrededor da la vuelta, como la textura
        F, fx, fy = np.fft.rfft2(alt), np.fft.rfftfreq(w, dx), np.fft.fftfreq(h, dy)[:, None]
        ao, hondo, arista = np.ones_like(alt), np.zeros_like(alt), np.zeros_like(alt)
        for sigma, peso in ((0.003, 0.30), (0.008, 0.45), (0.025, 0.55)):
            media = np.fft.irfft2(F * np.exp(-2 * (math.pi * sigma) ** 2 * (fx ** 2 + fy ** 2)), s=alt.shape)
            r = (media - alt) / sigma
            ao -= peso * np.clip(r, 0, 0.8)
            hondo += peso * np.clip(r, 0, 0.6); arista += peso * np.clip(-r, 0, 0.5)
        ao = np.clip(ao, 0.15, 1)
        polvo = nodo.inputs['Suciedad'].default_value
        lin = np.clip(capas['Color'], 0, 1) * (1 - np.clip(hondo * 1.6 * (0.3 + polvo), 0, 0.75))[..., None] * (1 + np.clip(arista, 0, 0.5) * 0.7)[..., None]
        lin = np.clip(lin, 0, 1)
        srgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)
        orm = np.dstack([ao, np.clip(capas['Rugosidad'][..., 0], 0, 1), np.zeros_like(ao)])
        lo, hi = np.percentile(alt, (0.2, 99.8))                               # 1 = lo mas alto; `fondo` son los metros que hay hasta el 0
        A = np.clip((alt - lo) / (hi - lo), 0, 1)
        for mapa, arr in (('color', srgb), ('normal', N * 0.5 + 0.5), ('orm', orm), ('altura', np.dstack([A] * 3))):
            guardar(arr, TEXTURAS / f'{nombre}_{mapa}.{MAPAS[mapa]}')
            media = arr.reshape(h // 2, 2, w // 2, 2, 3).mean((1, 3))
            guardar(media, TEXTURAS / 'web' / f'{nombre}_{mapa}.jpg')              # copia ligera: build_kit.py la incrusta en el visor
        # costura (0 donde la textura no se repite: el atlas de piedras y el ancho de las tablas): el salto entre el ultimo y el primer pixel debe ser como el de dos pixeles vecinos cualesquiera
        lum = srgb.mean(2)
        salto = lambda e: float(np.abs(lum.take(0, e) - lum.take(-1, e)).mean() / np.abs(np.diff(lum, axis=e)).mean())
        ficha = dict(metros=metros, fondo=round(float(hi - lo), 4), pixeles=[w, h], relieve_mm=round(float(np.ptp(alt)) * 1000, 1), color_medio=[round(float(c), 3) for c in srgb.mean((0, 1))],
                               costura=[0.0 if grupo == 'Madera' or nombre == 'sillar' else round(salto(1), 2), 0.0 if nombre == 'sillar' else round(salto(0), 2)], pendiente_media=round(float(np.hypot(nx, ny).mean()), 3))
        if nombre == 'sillar':
            ficha['cortes'] = salto_en_cortes(srgb, densidad)
        print('[materiales]', nombre, ficha)
        (TEXTURAS / f'{nombre}.parte').write_text(json.dumps(ficha), encoding='utf-8')
        bpy.data.objects.remove(ob)


# ------------------------------------------------------------------ escena con piezas reales
def importar(pid, mats, cache={}):
    if pid not in cache:
        antes = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(KIT / 'kit' / f'{pid}.glb'))
        nuevos = [o for o in bpy.data.objects if o not in antes]
        me = next(o for o in nuevos if o.type == 'MESH').data
        for i, s in enumerate(me.materials):
            me.materials[i] = mats[s.name.split('.')[0]]
        for o in nuevos:
            bpy.data.objects.remove(o)
        cache[pid] = me
    return cache[pid]


def montar(colocaciones, mats, coleccion):
    for pl in colocaciones:
        o = bpy.data.objects.new(pl['pieza'], importar(pl['pieza'] + (f"_v{pl['version']}" if pl.get('version') else ''), mats))
        x, y, z = pl['pos']                                                      # Y arriba -> Z arriba
        o.location, o.rotation_euler = (x, -z, y), (0, 0, math.radians(pl['yaw']))
        coleccion.objects.link(o)


def luz(esc, sol=(58, 0, 48), fuerza=5.0, cielo=0.55):
    s = bpy.data.lights.new('Sol', 'SUN'); s.energy, s.angle, s.color = fuerza, 0.02, (1.0, 0.93, 0.82)
    o = bpy.data.objects.new('Sol', s); o.rotation_euler = [math.radians(a) for a in sol]; esc.collection.objects.link(o)
    w = esc.world = bpy.data.worlds.new('Cielo')
    if not w.node_tree:
        w.use_nodes = True
    f = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    f.inputs[0].default_value, f.inputs[1].default_value = (0.62, 0.72, 0.88, 1), cielo
    esc.view_settings.look = 'AgX - Medium High Contrast'


def camara(esc, desde, hacia, lente=35):
    from mathutils import Vector
    c = bpy.data.cameras.new('Camara'); c.lens = lente
    o = bpy.data.objects.new('Camara', c)
    a, b = (Vector((p[0], -p[2], p[1])) for p in (desde, hacia))
    o.location, o.rotation_euler = a, (b - a).to_track_quat('-Z', 'Y').to_euler()
    esc.collection.objects.link(o); esc.camera = o
    return o


def suelo(esc):
    me = bpy.data.meshes.new('Suelo'); r = 60
    me.from_pydata([(-r, -r, -0.26), (r, -r, -0.26), (r, r, -0.26), (-r, r, -0.26)], [], [(0, 1, 2, 3)])
    m, g = material_limpio('Suelo')
    b, s = g.nodo('BsdfPrincipled'), g.nodo('OutputMaterial'); g.t.links.new(b.outputs[0], s.inputs[0])
    b.inputs['Base Color'].default_value, b.inputs['Roughness'].default_value = (0.13, 0.115, 0.085, 1), 1.0
    me.materials.append(m); esc.collection.objects.link(bpy.data.objects.new('Suelo', me))


MUESTRARIO = [dict(pieza=p, pos=[x, y, z], yaw=a) for p, x, y, z, a in (
    ('muro_M', -4.75, 0, 0, 0), ('poste', -3, 0, 0, 0), ('puerta_ojival', -1.25, 0, 0, 0), ('poste', 0.5, 0, 0, 0), ('muro_humedo', 2.25, 0, 0, 0), ('poste', 4, 0, 0, 0),
    ('muro_ruina', 5.75, 0, 0, 0), ('columna', 0.5, 0, 1.9, 0), ('techo_vigas', -4.75, 0.33, 2.6, 0))]


# un lienzo largo: donde se ve si las piedras se repiten
LIENZO = [dict(pieza=p, pos=[x, y, 0], yaw=0, version=v) for y, dv in ((0, 0), (3, 1)) for k in range(4)
          for p, x, v in (('muro_M', 3.5 * k - 5.25, (2 * k + dv) % 3), *([('poste', 3.5 * k - 3.5, (k + dv) % 3)] if k < 3 else []))]


def crear():
    if BLEND.exists() and '--rehacer' not in sys.argv:
        raise SystemExit(f'{BLEND} ya existe y puede tener tus ajustes. Usa --rehacer para crearlo de cero.')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    grupo_roca(); grupo_madera()
    mats = {n: material_procedural(n) for n in VARIANTES}
    esc = bpy.context.scene
    esc.name = 'Muestrario'
    usar_gpu(); esc.cycles.samples, esc.cycles.use_denoising = 96, True
    x = 0.0
    for n in VARIANTES:                                                           # un panel por material, de pie, en metros
        ob = bpy.data.objects.new(n, malla_plana(n))
        ob.data.materials.append(mats[n])
        ob.location, ob.rotation_euler = (x, 0, 0), (math.pi / 2, 0, 0)
        esc.collection.objects.link(ob)
        x += VARIANTES[n][1][0] + 0.3
    luz(esc); camara(esc, (x / 2, 2.0, 19), (x / 2, 2.0, 0), 35)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND), compress=True)
    print('[materiales] ->', BLEND)


VISTAS = {   # nombre: (escena, camara desde, hacia, lente)
    'muestrario': ('muestrario', (1.0, 2.2, 13.5), (0.5, 1.3, 0), 32),
    'muro_cerca': ('muestrario', (-3.6, 1.7, 3.4), (-3.7, 1.35, 0), 38),
    'madera_cerca': ('muestrario', (-3.4, 1.9, 5.0), (-4.75, 0.2, 2.5), 40),
    'uniones': ('demo', (-0.2, 2.3, 11.6), (1.3, 1.5, 6.5), 34),            # esquina, muro y puerta: donde se encuentran las piezas
    'lienzo': ('lienzo', (0, 2.9, 13.0), (0, 2.9, 0), 32),
    'castillo': ('demo', (-9.5, 7.5, 19.5), (3.4, 3.6, 2.5), 34),
}


def vista():
    pedidas = [a for a in sys.argv if a in VISTAS] or list(VISTAS)
    (AQUI / 'vista').mkdir(exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mats = {n: material_horneado(n) for n in VARIANTES}
    demo = json.loads((KIT / 'escena_demo.json').read_text(encoding='utf-8'))
    for nombre in pedidas:
        que, desde, hacia, lente = VISTAS[nombre]
        esc = bpy.data.scenes.new(nombre); bpy.context.window.scene = esc
        usar_gpu(); esc.cycles.samples, esc.cycles.use_denoising = 128, True
        montar({'demo': demo, 'lienzo': LIENZO}.get(que, MUESTRARIO), mats, esc.collection); suelo(esc); luz(esc); camara(esc, desde, hacia, lente)
        r = esc.render; r.resolution_x, r.resolution_y, r.resolution_percentage = 1600, 900, 100
        r.image_settings.file_format, r.filepath = 'PNG', str(AQUI / 'vista' / f'{nombre}.png')
        bpy.ops.render.render(write_still=True, scene=nombre)
        print('[materiales] ->', r.filepath)


def blender(*args, abrir=()):
    return subprocess.Popen([buscar_blender(), '-b', '--factory-startup', *map(str, abrir), '--python-exit-code', '1', '-P', __file__, '--', *args])


def lanzar_horneado():
    """Dos Blender a la vez; luego reune las fichas en texturas.json."""
    (TEXTURAS / 'web').mkdir(parents=True, exist_ok=True)
    nombres = [a for a in sys.argv if a in VARIANTES] or list(VARIANTES)
    procesos = [blender('hornear', *lote, *[a for a in sys.argv if a == '--borrador'], abrir=[BLEND]) for lote in (nombres[::2], nombres[1::2]) if lote]
    if any([p.wait() for p in procesos]):
        return 1
    ruta = TEXTURAS / 'texturas.json'
    fichas = json.loads(ruta.read_text(encoding='utf-8')) if ruta.exists() else {}
    for n in nombres:
        parte = TEXTURAS / f'{n}.parte'
        fichas[n] = json.loads(parte.read_text(encoding='utf-8'))
        parte.unlink()
    ruta.write_text(json.dumps({n: fichas[n] for n in VARIANTES if n in fichas}, indent=1) + '\n', encoding='utf-8')
    return 0


TRES = """[gd_resource type="ShaderMaterial" load_steps=7 format=3]

[ext_resource type="Shader" path="res://assets/materials/abandonado.gdshader" id="1"]
[ext_resource type="Texture2D" path="res://assets/materials/{n}_color.jpg" id="2"]
[ext_resource type="Texture2D" path="res://assets/materials/{n}_normal.png" id="3"]
[ext_resource type="Texture2D" path="res://assets/materials/{n}_orm.jpg" id="4"]
[ext_resource type="Texture2D" path="res://assets/materials/{n}_altura.png" id="5"]
[ext_resource type="Texture2D" path="res://assets/materials/manchas.jpg" id="6"]

[resource]
resource_name = "{n}"
shader = ExtResource("1")
shader_parameter/mapa_color = ExtResource("2")
shader_parameter/mapa_normal = ExtResource("3")
shader_parameter/mapa_orm = ExtResource("4")
shader_parameter/mapa_altura = ExtResource("5")
shader_parameter/manchas = ExtResource("6")
shader_parameter/metros = Vector2({u}, {v})
shader_parameter/fondo = {fondo}
"""
# Con mipmaps y compresion de GPU. Godot completa el resto del archivo al importar. normal_map: 1 = es un mapa de normales, 2 = no lo es
IMPORT = '[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\n\n[params]\n\ncompress/mode=2\ncompress/normal_map={k}\nmipmaps/generate=true\ndetect_3d/compress_to=0\n'


def godot():
    resto = sys.argv[sys.argv.index('godot') + 1:]
    if not resto or not (Path(resto[0]) / 'project.godot').is_file():
        raise SystemExit('Indica la carpeta del proyecto de Godot (la que contiene project.godot)')
    destino = Path(resto[0]) / 'assets' / 'materials'
    destino.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(AQUI / 'abandonado.gdshader', destino / 'abandonado.gdshader')
    fichas = json.loads((TEXTURAS / 'texturas.json').read_text(encoding='utf-8'))
    for n, ficha in fichas.items():
        for f in ('manchas.jpg', *(f'{n}_{mapa}.{ext}' for mapa, ext in MAPAS.items())):
            shutil.copyfile(TEXTURAS / f, destino / f)
            if not (destino / f'{f}.import').exists():
                (destino / f'{f}.import').write_text(IMPORT.format(k=1 if '_normal' in f else 2), encoding='utf-8')
        tres = destino / f'{n}.tres'
        if not tres.exists():                                                    # puede tener ajustes hechos en el inspector
            tres.write_text(TRES.format(n=n, u=ficha['metros'][0], v=ficha['metros'][1], fondo=ficha['fondo']), encoding='utf-8')
    print('[materiales]', len(fichas), 'materiales ->', destino)


ORDENES = {'crear': crear, 'hornear': hornear, 'vista': vista, 'godot': godot}

if __name__ == '__main__':
    orden = next((a for a in sys.argv[1:] if a in ORDENES), None)
    if orden is None:
        raise SystemExit(__doc__)
    if bpy is None and orden != 'godot':
        raise SystemExit(lanzar_horneado() if orden == 'hornear' else blender(*sys.argv[1:]).wait())
    ORDENES[orden]()
