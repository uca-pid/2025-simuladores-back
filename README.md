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
