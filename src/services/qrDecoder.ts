/**
 * High-performance QR Code Decoder for mobile and desktop browsers.
 * Uses native BarcodeDetector API (hardware-accelerated on Android Chrome, iOS 17+, Edge)
 * with robust Canvas ImageData fallback.
 */

declare global {
  interface Window {
    BarcodeDetector?: any;
  }
}

export class QRDecoder {
  private barcodeDetector: any = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  constructor() {
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        this.barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (e) {
        this.barcodeDetector = null;
      }
    }
  }

  private getCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    return { canvas: this.canvas, ctx: this.ctx! };
  }

  /**
   * Decodes a QR code directly from an active HTMLVideoElement frame
   */
  public async decodeVideoFrame(video: HTMLVideoElement): Promise<string | null> {
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }

    // 1. Try Hardware-Accelerated Native BarcodeDetector
    if (this.barcodeDetector) {
      try {
        const barcodes = await this.barcodeDetector.detect(video);
        if (barcodes && barcodes.length > 0) {
          const rawValue = barcodes[0].rawValue;
          if (rawValue) return rawValue;
        }
      } catch (err) {
        // Fall back to canvas-based decoding if BarcodeDetector throws
      }
    }

    // 2. Canvas-based frame extraction
    try {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const { ctx } = this.getCanvas(width, height);
      ctx.drawImage(video, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);

      return this.decodeImageData(imageData);
    } catch (err) {
      return null;
    }
  }

  /**
   * Decodes QR code from ImageData
   */
  public async decodeImageData(imageData: ImageData): Promise<string | null> {
    if (this.barcodeDetector) {
      try {
        const { canvas, ctx } = this.getCanvas(imageData.width, imageData.height);
        ctx.putImageData(imageData, 0, 0);
        const barcodes = await this.barcodeDetector.detect(canvas);
        if (barcodes && barcodes.length > 0) {
          return barcodes[0].rawValue;
        }
      } catch {
        // Ignore single-frame detection errors
      }
    }

    return null;
  }

  public async decodeImageFile(file: File): Promise<string | null> {
    if (!this.barcodeDetector) {
      throw new Error('QR image decoding is not supported by this browser.');
    }
    const bitmap = await createImageBitmap(file);
    try {
      const barcodes = await this.barcodeDetector.detect(bitmap);
      if (barcodes && barcodes.length > 0) {
        return barcodes[0].rawValue;
      }
      return null;
    } finally {
      bitmap.close();
    }
  }
}

export const qrDecoder = new QRDecoder();
