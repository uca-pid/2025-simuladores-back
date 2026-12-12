import { type PrismaClient } from "@prisma/client";
import { type Request } from "express";
import { sebRequestAlertas, sebRequestVia } from "./sebConfig.service.ts";

export async function validateSEBRequest(
  prisma: PrismaClient,
  req: Request,
  examId: number,
  examWindowId: number | null,
  alertas?: string[]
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

  const via = sebRequestVia(req, exchange.configKey);
  if (!via) {
    return "La configuración de Safe Exam Browser no es válida";
  }

  alertas?.push(...sebRequestAlertas(req, via));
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
  // Sin ventana en el request, se usa la del intento del alumno
  if (!windowId) {
    const attempt = await prisma.examAttempt.findFirst({
      where: { userId: req.user.userId, examId },
      orderBy: { startedAt: "desc" },
      select: { examWindowId: true }
    });
    windowId = attempt?.examWindowId ?? null;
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
      : null
  ]);

  // SEB es por ventana; Exam.usaSEB solo cuenta para intentos sin ventana
  const usaSEB = window ? window.usaSEB : exam?.usaSEB;
  if (!usaSEB) return null;
  if (!window || window.examId !== examId) {
    return "Este examen debe iniciarse desde su ventana con Safe Exam Browser";
  }

  return validateSEBRequest(prisma, req, examId, window.id);
}
