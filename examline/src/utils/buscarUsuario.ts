import { type PrismaClient } from "@prisma/client";

/**
 * Busca una cuenta por email sin distinguir mayúsculas: hay cuentas viejas
 * guardadas con mayúsculas, de antes de normalizar el email al registrarse (#98).
 */
export function buscarUsuarioPorEmail(prisma: PrismaClient, email: string) {
  return prisma.user.findFirst({ where: { email: { equals: email.trim(), mode: "insensitive" } } });
}
