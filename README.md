# Examline - Backend

Backend de Examline.

## Desarrollo

```bash
cd examline
npm install
npx prisma generate
npm run dev
```

## Tests

```bash
cd examline
npm test
```

## Demo en GitHub Codespaces

Para levantar el back en un Codespace con ejecución de código en contenedores y usarlo desde el front de Render, ver [docs/demo-codespaces.md](docs/demo-codespaces.md).

## Tokens de Moodle

Los tokens nuevos se almacenan cifrados con AES-256-GCM. Configurá `MOODLE_TOKEN_ENCRYPTION_KEY` con un secreto estable; si no está definido, se deriva de `JWT_SECRET`. No rotes la clave mientras haya tokens cifrados con ella.

Para cifrar los tokens existentes antes de desplegar:

```bash
cd examline
npm run migrate:moodle-tokens
```

La migración requiere `DATABASE_URL` y la clave configurada en el entorno.

## Seguridad HTTP

En producción configurá `FRONTEND_URL` o `FRONTEND_URLS` (orígenes separados por comas) para habilitar CORS solo desde las aplicaciones autorizadas. El backend limita los cuerpos JSON a 100 KB. Las contraseñas nuevas deben tener al menos 8 caracteres e incluir mayúscula, minúscula, número y carácter especial.

La migración `extract_respuestas_estudiante` copia las respuestas JSON existentes antes de retirar la columna anterior. Si ya se aplicó la versión previa que eliminaba esa columna sin copiarlas, esos datos solo pueden recuperarse desde un backup. No modifiques una migración que ya figure como aplicada en `_prisma_migrations`; en ese caso se debe coordinar una migración de recuperación compatible con el estado de cada base.

## Safe Exam Browser

En las ventanas con SEB, el back exige en cada pedido del intento el hash del Config Key: el header `X-SafeExamBrowser-ConfigKeyHash` (Windows) o el de la API JS de SEB que manda el front (macOS e iOS, ver `docs/prueba-seb-macos.md`).

Ese control es disuasivo, no una garantía (#83). El Config Key se calcula con un algoritmo público a partir del `.seb`, y el alumno baja su propio `.seb`, así que alguien con conocimientos puede armar los pedidos sin SEB. Validar la Browser Exam Key no lo resuelve en este diseño: cambia con cada `.seb` (hay uno por alumno), con cada versión de SEB, y en macOS también se calcula desde el `.seb`. La única forma de tener garantía es integrar SEB Server.

Para que el profesor pueda revisarlos, el back marca los intentos con señales de que podrían no venir de SEB real, sin bloquear al alumno:

- El navegador no se identifica como SEB (`SEB/<versión>` en el User-Agent).
- Usó la API JS desde Windows, donde SEB manda el header.
- Mandó el header del Config Key sin el de la Browser Exam Key (`X-SafeExamBrowser-RequestHash`), que SEB para Windows siempre manda.

Las alertas se ven en el panel de alumnos en curso y en la corrección. Alguien cuidadoso puede evitarlas: sirven para detectar al que lo hace mal, no para impedirlo.

## Ejecución de código

Los programas de los alumnos (el botón Ejecutar y la corrección automática) esperan su turno en una cola: corren como máximo `MAX_EJECUCIONES_SIMULTANEAS` a la vez, por defecto la cantidad de núcleos menos uno. Al cerrar un examen, los intentos que seguían en curso se corrigen en segundo plano y las notas no se pueden publicar hasta que termine (#97).
