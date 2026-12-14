# Demo con el back en GitHub Codespaces

Guía para levantar el back en un Codespace y usarlo desde el front de Render.
Sirve para demos: Render no tiene Docker, así que ahí la ejecución de código
queda deshabilitada, y en el Codespace sí corre en contenedores.

Cada uno usa su propio Codespace y lo paga su cuenta. Con GitHub Pro (incluido
en el pack de estudiante) hay 180 horas-núcleo y 20 GB por mes: con la máquina
de 2 núcleos son unas 90 horas. Si la cuenta no tiene medio de pago, al llegar
al límite GitHub frena el Codespace y no cobra.

## Una sola vez

### 1. Configurar Codespaces

En github.com/settings/codespaces:

- **Default idle timeout**: 240 minutos.
- **Codespace user secrets** → **New secret**, uno por variable, cada uno con
  acceso al repo `uca-pid/2025-simuladores-back`. Los valores son los del back
  en Render (Environment), no los del `.env` local:
  - `DATABASE_URL`
  - `JWT_SECRET`
  - `JWT_EXPIRES_IN` (por ejemplo `2h`)
  - `SHUFFLE_SECRET`
  - `CLOUDINARY_URL`
  - `MOODLE_TOKEN_ENCRYPTION_KEY`
  - Opcionales, para los mails: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`

El nombre del secreto va solo, sin espacios ni comillas. Los valores no se
pasan por chat: pedíselos a quien administre Render.

### 2. Crear el Codespace

En el repo del back → **Code** → **Codespaces** → **Create codespace on thiago**
(o la rama que corresponda). La máquina de 2 núcleos alcanza.

### 3. Instalar y armar el sandbox

En la terminal del Codespace:

```bash
env | grep -oE '^(DATABASE_URL|JWT_SECRET|JWT_EXPIRES_IN|SHUFFLE_SECRET|CLOUDINARY_URL|MOODLE_TOKEN_ENCRYPTION_KEY)='
```

Tienen que aparecer todos. Si falta alguno, frená el Codespace y volvé a
abrirlo para que tome los secretos.

```bash
cd examline && npm ci && npx prisma generate
cd sandbox && RUNTIME=docker bash ./build.sh && cd ..
sudo apt-get update -qq && sudo apt-get install -y -qq acl
```

`build.sh` se corre con `bash` porque en el repo no tiene permiso de ejecución.
El smoke test del final tiene que decir `sandbox python OK`, `sandbox node OK`
y `sandbox c OK`.

## Cada vez que se usa

### 1. Levantar el back

Desde `/workspaces/2025-simuladores-back/examline`, cambiando la dirección del
front si no es la de siempre:

```bash
BACKEND_URL="https://${CODESPACE_NAME}-4000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}" FRONTEND_URL="https://examlinetf.onrender.com" EJECUCION_CODIGO=docker TRUST_PROXY=1 NODE_ENV=production npm start
```

Tiene que decir `Ejecución de código de alumnos: docker` y
`Server ready at: http://localhost:4000`. Esa terminal queda ocupada: no la
cierres.

### 2. Hacer público el puerto

Pestaña **Puertos** (o el ícono de antena de la barra de abajo) → fila 4000 →
clic derecho → **Visibilidad del puerto** → **Pública**. La dirección es
`https://<nombre-del-codespace>-4000.app.github.dev` y no cambia mientras
exista el Codespace.

La primera vez que se abre en un navegador, GitHub muestra un aviso de puerto
de desarrollo: se acepta con **Continue**. En SEB puede aparecer al abrir el
examen.

### 3. Arreglar los permisos de la carpeta temporal

El `/tmp` del Codespace tiene permisos ACL que le sacan el permiso de entrada a
los "otros" en las carpetas nuevas. El usuario `sandbox` de los contenedores
cuenta como "otros", así que sin esto la ejecución da
`can't open file '/code/code.py': [Errno 13] Permission denied`.

Después de la primera ejecución (que crea la carpeta), en otra terminal:

```bash
setfacl -bk /tmp/code-execution && chmod 755 /tmp/code-execution
```

Tiene que quedar `drwxr-xr-x` sin `+` al final (`ls -ld /tmp/code-execution`).

### 4. Apuntar el front al Codespace

En Render → servicio del front → **Environment** →
`REACT_APP_BACKEND_URL` = la dirección del puerto, sin `/` al final →
**Save, rebuild and deploy**. La variable se mete al compilar, por eso hace
falta el deploy.

El front de Render es uno solo: si otro compañero lo apunta a su Codespace, deja
de andar con el tuyo. Para probar en paralelo, cada uno puede correr el front
en local con su propia `REACT_APP_BACKEND_URL`.

### 5. Probar

- Login y lista de exámenes.
- Ejecutar código en un examen de programación.
- Un examen con SEB.

### 6. Al terminar

- Puerto 4000 → **Visibilidad del puerto** → **Privado**.
- github.com/codespaces → **...** → **Stop codespace** (no Delete: borra todo y
  hay que volver a instalar).
- Mientras el Codespace esté frenado, el front de Render no tiene back. Si hace
  falta que ande, volvé `REACT_APP_BACKEND_URL` a la dirección del back de
  Render (sin ejecución de código).

## Cuidados

- No commitear ni pushear desde el Codespace.
- Con la `DATABASE_URL` de Render se trabaja sobre los datos de esa base.
- El puerto público deja el back en internet: público solo durante la prueba.
- No pasar los valores de los secretos por chat ni pegarlos en issues.
