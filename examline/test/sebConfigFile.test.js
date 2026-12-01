import request from "supertest";
import express from "express";
import ExamStartRoute from "../src/routes/seb.route.ts";

const prismaMock = {
  sEBConfigFile: {
    findUnique: jest.fn(),
    deleteMany: jest.fn(),
    create: jest.fn(),
  },
};

const createApp = () => {
  const app = express();
  app.use("/exam-start", ExamStartRoute(prismaMock));
  return app;
};

describe("temporary SEB config files", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("serves a config loaded from shared database storage", async () => {
    prismaMock.sEBConfigFile.findUnique.mockResolvedValue({
      id: "random-file-id",
      plist: "<plist>config</plist>",
      expiresAt: new Date(Date.now() + 60_000),
    });

    const app = createApp();
    const response = await request(app).get("/exam-start/file/random-file-id.seb");

    expect(response.statusCode).toBe(200);
    expect(response.text).toBe("<plist>config</plist>");
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(prismaMock.sEBConfigFile.findUnique).toHaveBeenCalledWith({
      where: { id: "random-file-id" },
    });
  });

  it("does not allow unauthenticated modification of a stored config", async () => {
    const response = await request(createApp())
      .put("/exam-start/file/random-file-id.seb")
      .send("<plist>modified</plist>");

    expect(response.statusCode).toBe(404);
    expect(prismaMock.sEBConfigFile.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.sEBConfigFile.create).not.toHaveBeenCalled();
  });

  it("rejects and removes expired config files", async () => {
    prismaMock.sEBConfigFile.findUnique.mockResolvedValue({
      id: "expired-file-id",
      plist: "<plist>expired</plist>",
      expiresAt: new Date(Date.now() - 1_000),
    });

    const response = await request(createApp()).get("/exam-start/file/expired-file-id.seb");

    expect(response.statusCode).toBe(404);
    expect(prismaMock.sEBConfigFile.deleteMany).toHaveBeenCalledWith({
      where: { id: "expired-file-id", expiresAt: { lte: expect.any(Date) } },
    });
  });
});
