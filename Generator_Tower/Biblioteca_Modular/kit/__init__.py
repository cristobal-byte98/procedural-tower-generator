"""Biblioteca modular de piezas de castillo. Y arriba, metros, solo biblioteca estandar de Python 3.

  medidas     constantes del modulo (M, T, H...)
  motores     unico punto que carga structure_engine, pillar y tower_glb
  malla       extrusores y utilidades de malla
  silleria    piedras con juntas: hiladas(), despiece(), fuste() y pilar()
  guarnicion  silleria que enmarca puertas y ventanas
  paramento   muro de sillares, liso o con un vano, recto o curvo
  muros, coronaciones, esquinas, escaleras, columnas, cubiertas   constructores de piezas: funcion(parametros) -> malla
  catalogo    Pieza, CATALOGO, build(), VERSION
  salas       colocacion: sala(), coronar(), pasillo(), caja_escalera(), solapes()
  exportar    validacion y escritura de OBJ, GLB y colision

Cada modulo solo importa de los que estan por encima en esta lista.

Marco local comun a TODAS las piezas (lo que coloca una entrada de `sala()` o del manifiesto):
  origen = centro de la huella en el suelo (y = 0); +Y arriba; +Z = cara exterior en las piezas tipo muro.
  Una pieza de muro de largo L ocupa x en [-L/2, L/2], z en [-T/2, T/2]. Un poste ocupa [-T/2, T/2] en x y z.
  Las bovedas y arcos tienen el origen en el centro de su linea de arranque (se colocan a y = H).
  Las losas tienen la cara superior en y = 0. El techo de vigas cuelga bajo y = 0.

Cada pieza es un solido cerrado, o varios (`parts`), con las normales hacia fuera.
"""
