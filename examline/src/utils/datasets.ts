/**
 * Validación y descarga de los datasets de programación (ticket #46).
 *
 * Los datasets que el profesor adjunta a una parte de programación se suben con
 * POST /exams/upload-dataset, que los guarda en Cloudinary y devuelve su url.
 * Antes, el back aceptaba cualquier `url` en datasetFiles: si empezaba con
 * http(s) hacía fetch desde el servidor (SSRF: 127.0.0.1, red interna, metadata
 * del cloud) y si no, la leía del disco con path.join(process.cwd(), url), que
 * resuelve ".." (lectura de .env y de cualquier archivo del servidor).
 *
 * Ahora sólo se aceptan urls https de res.cloudinary.com dentro de la cuenta
 * propia (la de CLOUDINARY_URL) y del tipo "raw/upload", que es lo que genera
 * upload-dataset. Se valida al guardar el examen y otra vez al cargar, porque
 * puede haber exámenes viejos en la base con urls que hoy no pasarían.
 */
import path from "path";

const HOST_CLOUDINARY = "res.cloudinary.com";
const MAX_LARGO_URL = 2048;
const MAX_LARGO_NOMBRE = 255;
// Mismo tope que upload-dataset (multer, 5MB)
export const MAX_BYTES_DATASET = 5 * 1024 * 1024;
const TIMEOUT_DESCARGA_MS = 10_000;

/**
 * Nombre de la cuenta de Cloudinary propia. Sale de CLOUDINARY_URL
 * (cloudinary://<key>:<secret>@<cloud_name>) o de CLOUDINARY_CLOUD_NAME.
 */
export function cloudinaryCloudName(): string | null {
  if (process.env.CLOUDINARY_CLOUD_NAME?.trim()) {
    return process.env.CLOUDINARY_CLOUD_NAME.trim();
  }
  const url = process.env.CLOUDINARY_URL;
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "cloudinary:" && parsed.hostname ? parsed.hostname : null;
  } catch {
    return null;
  }
}

/** true si la url es un archivo raw de la cuenta de Cloudinary propia. */
export function esUrlDeDatasetValida(url: unknown, cloudName: string | null = cloudinaryCloudName()): boolean {
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_LARGO_URL || !cloudName) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  // new URL() ya normaliza "." y ".." del path, así que un "../" no puede
  // salir del prefijo después de este chequeo.
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === HOST_CLOUDINARY &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.pathname.startsWith(`/${cloudName}/raw/upload/`)
  );
}

/**
 * Nombre con el que el código del alumno abre el dataset (ej. "vuelos.csv").
 * Tiene que ser un nombre de archivo simple: sin directorios ni "..".
 */
export function esNombreDeDatasetValido(nombre: unknown): boolean {
  return (
    typeof nombre === "string" &&
    nombre.length > 0 &&
    nombre.length <= MAX_LARGO_NOMBRE &&
    nombre !== "." &&
    nombre !== ".." &&
    path.basename(nombre) === nombre &&
    !nombre.includes("/") &&
    !nombre.includes("\\") &&
    // Con un \u0000 u otro carácter de control writeFile falla en cada ejecución
    !/[\u0000-\u001f\u007f]/.test(nombre)
  );
}

/**
 * Nombres que usa la ejecución para el código del alumno (code.py / code.js /
 * code.c) y el binario de C. Un dataset con ese nombre chocaba con el código:
 * CodeExecutionService lo rechaza al ejecutar, así que cada corrida fallaba y
 * la corrección automática ponía 0 (ticket #67). Se rechaza al guardar.
 */
const NOMBRES_RESERVADOS = new Set(["code.py", "code.js", "code.c", "code.out", "code.exe"]);

export function esNombreDeDatasetReservado(nombre: unknown): boolean {
  return typeof nombre === "string" && NOMBRES_RESERVADOS.has(nombre.trim().toLowerCase());
}

/**
 * Valida el array datasetFiles que manda el profesor. Devuelve un mensaje de
 * error para responder 400, o null si está todo bien (o si no hay datasets).
 */
export function validarDatasetFiles(datasetFiles: unknown): string | null {
  if (datasetFiles === undefined || datasetFiles === null) return null;
  if (!Array.isArray(datasetFiles)) return "datasetFiles debe ser una lista";

  for (const archivo of datasetFiles) {
    if (!archivo || typeof archivo !== "object") return "Dataset inválido";
    const { url, nombre } = archivo as { url?: unknown; nombre?: unknown };
    if (!esNombreDeDatasetValido(nombre)) {
      return "Nombre de dataset inválido: debe ser un nombre de archivo simple (sin carpetas)";
    }
    if (esNombreDeDatasetReservado(nombre)) {
      return `El nombre de dataset "${nombre}" está reservado para el código del alumno. Renombralo (por ejemplo, "datos.csv").`;
    }
    if (!esUrlDeDatasetValida(url)) {
      return `El dataset "${nombre}" no es un archivo subido con Examline. Volvé a subirlo.`;
    }
  }
  return null;
}

/**
 * Descarga un dataset con límites: sin seguir redirecciones (una url válida no
 * puede redirigir a la red interna), con timeout y con tamaño máximo.
 */
export async function descargarDataset(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_DESCARGA_MS);

  try {
    const response = await fetch(url, { redirect: "error", signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const declarado = Number(response.headers.get("content-length"));
    if (Number.isFinite(declarado) && declarado > MAX_BYTES_DATASET) {
      throw new Error("El dataset supera el tamaño máximo");
    }
    if (!response.body) return "";

    // Se lee por partes y se corta al pasar el tope, aunque content-length mienta
    const reader = response.body.getReader();
    const partes: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES_DATASET) {
        await reader.cancel();
        throw new Error("El dataset supera el tamaño máximo");
      }
      partes.push(value);
    }
    return new TextDecoder("utf-8").decode(Buffer.concat(partes));
  } finally {
    clearTimeout(timer);
  }
}
