"""Fachada de la biblioteca modular: reune la API publica del paquete `kit` bajo un solo nombre.

    import kit_engine as K
    piezas = K.sala(2, 1, {'N': 'chimenea', 'S': 'puerta_romanica'})

El codigo esta en kit/ (ver el mapa de modulos en kit/__init__.py).
"""
from kit.catalogo import CATALOGO, VERSION, Pieza, build, build_colision  # noqa: F401
from kit.columnas import columna  # noqa: F401
from kit.coronaciones import muro_almenado, muro_cornisa, poste_almenado, poste_cornisa  # noqa: F401
from kit.cubiertas import arco, boveda_canon, losa, losa_pasillo, techo_pasillo, techo_vigas  # noqa: F401
from kit.escaleras import arco_bajo_escalera, escalera, techo_tramo, tramo  # noqa: F401
from kit.esquinas import esquina_L, pilastra, poste  # noqa: F401
from kit.exportar import comprobar, exportar, obj  # noqa: F401
from kit.guarnicion import guarnicion  # noqa: F401
from kit.malla import bounds, box, elevation, merge, plan, transform, tronco, volumen  # noqa: F401
from kit.medidas import *  # noqa: F401,F403
from kit.muros import arcada, aspillera, chimenea, hornacina, muro, muro_humedo, muro_puerta, muro_ruina, muro_ventana  # noqa: F401
from kit.paramento import paramento, paramento_spec  # noqa: F401
from kit.salas import CORONAS, LADOS, caja_escalera, caja_mundo, con_version, coronar, pasillo, sala, solapes, version_en, volumenes_mundo  # noqa: F401
