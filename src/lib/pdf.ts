// Lazy-loaded PDF.js with its worker served from the app's own files.
let p: Promise<any> | null = null;

export function getPdfjs(): Promise<any> {
  if (!p) {
    p = (async () => {
      if (!(Promise as any).withResolvers) {
        (Promise as any).withResolvers = function () {
          let resolve: any, reject: any;
          const promise = new Promise((a, b) => { resolve = a; reject = b; });
          return { promise, resolve, reject };
        };
      }
      const pdfjs: any = await import('pdfjs-dist');
      const workerUrl = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      try {
        pdfjs.GlobalWorkerOptions.workerPort = new Worker(workerUrl, { type: 'module' });
      } catch (e) {
        console.warn('PDF worker unavailable, using main thread', e);
      }
      return pdfjs;
    })();
  }
  return p;
}

/** Options that let PDF.js draw fonts a PDF does not carry itself (common in Arabic books made in Word). */
export function pdfDocOptions(data: Uint8Array) {
  const base = (p: string) => new URL(p, document.baseURI).href;
  return {
    data,
    isEvalSupported: false,
    cMapUrl: base('./pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: base('./pdfjs/standard_fonts/'),
    useSystemFonts: true,
  };
}

/**
 * Open a PDF from a Blob. Small files are read at once; large ones are read in pieces on demand
 * (only the pages being shown), so a 400 MB book does not have to fit in the tablet's memory.
 */
export async function openPdf(file: Blob): Promise<any> {
  const pdfjs = await getPdfjs();
  if (file.size < 24 * 1024 * 1024) {
    return pdfjs.getDocument(pdfDocOptions(new Uint8Array(await file.arrayBuffer()))).promise;
  }
  const first = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
  const transport = new pdfjs.PDFDataRangeTransport(file.size, first);
  transport.requestDataRange = (begin: number, end: number) => {
    file.slice(begin, end).arrayBuffer()
      .then((b) => transport.onDataRange(begin, new Uint8Array(b)))
      .catch((e) => console.error('PDF range read failed', e));
  };
  const { data: _omit, ...opts } = pdfDocOptions(new Uint8Array(0)) as any;
  return pdfjs.getDocument({ ...opts, range: transport, length: file.size, rangeChunkSize: 512 * 1024, disableAutoFetch: true, disableStream: true }).promise;
}
