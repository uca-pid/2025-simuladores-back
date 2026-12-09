/**
 * Alta y baja de profesores desde la línea de comandos (ticket #47).
 *
 * El registro público (POST /users/signup) crea siempre alumnos. Para que una
 * cuenta sea de profesor, alguien con acceso al servidor y a la base corre:
 *
 *   npm run promote-professor -- docente@uca.edu.ar      # alumno -> profesor
 *   npm run promote-professor -- --quitar docente@uca.edu.ar  # profesor -> alumno
 *   npm run promote-professor -- --listar                # lista los profesores actuales
 *
 * Usa el mismo DATABASE_URL del .env que el backend.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';

const USO =
  'Uso:\n' +
  '  npm run promote-professor -- <email>\n' +
  '  npm run promote-professor -- --quitar <email>\n' +
  '  npm run promote-professor -- --listar';

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error(USO);
    process.exit(1);
  }

  // Misma conexión que src/index.ts (adapter de pg)
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, family: 4 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

  try {
    if (args[0] === '--listar') {
      const profesores = await prisma.user.findMany({
        where: { rol: 'professor' },
        select: { id: true, nombre: true, email: true },
        orderBy: { id: 'asc' },
      });
      if (profesores.length === 0) {
        console.log('No hay cuentas de profesor.');
      } else {
        console.log(`${profesores.length} cuenta(s) de profesor:`);
        for (const p of profesores) console.log(`  #${p.id}  ${p.email}  (${p.nombre})`);
      }
      return;
    }

    const quitar = args[0] === '--quitar';
    const email = (quitar ? args[1] : args[0])?.trim();
    if (!email) {
      console.error(USO);
      process.exitCode = 1;
      return;
    }

    // Sin distinguir mayúsculas: hay cuentas viejas guardadas con mayúsculas
    const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (!user) {
      console.error(`No existe una cuenta con el email ${email}. La persona tiene que registrarse primero.`);
      process.exitCode = 1;
      return;
    }
    if (user.rol === 'system') {
      console.error('No se modifica el rol de un usuario system.');
      process.exitCode = 1;
      return;
    }

    const nuevoRol = quitar ? 'student' : 'professor';
    if (user.rol === nuevoRol) {
      console.log(`${email} ya tiene rol ${nuevoRol}, no hay nada que cambiar.`);
      return;
    }

    await prisma.user.update({ where: { id: user.id }, data: { rol: nuevoRol } });
    console.log(`Listo: ${email} pasó de ${user.rol} a ${nuevoRol}.`);
    console.log('El cambio se aplica cuando la persona vuelve a iniciar sesión (o al renovar el token).');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('Error:', error.message);
  process.exit(1);
});
