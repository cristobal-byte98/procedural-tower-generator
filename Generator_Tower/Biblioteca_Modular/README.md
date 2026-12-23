# Biblioteca modular

Catálogo de piezas de castillo para el generador, siguiendo las reglas de un kit modular de 9 ft × 9 ft × 18 in. Todas las piezas comparten una rejilla, un marco local y un formato de malla. Así encajan entre sí y con los muros que ya produce `structure_engine.py`.

## Módulo

| Medida | Valor | Origen en el kit |
|---|---|---|
| `M` módulo de muro | 3,0 m | 9 ft |
| `T` grosor y bloque 1x | 0,5 m | 18 in (M/6) |
| `H` altura de piso | 3,0 m | 9 ft |
| Divisiones | M, M/2, M/3, M/6 | "blocks sized to be even divisions of 9'" |
| Peldaño | 0,375 × 0,1875 m | 16 peldaños suben un piso en 2 módulos (26,6°) |
| Almena | 0,75 m de ancho y alto | periodo M/2, media almena en cada extremo |

Se conserva la relación 6:1 del kit. Todas las medidas, salvo M/3, son múltiplos de la rejilla de 0,25 m del generador.

## Marco local

El origen está en el centro de la huella, en el suelo. +Y apunta arriba y +Z hacia la cara exterior. El `yaw` está en grados y equivale a `rotation.y` de Godot. Un muro de largo L ocupa x ∈ [-L/2, L/2] y z ∈ [-T/2, T/2]. Las bóvedas y los arcos usan como origen su línea de arranque, así que se colocan a y = H. Las losas y los techos tienen la cara superior en y = 0. `tramo_M` y `techo_tramo` tienen el origen al pie del tramo y suben hacia +X.

## Reglas de encaje

Siguen la lámina *Basic Building Instructions For Interiors*. Las aplica `sala()`.

- Los interiores miden múltiplos de M y los muros van entre postes 1x en las esquinas.
- Dos salas vecinas comparten muro, con un paso entre ejes de n·M + T. La segunda sala usa `omitir=('O',)` para el lado compartido.
- En un lado par, un elemento centrado (chimenea, ventana o puerta) lleva medios muros a cada lado: 4'6" + 9' + 4'6".
- `coronar(nx, nz, tipo, origen)` cierra el anillo de una sala con `'almenas'`, `'parapeto'` o `'cornisa'`, con cada esquina girada hacia fuera. Las esquinas de coronación miran a +Z y -X, como `esquina_L`: si las colocas a mano, tienen que ir giradas.
- `pasillo(medios)` arma un pasillo de n medios módulos y `caja_escalera()` una escalera recta cerrada que sube 4 m. Miden M de ancho por fuera.
- Con `columnas=True` se colocan columnas en los nudos interiores. Con techo de vigas se usa `columna_sala`, que llega justo bajo las vigas.

```python
import kit_engine as K
piezas = K.sala(2, 1, {'N': 'chimenea', 'S': 'puerta_romanica'}, columnas=True)
vecina = K.sala(1, 1, origen=(2 * K.M + K.T, 0, 0), omitir=('O',))
assert not K.solapes(piezas + vecina)
```

## Código

| Archivo | Contenido |
|---|---|
| `kit_engine.py` | Fachada: reúne la API pública bajo `K` |
| `kit/medidas.py` | Constantes del módulo |
| `kit/motores.py` | Único punto que carga `structure_engine`, `pillar` y `tower_glb` |
| `kit/malla.py` | Extrusores y utilidades de malla |
| `kit/aspecto.py` | UV, atlas de piedras, láminas de madera y tono de cada cara |
| `kit/guarnicion.py` | Sillería que enmarca puertas, ventanas y hornacinas |
| `kit/silleria.py` | Piedras con juntas: `hiladas()`, `despiece()`, `fuste()` y `pilar()` |
| `kit/paramento.py` | Muro de sillares, liso o con un vano, recto o curvo |
| `kit/muros.py`, `coronaciones.py`, `esquinas.py`, `escaleras.py`, `columnas.py`, `cubiertas.py` | Constructores de piezas |
| `kit/catalogo.py` | `CATALOGO`, `build()`, `build_colision()` y `VERSION` |
| `kit/salas.py` | `sala()`, `coronar()`, `pasillo()`, `caja_escalera()`, `solapes()` |
| `kit/exportar.py` | Validación y escritura; lo comparten `build_kit.py` y `build_tower_structure.py` |
| `kit_modular.py` | Modulador de la torre (`--kit`) |
| `vista/catalogo.html` | Plantilla de la vista previa |
| `materiales/materiales.py` | Materiales de Blender, horneado de texturas e instalación en Godot |

### Añadir o cambiar una pieza

1. Escribe o edita su constructor: una función que recibe parámetros y devuelve una malla cerrada.
2. Declárala en `kit/catalogo.py`. `caja` es lo que ocupa en la rejilla, `desde` su esquina mínima si no está centrada y `salientes` las cajas de lo que sobresale. No hace falta tocar `solapes()` ni las pruebas.
3. Si tiene adornos que no deben colisionar, acepta `detalle=False` en el constructor y marca `detalle=True` en la entrada.
4. Si cambia la geometría de una pieza existente, sube `VERSION`. Forma parte del hash de caché de las piezas del kit en la torre: sin ese cambio se reutilizarían las mallas viejas. Los muros y losas del motor conservan su caché.
5. Ejecuta `python Biblioteca_Modular/tests/run.py --actualizar-huella`. Las pruebas fallan si cambia una pieza y no la `VERSION`.

## Materiales

Roca y madera de un castillo abandonado, procedurales. Todo parte de un mapa de altura esculpido en Blender (cantos comidos, desconchones, grietas, poros, veta, fendas); la normal, la oclusión y la suciedad de los huecos se calculan de esa misma altura.

`materiales/materiales.blend` tiene dos grupos de nodos, `Roca` y `Madera`, y un material por cada nombre que usan las mallas:

| Material | Grupo | Uso |
|---|---|---|
| `sillar` | Roca | Atlas de piedras enteras ya gastadas. Lo usan los sillares, losas, dovelas y cercos |
| `masonry_wall`, `cut_stone` | Roca | Textura continua para lo que no es una piedra rectangular: fustes, molduras, piezas grandes |
| `fracture`, `water_moss` | Roca | Roturas y zócalo con musgo |
| `wood` | Madera | Cuatro tablas y dos vigas, con clavos cada metro |

Para mejorar uno:

1. Si no tienes `materiales.blend` (no va en el repositorio), créalo con `python materiales/materiales.py crear`. Ábrelo, elige el material y mueve los controles del nodo. Roca: siete colores, desgaste, desconchado, grietas, poros, estratos, labra, relieve, óxido, costra, líquenes, musgo, suciedad y rugosidad. Madera: cinco colores, envejecido, veta, nudos, fendas, podredumbre, clavos, musgo, suciedad, relieve y rugosidad.
2. Guarda y ejecuta `python materiales/materiales.py hornear wood` (sin nombre, todos). Con `--borrador` hornea a media resolución, para probar deprisa. Escribe en `texturas/` color, normal, ORM (oclusión, rugosidad, metal) y altura.
3. `python materiales/materiales.py vista` renderiza piezas reales en `materiales/vista/`, y `python build_kit.py` lleva las texturas al visor (botón *Materiales*).
4. `python materiales/materiales.py godot <carpeta del proyecto>` copia a `assets/materials/` las texturas, `abandonado.gdshader` y un `.tres` por material. Si se repite, actualiza texturas y shader y respeta los `.tres`, que pueden tener ajustes del inspector. `tower_spawner.gd` los asigna por nombre de superficie cuando no se le pasa un material.

`abandonado.gdshader` da relieve con el mapa de altura (se apaga con la distancia) y reparte humedad y chorretones en coordenadas del mundo, para que no se repitan de un módulo a otro. Expone `relieve`, `relieve_alcance`, `normal_fuerza`, `oclusion`, `intemperie` y `tinte`.

**Uniones entre piezas.** En las hiladas impares la piedra sigue de una pieza a otra, y en el corte no debe verse junta. Quien construye esa piedra la marca con `aspecto.trabar(malla, tipo, k, corte)`: `muro` (media piedra), `poste` (el centro de esa piedra), `losa` (media losa o dovela) o `corrida` (una moldura). `variar` da entonces el mismo tono a las dos partes. En muros y postes cada pieza elige su mitad por separado: al hornear, `igualar_cortes` deja iguales las seis celdas `PASANTES` junto a sus cortes, y cualquier mitad casa con cualquier otra. Las losas y molduras usan la misma piedra a los dos lados. Si añades una pieza que acaba enrasada con su vecina, márcala; las pruebas comparan textura y tono a los dos lados del corte.

**Versiones.** Las piezas que más se repiten (muros lisos, poste, `losa_M`, `losa_M2` y las dos `losa_pasillo`) tienen tres mallas visibles con otras piedras, grietas y musgo: `muro_M`, `muro_M_v1` y `muro_M_v2`. Medidas y colisión son las mismas y todas casan entre sí. `version_en(pos, versiones)` elige una según el sitio, así que el mismo castillo sale siempre igual y dos módulos seguidos no llevan la misma. `sala()`, `pasillo()` y las demás ya ponen `version` en cada colocación, y la torre con `--kit` también. Para dar versiones a otra pieza, pon `versiones=3` en su entrada del catálogo. Si una piedra del atlas tiene una marca que se reconoce repetida, cámbiale la semilla en `RESEMBRAR` (`materiales.py`).

`kit/aspecto.py` decide qué trozo de textura lleva cada cara: busca la celda del atlas de su tamaño, prefiere las de musgo al pie y en lo que mira al cielo, evita repetir una piedra y da a cada una su tono (`tonos` en la malla). El mismo archivo define el reparto del atlas que usa el horneado: si cambias `_FILAS` o `LAMINAS`, ejecuta `crear --rehacer` y `hornear`. `crear` no pisa el `.blend` que haya, salvo con `--rehacer`.

## Catálogo

| Categoría | Piezas |
|---|---|
| Muro | `muro_M`, `muro_M2`, `muro_M3`, `muro_dobleM`, `muro_ruina`, `muro_humedo` |
| Ventana | `ventana_romanica`, `ventana_romanica_peq`, `ventana_ojival_peq`, `ventana_lanceta`, `aspillera` (en cruz), `aspillera_simple` |
| Puerta | `puerta_romanica`, `puerta_ojival`, `puerta_recta`, `arcada`, `arcada_ojival`, `gatera` |
| Nicho | `chimenea`, `hornacina` (la capa trasera sobresale T hacia el exterior) |
| Esquina | `poste` (1x), `esquina_L`, `pilastra` |
| Coronación | `almenas_M`, `parapeto_M`, `cornisa_M` (0,45 m de vuelo) y sus esquinas `poste_almenado`, `poste_parapeto`, `poste_cornisa` |
| Escalera | `escalera_maciza`, `escalera_arco` (arco rebajado de 1,1 m bajo el tramo), `escalon_4` |
| Columna | `columna`, `columna_sala`, `columna_rota`, `columna_base` |
| Cubierta | `boveda_canon`, `arco_fajon`, `losa_M`, `losa_M2`, `techo_vigas` |
| Pasillo | `losa_pasillo_M`, `losa_pasillo_M2`, `techo_pasillo_M`, `techo_pasillo_M2`, `descanso`, `tramo_M`, `techo_tramo` (los muros son `muro_M` y `muro_M2`) |

Los muros con vanos curvos los genera el motor existente, con su topología ortogonal. Las piezas nuevas se extruyen con el mismo `_assemble` y son sólidos cerrados, o varios juntos. Las escaleras llevan un triángulo recto por peldaño. Los fustes de las columnas vienen de `PillarEngine`. Cada pieza admite parámetros: `K.build('muro_M', length=1.5)`.

Detalles de las piezas:

- Puertas y ventanas llevan una guarnición de sillería por la cara exterior, definida en `kit/guarnicion.py`:
  - El arco tiene dovelas de juntas radiales y una clave centrada. Mide 16 cm de ancho en todo su recorrido.
  - Las jambas son sillares entre un plinto (o el alféizar, en las ventanas) y una imposta en el arranque del arco. Los vanos rectos llevan dintel.
  - Sobresale 6 cm, y 8,5 cm en la clave, las impostas, los plintos y el alféizar.
  - Acaba bajo las vigas (2,67 m) para no chocar con la sala vecina. Si un vano es muy alto se estrecha entera por igual, y por debajo de 8 cm la pieza da error.
- Las puertas tienen un umbral de 3 cm y la chimenea una solera. Tapan el hueco del suelo bajo el muro, también en la colisión.
- Las aspilleras miden 12 cm por fuera y se abren hacia el interior.
- La chimenea tiene jambas, repisa, campana y hogar. Entra 0,5 m en la sala a ras de suelo y 0,32 m por encima.
- `muro_ruina` baja hasta 1,25 m y conserva la altura completa en los extremos, para casar con los muros vecinos. Deja pasar la vista: no sirve para cerrar una sala. `seed` cambia la rotura.
- `muro_humedo` tiene una franja de musgo irregular de hasta 1 m. `seed` y `musgo` la cambian.
- Las almenas son de sillería a matajunta, con albardilla a dos aguas, alféizar inclinado en las troneras y un cordón a la altura del adarve. Solo vuelan hacia fuera: por dentro quedan enrasadas.
- `cornisa_M` apoya una losa volada en arquillos de medio punto sobre ménsulas, una cada M/4.
- `esquina_L` lleva una cadena de sillares largos y cortos; `pilastra`, plinto, basa, fuste y capitel.
- Las aspilleras tienen una placa de piedra por fuera.
- Los peldaños llevan una losa con bocel. La altura de la huella es la misma que en la colisión.
- Bóvedas y arcos son de 13 dovelas con clave. Los suelos de losa van a matajunta y los techos de pasillo muestran losas atravesadas.
- Los muros son de sillares a matajunta (`kit/paramento.py`), y también los que llevan dentro puertas, ventanas, nichos y coronaciones. Las hiladas (0,42 y 0,33 m) son las mismas en todas las piezas: casan entre vecinas y entre pisos. Cada vano lleva jambas, alféizar y dintel, y su hueco es el del motor.
- `poste` lleva las mismas hiladas que el muro y se traba con él: en las pares pone una piedra propia y en las impares la del muro lo cruza de lado a lado.
- `muro_ruina` pierde sillares enteros, con el borde roto; `muro_humedo` lleva el musgo sobre las piedras.
- La colisión de todos ellos sigue siendo lisa.
- En la torre con `--kit`, los muros a la rejilla llevan `acabado: "silleria"` en el manifiesto: cambia la malla visible, no la colisión ni la distribución. Sin ese campo se hornea el muro liso del motor.

## Uso

```powershell
python Biblioteca_Modular/build_kit.py
```

```powershell
python Biblioteca_Modular/tests/run.py
```

`build_kit.py` escribe en `Biblioteca_Modular/out/` lo siguiente:

- `kit/<pieza>.obj`, `.glb` y `_col.obj`. La colisión omite los adornos.
- `catalogo.json`, con la versión, las cajas nominales, los límites con salientes y las rutas `res://assets/generated/kit/…`.
- `escena_demo.json`.
- `catalogo.html`, una vista 3D con catálogo por categorías, escena de ejemplo, dorso y mallas de colisión. Hay que servirla por HTTP, por ejemplo con `python -m http.server --directory Biblioteca_Modular/out`, y necesita internet para three.js.

En el manifiesto de la torre, `build_tower_structure.py` acepta `{"kind": "kit", "spec": {"pieza": "chimenea", "params": {}}}`. Produce OBJ, colisión y GLB con la misma caché por hash que los muros.

## Modulador de la torre (`--kit`)

`kit_modular.py` parte cada muro del manifiesto de la torre, recto o anular, en módulos. Se activa con `--kit`:

```powershell
node tools/export_tower.js --seed alpha --floor 61-66 --layout monuments --kit --out ../Godot/monuments.json --godot-out ../Godot/assets/generated/pillars
```

- Cada vano, o grupo de vanos cuyos márgenes de 0,75 m se solapan, queda centrado en su propio módulo.
- El muro libre se reparte en módulos iguales de unos M (3 m).
- Un hueco de menos de 1,6 m entre dos vanos se reparte a medias entre ellos.
- Si el motor no puede mallar un módulo, se une con su vecino.
- Los módulos de un anillo se generan centrados en el ángulo 0 y se colocan con `yaw` igual a su ángulo central. Así, los módulos iguales de todo el anillo comparten la misma Spec.
- Las Specs van redondeadas al milímetro. Los módulos iguales comparten hash, y por tanto OBJ, GLB y colisión, que el spawner de Godot carga una sola vez.
- El primer módulo de cada muro hereda `replaces` y `windows`. Todos llevan `parent`, con el id del muro original, y `kit` (`u0`, `u1`, `modulo`, `vanos`).

Resultado en los manifiestos de ejemplo (pisos 61 a 63, o 61 a 66 en monuments):

| Layout | Muros → módulos | Mallas únicas | Caras únicas a hornear |
|---|---|---|---|
| normal (`slice`, con las medidas clásicas) | 31 → 112 | 24 → 52 | 4223 → 3004 |
| `sectors` | 9 → 214 | 8 → 16 | 8656 → 874 |
| `monuments` | 18 → 431 | 11 → 33 | 14048 → 2308 |

Las caras visibles en escena apenas cambian (±10 %). Los tests comprueban, muro a muro, que los módulos reproducen el original: mismo volumen, misma caja, vanos en la misma posición del mundo, sin huecos ni solapes entre módulos y `replaces` sin duplicar. En los anillos la caja difiere unos milímetros porque módulos y anillo facetan el círculo con cuerdas distintas.

## La torre a la rejilla

Con `--kit`, el layout normal también cambia de medidas: el solver compone cada piso con el módulo M (`GRID` en [tower100.js](../src/tower100.js)). Desde código es `generateTowerSlice(seed, piso, n, { grid: true })`, y el manifiesto lo indica en `metadata.grid`.

| Medida | Clásica | Rejilla |
|---|---|---|
| Sala principal (interior) | 10 o 12 × 7 m | 12 × 6 m (4 × 2 módulos) |
| Alas | 10 × 6 m | 9 × 6 m (3 × 2) |
| Alcobas | 6 × 6 o 5 × 5 m | 6 × 6 m (2 × 2) |
| Muros | 0,25 m | 0,5 m (T) |
| Altura libre | 3 a 5 m | 3 o 4,5 m (H o 1,5 H) |
| Pozo junto a la escalera recta | 8 m | 7,5 m (2,5 M) |

- Cada puerta y ventana de un muro recto queda en el centro de un módulo. Dos vanos nunca comparten módulo.
- Todos los muros rectos se parten en piezas exactas: M, M/2 y postes de esquina T × T (`grid_wall` en `kit_modular.py`).
- Los pasillos y las cajas de escalera también son piezas (perfil `GRID` en [connect.js](../src/connect.js)):
  - Por fuera miden M de ancho: muro T, 2 m libres y muro T. La puerta de la rotonda conserva su hueco de 1,6 m.
  - La altura libre es de 2,6 m. Con el techo de 0,4 m suma H, así que los muros laterales de un pasillo son los mismos que los de una sala.
  - Los muros de una escalera se apilan en hiladas de 3 y 4,5 m, las dos alturas de las salas.
  - La escalera recta es tramo (M), descanso (M/2) y tramo (M). En la escalera en L, el descanso se coloca a 2,5 m para que sus muros midan hiladas enteras, y las esquinas llevan poste T × T.
  - En el manifiesto, estas entradas llevan `edge`. Los tramos siguen siendo `kind: stair`, con su rampa de colisión.
- La misma semilla da una torre distinta con y sin `--kit`. No mezcles en una partida tramos de los dos modos.

En los pisos 21 a 24 de la semilla `alpha`, las 154 piezas de los muros rectos de las salas salen de 8 mallas. Los 12 pasillos y escaleras usan 162 piezas de 20 mallas; las 104 de sus muros salen de 6, y 3 de ellas son las de las salas. Lo comprueban `test/grid.test.js` y `tests/run.py`.

## Pendiente

- La bóveda de arista o crucería: por ahora hay bóveda de cañón y arcos fajones.
- La escalera de caracol del kit: el motor ya la tiene en `StairSpec(sweep=…)`, pero falta llevarla al módulo.
- `water_moss` es una placa con borde recortado: la textura deja ver piedra entre el musgo, pero la silueta de la malla se nota.
- Las rotondas tienen radio interior 1,5 M y muro T, pero su arco no es un número entero de módulos.
- Los layouts `sectors` y `monuments` son anulares y conservan sus medidas. Con `--kit` solo se trocean.
- Las tapas de las columnas usan un abanico de triángulos finos heredado de `PillarEngine`.
