"""Catalogo de piezas: unica fuente de sus medidas. Para anadir una pieza basta una entrada `Pieza(...)` aqui y su constructor."""
from __future__ import annotations

from dataclasses import dataclass, field

from .columnas import columna
from .coronaciones import (PINACULO_H, SALIENTES_POSTE_CORNISA, VUELO, muro_almenado, muro_cornisa, poste_almenado, poste_cornisa, salientes_almenado,
                           salientes_poste_almenado)
from .cubiertas import arco, boveda_canon, losa, losa_pasillo, techo_pasillo, techo_vigas
from .escaleras import escalera, techo_tramo, tramo
from .esquinas import esquina_L, pilastra, poste, salientes_esquina_L
from .guarnicion import saliente
from .aspecto import variar
from .medidas import H, M, MERLON_H, PASO_TECHO, PASO_W, STAIR_W, STEP_RISER, STEP_TREAD, T, TECHO_H, TRAMO_RISER, TRAMO_SUBE
from .muros import (SALIENTES_CHIMENEA, arcada, aspillera, chimenea, hornacina, muro, muro_humedo, muro_puerta, muro_ruina, muro_ventana,
                    saliente_aspillera, vano_arcada, vano_hornacina, vano_puerta, vano_ventana)

# Forma parte del hash de cache de las piezas en el manifiesto: hay que subirla cuando cambie la geometria de alguna (tests/run.py lo vigila).
VERSION = 'kit-2.8'


@dataclass(frozen=True)
class Pieza:
    id: str
    categoria: str
    nombre: str
    caja: tuple             # (x, y, z) nominal en metros: lo que ocupa en la rejilla
    build: object           # constructor(**params) -> malla
    params: dict = field(default_factory=dict)
    ancla: str = 'base'     # base | arranque (bovedas: colocar a y = H) | techo (cara superior en y = 0) | tramo (origen al pie del tramo: x de 0 a su largo)
    eje_libre: str = 'z'    # eje en el que el relieve de la piedra puede salir de la caja nominal
    desde: tuple = None     # esquina minima de la caja en el marco local; por defecto, centrada en x y z segun el ancla
    salientes: tuple = ()   # cajas (min, max) de lo que sobresale de la caja nominal: guarniciones, repisa de la chimenea
    versiones: int = 1      # mallas visibles distintas de la misma pieza (mismas medidas y colision); salas.version_en() elige una segun el sitio
    detalle: bool = False   # el constructor acepta detalle=False, que da la malla de colision

    def caja_local(self, height=None):
        """Caja nominal (min, max) en el marco local."""
        sx, sy, sz = self.caja
        lo = self.desde or (-sx / 2, -sy if self.ancla == 'techo' else 0.0, -sz / 2)
        return tuple(lo), (lo[0] + sx, lo[1] + (height or sy), lo[2] + sz)

    def volumenes(self, height=None):
        """Todo lo que ocupa la pieza: la caja nominal y sus salientes."""
        return [self.caja_local(height), *self.salientes]

    def limites(self):
        """Caja envolvente de la malla, salientes incluidos."""
        los, his = zip(*self.volumenes())
        return tuple(map(min, zip(*los))), tuple(map(max, zip(*his)))


VERSIONES = 3            # de las piezas que mas se repiten: muros lisos, poste y losas


# ------------------------------------------------------------------ plantillas de las familias que se repiten
def _muro(pid, nombre, largo=M, build=muro, **params):
    return Pieza(pid, 'muro', nombre, (largo, H, T), build, dict(length=largo, **params) if largo != M else params, versiones=VERSIONES if build is muro else 1, detalle=True)


def _vano(pid, categoria, nombre, build, vano, **params):
    return Pieza(pid, categoria, nombre, (M, H, T), build, params, salientes=(saliente(vano(**params)),), detalle=True)


def _nicho(pid, nombre, build, salientes):
    return Pieza(pid, 'nicho', nombre, (M, H, 2 * T), build, desde=(-M / 2, 0.0, -T / 2), salientes=salientes, detalle=True)


def _losa(pid, categoria, nombre, caja, build, **params):
    return Pieza(pid, categoria, nombre, caja, build, params, ancla='techo', versiones=VERSIONES if build in (losa, losa_pasillo) and caja[2] == M else 1, detalle=True)


def _tramo(pid, nombre, grosor, build, detalle=False):
    return Pieza(pid, 'pasillo', nombre, (M, TRAMO_SUBE - TRAMO_RISER + grosor, PASO_W), build, ancla='tramo', desde=(0.0, TRAMO_RISER - grosor, -PASO_W / 2), detalle=detalle)


CATALOGO = {p.id: p for p in (
    # muros y divisiones del modulo
    _muro('muro_M', 'Muro de sillares 1 módulo'),
    _muro('muro_M2', 'Medio muro (centra chimeneas y ventanas)', M / 2),
    _muro('muro_M3', 'Tercio de muro', M / 3),
    _muro('muro_dobleM', 'Muro de dos módulos', 2 * M),
    _muro('muro_ruina', 'Muro derrumbado', build=muro_ruina),
    _muro('muro_humedo', 'Muro con musgo', build=muro_humedo),
    # ventanas
    _vano('ventana_romanica', 'ventana', 'Ventana grande de medio punto', muro_ventana, vano_ventana),
    _vano('ventana_romanica_peq', 'ventana', 'Ventana pequeña de medio punto', muro_ventana, vano_ventana, width=0.6, height=1.1, sill=1.2),
    _vano('ventana_ojival_peq', 'ventana', 'Ventana ojival pequeña', muro_ventana, vano_ventana, profile='ojival', width=0.6, height=1.3, sill=1.1),
    _vano('ventana_lanceta', 'ventana', 'Ventana lanceta', muro_ventana, vano_ventana, profile='lancet', width=0.7, height=1.8, sill=0.6),
    Pieza('aspillera', 'ventana', 'Aspillera en cruz con derrame interior', (M, H, T), aspillera, salientes=(saliente_aspillera(),), detalle=True),
    Pieza('aspillera_simple', 'ventana', 'Saetera simple con derrame interior', (M, H, T), aspillera, dict(cross=False), salientes=(saliente_aspillera(cross=False),), detalle=True),
    # puertas y pasos
    _vano('puerta_romanica', 'puerta', 'Puerta de medio punto', muro_puerta, vano_puerta),
    _vano('puerta_ojival', 'puerta', 'Puerta ojival', muro_puerta, vano_puerta, profile='ojival', width=1.5, height=2.45),
    _vano('puerta_recta', 'puerta', 'Puerta adintelada', muro_puerta, vano_puerta, profile='rectangular', width=1.4, height=2.4),
    _vano('arcada', 'puerta', 'Arco ancho (tramo abierto)', arcada, vano_arcada),
    _vano('arcada_ojival', 'puerta', 'Arco ojival ancho', arcada, vano_arcada, profile='ojival', width=1.9, height=2.45),
    _vano('gatera', 'puerta', 'Paso bajo / desagüe', muro_puerta, vano_puerta, width=0.8, height=0.9),
    # nichos
    _nicho('chimenea', 'Chimenea con repisa y campana (sobresale T al exterior)', chimenea, SALIENTES_CHIMENEA),
    _nicho('hornacina', 'Hornacina con alféizar', hornacina, (saliente(vano_hornacina(), -1),)),
    # esquinas y remates
    Pieza('poste', 'esquina', 'Bloque 1x de esquina', (T, H, T), poste, versiones=VERSIONES, detalle=True),
    Pieza('esquina_L', 'esquina', 'Esquina en L (brazos T + M/2)', (T + M / 2, H, T + M / 2), esquina_L, desde=(-T / 2, 0.0, -(M / 2 + T / 2)),
          salientes=salientes_esquina_L(), detalle=True),
    Pieza('pilastra', 'esquina', 'Pilastra con basa y capitel', (T, H, T / 2), pilastra, detalle=True),
    # coronacion
    Pieza('almenas_M', 'coronacion', 'Muro almenado', (M, H + MERLON_H, T), muro_almenado, salientes=salientes_almenado(), detalle=True),
    Pieza('parapeto_M', 'coronacion', 'Parapeto almenado (adarve)', (M, 1.0 + MERLON_H, T), muro_almenado, dict(height=1.0),
          salientes=salientes_almenado(1.0), detalle=True),
    Pieza('poste_almenado', 'coronacion', 'Esquina de almenas con pináculo', (T, H + MERLON_H + PINACULO_H, T), poste_almenado,
          salientes=salientes_poste_almenado(), detalle=True),
    Pieza('poste_parapeto', 'coronacion', 'Esquina de parapeto con pináculo', (T, 1.0 + MERLON_H + PINACULO_H, T), poste_almenado,
          dict(height=1.0 + MERLON_H + PINACULO_H), salientes=salientes_poste_almenado(1.0 + MERLON_H + PINACULO_H), detalle=True),
    Pieza('cornisa_M', 'coronacion', 'Muro con losa volada sobre arquillos y ménsulas', (M, H, T + VUELO), muro_cornisa, desde=(-M / 2, 0.0, -T / 2), detalle=True),
    Pieza('poste_cornisa', 'coronacion', 'Esquina de cornisa', (T, H, T), poste_cornisa, salientes=SALIENTES_POSTE_CORNISA, detalle=True),
    # escaleras
    Pieza('escalera_maciza', 'escalera', 'Tramo macizo de un piso', (16 * STEP_TREAD, H, STAIR_W), escalera, detalle=True),
    Pieza('escalera_arco', 'escalera', 'Tramo de un piso con arco inferior', (16 * STEP_TREAD, H, STAIR_W), escalera, dict(under='arch'), detalle=True),
    Pieza('escalon_4', 'escalera', 'Escalinata corta (4 peldaños)', (4 * STEP_TREAD, 4 * STEP_RISER, STAIR_W), escalera, dict(steps=4), detalle=True),
    # columnas
    Pieza('columna', 'columna', 'Columna con plinto y ábaco', (M / 3, H, M / 3), columna),
    Pieza('columna_sala', 'columna', 'Columna bajo techo de vigas', (M / 3, H - TECHO_H, M / 3), columna, dict(height=H - TECHO_H)),
    Pieza('columna_rota', 'columna', 'Columna partida', (M / 3, H, M / 3), columna, dict(state='split')),
    Pieza('columna_base', 'columna', 'Fuste roto (parte baja)', (M / 3, H, M / 3), columna, dict(state='lower')),
    # bovedas, suelos y techos
    Pieza('boveda_canon', 'cubierta', 'Bóveda de cañón 1 módulo', (M + T, M / 2 + T / 2, M), boveda_canon, ancla='arranque', detalle=True),
    Pieza('arco_fajon', 'cubierta', 'Arco fajón', (M + T, M / 2 + T / 2, T), arco, ancla='arranque', detalle=True),
    _losa('losa_M', 'cubierta', 'Losa de suelo 1 módulo', (M, T / 2, M), losa),
    _losa('losa_M2', 'cubierta', 'Losa de suelo medio módulo', (M / 2, T / 2, M), losa, size_x=M / 2),
    Pieza('techo_vigas', 'cubierta', 'Techo de tablas y vigas de madera', (M, TECHO_H, M), techo_vigas, ancla='techo', detalle=True),
    # pasillos y cajas de escalera: 1 modulo de ancho por fuera (muro T + 2 m libres + muro T)
    _losa('losa_pasillo_M', 'pasillo', 'Suelo de pasillo 1 módulo', (M, T, M), losa_pasillo),
    _losa('losa_pasillo_M2', 'pasillo', 'Suelo de pasillo medio módulo', (M / 2, T, M), losa_pasillo, size_x=M / 2),
    _losa('techo_pasillo_M', 'pasillo', 'Techo de pasillo 1 módulo', (M, PASO_TECHO, PASO_W), techo_pasillo),
    _losa('techo_pasillo_M2', 'pasillo', 'Techo de pasillo medio módulo', (M / 2, PASO_TECHO, PASO_W), techo_pasillo, size_x=M / 2),
    _losa('descanso', 'pasillo', 'Descanso de escalera', (M / 2, T, PASO_W), losa_pasillo, size_x=M / 2, size_z=PASO_W),
    _tramo('tramo_M', 'Tramo de escalera cerrada (sube 2 m en 1 módulo)', T, tramo, detalle=True),
    _tramo('techo_tramo', 'Techo escalonado sobre un tramo', PASO_TECHO, techo_tramo),
)}


def build(pieza_id, version=0, **override):
    """Malla visual de una pieza, con sus parametros de catalogo o los que se indiquen. `version`: de 0 a Pieza.versiones - 1."""
    p = CATALOGO[pieza_id]
    if not 0 <= version < p.versiones:
        raise ValueError(f'{pieza_id}: no hay version {version}')
    otra = dict(seed=f'v{version}') if version and p.build is muro else {}        # en un muro cambia tambien el despiece
    return variar(p.build(**{**p.params, **otra, **override}), version)


def build_colision(pieza_id, **override):
    """Malla de colision: la pieza sin adornos si los tiene, o la propia malla."""
    p = CATALOGO[pieza_id]
    return build(pieza_id, **override, **(dict(detalle=False) if p.detalle and 'detalle' not in override else {}))
