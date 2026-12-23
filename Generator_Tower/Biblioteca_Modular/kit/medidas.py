"""Medidas del modulo. Escala del kit de referencia (9 ft x 9 ft x 18 in, relacion 6:1) en la rejilla de 0,25 m del generador."""

M = 3.0                  # modulo de muro (9 ft). Divisiones exactas: M, M/2, M/3, M/6
T = 0.5                  # grosor de muro y bloque "1x" (18 in) = M / 6
H = 3.0                  # altura de un piso del kit
MERLON_H = 0.75          # altura de la almena sobre el muro
MERLON_W = 0.75          # ancho de almena y de tronera: periodo M/2, media almena en cada extremo (tilea y cierra en los postes)
STEP_RISER = H / 16      # 0,1875 m: 16 peldanos por piso
STEP_TREAD = 2 * M / 16  # 0,375 m: un tramo de un piso ocupa 2 modulos de largo (26,6 grados)
STAIR_W = M / 2
PASO_W = M - 2 * T       # 2,0 m: ancho libre de un pasillo o de una caja de escalera; por fuera miden un modulo
PASO_H = 2.6             # altura libre; con su techo (0,4) llega justo a H y los muros laterales son los de las salas
PASO_TECHO = H - PASO_H
TRAMO_N = 10             # peldanos de un tramo cerrado: sube TRAMO_N * TRAMO_RISER = 2 m en un modulo
TRAMO_RISER = 0.2
TRAMO_SUBE = TRAMO_N * TRAMO_RISER
TECHO_TABLA = 0.08       # entablado
TECHO_VIGA = 0.25        # canto de las vigas
TECHO_H = TECHO_TABLA + TECHO_VIGA
MATERIALS = ('masonry_wall', 'cut_stone', 'sillar', 'water_moss', 'fracture', 'wood')
