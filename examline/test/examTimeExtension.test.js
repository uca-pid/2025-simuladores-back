import { getTiempoDeVentana, isAttemptOnline } from "../src/services/examTimeExtension.service";

describe("isAttemptOnline", () => {
  const now = new Date("2026-11-29T12:00:00.000Z");

  it("counts recent activity as online", () => {
    expect(isAttemptOnline(new Date(now.getTime() - 30_000), now)).toBe(true);
  });

  it("treats missing or stale activity as offline", () => {
    expect(isAttemptOnline(null, now)).toBe(false);
    expect(isAttemptOnline(new Date(now.getTime() - 46_000), now)).toBe(false);
  });
});

describe("getTiempoDeVentana", () => {
  it("marks only recent in-progress attempts as online", async () => {
    const now = new Date();
    const prisma = {
      examWindow: {
        findUnique: jest.fn().mockResolvedValue({
          sinTiempo: false,
          fechaInicio: new Date(now.getTime() - 60 * 60 * 1000),
          duracion: 120,
        }),
      },
      examTimeExtension: { findMany: jest.fn().mockResolvedValue([]) },
      examAttempt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 1,
            lastActivityAt: new Date(now.getTime() - 20_000),
            user: { id: 1, nombre: "Alumno online", email: "online@example.test" },
          },
          {
            id: 2,
            lastActivityAt: new Date(now.getTime() - 60_000),
            user: { id: 2, nombre: "Alumno desconectado", email: "offline@example.test" },
          },
        ]),
      },
    };

    const tiempo = await getTiempoDeVentana(prisma, 4);

    expect(tiempo.alumnos.map(alumno => alumno.enLinea)).toEqual([true, false]);
  });

  it("returns online students for windows without a timer", async () => {
    const prisma = {
      examWindow: {
        findUnique: jest.fn().mockResolvedValue({
          sinTiempo: true,
          fechaInicio: null,
          duracion: null,
        }),
      },
      examTimeExtension: { findMany: jest.fn() },
      examAttempt: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 8,
            lastActivityAt: new Date(),
            user: { id: 2, nombre: "Alumno conectado", email: "student@example.test" },
          },
        ]),
      },
    };

    const tiempo = await getTiempoDeVentana(prisma, 5);

    expect(tiempo.finParaTodos).toBeNull();
    expect(tiempo.alumnos).toEqual([
      expect.objectContaining({ attemptId: 8, enLinea: true, fin: null }),
    ]);
    expect(prisma.examTimeExtension.findMany).not.toHaveBeenCalled();
  });
});
