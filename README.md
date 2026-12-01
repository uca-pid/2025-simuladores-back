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
