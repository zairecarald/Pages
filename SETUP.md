# Grace: puesta en marcha

## 1. Supabase (ya hecho)
El proyecto "grace" ya esta creado, con las tablas, las reglas de privacidad y el almacenamiento privado, y `config.js` ya lleva su URL y su clave publica. Solo queda un ajuste opcional en el panel de Supabase (Authentication):
- Providers > Email: desactiva "Confirm email" para entrar al instante al crear la cuenta (si no, llega un correo que hay que confirmar).
- URL Configuration: pon como Site URL la direccion donde publiques Grace (por ejemplo https://zairecarald.github.io/Notion-Widgets/grace.html).

## 2. Publicar
Sube a la raiz del repo de GitHub Pages (junto a reader.html): `grace.html`, `habit.html`, `grace-core.js`, `config.js`, `sw.js`, `manifest.webmanifest` y la carpeta `icons/`. `schema.sql` y este archivo no hacen falta en la web.
`reader.html` y `reading.html` pueden seguir como estan para Notion; Grace es independiente.

## 3. Primer uso
- Abre `.../grace.html`, crea la cuenta (el boton "create an account") y entra.
- Ajustes > "import reads.json" copia tu catalogo actual de Notion a tu cuenta (una sola vez). Desde ahi se gestionan las obras desde Grace: en Options de un libro, "choose" > "add a new work", o "edit" si ya esta enlazada.
- Lo que ya tengas guardado en ese navegador (libros, progreso) se sube solo la primera vez que inicias sesion.
- En otro dispositivo: abre la misma direccion, entra con la misma cuenta. La biblioteca y el progreso aparecen; cada archivo se descarga la primera vez que lo abres y queda guardado para leer sin conexion.
- Instalar: en Chrome/Edge "Instalar Grace"; en Android, menu > "Anadir a la pantalla de inicio"; en iPhone, Compartir > "Anadir a pantalla de inicio".

## 4. Que se sincroniza
Biblioteca y series, progreso, marcadores, tiempo de lectura (se suma entre dispositivos), ajustes, texto leido por OCR, paginas mejoradas, plan de lectura y catalogo de obras. Los PDF/EPUB van al almacenamiento privado de tu cuenta.

## 5. Limites a vigilar (plan gratuito de Supabase, comprueba las cifras actuales)
- Almacenamiento de archivos: del orden de 1 GB en total y unos 50 MB por archivo. Un archivo mayor no se sube y el pie de la biblioteca mostrara "sync problem".
- Base de datos: del orden de 500 MB. El OCR de mucho manga ocupa bastante texto.
- Si borras un libro, se borra tambien de la nube y de los demas dispositivos.
- Cerrar sesion borra los datos de ese dispositivo (siguen en la nube); si quedan cambios por enviar, no te deja salir hasta que se sincronicen.

## 6. Siguiente fase
APK de Android: empaquetar esta misma web (Trusted Web Activity o Capacitor) una vez publicada con su direccion final.
