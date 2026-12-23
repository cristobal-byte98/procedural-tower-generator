# Generator_Tower · Mallas y circulación

La variante opcional `--layout monuments` extiende los sectores con arquerías, salas de varias alturas, puentes y acueductos. La [investigación de arquitectura](INVESTIGACION_ARQUITECTURA.md) documenta el primer prototipo.

## Salas y vistas en monuments

En el proyecto vecino Godot abre monuments.tscn y pulsa F6. Usa 1 para la galería, 2 para el sector de doble altura, 3 para el de triple altura, 4 para las ventanas y 5 para el mirador. A y D desplazan la cámara. Las flechas verticales cambian de piso. Arrastra para mirar y pulsa L para mostrar u ocultar las letras. El mirador es una cámara de inspección libre de colisiones.

El ejemplo actual incluye los pisos 61 a 66. Para regenerarlo desde Generator_Tower y después reimportar en Godot, ejecuta

```powershell
node tools/export_tower.js --seed alpha --floor 61-66 --layout monuments --out ../Godot/monuments.json --godot-out ../Godot/assets/generated/pillars
```

El anillo exterior incluye tres salas de 8,5 m y dos de 13 m de altura libre en este tramo. Los ejes de 135° y 315° evitan las nervaduras. Al final de la torre, el segundo eje pasa a ciclos de dos plantas desde la planta 97 para cerrar el último volumen. Los niveles altos recortan la losa y añaden un tablero fijo de 10,64 × 1,60 m con cables parabólicos. Cada arista que cruza un extremo del puente indica el punto intermedio en `via`. Los restos de columnas son estáticos. En [halls.js](src/halls.js) se definen las reglas.

Cada registro de `architecture.views` tiene una pared, un origen y un destino. Las ventanas E dan al exterior, las P a la baranda de un puente existente y las A a una caída del acueducto. Se eliminaron los vanos interiores genéricos del primer anillo. Las puertas radiales que coincidirían con el vacío se desplazan al sector vecino. El script check_tower.gd del proyecto de ejemplo prueba con rayos las líneas de visión tras la importación. No se regeneran vanos automáticamente si se modifica la escena a mano.

Los canales altos y las cascadas representan el caudal de la cisterna superior de cada sala. La animación reutiliza ese caudal sin sumar otro suministro al balance. Los colectores del fondo son visuales. No se simulan la flexión del puente, el derrumbe de las ruinas ni el llenado independiente de cada colector.

[Puente y canal](puentes.png) · [Ruinas y colector](ruinas.png) · [Ventana A](ventanas.png)

## Exportación

Desde la raíz del proyecto, ejecuta en PowerShell con Node y Python 3 disponibles. Si el alias de Windows apunta a Microsoft Store, define la variable de entorno PYTHON con la ruta al ejecutable real.

```powershell
node tools/export_tower.js --seed alpha --floor 61-63 --out out/slice.json --godot-out out/assets/generated/pillars
node tools/export_tower.js --seed alpha --floor 61-63 --layout sectors --out out/sector.json --godot-out out/assets/generated/pillars
```

Con `--kit`, cada muro se parte en módulos reutilizables de la [biblioteca modular](Biblioteca_Modular/README.md), y los módulos iguales comparten malla y colisión. En el layout normal, además, las salas, los pasillos y las escaleras se dimensionan en múltiplos de 3 m con muros de 0,5 m, así que la torre no es la misma que sin la opción. El modo habitual conserva las habitaciones y conexiones existentes. La opción `--layout sectors` genera un prototipo alternativo con tres galerías anulares, doce sectores lógicos por galería, escaleras de caracol y una conexión de escalera de mano cada tres pisos. Cada piso es propietario del ascenso que sale de él. El último ascenso de un tramo necesita el piso vecino para desembarcar.

## Contrato de importación

Copia el contenido de out a la raíz de un proyecto Godot 4.7 y agrega tower_spawner.gd y tower_water.gd. Importa los recursos y carga el manifiesto resuelto.

```gdscript
var bodies = TowerSpawner.new().spawn_from_file("res://slice.resolved.json", $Tower)
```

Las rutas de recursos predeterminadas parten de res://assets/generated. Los GLB contienen posiciones, normales, UV y color de vértice. Los OBJ conservan caras para inspección. Los archivos terminados en _col.obj contienen las colisiones estáticas. Las rampas sustituyen los peldaños en física. Las paredes mantienen las aberturas y omiten el relieve en colisión.

El campo replaces asigna cada sólido primitivo a una sola malla. Los elementos de juego restantes se instancian con su transformación completa. Las ventanas son vanos de la pared. El arreglo windows contiene metadatos. No se debe ejecutar el generador de ventanas independiente.

Los Marker3D llevan un diccionario tower_socket. La lógica del juego debe interpretar las posiciones y asociar escenas, interacción y persistencia. El prototipo incluye ubicaciones para enemigos, cofres, luces, escaleras y agua.

## Acueducto por sectores

Abre aqueduct.tscn en el proyecto vecino Godot y pulsa F6. La escena aqueduct.tscn muestra la red aislada de los pisos 61 a 63. Cierra la compuerta superior para ver cómo se llena y rebosa. Corta la entrada y abre las compuertas para vaciar el tramo. Arrastra para girar y usa la rueda para acercar.

El exportador con `--layout sectors` incluye un bloque `water` con cisternas de arriba abajo. TowerSpawner crea el nodo Aqueduct cuando existe ese bloque. Los manifiestos antiguos y la distribución convencional siguen funcionando sin red. En cada paso de física, la descarga depende de la apertura y de la raíz cuadrada de la fracción llena. El rebose evita superar los 600 L y pasa al piso inferior incluso con la compuerta cerrada. Se omite el tiempo de caída. La lámina del piso 1 representa el desagüe a nivel fijo. Los elementos del acueducto son visuales y quedan dentro del hueco central sin colisiones.

```gdscript
var red = $Tower/Aqueduct
red.supply = 72.0 # litros por segundo en la entrada del tramo
red.set_gate(63, 0.5) # piso y apertura entre 0 y 1
red.overflow_started.connect(func(piso): print("Rebose en ", piso))
```

Cada tramo comienza con su propio suministro. Al cargar varios tramos por separado, el juego debe transferir el caudal de salida entre ellos y guardar los volúmenes si se desea persistencia. El campo discharged acumula los litros que salieron del tramo. Para probar el balance, ejecuta Godot con `--headless --script res://check_water.gd` desde el proyecto de ejemplo.

## Verificación

Para comprobar ambos ejemplos en un proyecto temporal, copia check_tower.gd y tower_spawner.gd a la raíz junto con los dos manifiestos resueltos y sus recursos. Tras importar, ejecuta Godot con --headless --script res://check_tower.gd. Verifica presencia de colisiones, instancias visuales y marcadores. Comprueba cada centro de peldaño con un rayo de soporte y una cápsula vertical de 1,80 m por 0,35 m de radio situada 0,12 m sobre la rampa. No sustituye una partida con el controlador del juego.

Las particiones opcionales de WallSpec se definen mediante u y length. La unión se realiza sobre una columna completa de la cara interior. Las ramas se reservan fuera de las aberturas. Las bóvedas usan ArchSpec con mayor profundidad. Los cortes de discos son rectángulos alineados con los ejes dentro del núcleo cuadrado. Los cortes polares se expresan mediante ángulos y radios. Quedan fuera del contrato los recortes irregulares y las intersecciones arbitrarias entre ramas.
