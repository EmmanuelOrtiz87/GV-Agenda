# GV Agenda

![GentleVanguard · GV Agenda · Turnos, contactos, notas y recordatorios](cover.png)

GV Agenda guarda tus citas, contactos, notas y recordatorios en el dispositivo. Si atendés por
turnos, podés agendar una visita, asociarla a un contacto y encontrar después lo que anotaste. Podés
trabajar sin conexión.

[**Descargar GV Agenda**](https://github.com/EmmanuelOrtiz87/GV-Agenda/releases/latest) ·
[Instalación](#instalación) · [Primeros pasos](#primeros-pasos) ·
[Recorrido visual](#recorrido-visual) · [Ayuda](#ayuda)

Guardá una cita y volvé a localizarla por fecha en el mismo dispositivo.

**[Comprobar dónde queda guardada una cita](docs/uso.md)**

## Instalación

Abrí la versión publicada con una cuenta que tenga acceso al repositorio. En **Assets** elegí el
archivo de tu plataforma. Para usar la aplicación no necesitás clonar el código.

| Plataforma            | Cómo empezar                                                                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64           | Ejecutá el instalador `.exe`. Incluye Node.js. En Inicio buscá **GV Agenda**, elegí **1 - Iniciar Agenda** y luego **2 - Abrir Agenda**. Mantené abierta la consola mientras trabajás. |
| Android 8 o posterior | Instalá el APK de prueba. Funciona sin PC, sin cuenta y sin servidor.                                                                                                                  |
| macOS o Linux         | Usá el ZIP de la aplicación y seguí las instrucciones para ejecutar desde el código.                                                                                                   |

**Elegí dónde vas a llevar tu agenda.** El teléfono y la computadora conservan agendas
independientes. Los cambios de un dispositivo no aparecen automáticamente en el otro.

## Primeros pasos

1. En **Contactos**, creá una ficha con el nombre de la persona.
2. En **Calendario**, elegí el día y pulsá **Nuevo**. Indicá el motivo, la fecha y el horario. Si
   corresponde, asociá el contacto y elegí la frecuencia de repetición.
3. Pulsá **Agendar** y comprobá que la cita aparezca en el día elegido.
4. Si tenés que llamar antes de la cita, creá un recordatorio con la fecha de la llamada. Marcá la
   tarea como resuelta al terminar.

## Recorrido visual

![Vista de escritorio de GV Agenda con calendario, contactos y recordatorios](docs/screenshots/desktop-dark.png)

## Ayuda

- **El navegador no abre la agenda.** Verificá que el primer acceso de Inicio siga en ejecución y
  abrí [la agenda local](http://127.0.0.1:4196). Evitá levantar dos instancias en el puerto 4196.
- **Querés cerrar la aplicación.** En Windows pulsá Ctrl+C en la consola del servicio. Cerrar la
  pestaña deja el servicio activo.
- **Vas a actualizar Windows o cambiar de equipo.** Con el servicio detenido, copiá la carpeta
  `data` completa a un lugar seguro. La instalación habitual está en
  `%LOCALAPPDATA%\Programs\GV Agenda`. Conservá también los adjuntos. Para recuperar los datos usá
  una copia compatible y preservá primero los datos actuales.
- **Vas a desinstalar el APK.** Android guarda los datos en el almacenamiento local de la
  aplicación. Borrarlos o desinstalar puede eliminar la agenda. Conservá una copia de la información
  que necesites antes de hacerlo.

### Verificar la descarga

En PowerShell, desde la carpeta de descargas, reemplazá el nombre del archivo por el que bajaste.

```powershell
Get-FileHash .\GV-Agenda-1.0.4-Windows-x64.exe -Algorithm SHA256
```

Compará todos los caracteres con `SHA256-instaladores-Agenda.txt` de esa misma versión. Si difieren,
detené la instalación. El instalador de Windows actual no tiene firma Authenticode. La suma permite
comprobar el archivo, pero no identifica al editor ante Windows.

## Ejecutar desde el código

Descomprimí el ZIP de la aplicación en una carpeta con permisos de escritura o cloná el repositorio.
Instalá Node.js 24 LTS. Desde esa carpeta ejecutá `npm start` y abrí
[GV Agenda](http://127.0.0.1:4196). Mantené el servicio en la interfaz local.

Por defecto, la base y los adjuntos están en `data/`. Para usar otra carpeta, definí
`GV_AGENDA_DATA_DIR` al iniciar el servicio y al ejecutar los scripts (por compatibilidad con
instalaciones anteriores, si tu lanzador define `KAIROS_DATA_DIR`, esa ruta mantiene prioridad).
Cambiar la configuración no traslada los datos: comprobá la ruta antes de abrir una agenda
existente.

Con la aplicación detenida, `npm run backup` crea una copia de la base y los adjuntos en
`data/backups/`. El programa conserva las últimas 14 copias. Guardá otra fuera del equipo.

Para ejecutar las pruebas desde el repositorio, usá los siguientes comandos.

```sh
npm ci
npx playwright install chromium
npm test
npm run test:e2e
```
