import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import * as http from 'node:http';
import * as https from 'node:https';

/**
 * Moodle Integration Service
 * Servicio para integrar Examline con Moodle Web Services
 * Documentación: https://docs.moodle.org/dev/Web_services
 */

interface MoodleConfig {
  moodleUrl: string;
  wsToken: string;
}

interface MoodleGrade {
  studentId: string; // Moodle user ID o email o idnumber
  grade: number; // Calificación (0-100)
  studentEmail?: string;
}

interface MoodleResponse {
  success: boolean;
  message?: string;
  error?: string;
  details?: any;
}

interface ResolvedAddress {
  address: string;
  family: number;
}

const MOODLE_REQUEST_TIMEOUT_MS = 10000;
const DNS_LOOKUP_TIMEOUT_MS = 3000;
const MAX_MOODLE_RESPONSE_BYTES = 5 * 1024 * 1024;
const SAFE_MOODLE_ERROR = 'No se pudo completar la solicitud a Moodle';

const ipv4ToNumber = (address: string): number | null => {
  const octets = address.split('.');
  if (octets.length !== 4 || octets.some(octet => !/^\d{1,3}$/.test(octet) || Number(octet) > 255)) {
    return null;
  }
  return octets.reduce((value, octet) => value * 256 + Number(octet), 0);
};

const ipv6ToBigInt = (address: string): bigint | null => {
  let normalized = address.toLowerCase();
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    const ipv4Value = ipv4ToNumber(normalized.slice(lastColon + 1));
    if (ipv4Value === null) return null;
    const ipv4Hex = `${(ipv4Value >>> 16).toString(16)}:${(ipv4Value & 0xffff).toString(16)}`;
    normalized = `${normalized.slice(0, lastColon + 1)}${ipv4Hex}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const zeroCount = halves.length === 2 ? 8 - left.length - right.length : 0;
  if ((halves.length === 1 && left.length !== 8) || (halves.length === 2 && zeroCount < 1)) {
    return null;
  }

  const words = [...left, ...Array(zeroCount).fill('0'), ...right];
  if (words.length !== 8 || words.some(word => !/^[0-9a-f]{1,4}$/.test(word))) return null;
  return words.reduce((value, word) => (value << 16n) | BigInt(parseInt(word, 16)), 0n);
};

const isInIpv4Cidr = (address: string, network: string, prefix: number): boolean => {
  const value = ipv4ToNumber(address);
  const base = ipv4ToNumber(network);
  if (value === null || base === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((value & mask) >>> 0) === ((base & mask) >>> 0);
};

const isInIpv6Cidr = (address: bigint, network: string, prefix: number): boolean => {
  const base = ipv6ToBigInt(network);
  if (base === null) return false;
  const shift = BigInt(128 - prefix);
  return (address >> shift) === (base >> shift);
};

export const isPublicIpAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) {
    const nonPublicRanges: Array<[string, number]> = [
      ['0.0.0.0', 8],
      ['10.0.0.0', 8],
      ['100.64.0.0', 10],
      ['127.0.0.0', 8],
      ['169.254.0.0', 16],
      ['172.16.0.0', 12],
      ['192.0.0.0', 24],
      ['192.0.2.0', 24],
      ['192.88.99.0', 24],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15],
      ['198.51.100.0', 24],
      ['203.0.113.0', 24],
      ['224.0.0.0', 4],
      ['240.0.0.0', 4],
    ];
    return !nonPublicRanges.some(([network, prefix]) => isInIpv4Cidr(address, network, prefix));
  }

  if (family === 6) {
    const value = ipv6ToBigInt(address);
    if (value === null || !isInIpv6Cidr(value, '2000::', 3)) return false;
    const nonPublicRanges: Array<[string, number]> = [
      ['2001::', 23],
      ['2001:db8::', 32],
      ['2002::', 16],
      ['3fff::', 20],
    ];
    return !nonPublicRanges.some(([network, prefix]) => isInIpv6Cidr(value, network, prefix));
  }

  return false;
};

export const buildMoodleEndpoint = (moodleUrl: string): URL => {
  if (typeof moodleUrl !== 'string' || !moodleUrl.trim() || /[?#]/.test(moodleUrl)) {
    throw new Error(SAFE_MOODLE_ERROR);
  }

  const baseUrl = new URL(moodleUrl.trim());
  if (
    !['http:', 'https:'].includes(baseUrl.protocol) ||
    !baseUrl.hostname ||
    baseUrl.username ||
    baseUrl.password
  ) {
    throw new Error(SAFE_MOODLE_ERROR);
  }

  const endpoint = new URL(baseUrl.origin);
  endpoint.pathname = `${baseUrl.pathname.replace(/\/+$/, '')}/webservice/rest/server.php`;
  return endpoint;
};

const resolvePublicAddress = async (hostname: string): Promise<ResolvedAddress> => {
  const normalizedHost = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost') ||
    normalizedHost.endsWith('.local') ||
    normalizedHost.endsWith('.internal')
  ) {
    throw new Error(SAFE_MOODLE_ERROR);
  }

  const family = isIP(normalizedHost);
  const lookup = family
    ? Promise.resolve([{ address: normalizedHost, family }])
    : dnsLookup(normalizedHost, { all: true, verbatim: true });

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Moodle DNS lookup timed out')), DNS_LOOKUP_TIMEOUT_MS);
    });
    const addresses = await Promise.race([lookup, timeout]);
    if (!addresses.length || addresses.some(record => !isPublicIpAddress(record.address))) {
      throw new Error(SAFE_MOODLE_ERROR);
    }
    return addresses[0];
  } finally {
    if (timer) clearTimeout(timer);
  }
};

class MoodleService {
  /**
   * Llama a una función de Moodle Web Services
   */
  private async callMoodleWebService(
    config: MoodleConfig,
    wsFunction: string,
    params: Record<string, any>
  ): Promise<any> {
    try {
      const endpoint = buildMoodleEndpoint(config.moodleUrl);
      const hostname = endpoint.hostname.replace(/^\[|\]$/g, '');
      const destination = await resolvePublicAddress(hostname);
      const form = new URLSearchParams();
      form.append('wstoken', config.wsToken);
      form.append('wsfunction', wsFunction);
      form.append('moodlewsrestformat', 'json');
      Object.entries(params).forEach(([key, value]) => {
        if (typeof value === 'object') {
          this.appendObjectParams(form, key, value);
        } else {
          form.append(key, String(value));
        }
      });

      const body = form.toString();
      const response = await new Promise<{ statusCode: number; body: Buffer }>((resolve, reject) => {
        let settled = false;
        const fail = (error: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          reject(error);
        };
        const handleResponse = (incoming: http.IncomingMessage) => {
          const chunks: Buffer[] = [];
          let receivedBytes = 0;
          incoming.on('data', (chunk: Buffer) => {
            receivedBytes += chunk.length;
            if (receivedBytes > MAX_MOODLE_RESPONSE_BYTES) {
              request.destroy(new Error('Moodle response exceeded the size limit'));
              return;
            }
            chunks.push(Buffer.from(chunk));
          });
          incoming.on('error', fail);
          incoming.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            resolve({
              statusCode: incoming.statusCode || 0,
              body: Buffer.concat(chunks),
            });
          });
        };
        const options = {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body),
          },
          lookup: (_host: string, lookupOptions: { all?: boolean }, callback: (error: NodeJS.ErrnoException | null, address: string | ResolvedAddress[], family?: number) => void) => {
            if (lookupOptions.all) {
              callback(null, [destination]);
            } else {
              callback(null, destination.address, destination.family);
            }
          },
        };
        const request = endpoint.protocol === 'https:'
          ? https.request(endpoint, options, handleResponse)
          : http.request(endpoint, options, handleResponse);
        const timeout = setTimeout(() => request.destroy(new Error('Moodle request timed out')), MOODLE_REQUEST_TIMEOUT_MS);
        request.on('error', fail);
        request.end(body);
      });

      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`Moodle returned HTTP ${response.statusCode}`);
      }

      // Si data es null o undefined, es probablemente un éxito (algunas funciones no devuelven nada)
      const responseText = response.body.toString('utf8').trim();
      if (!responseText) return null;
      const data = JSON.parse(responseText);

      // Verificar si Moodle devolvió un error
      if (data && (data.exception || data.errorcode)) {
        throw new Error('Moodle rejected the request');
      }

      return data;
    } catch (error: any) {
      console.error('Error calling Moodle Web Service:', error);
      throw new Error(SAFE_MOODLE_ERROR);
    }
  }

  /**
   * Helper para construir parámetros de array/objeto para Moodle
   */
  private appendObjectParams(
    searchParams: URLSearchParams,
    prefix: string,
    obj: any
  ): void {
    if (Array.isArray(obj)) {
      obj.forEach((item, index) => {
        if (typeof item === 'object') {
          this.appendObjectParams(searchParams, `${prefix}[${index}]`, item);
        } else {
          searchParams.append(`${prefix}[${index}]`, String(item));
        }
      });
    } else if (typeof obj === 'object') {
      Object.entries(obj).forEach(([key, value]) => {
        if (typeof value === 'object') {
          this.appendObjectParams(searchParams, `${prefix}[${key}]`, value);
        } else {
          searchParams.append(`${prefix}[${key}]`, String(value));
        }
      });
    }
  }

  /**
   * Obtener información del usuario de Moodle por email
   */
  async getMoodleUserByEmail(
    config: MoodleConfig,
    email: string
  ): Promise<any> {
    try {
      const result = await this.callMoodleWebService(
        config,
        'core_user_get_users_by_field',
        {
          field: 'email',
          'values[0]': email,
        }
      );

      return result && result.length > 0 ? result[0] : null;
    } catch (error: any) {
      console.error('Error getting Moodle user:', error);
      throw error;
    }
  }

  /**
   * Enviar una calificación a un item del gradebook de Moodle
   * Usa mod_assign_save_grade para tareas (assignments)
   */
  async sendGradeToAssignment(
    config: MoodleConfig,
    assignmentId: number,
    moodleUserId: number,
    grade: number
  ): Promise<MoodleResponse> {
    try {
      // Moodle espera grades en el formato que usa internamente
      // Para assignments, generalmente es sobre 100
      const result = await this.callMoodleWebService(
        config,
        'mod_assign_save_grade',
        {
          assignmentid: assignmentId,
          userid: moodleUserId,
          grade: grade,
          attemptnumber: -1, // -1 = última entrega
          addattempt: 0,
          workflowstate: 'released', // Hacer visible la nota
          applytoall: 0,
        }
      );

      // mod_assign_save_grade puede devolver null o array vacío en éxito
      // Si no hay error, considerarlo exitoso
      return {
        success: true,
        message: 'Calificación enviada exitosamente',
        details: result || { status: 'success' },
      };
    } catch (error: any) {
      console.error('Error sending grade to Moodle assignment:', error);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Enviar calificación usando gradereport_user_update_grade
   * (Método más general que funciona con cualquier item del gradebook)
   */
  async sendGradeToGradebook(
    config: MoodleConfig,
    courseId: number,
    itemId: number,
    moodleUserId: number,
    grade: number
  ): Promise<MoodleResponse> {
    try {
      const result = await this.callMoodleWebService(
        config,
        'core_grades_update_grades',
        {
          source: 'mod/examline', // Identificador de la fuente
          courseid: courseId,
          component: 'mod_assign', // o el componente correspondiente
          activityid: itemId,
          itemnumber: 0,
          'grades[0][studentid]': moodleUserId,
          'grades[0][grade]': grade,
        }
      );

      return {
        success: true,
        message: 'Calificación enviada exitosamente',
        details: result,
      };
    } catch (error: any) {
      console.error('Error sending grade to Moodle gradebook:', error);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Enviar múltiples calificaciones (batch)
   */
  async sendBulkGrades(
    config: MoodleConfig,
    assignmentId: number,
    grades: MoodleGrade[]
  ): Promise<MoodleResponse[]> {
    const results: MoodleResponse[] = [];

    for (const gradeData of grades) {
      try {
        // Primero obtener el Moodle user ID por email si no está presente
        let moodleUserId: number;

        if (gradeData.studentEmail) {
          const moodleUser = await this.getMoodleUserByEmail(
            config,
            gradeData.studentEmail
          );

          if (!moodleUser) {
            results.push({
              success: false,
              error: `Usuario no encontrado en Moodle: ${gradeData.studentEmail}`,
            });
            continue;
          }

          moodleUserId = moodleUser.id;
        } else {
          moodleUserId = parseInt(gradeData.studentId);
        }

        // Enviar calificación
        const result = await this.sendGradeToAssignment(
          config,
          assignmentId,
          moodleUserId,
          gradeData.grade
        );

        results.push(result);
      } catch (error: any) {
        results.push({
          success: false,
          error: error.message,
        });
      }
    }

    return results;
  }

  /**
   * Verificar que el token de Moodle es válido
   */
  async verifyMoodleConnection(config: MoodleConfig): Promise<MoodleResponse> {
    try {
      const result = await this.callMoodleWebService(
        config,
        'core_webservice_get_site_info',
        {}
      );

      return {
        success: true,
        message: 'Conexión con Moodle exitosa',
        details: {
          sitename: result.sitename,
          username: result.username,
          userid: result.userid,
          release: result.release,
        },
      };
    } catch (error: any) {
      return {
        success: false,
        error: `Error conectando con Moodle: ${error.message}`,
      };
    }
  }

  /**
   * Obtener información de un curso de Moodle
   */
  async getCourseInfo(
    config: MoodleConfig,
    courseId: number
  ): Promise<any> {
    try {
      const result = await this.callMoodleWebService(
        config,
        'core_course_get_courses',
        {
          'options[ids][0]': courseId,
        }
      );

      return result && result.length > 0 ? result[0] : null;
    } catch (error: any) {
      console.error('Error getting course info:', error);
      throw error;
    }
  }

  /**
   * Obtener assignments de un curso
   */
  async getCourseAssignments(
    config: MoodleConfig,
    courseId: number
  ): Promise<any[]> {
    try {
      console.log('🔍 Buscando assignments para curso:', courseId);
      
      const result = await this.callMoodleWebService(
        config,
        'mod_assign_get_assignments',
        {
          'courseids[0]': courseId,
        }
      );

      console.log('📦 Respuesta de Moodle:', JSON.stringify(result, null, 2));

      // Verificar estructura de respuesta
      if (!result) {
        console.log('⚠️ Respuesta vacía de Moodle');
        return [];
      }

      if (result.exception) {
        console.error('❌ Error de Moodle:', result.message);
        throw new Error(result.message || 'Error en Moodle Web Service');
      }

      if (!result.courses || result.courses.length === 0) {
        console.log('⚠️ No se encontraron cursos en la respuesta');
        return [];
      }

      const assignments = result.courses[0].assignments || [];
      console.log(`✅ Se encontraron ${assignments.length} assignments`);
      
      return assignments;
    } catch (error: any) {
      console.error('❌ Error getting course assignments:', error);
      console.error('Error stack:', error.stack);
      throw error;
    }
  }

  /**
   * Obtener todas las actividades/módulos de un curso (alternativa más general)
   */
  async getCourseContents(
    config: MoodleConfig,
    courseId: number
  ): Promise<any[]> {
    try {
      console.log('🔍 Buscando contenidos del curso:', courseId);
      
      const result = await this.callMoodleWebService(
        config,
        'core_course_get_contents',
        {
          courseid: courseId,
        }
      );

      console.log('📦 Contenidos obtenidos:', result ? result.length : 0, 'secciones');

      // Extraer todos los módulos/actividades de todas las secciones
      const activities: any[] = [];
      
      if (Array.isArray(result)) {
        result.forEach((section: any) => {
          if (section.modules && Array.isArray(section.modules)) {
            section.modules.forEach((module: any) => {
              // Solo incluir actividades que pueden tener calificaciones
              if (module.modname === 'assign' || 
                  module.modname === 'quiz' || 
                  module.modname === 'workshop') {
                activities.push({
                  id: module.instance || module.id,
                  name: module.name,
                  type: module.modname,
                  cmid: module.id // course module id
                });
              }
            });
          }
        });
      }

      console.log(`✅ Se encontraron ${activities.length} actividades con calificaciones`);
      return activities;
    } catch (error: any) {
      console.error('❌ Error getting course contents:', error);
      throw error;
    }
  }
}

export default MoodleService;
