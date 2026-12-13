# Congreso FEC · Plataforma de votación

Sistema de votación en tiempo real para unos 150 dispositivos (o más), cada uno con su propio usuario y contraseña.

## Qué hace

**Tres tipos de usuario**

| Rol | Qué puede hacer |
|---|---|
| **Administrador** | Crea, edita y elimina usuarios (uno por uno o 150 de una vez), restablece contraseñas y ve todas las preguntas. |
| **Crea preguntas** | Crea preguntas con 2 a 4 alternativas, abre y cierra la votación, ve los resultados y quién votó qué, y decide cuándo mostrar los resultados. |
| **Votante** | Ve las preguntas abiertas y vota una sola vez por pregunta. Ve los resultados solo cuando quien hizo la pregunta los muestra. |

**Otras funciones**

- Todo se actualiza solo, sin recargar la página: las preguntas nuevas aparecen al instante en los dispositivos y los votos llegan en vivo a quien hizo la pregunta.
- **Proyectar en pantalla**: una vista grande para mostrar en un proyector o TV. Muestra cuántos han votado y, cuando tú decidas, los resultados.
- **Ver quién votó qué**: los nombres agrupados por alternativa y la lista de quienes aún no votan.
- **Descargar CSV**: los resultados de cada pregunta, con el voto de cada persona, en un archivo que abre Excel.
- **Tarjetas imprimibles**: al crear usuarios puedes imprimir una tarjeta recortable por dispositivo, con su usuario, contraseña y la dirección de la página.
- **Una sesión por usuario**: si alguien entra con el mismo usuario desde otro dispositivo, se cierra la sesión anterior. Así cada usuario corresponde a un solo dispositivo.
- Las contraseñas se guardan cifradas. Por eso solo se ven al crearlas; si alguien pierde la suya, el administrador le genera una nueva.

---

## Cómo publicarla en internet (sin programar)

Vas a usar dos servicios:

- **GitHub**: guarda los archivos de la plataforma. Es gratis.
- **Railway**: mantiene la plataforma funcionando en internet y te da una dirección web. Revisa sus planes actuales en <https://railway.com/pricing>. Hay un plan gratuito con crédito limitado. Para un evento importante conviene el plan Hobby (5 dólares al mes), que te da más margen.

Tiempo estimado: unos 20 minutos.

### Paso 1. Sube los archivos a GitHub

1. Crea una cuenta en <https://github.com> (si no tienes).
2. Arriba a la derecha, haz clic en **+** → **New repository**.
3. Ponle un nombre, por ejemplo `plataforma-votacion`. Marca **Private** y haz clic en **Create repository**.
4. En la página que aparece, haz clic en el enlace **uploading an existing file**.
5. Descomprime el archivo `plataforma-votacion.zip` en tu computador. Abre la carpeta y **arrastra todo su contenido** (`server.js`, `package.json`, `README.md` y la carpeta `public`) a la página de GitHub.
   - Asegúrate de que la carpeta `public` quede subida con sus archivos adentro.
6. Abajo, haz clic en **Commit changes**.

### Paso 2. Crea el proyecto en Railway

1. Entra a <https://railway.com> y haz clic en **Login** → **Login with GitHub**. Autoriza el acceso.
2. Haz clic en **New Project** → **Deploy from GitHub repo**.
3. Si te lo pide, da permiso a Railway para ver tu repositorio (**Configure GitHub App**) y elige `plataforma-votacion`.
4. Railway detectará solo que es una aplicación Node.js y la pondrá en marcha. Espera a que aparezca como **Active** o **Success** (1 a 3 minutos).

### Paso 3. Agrega un volumen para que los datos no se pierdan (importante)

Sin esto, los usuarios y votos se borrarían cada vez que Railway reinicie la aplicación.

1. En el panel del proyecto, haz clic derecho sobre el espacio vacío (o usa el botón **Create** / **+**) y elige **Volume**.
2. Conéctalo a tu servicio `plataforma-votacion` y en **Mount path** escribe: `/data`
3. Haz clic en tu servicio → pestaña **Variables** → **New Variable**:
   - Nombre: `DATA_DIR`
   - Valor: `/data`
4. Railway volverá a desplegar la aplicación sola. Si no lo hace, haz clic en **Deploy**.

### Paso 4. Obtén la dirección web

1. Haz clic en tu servicio → **Settings** → sección **Networking** → **Generate Domain**.
2. Railway te dará una dirección del tipo `https://plataforma-votacion-production.up.railway.app`. Esa es la página que abrirán todos los dispositivos.

### Paso 5. Configura la plataforma

1. Abre la dirección. La primera vez verás la pantalla **Bienvenido**: crea tu cuenta de administrador. Hazlo apenas publiques la página, antes de compartir la dirección.
2. Ve a la pestaña **Usuarios**:
   - En **Crear muchos usuarios** deja prefijo `votante`, cantidad `150` y rol **Votante**. Haz clic en **Crear usuarios** (tarda unos segundos).
   - Aparecerá la lista de usuarios con sus contraseñas: **descárgala (CSV) o imprime las tarjetas en ese momento**.
   - Repite con prefijo `presentador`, la cantidad que necesites y rol **Crea preguntas**.
   - Si quieres que en los resultados aparezcan nombres reales, usa **Editar** en cada usuario para ponerle nombre. También puedes crear usuarios uno por uno con nombre.
3. En cada dispositivo abre la dirección e ingresa con su usuario y contraseña. La sesión queda guardada hasta por 30 días.

---

## Cómo se usa durante la votación

**Quien crea preguntas**

1. Escribe la pregunta y de 2 a 4 alternativas. Deja marcada la opción **Abrir la votación de inmediato** y haz clic en **Crear pregunta**. Si la desmarcas, queda como borrador para abrirla después.
2. Mira cómo llegan los votos en vivo. Con **Ver quién votó qué** ves los nombres.
3. Haz clic en **Cerrar votación** cuando termine el tiempo.
4. Haz clic en **Mostrar resultados a votantes** para que aparezcan en todos los dispositivos, o en **Proyectar en pantalla** para mostrarlos en grande.

**Votantes**

- La pregunta aparece sola en pantalla. Tocan una alternativa, confirman y listo. Cada persona vota una sola vez.

---

## Recomendaciones para el día del evento

- **Haz una prueba antes** con 3 o 4 dispositivos: un administrador, un presentador y dos votantes.
- Revisa que el lugar tenga buena conexión a internet para 150 dispositivos. Si dependen del WiFi del lugar, pregunta si soporta esa cantidad de conexiones; los datos móviles sirven de respaldo.
- Guarda la contraseña del administrador en un lugar seguro.
- Si un votante dice que lo "sacaron" de la sesión, probablemente alguien entró con su mismo usuario desde otro dispositivo. El administrador puede darle una **Nueva contraseña**.

---

## Para personas técnicas

- Node.js 18 o superior, **sin dependencias externas** (no requiere `npm install`).
- Iniciar localmente: `npm start` y luego abrir `http://localhost:3000`.
- Variables de entorno: `PORT` (por defecto 3000) y `DATA_DIR` (carpeta de `data.json`, por defecto `./data`).
- Tiempo real con Server-Sent Events (`/api/events`). Los avisos se agrupan cada 400 ms para no saturar el servidor con 150 clientes.
- Contraseñas con scrypt y sal; sesiones con token aleatorio (solo se guarda su hash) en una cookie HttpOnly y SameSite=Lax.
- Las acciones solo aceptan `application/json` (protección CSRF). Tras 8 intentos fallidos, el usuario queda bloqueado 5 minutos.
- Respaldo: descarga `data.json` del volumen. Contiene todos los usuarios, preguntas y votos.
- Probado con 150 sesiones simultáneas conectadas en tiempo real y 150 votos enviados a la vez: todos quedaron registrados en unos 100 ms, sin votos dobles.
