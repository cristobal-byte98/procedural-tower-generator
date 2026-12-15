# La torre que se reconoce desde otro piso

Este informe describe el prototipo inicial. La [versión actual de las salas, puentes y ventanas](ARCHITECTURE.md#salas-y-vistas-en-monuments) sustituye las vistas genéricas del primer anillo y amplía el ejemplo a los pisos 61–66.

Estudio de arquitectura y recorrido para Generator_Tower · Variante monuments

![Galería del piso 63, captura en Godot](monuments.png)

## Diagnóstico

La torre por sectores tiene tres anillos, doce sectores por anillo, una escalera helicoidal y una red hidráulica. En [sectors.js](src/sectors.js) el paso vertical es de 4,5 m. Las puertas cambian con la semilla, pero el centro y las cuatro nervaduras exteriores se repiten. Al salir de la escalera cuesta distinguir un piso del anterior. En el otro modo de generación, [tower100.js](src/tower100.js) ya identifica cinco estratos. Conviene aprovechar esa división en el modelo anular.

La propuesta consiste en que el jugador vea la misma estructura desde varios niveles. Al fondo de un pozo distingue un arco ancho. Un piso después, reconoce ese arco por encima de un antepecho. Al rodearlo descubre por las ventanas el anillo siguiente. La arquitectura puede dar información antes de introducir señales o texto.

La investigación combina entrevistas, análisis del espacio y publicaciones editoriales. Las medidas, la ubicación de los huecos y las reglas de generación que siguen son decisiones para esta torre. No son mediciones de las obras.

## Cinco referencias y cinco decisiones

### ICO · Reconocer el lugar al volver

En una [entrevista recuperada por GamesRadar](https://www.gamesradar.com/why-icos-castle-feels-real-place/), Fumito Ueda relaciona el castillo con la coherencia del recorrido, la cantidad de información visible y las marcas del tiempo en los materiales. En [OPS2](https://catsunderatree.wordpress.com/2008/05/09/ops2-interview-with-fumito-ueda-about-ico-february-2002/) explica la importancia de la plausibilidad arquitectónica.

**Aplicación.** El pozo mantiene su eje angular al subir. Los huecos cortan losas reales y los pretiles siguen su contorno. Al mirar por una ventana se ve la geometría de la galería vecina. La baranda del pozo y el alféizar de la ventana distinguen lo visible de lo transitable.

**Siguiente prueba.** Desde la entrada y el regreso, trazar rayos a tres puntos del arco dominante, a la altura de los ojos. Si queda oculto en ambas direcciones, mover la entrada o el hito. Una línea de visión despejada por sí sola no garantiza que el jugador lo recuerde.

### Shadow of the Colossus · Medir la distancia con repetición

El [equipo gráfico, en entrevista traducida](https://glitterberri.com/extended-developer-interview/the-graphic-designers-tell-it-straight-2/), describe referencias cotidianas de escala, niebla y simplificación del entorno lejano. El [análisis de la arquitectura de Ueda](https://wei-poon.github.io/dpubsem2/notabook/page3.html) explica cómo la reiteración de arcos prolonga visualmente un puente.

**Aplicación.** En una circunferencia de radio 7,22 m, la separación entre pilares es una cuerda de 30°. Se omite un apoyo para abrir una cuerda de 60°. Restando el espesor de la rosca resultan luces de unos 3,54 y 6,96 m. El visitante puede estimar la segunda comparándola con diez tramos menores. La escena usa niebla ligera para separar los planos.

**Siguiente prueba.** Reservar un vacío que permita ver el extremo de una pasarela desde dos pisos. Medir cuántos apoyos intermedios se distinguen desde la entrada y simplificar las mallas distantes antes de cargar más niveles.

### Demon's Souls · Ver el destino antes de acceder a él

[Ribbing y Melander, Universidad de Uppsala](https://uu.diva-portal.org/smash/get/diva2%3A935733/FULLTEXT01.pdf#page=17), analizan la puerta de Boletaria como objetivo visible y los atajos que se desbloquean durante la exploración. En el apartado visual, [Adam Rehmann](https://adamrehmann.artstation.com/projects/d8Gvkw) documenta para el remake una transición de formas románicas a góticas. Son evidencias de versiones distintas.

**Aplicación.** La ventana central del gran arco tiene prioridad. Las dos laterales se omiten individualmente si invadirían una puerta o dejarían menos de 45 cm de muro. En las plantas bajas los vanos son de medio punto y, desde la 46, apuntados. Las puertas y los enlaces originales se conservan.

**Siguiente prueba.** Mostrar una compuerta inaccesible desde el primer anillo. Colocar el mando en el segundo y usar la lógica de [circulación](src/cluster.js) para verificar que sea alcanzable antes de abrir. Comparar la distancia de vuelta con y sin atajo. Descartar el caso si el mando queda detrás de su propia puerta o si el retorno no se acorta.

### The Last Guardian · Mantener una referencia humana

En [GIGAZINE](https://gigazine.net/gsc_news/en/20170115-the-last-guardian-ueda-humito-interview), Ueda explica que dimensionar todos los espacios para un cuerpo de gran tamaño diluía la percepción de escala del pequeño. El equipo procuró ajustar los niveles a este último.

**Aplicación.** El visitante conserva una cámara a 1,62 m. El antepecho mide 1,10 m y el alféizar empieza a 1,12 m. El gran arco crece en anchura mientras las referencias cercanas conservan su tamaño. El recorrido se prueba con una cápsula de 1,80 m de altura y 0,35 m de radio.

**Siguiente prueba.** Usar dos gálibos, uno peatonal y otro para mantenimiento del acueducto. Una galería auxiliar podría atravesar el espesor de un contrafuerte y desembocar frente a un conducto inaccesible desde el recorrido principal. Verificar ambos recorridos por separado.

### Tower Dungeon · Un mismo edificio, territorios diferentes

Se toma como referencia el manga de Tsutomu Nihei. [Kodansha](https://kodansha.us/book/tower-dungeon/tower-dungeon-volume-1/) presenta la torre como escenario del ascenso. Los títulos oficiales de [la entrega del pozo](https://kmanga.kodansha.com/title/10604/episode/353846) y [el laberinto de pilares](https://kmanga.kodansha.com/title/10604/episode/366172) permiten identificar motivos espaciales. Estas fuentes no permiten deducir una planta completa ni atribuir al autor un algoritmo de diseño.

**Aplicación.** Cada estrato tiene una cadencia distinta. Una secuencia empieza con un suelo continuo y continúa con aberturas alineadas. Cambian el espesor del arco, el ritmo vertical y el tratamiento de la columna. El piso queda identificado por su relación con el vacío.

**Siguiente prueba.** En el nivel de fondo, colocar una función que explique el vacío, por ejemplo una cámara de decantación en la base o un elevador de carga en la zona habitada. Conservar huellas del uso anterior cuando cambie la función.

## Reglas implementadas

| Pisos | Carácter | Ciclo en plantas | Apertura angular | Radio del pilar | Arranque del arco |
|---|---|---:|---:|---:|---:|
| 1–20 | Cisternas | 2 | 42° | 0,37 m | 2,45 m |
| 21–45 | Galerías habitadas | 3 | 52° | 0,30 m | 2,60 m |
| 46–70 | Pozos de viento | 4 | 70° | 0,30 m | 2,70 m |
| 71–90 | Bóvedas altas | 5 | 80° | 0,35 m | 2,40 m |
| 91–100 | Aguja superior | 2 | 36° | 0,30 m | 2,65 m |

El ciclo se reinicia en el primer piso de cada estrato. La semilla y el nombre de la zona fijan el eje. El último ciclo de una zona puede quedar abreviado. [monuments.js](src/monuments.js) añade mallas y referencias a los apoyos usando los motores de pilares y estructuras existentes. El campo architecture registra planta, estrato, eje, fase, arco principal y corte cuando existe.

### Sección del ejemplo

```text
65   ━━━━━┓   ┏━━━━━━━━━━  galería  ·  fase 3
64   ━━━━━┓   ┏━━━━━━━━━━  galería  ·  fase 2
63   ━━━━━┓   ┏━━━━━━━━━━  galería  ·  fase 1
62   ━━━━━━━━━━━━━━━━━━━━  fondo    ·  fase 0
         3,99 4,94 m desde el eje
```

El hueco nuevo mide 95 cm en dirección radial. El acueducto ocupa otro espacio, dentro del núcleo de la escalera. El pozo abierto en la galería permite mirar entre niveles. No transporta agua ni aumenta la altura libre de toda la sala. El modelo no calcula resistencia de materiales.

## Reproducción y pruebas

Abrir el proyecto Godot vecino y ejecutar monuments.tscn con F6. A y D recorren el primer anillo, las flechas verticales cambian de piso, arrastrar gira la cámara y R restablece la mirada. F5 abre el visor general. Para probar el agua, abre aqueduct.tscn con F6. La cámara de inspección se mueve sobre un círculo y cambia de planta directamente.

Desde Generator_Tower, con Python 3 disponible en PYTHON si el alias de Windows apunta a la tienda, generar el ejemplo y reimportar las mallas en Godot.

```powershell
node tools/export_tower.js --seed alpha --floor 62-65 --layout monuments --out ../Godot/monuments.json --godot-out ../Godot/assets/generated/pillars
node --test test/monuments.test.js test/water.test.js test/architectural_contract.test.js
```

Las seis pruebas de Node pasaron. Se revisaron los datos de los cien pisos para alpha, la continuidad de exportaciones parciales y la conservación de enlaces y agua. En Godot, check_tower.gd del proyecto de ejemplo comprobó 720 posiciones del anillo, los tres huecos y 96 peldaños de los pisos 62–65. La comprobación física cubre este tramo y esta semilla. Queda pendiente una partida con controlador y una prueba de orientación con jugadores.

## Prioridad para la siguiente versión

1. **Hacer útil el arco principal.** Conectar la compuerta de retorno y medir cuánto acorta la vuelta. Es la mejora con más efecto sobre el recorrido actual.
2. **Dar una función al fondo.** Vincular canales, manchas de humedad y depósitos al caudal registrado. La piedra actual presenta humedad visual independiente del nivel de agua.
3. **Abrir salas de varias alturas.** Reservar el volumen antes de colocar losas, recalcular rutas laterales y validar el apoyo de las galerías que queden suspendidas.
4. **Medir el coste.** Comparar tiempos de fotograma con uno, cuatro y ocho pisos. Agrupar mallas repetidas y limitar luces con sombra antes de mostrar los cien niveles juntos.
