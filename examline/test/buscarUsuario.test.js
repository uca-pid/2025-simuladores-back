import { buscarUsuarioPorEmail } from "../src/utils/buscarUsuario.ts";

describe("buscarUsuarioPorEmail (#98)", () => {
  it("encuentra las cuentas guardadas con mayúsculas, como la usa promote-professor", async () => {
    const prisma = { user: { findFirst: jest.fn().mockResolvedValue({ id: 4 }) } };

    const user = await buscarUsuarioPorEmail(prisma, "  docente@uca.edu.ar ");

    expect(user).toEqual({ id: 4 });
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { email: { equals: "docente@uca.edu.ar", mode: "insensitive" } },
    });
  });
});
