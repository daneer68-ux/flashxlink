import QRCode from 'qrcode';

export class QRService {
  /**
   * Generates a data URL for a given text or Flash ID share URL
   */
  public async generateQRCodeDataUrl(
    text: string,
    colors?: { dark?: string; light?: string }
  ): Promise<string> {
    try {
      return await QRCode.toDataURL(text, {
        width: 320,
        margin: 2,
        color: {
          dark: colors?.dark || '#1C1C1E',
          light: colors?.light || '#FFFFFF',
        },
        errorCorrectionLevel: 'H',
      });
    } catch (err) {
      console.error('QR Generation failed:', err);
      return '';
    }
  }

  /**
   * Initializes media devices camera stream for real-time QR scanning
   */
  public async startCameraStream(videoElement: HTMLVideoElement): Promise<MediaStream | null> {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera access not supported on this browser/device');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });

      videoElement.srcObject = stream;
      await videoElement.play();
      return stream;
    } catch (err) {
      console.warn('Camera permission or availability error:', err);
      return null;
    }
  }

  /**
   * Stops active camera stream tracks
   */
  public stopCameraStream(stream: MediaStream | null) {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }
  }
}

export const qrService = new QRService();
