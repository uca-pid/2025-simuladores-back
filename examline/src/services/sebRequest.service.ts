import { type PrismaClient } from "@prisma/client";
import { type Request } from "express";
import { isValidSEBRequestHash, sebRequestUrl } from "./sebConfig.service.ts";

export async function validateSEBRequest(
  prisma: PrismaClient,
  req: Request,
  examId: number,
  examWindowId: number | null
): Promise<string | null> {
  const exchangeCodeId = req.user?.sebExchangeCodeId;
  if (!exchangeCodeId || !examWindowId) {
    return "Este examen debe iniciarse desde su ventana con Safe Exam Browser";
  }

  const exchange = await prisma.sEBExchangeCode.findUnique({
    where: { id: exchangeCodeId }
  });
  if (
    !exchange ||
    !exchange.usedAt ||
    exchange.userId !== req.user?.userId ||
    exchange.examId !== examId ||
    exchange.examWindowId !== examWindowId ||
    !exchange.configKey
  ) {
    return "La sesión de Safe Exam Browser no es válida para este examen";
  }

  if (!isValidSEBRequestHash(
    sebRequestUrl(req),
    exchange.configKey,
    req.get("X-SafeExamBrowser-ConfigKeyHash")
  )) {
    return "La configuración de Safe Exam Browser no es válida";
  }

  return null;
}

export async function validateSEBExamRequest(
  prisma: PrismaClient,
  req: Request,
  examId: number,
  requestedWindowId?: number | null
): Promise<string | null> {
  if (req.user?.rol !== "student") return null;

  let windowId = requestedWindowId ?? null;
  if (!windowId && req.user.sebExchangeCodeId) {
    const exchange = await prisma.sEBExchangeCode.findUnique({
      where: { id: req.user.sebExchangeCodeId },
      select: { examId: true, examWindowId: true }
    });
    if (exchange?.examId === examId) windowId = exchange.examWindowId;
  }

  const [exam, window] = await Promise.all([
    prisma.exam.findUnique({
      where: { id: examId },
      select: { usaSEB: true }
    }),
    windowId
      ? prisma.examWindow.findUnique({
          where: { id: windowId },
          select: { id: true, examId: true, usaSEB: true }
        })
      : prisma.examWindow.findFirst({
          where: { examId, usaSEB: true },
          select: { id: true, examId: true, usaSEB: true }
        })
  ]);

  if (!exam?.usaSEB && !window?.usaSEB) return null;
  if (!window || window.examId !== examId) {
    return "Este examen debe iniciarse desde su ventana con Safe Exam Browser";
  }

  return validateSEBRequest(prisma, req, examId, window.id);
}
