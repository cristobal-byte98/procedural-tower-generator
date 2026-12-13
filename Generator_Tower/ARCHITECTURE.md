# Generator_Tower · Mallas y circulación

## Exportación

Desde la raíz del proyecto, ejecuta en PowerShell con Node y Python 3 disponibles. Si el alias de Windows apunta a Microsoft Store, define la variable de entorno PYTHON con la ruta al ejecutable real.

```powershell
node tools/export_tower.js --seed alpha --floor 61-63 --out out/slice.json --godot-out out/assets/generated/pillars
node tools/export_tower.js --seed alpha --floor 61-63 --layout sectors --out out/sector.json --godot-out out/assets/generated/pillars
```

El modo habitual conserva las habitaciones y conexiones existentes. La opción `--layout sectors` genera un prototipo alternativo con tres galerías anulares, doce sectores lógicos por galería, escaleras de caracol y una conexión de escalera de mano cada tres pisos. Cada piso es propietario del ascenso que sale de él. El último ascenso de un tramo necesita el piso vecino para desembarcar.

## Contrato de importación

Copia el contenido de out a la raíz de un proyecto Godot 4.7 y agrega tower_spawner.gd. Importa los recursos y carga el manifiesto resuelto.

```gdscript
var bodies = TowerSpawner.new().spawn_from_file("res://slice.resolved.json", $Tower)
```

Las rutas de recursos predeterminadas parten de res://assets/generated. Los GLB contienen posiciones, normales, UV y color de vértice. Los OBJ conservan caras para inspección. Los archivos terminados en _col.obj contienen las colisiones estáticas. Las rampas sustituyen los peldaños en física. Las paredes mantienen las aberturas y omiten el relieve en colisión.

El campo replaces asigna cada sólido primitivo a una sola malla. Los elementos de juego restantes se instancian con su transformación completa. Las ventanas son vanos de la pared. El arreglo windows contiene metadatos. No se debe ejecutar el generador de ventanas independiente.

Los Marker3D llevan un diccionario tower_socket. La lógica del juego debe interpretar las posiciones y asociar escenas, interacción y persistencia. El prototipo incluye ubicaciones para enemigos, cofres, luces, escaleras y agua. No implementa los comportamientos del personaje, el combate, el desbloqueo de compuertas ni la simulación del agua.

## Verificación

Para comprobar ambos ejemplos en un proyecto temporal, copia check_tower.gd y tower_spawner.gd a la raíz junto con los dos manifiestos resueltos y sus recursos. Tras importar, ejecuta Godot con --headless --script res://check_tower.gd. Verifica presencia de colisiones, instancias visuales y marcadores. Comprueba cada centro de peldaño con un rayo de soporte y una cápsula vertical de 1,80 m por 0,35 m de radio situada 0,12 m sobre la rampa. No sustituye una partida con el controlador del juego.

Las particiones opcionales de WallSpec se definen mediante u y length. La unión se realiza sobre una columna completa de la cara interior. Las ramas se reservan fuera de las aberturas. Las bóvedas usan ArchSpec con mayor profundidad. Los cortes de discos son rectángulos alineados con los ejes dentro del núcleo cuadrado. Los cortes polares se expresan mediante ángulos y radios. Quedan fuera del contrato los recortes irregulares y las intersecciones arbitrarias entre ramas.
