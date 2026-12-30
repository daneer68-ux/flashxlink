/**
 * Web Crypto API E2EE Cryptographic Engine
 * Supports 256-bit AES-GCM symmetric encryption for message/file contents
 * and RSA-OAEP asymmetric key exchange between devices/users.
 */

export class CryptoService {
  private static instance: CryptoService;
  private keyPair: CryptoKeyPair | null = null;
  private secretKeyCache: Map<string, CryptoKey> = new Map();

  private constructor() {}

  public static getInstance(): CryptoService {
    if (!CryptoService.instance) {
      CryptoService.instance = new CryptoService();
    }
    return CryptoService.instance;
  }

  /**
   * Generates a new RSA-OAEP 2048-bit key pair for E2EE key exchange
   */
  public async generateKeyPair(): Promise<{ publicKeyPem: string; privateKeyPem: string }> {
    const keyPair = await window.crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt']
    );

    this.keyPair = keyPair;

    const exportedPublic = await window.crypto.subtle.exportKey('spki', keyPair.publicKey);
    const exportedPrivate = await window.crypto.subtle.exportKey('pkcs8', keyPair.privateKey);

    return {
      publicKeyPem: this.arrayBufferToBase64(exportedPublic),
      privateKeyPem: this.arrayBufferToBase64(exportedPrivate),
    };
  }

  /**
   * Generates an AES-GCM 256-bit key for fast symmetric encryption of files/chats
   */
  public async generateSymmetricKey(): Promise<CryptoKey> {
    return await window.crypto.subtle.generateKey(
      {
        name: 'AES-GCM',
        length: 256,
      },
      true,
      ['encrypt', 'decrypt']
    );
  }

  /**
   * Encrypts plaintext string using AES-GCM 256-bit
   */
  public async encryptText(text: string, key?: CryptoKey): Promise<{ ciphertext: string; iv: string }> {
    const enc = new TextEncoder();
    const data = enc.encode(text);
    const aesKey = key || await this.generateSymmetricKey();

    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encryptedBuffer = await window.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
      },
      aesKey,
      data
    );

    return {
      ciphertext: this.arrayBufferToBase64(encryptedBuffer),
      iv: this.arrayBufferToBase64(iv.buffer),
    };
  }

  /**
   * Decrypts AES-GCM encrypted payload back to plaintext
   */
  public async decryptText(ciphertextBase64: string, ivBase64: string, key: CryptoKey): Promise<string> {
    const ciphertext = this.base64ToArrayBuffer(ciphertextBase64);
    const iv = this.base64ToArrayBuffer(ivBase64);

    const decryptedBuffer = await window.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(iv),
      },
      key,
      ciphertext
    );

    const dec = new TextDecoder();
    return dec.decode(decryptedBuffer);
  }

  // Utility helpers
  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryString = window.atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  }
}

export const cryptoService = CryptoService.getInstance();
