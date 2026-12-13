import { Router, type Request, type Response } from "express"
import { type PrismaClient } from "@prisma/client"
import 'dotenv/config';
import crypto from "crypto"
import {
  getExamWindowSEBSettings,
  buildSEBXml,
  configKeyFromSEBXml,
  isValidSEBRequest,
  sebSettingsDesde,
  examenPideArchivos,
  type SEBConfigParams,
  type ExamWindowSEBSettings
} from "../services/sebConfig.service"
import { authenticateToken, requireOwnership, requireRole } from "../middleware/auth"
import { generateSEBPreviewToken, verifySEBPreviewToken, generateToken } from "../utils/jwt"
import { getExamForSEBPreview } from "../services/exam.service"

const ExamStartRoute = (prisma: PrismaClient) => {
  const router = Router()
  const FRONTEND_URL1 = process.env.FRONTEND_URL || "http://localhost:3000"
  const BACKEND_URL = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 4000}`
  // seb:// hace que SEB baje el .seb por http y sebs:// por https: con un
  // backend https, seb:// falla si no hay redirección de http a https
  const ESQUEMA_SEB = BACKEND_URL.startsWith('https://') ? 'sebs' : 'seb'

  const storeSEBConfigFile = async (id: string, plist: string) => {
    const now = new Date()
    await prisma.sEBConfigFile.deleteMany({ where: { expiresAt: { lte: now } } })
    await prisma.sEBConfigFile.create({
      data: { id, plist, expiresAt: new Date(now.getTime() + 10 * 60 * 1000) }
    })
  }

  router.get("/file/:fileId", async (req: Request, res: Response) => {
    const fileId = decodeURIComponent(req.params.fileId).replace(/\.seb$/i, "")
    const entry = await prisma.sEBConfigFile.findUnique({ where: { id: fileId } })
    if (!entry || entry.expiresAt <= new Date()) {
      if (entry) {
        await prisma.sEBConfigFile.deleteMany({ where: { id: fileId, expiresAt: { lte: new Date() } } })
      }
      return res.status(404).send("Archivo SEB vencido")
    }
    res.setHeader("Content-Type", "application/x-safeexambrowser-config")
    res.setHeader("Content-Disposition", `attachment; filename="${fileId}.seb"`)
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private")
    res.send(entry.plist)
  })

  // Ruta para descargar el .seb dinámico. El JWT nunca entra a la URL ni al archivo.
  router.post("/download/:examId/:windowId", authenticateToken, requireRole(['student']), async (req: Request, res: Response) => {
    const examId = Number(req.params.examId)
    const windowId = Number(req.params.windowId)
    const userId = req.user!.userId

    if (!Number.isInteger(examId) || examId < 1 || !Number.isInteger(windowId) || windowId < 1) {
      return res.status(400).json({ error: "IDs de examen y ventana inválidos" })
    }

    // Validar que el examen exista en la base de datos
    const exam = await prisma.exam.findUnique({
      where: { id: examId },
      include: { partes: { select: { tipo: true }, take: 1 } }
    })

    if (!exam) return res.status(404).json({ error: "Examen no encontrado" })
    const examWindow = await prisma.examWindow.findUnique({
      where: { id: windowId }
    })

    if (!examWindow) return res.status(404).json({ error: "Ventana de examen no encontrada" })
    if (examWindow.examId !== exam.id) {
      return res.status(403).json({ error: "La ventana no corresponde a este examen" })
    }
    if (!examWindow.usaSEB) {
      return res.status(400).json({ error: "Esta ventana no usa Safe Exam Browser" })
    }

    const inscription = await prisma.inscription.findUnique({
      where: {
        userId_examWindowId: {
          userId,
          examWindowId: examWindow.id
        }
      }
    })
    if (!inscription || inscription.cancelledAt) {
      return res.status(403).json({ error: "No estás inscrito en esta ventana" })
    }

    // Obtener configuración de SEB desde la base de datos
    const sebSettings = await getExamWindowSEBSettings(prisma, Number(windowId))
    
    if (!sebSettings) {
      return res.status(500).json({ error: "Error al obtener configuración de SEB" })
    }

    const examRoute = exam.tipo === 'programming' || exam.partes[0]?.tipo === 'programming'
      ? 'programming-exam'
      : 'exam-attempt'
    const exchangeCode = crypto.randomBytes(32).toString("hex")
    const codeHash = crypto.createHash("sha256").update(exchangeCode).digest("hex")
    const frontUrl = new URL(`/${examRoute}/${examId}/seb/${windowId}/${exchangeCode}`, FRONTEND_URL1)
    frontUrl.searchParams.set("windowId", String(windowId))
    frontUrl.searchParams.set("sebExchange", exchangeCode)

    // Construir parámetros para el builder
    const params: SEBConfigParams = {
      examId: Number(examId),
      windowId: Number(windowId),
      token: exchangeCode,
      frontUrl: frontUrl.toString(),
      backendUrl: BACKEND_URL,
      // Las contraseñas se toman de la configuración segura de esta ventana.
    }

    // Construir el XML usando la configuración de la base de datos
    const sebPlist = buildSEBXml(params, sebSettings)
    const configKey = configKeyFromSEBXml(sebPlist)
    await prisma.sEBExchangeCode.create({
      data: {
        codeHash,
        configKey,
        userId,
        examId,
        examWindowId: windowId,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      }
    })
    // Los códigos viejos ya no sirven: se borran los de más de una semana. Los
    // recientes no, porque la sesión de SEB los sigue consultando (#98)
    await prisma.sEBExchangeCode.deleteMany({
      where: { expiresAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } }
    }).catch((error) => console.error("Error borrando códigos de SEB viejos:", error))

    const fileName = `examen_${examId}_${windowId}_${crypto.randomUUID()}.seb`
    const fileId = crypto.randomBytes(32).toString("hex")
    await storeSEBConfigFile(fileId, sebPlist)
    const backendHost = BACKEND_URL.replace(/^https?:\/\//, '')
    res.setHeader("Cache-Control", "no-store")
    res.json({
      sebUrl: `${ESQUEMA_SEB}://${backendHost}/exam-start/file/${fileId}.seb`,
      fileUrl: `${BACKEND_URL}/exam-start/file/${fileId}.seb`,
      filename: fileName,
    })
    
  })

  // Intercambio único: convierte el código incluido en el .seb en un JWT normal
  // que queda solo en el localStorage de esa instancia de SEB.
  router.post("/exchange", async (req: Request, res: Response) => {
    const code = typeof req.body.code === "string" ? req.body.code.trim() : ""
    if (!/^[a-f0-9]{64}$/i.test(code)) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[SEB exchange] rejected: invalid code format")
      }
      return res.status(400).json({ error: "Código de sesión inválido" })
    }

    const codeHash = crypto.createHash("sha256").update(code).digest("hex")
    const exchange = await prisma.sEBExchangeCode.findUnique({ where: { codeHash } })
    if (!exchange || exchange.usedAt || exchange.expiresAt <= new Date()) {
      if (process.env.NODE_ENV !== "production") {
        const reason = !exchange ? "unknown code" : exchange.usedAt ? "code already used" : "code expired"
        console.warn(`[SEB exchange] rejected: ${reason}`)
      }
      return res.status(403).json({ error: "El código venció o ya fue utilizado" })
    }

    if (!isValidSEBRequest(req, exchange.configKey)) {
      if (process.env.NODE_ENV !== "production") {
        const configKeyHash = req.get("X-SafeExamBrowser-ConfigKeyHash") || req.get("X-SEB-Config-Key-Hash")
        console.warn(`[SEB exchange] rejected: ${configKeyHash ? "config key hash mismatch" : "config key hash header missing"}`)
      }
      return res.status(403).json({ error: "La configuración de Safe Exam Browser no es válida" })
    }

    const now = new Date()
    const exchanged = await prisma.sEBExchangeCode.updateMany({
      where: { id: exchange.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    })
    if (exchanged.count !== 1) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[SEB exchange] rejected: concurrent or expired code")
      }
      return res.status(409).json({ error: "El código ya está siendo utilizado" })
    }

    const user = await prisma.user.findUnique({
      where: { id: exchange.userId },
      select: { id: true, email: true, nombre: true, rol: true, tokenVersion: true },
    })
    if (!user || user.rol !== "student") {
      return res.status(403).json({ error: "Usuario no válido para esta sesión" })
    }

    const inscription = await prisma.inscription.findUnique({
      where: {
        userId_examWindowId: {
          userId: user.id,
          examWindowId: exchange.examWindowId,
        }
      }
    })
    if (!inscription || inscription.cancelledAt) {
      return res.status(403).json({ error: "La inscripción ya no está activa" })
    }

    const token = generateToken({
      userId: user.id,
      email: user.email,
      nombre: user.nombre,
      rol: user.rol,
      sebExchangeCodeId: exchange.id,
      tokenVersion: user.tokenVersion,
      sesionDesde: Math.floor(Date.now() / 1000),
    })
    // La misma quitURL del .seb, para que el front pueda cerrar SEB (#74)
    const sebSettings = await getExamWindowSEBSettings(prisma, exchange.examWindowId)
    res.setHeader("Cache-Control", "no-store")
    const { tokenVersion: _tokenVersion, ...datosUsuario } = user
    res.json({ token, user: datosUsuario, quitUrl: sebSettings?.quitUrl ?? null })
    if (process.env.NODE_ENV !== "production") {
      console.info("[SEB exchange] accepted")
    }
  })

  // POST /exam-start/test-download - .seb de prueba con la configuración del formulario
  // (aunque no esté guardada) que abre el examen en vista previa dentro de SEB
  router.post("/test-download", authenticateToken, requireRole(['professor']), requireOwnership(prisma, 'exam'), async (req: Request, res: Response) => {
    const examId = Number(req.body.examId)
    if (!Number.isInteger(examId) || examId < 1) {
      return res.status(400).json({ error: "ID de examen inválido" })
    }
    const sebSettings = sebSettingsDesde({
      ...req.body,
      sebAllowUploads: req.body.sebAllowUploads === true || await examenPideArchivos(prisma, examId),
    })

    // SEB puede descartar fragmentos y parámetros de la URL inicial; el token
    // de alcance corto viaja en el path y sólo se envía al back en el Authorization header.
    const previewToken = generateSEBPreviewToken(req.user!.userId, examId)
    const previewUrl = new URL(`/exam-preview/${examId}/${previewToken}`, FRONTEND_URL1)
    previewUrl.searchParams.set("previewToken", previewToken)
    previewUrl.searchParams.set("quitUrl", sebSettings.quitUrl)
    const frontUrl = previewUrl.toString()

    const params: SEBConfigParams = {
      examId,
      windowId: 0,
      token: "",
      frontUrl,
      backendUrl: BACKEND_URL,
    }
    const sebPlist = buildSEBXml(params, sebSettings)

    const fileName = `prueba_${crypto.randomUUID()}.seb`
    const fileId = crypto.randomBytes(32).toString("hex")
    await storeSEBConfigFile(fileId, sebPlist)
    const backendHost = BACKEND_URL.replace(/^https?:\/\//, '')
    res.setHeader("Cache-Control", "no-store")
    res.json({
      sebUrl: `${ESQUEMA_SEB}://${backendHost}/exam-start/file/${fileId}.seb`,
      fileUrl: `${BACKEND_URL}/exam-start/file/${fileId}.seb`,
      filename: fileName,
    })
  })

  // GET /exam-start/preview/:examId - Examen para la vista previa dentro de SEB,
  // autorizado con el token corto de vista previa (no con la sesión del profesor)
  router.get("/preview/:examId", async (req: Request, res: Response) => {
    const examId = Number(req.params.examId)
    const previewToken = req.header('Authorization')?.replace(/^Bearer\s+/i, '')

    if (!Number.isInteger(examId) || examId < 1 || !previewToken) {
      return res.status(401).json({ error: "Vista previa no autorizada" })
    }

    const profesorId = verifySEBPreviewToken(previewToken, examId)
    if (!profesorId) {
      return res.status(401).json({ error: "La vista previa venció. Generá un archivo de prueba nuevo desde la ventana." })
    }

    try {
      const result = await getExamForSEBPreview(prisma, examId, profesorId)
      if (result.error) {
        return res.status(result.error.status).json({ error: result.error.error })
      }
      res.json(result.exam)
    } catch (error) {
      console.error('Error cargando vista previa SEB:', error)
      res.status(500).json({ error: "No se pudo cargar la vista previa" })
    }
  })

  return router
}

export default ExamStartRoute
