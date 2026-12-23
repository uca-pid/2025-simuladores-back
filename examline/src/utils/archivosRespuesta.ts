import { v2 as cloudinary } from "cloudinary";

export const CARPETA_ARCHIVOS_RESPUESTA = "student-answer-files";

// El link al archivo de respuesta vence a la hora: se genera de nuevo cada vez que se muestra (#91)
const VIGENCIA_LINK_SEGUNDOS = 60 * 60;

/** Link de descarga de un archivo de respuesta, con vencimiento. */
export function linkArchivoRespuesta(publicId: string, tipo: "authenticated" | "upload" = "authenticated"): string {
  return cloudinary.utils.private_download_url(publicId, "", {
    resource_type: "raw",
    type: tipo,
    expires_at: Math.floor(Date.now() / 1000) + VIGENCIA_LINK_SEGUNDOS,
  });
}

/**
 * Archivo de respuesta del alumno al que apunta un link de Cloudinary, o null
 * si el link no es de un archivo suyo subido con /upload-answer-file (el
 * nombre empieza con su id). También acepta los links de antes de #90: esos
 * archivos se subían como "upload" aunque el link dijera "authenticated".
 */
function archivoRespuestaDelAlumno(valor: unknown, userId: number): { publicId: string; tipo: "authenticated" | "upload" } | null {
  if (typeof valor !== "string") return null;
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".cloudinary.com")) return null;

  let publicId = url.searchParams.get("public_id");
  let tipo: "authenticated" | "upload" = url.searchParams.get("type") === "upload" ? "upload" : "authenticated";
  if (!publicId) {
    const ruta = url.pathname.match(/\/raw\/(?:upload|authenticated)\/(?:s--[^/]+--\/)?(?:v\d+\/)?(.+)$/);
    if (!ruta) return null;
    publicId = decodeURIComponent(ruta[1]);
    tipo = "upload";
  }

  if (!publicId.startsWith(`${CARPETA_ARCHIVOS_RESPUESTA}/${userId}-`)) return null;
  return { publicId, tipo };
}

/**
 * Respuesta de una pregunta file_upload tal como se guarda: el link de un
 * archivo propio subido con /upload-answer-file, o null. Cualquier otro texto
 * (un link a un documento externo que se puede seguir editando) no se acepta.
 */
export function respuestaArchivoValida(valor: unknown, userId: number): string | null {
  return archivoRespuestaDelAlumno(valor, userId) ? valor as string : null;
}

/**
 * La respuesta guarda el link que se generó al subir, que vence. Al mostrarla
 * se genera uno nuevo con el mismo archivo. Sólo para archivos del propio alumno.
 */
export function refrescarLinkArchivoRespuesta(valor: unknown, userId: number): unknown {
  const archivo = archivoRespuestaDelAlumno(valor, userId);
  if (!archivo) return valor;
  return linkArchivoRespuesta(archivo.publicId, archivo.tipo);
}
