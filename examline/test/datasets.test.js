// test/datasets.test.js
//
// Ticket #46: path traversal y SSRF en las urls de los datasets de programación.
// Sólo se aceptan archivos raw de la cuenta de Cloudinary propia; nunca rutas
// del disco ni otros hosts. Se usan las funciones reales (sin mocks salvo fetch).

const {
  cloudinaryCloudName,
  esUrlDeDatasetValida,
  esNombreDeDatasetValido,
  validarDatasetFiles,
  descargarDataset,
  MAX_BYTES_DATASET,
} = require('../src/utils/datasets.ts');
const { loadExamDatasets, createExam, DatasetFaltanteError } = require('../src/services/exam.service.ts');

const CLOUD = 'micloud';
const URL_OK = `https://res.cloudinary.com/${CLOUD}/raw/upload/v1700000000/datasets/123-456.csv`;

const ENTORNO_ORIGINAL = { ...process.env };
beforeEach(() => {
  process.env.CLOUDINARY_URL = `cloudinary://key:secret@${CLOUD}`;
  delete process.env.CLOUDINARY_CLOUD_NAME;
});
afterEach(() => {
  process.env = { ...ENTORNO_ORIGINAL };
  jest.restoreAllMocks();
});

describe('cloudinaryCloudName', () => {
  it('sale de CLOUDINARY_URL', () => {
    expect(cloudinaryCloudName()).toBe(CLOUD);
  });
  it('sin configuración devuelve null y entonces no se acepta ninguna url', () => {
    delete process.env.CLOUDINARY_URL;
    expect(cloudinaryCloudName()).toBeNull();
    expect(esUrlDeDatasetValida(URL_OK)).toBe(false);
  });
});

describe('esUrlDeDatasetValida', () => {
  it('acepta un archivo raw de la cuenta propia', () => {
    expect(esUrlDeDatasetValida(URL_OK)).toBe(true);
  });

  it.each([
    ['ruta relativa al proyecto', '.env'],
    ['path traversal', '../../etc/hosts'],
    ['ruta absoluta', '/etc/passwd'],
    ['SSRF a localhost', 'http://127.0.0.1:4000/'],
    ['SSRF a metadata del cloud', 'http://169.254.169.254/latest/meta-data/'],
    ['http en vez de https', `http://res.cloudinary.com/${CLOUD}/raw/upload/x.csv`],
    ['otra cuenta de Cloudinary', 'https://res.cloudinary.com/otracuenta/raw/upload/x.csv'],
    ['host parecido', `https://res.cloudinary.com.evil.com/${CLOUD}/raw/upload/x.csv`],
    ['puerto explícito', `https://res.cloudinary.com:8443/${CLOUD}/raw/upload/x.csv`],
    ['credenciales en la url', `https://a:b@res.cloudinary.com/${CLOUD}/raw/upload/x.csv`],
    ['".." que sale del prefijo', `https://res.cloudinary.com/${CLOUD}/raw/upload/../../otracuenta/raw/upload/x.csv`],
    ['imagen en vez de raw', `https://res.cloudinary.com/${CLOUD}/image/upload/x.png`],
    ['file://', 'file:///etc/passwd'],
    ['no es string', { url: URL_OK }],
  ])('rechaza %s', (_caso, url) => {
    expect(esUrlDeDatasetValida(url)).toBe(false);
  });
});

describe('esNombreDeDatasetValido', () => {
  it('acepta un nombre de archivo simple', () => {
    expect(esNombreDeDatasetValido('vuelos.csv')).toBe(true);
  });
  it.each(['', '.', '..', '../x.csv', 'dir/x.csv', '..\\x.csv', '/etc/passwd', 'a'.repeat(256), 'x\u0000y.csv', 'x\ny.csv'])(
    'rechaza %p', (nombre) => {
      expect(esNombreDeDatasetValido(nombre)).toBe(false);
    }
  );
});

describe('validarDatasetFiles', () => {
  it('sin datasets no hay error', () => {
    expect(validarDatasetFiles(undefined)).toBeNull();
    expect(validarDatasetFiles([])).toBeNull();
  });
  it('acepta datasets subidos con upload-dataset', () => {
    expect(validarDatasetFiles([{ url: URL_OK, nombre: 'd.csv' }])).toBeNull();
  });
  it('rechaza la url del ticket (.env)', () => {
    expect(validarDatasetFiles([{ url: '.env', nombre: 'd.txt' }])).toMatch(/no es un archivo subido/);
  });
  it('rechaza los nombres reservados para el código del alumno (ticket #67)', () => {
    for (const nombre of ['code.py', 'code.js', 'code.c', 'CODE.PY', 'code.out', 'code.exe']) {
      expect(validarDatasetFiles([{ url: URL_OK, nombre }])).toMatch(/reservado/);
    }
  });
  it('acepta nombres parecidos que no chocan con el código', () => {
    for (const nombre of ['codes.py', 'mi_code.py', 'code.csv', 'code.txt']) {
      expect(validarDatasetFiles([{ url: URL_OK, nombre }])).toBeNull();
    }
  });
});

describe('loadExamDatasets', () => {
  it('no lee del disco ni hace fetch para urls inválidas, y avisa que falta el dataset', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    for (const url of ['.env', '../../etc/hosts', 'http://127.0.0.1:4000/']) {
      await expect(loadExamDatasets({ datasetFiles: [{ url, nombre: 'd.txt' }] }))
        .rejects.toThrow(DatasetFaltanteError);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('avisa si no se puede descargar el dataset', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('404'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(loadExamDatasets({ datasetFiles: [{ url: URL_OK, nombre: 'd.csv' }] }))
      .rejects.toThrow(/d\.csv/);
  });

  it('descarga los válidos sin seguir redirecciones', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('a,b\n1,2\n'));

    const datasets = await loadExamDatasets({ datasetFiles: [{ url: URL_OK, nombre: 'd.csv' }] });

    expect(datasets).toEqual([{ name: 'd.csv', content: 'a,b\n1,2\n' }]);
    expect(fetchSpy).toHaveBeenCalledWith(URL_OK, expect.objectContaining({ redirect: 'error' }));
  });
});

describe('descargarDataset', () => {
  it('corta si el archivo supera el tamaño máximo aunque no declare content-length', async () => {
    const grande = new Uint8Array(MAX_BYTES_DATASET + 1);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(grande);
        controller.close();
      },
    });
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(stream));

    await expect(descargarDataset(URL_OK)).rejects.toThrow(/tamaño máximo/);
  });
});

describe('createExam (ticket #46)', () => {
  it('rechaza con 400 un examen con un dataset fuera de Cloudinary, sin tocar la base', async () => {
    const prismaMock = { $transaction: jest.fn() };
    const body = {
      titulo: 'Programación',
      partes: [{
        tipo: 'programming',
        lenguajeProgramacion: 'python',
        enunciadoProgramacion: 'Leer d.txt',
        testCases: [{ input: '', expectedOutput: 'x' }],
        datasetFiles: [{ url: '.env', nombre: 'd.txt' }],
      }],
    };

    const result = await createExam(prismaMock, body, 1);

    expect(result.error).toMatchObject({ status: 400 });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
