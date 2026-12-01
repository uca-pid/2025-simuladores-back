// Variables de entorno mínimas para los tests (jest.config.cjs > setupFiles).
// No son secretos reales: sólo hacen falta para que el código que los lee no falle.
process.env.SHUFFLE_SECRET = process.env.SHUFFLE_SECRET || 'secreto-de-prueba-para-la-mezcla-de-opciones-0123456789';
