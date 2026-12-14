# Demo con el back en GitHub Codespaces

Guía para levantar el back en un Codespace y usarlo desde el front de Render.
Sirve para demos: Render no tiene Docker, así que ahí la ejecución de código
queda deshabilitada, y en el Codespace sí corre en contenedores.

Cada uno usa su propio Codespace y lo paga su cuenta. Con GitHub Pro (incluido
en el pack de estudiante) hay 180 horas-núcleo y 20 GB por mes: con la máquina
de 2 núcleos son unas 90 horas. Si la cuenta no tiene medio de pago, al llegar
al límite GitHub frena el Codespace y no cobra.

El repo trae un `.devcontainer`: al crear el Codespace se instalan las
dependencias, y cada vez que se abre se arma el sandbox (si falta) y se
levanta el back solo, en una terminal propia del editor.

## Una sola vez

### 1. Configurar Codespaces

En github.com/settings/codespaces:

- **Default idle timeout**: 240 minutos.
- **Codespace user secrets** → **New secret**, uno por variable, cada uno con
  acceso al repo `uca-pid/2025-simuladores-back`. Los valores son los del back
  en Render (Environment), no los del `.env` local:
  - `DATABASE_URL`
  - `JWT_SECRET`
  - `SHUFFLE_SECRET`
  - `CLOUDINARY_URL`
  - `MOODLE_TOKEN_ENCRYPTION_KEY`
  - `EXAMLINE_AUTOSTART` = `si` (sin esto el back no arranca solo)
  - Opcionales: `JWT_EXPIRES_IN` (si no está se usa `2h`), `FRONTEND_URL`
    (si no está se usa `https://examlinetf.onrender.com`), y para los mails
    `RESEND_API_KEY` y `RESEND_FROM_EMAIL`.

El nombre del secreto va solo, sin espacios ni comillas. Los valores no se
pasan por chat: pedíselos a quien administre Render.

`EXAMLINE_AUTOSTART` existe para que un Codespace de desarrollo no levante solo
un back de producción contra la base: sólo arranca en los Codespaces de quien
lo cargó.

### 2. Crear el Codespace

En el repo del back → **Code** → **Codespaces** → **Create codespace on thiago**
(o la rama que corresponda). La máquina de 2 núcleos alcanza.

La primera vez tarda varios minutos: instala las dependencias, arma las
imágenes del sandbox y levanta el back.

Si ya tenías un Codespace creado antes de que existiera el `.devcontainer`:
abrilo, corré `git pull` en la terminal y después Ctrl+Shift+P → **Codespaces:
Rebuild Container** → **Rebuild** (no Full Rebuild).

### 3. Hacer público el puerto

Pestaña **Puertos** (o el ícono de antena de la barra de abajo) → fila 4000 →
clic derecho → **Visibilidad del puerto** → **Pública**. La dirección es
`https://<nombre-del-codespace>-4000.app.github.dev` y no cambia mientras
exista el Codespace.

### 4. Apuntar el front al Codespace

En Render → servicio del front → **Environment** →
`REACT_APP_BACKEND_URL` = la dirección del puerto, sin `/` al final →
**Save, rebuild and deploy**. La variable se mete al compilar, por eso hace
falta el deploy.

El front de Render es uno solo: si otro compañero lo apunta a su Codespace, deja
de andar con el tuyo. Para probar en paralelo, cada uno puede correr el front
en local con su propia `REACT_APP_BACKEND_URL`.

## Cada vez que se usa

1. **Prender:** abrir `https://github.com/codespaces/<nombre-del-codespace>`
   (conviene guardarlo como favorito; si aparece **Restart codespace**, tocarlo)
   y esperar 1 o 2 minutos. Al abrirse el editor aparece sola una terminal que
   termina en `Server ready at: http://localhost:4000`: no cerrarla, porque
   cerrarla apaga el back. El back sólo arranca con el editor abierto.
2. **Puerto:** fijarse en **Puertos** que el 4000 esté en **Pública**; si no,
   ponerlo.
3. **Probar** en el front: login, ejecutar código, un examen con SEB.
4. **Apagar:** puerto 4000 en **Privada** y después Ctrl+Shift+P →
   **Codespaces: Stop Current Codespace** (no Delete: borra todo y hay que
   volver a instalar). En github.com/codespaces no tiene que decir **Active**.
   Si te olvidás, se frena solo a las 4 horas sin uso.

La primera vez que se abre la dirección del back en un navegador, GitHub muestra
un aviso de puerto de desarrollo: se acepta con **Continue**. En SEB puede
aparecer al abrir el examen.

Mientras el Codespace esté frenado, el front de Render no tiene back y el login
da "Failed to fetch". Si hace falta que ande, volvé `REACT_APP_BACKEND_URL` a la
dirección del back de Render (sin ejecución de código).

## Si algo no anda

- Si no aparece la terminal del back, o se cerró, levantarlo a mano (abajo).
- Log del back: `tail -f /tmp/examline-back.log`. Tiene que decir
  `Ejecución de código de alumnos: docker` y `Server ready at: http://localhost:4000`.
- Si dice que faltan secretos, cargalos y frená y volvé a prender el Codespace.
- Para levantarlo a mano: `bash .devcontainer/arrancar-back.sh` (queda en
  primer plano; no cierres esa terminal).

## Cuidados

- No commitear ni pushear desde el Codespace.
- Con la `DATABASE_URL` de Render se trabaja sobre los datos de esa base.
- El puerto público deja el back en internet: público solo durante la prueba.
- No pasar los valores de los secretos por chat ni pegarlos en issues.
