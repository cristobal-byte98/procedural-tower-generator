"""Unico punto que localiza y carga los motores vecinos. El resto del paquete importa `S`, `P` y `write_glb` desde aqui."""
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
for carpeta in (RAIZ / 'Estructura_Generador', RAIZ / 'Generador_Pilares' / 'PillarEngine'):
    if str(carpeta) not in sys.path:
        sys.path.insert(0, str(carpeta))

import pillar as P  # noqa: E402,F401
import structure_engine as S  # noqa: E402,F401
from tower_glb import write_glb  # noqa: E402,F401
