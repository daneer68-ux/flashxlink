const CHUNK_SIZE = 128 * 1024; // 128 KB binary chunks for zero-RAM WebRTC streaming
const BUFFER_LOW_THRESHOLD = 512 * 1024; // 512 KB
const BUFFER_HIGH_WATER = 1024 * 1024; // 1 MB strict backpressure ceiling

export interface WebRTCTransferProgress {
  transferId?: string;
  bytesTransferred: number;
  totalBytes: number;
  progressPercent: number;
  speedMBs: number;
  etaSeconds?: number;
  savedToDisk?: boolean;
  canSaveToDisk?: boolean;
}

export interface WebRTCReceivedFile {
  transferId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  blobUrl: string;
  savedToDisk?: boolean;
  chatId?: string;
}

export type P2PConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'failed';

interface IncomingTransferBuffer {
  transferId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  chatId?: string;
  chunks: BlobPart[];
  writable: any | null;
  writeChain: Promise<void>;
  savedToDisk: boolean;
  receivedBytes: number;
  startedAt: number;
}

export function supportsDirectDiskStream(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function'
  );
}

export class WebRTCService {
  private peerConnection: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private sendSignalCallback: ((signal: any) => void) | null = null;
  private stateChangeCallback: ((state: P2PConnectionState) => void) | null = null;
  private receiveProgressCallback: ((progress: WebRTCTransferProgress & { fileName: string }) => void) | null = null;
  private fileReceivedCallback: ((file: WebRTCReceivedFile) => void) | null = null;
  private connectionState: P2PConnectionState = 'idle';

  private incomingQueue: IncomingTransferBuffer[] = [];
  private receivedBlobs = new Map<string, { blob: Blob; url: string; fileName: string }>();
  private preArmedDirHandle: any | null = null;

  private getIceServers(): RTCIceServer[] {
    const defaultServers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ];

    const envTurnUrl = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_TURN_SERVER_URL : undefined;
    const envTurnUser = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_TURN_USERNAME : undefined;
    const envTurnPass = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_TURN_CREDENTIAL : undefined;

    if (envTurnUrl && envTurnUrl.trim()) {
      defaultServers.push({
        urls: envTurnUrl.trim(),
        username: envTurnUser?.trim(),
        credential: envTurnPass?.trim(),
      });
    }

    return defaultServers;
  }

  public init(
    sendSignal: (signal: any) => void,
    onStateChange?: (state: P2PConnectionState) => void,
    onFileReceived?: (file: WebRTCReceivedFile) => void,
    onReceiveProgress?: (progress: WebRTCTransferProgress & { fileName: string }) => void
  ) {
    this.sendSignalCallback = sendSignal;
    if (onStateChange) this.stateChangeCallback = onStateChange;
    if (onFileReceived) this.fileReceivedCallback = onFileReceived;
    if (onReceiveProgress) this.receiveProgressCallback = onReceiveProgress;
  }

  private updateState(newState: P2PConnectionState) {
    this.connectionState = newState;
    if (this.stateChangeCallback) {
      this.stateChangeCallback(newState);
    }
  }

  public isP2PConnected(): boolean {
    return this.dataChannel !== null && this.dataChannel.readyState === 'open';
  }

  public getConnectionState(): P2PConnectionState {
    return this.connectionState;
  }

  public getReceivedBlobUrl(transferId: string): string | undefined {
    return this.receivedBlobs.get(transferId)?.url;
  }

  public revokeReceivedBlob(transferId: string) {
    const entry = this.receivedBlobs.get(transferId);
    if (entry) {
      try { URL.revokeObjectURL(entry.url); } catch {}
      this.receivedBlobs.delete(transferId);
    }
    this.incomingQueue = this.incomingQueue.filter((item) => {
      if (item.transferId !== transferId) return true;
      item.chunks.length = 0;
      if (item.writable) {
        item.writable.abort?.().catch(() => {});
      }
      return false;
    });
  }

  /** Lets Chromium desktop users pick a save folder once so all multi-GB P2P transfers stream directly to disk. */
  public async preArmSaveDirectory(): Promise<boolean> {
    if (typeof window === 'undefined' || typeof (window as any).showDirectoryPicker !== 'function') {
      return false;
    }
    try {
      this.preArmedDirHandle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
      return Boolean(this.preArmedDirHandle);
    } catch {
      return false;
    }
  }

  /**
   * Streams an incoming (or recently finished) P2P transfer directly onto local disk via showSaveFilePicker(),
   * draining any queued chunks and releasing browser RAM immediately.
   */
  public async attachSaveFilePicker(transferId: string): Promise<boolean> {
    if (!supportsDirectDiskStream()) return false;

    const liveItem = this.incomingQueue.find((i) => i.transferId === transferId);
    const finished = this.receivedBlobs.get(transferId);
    const suggestedName = liveItem?.fileName || finished?.fileName || 'flashlink-download.bin';

    try {
      const handle = await (window as any).showSaveFilePicker({ suggestedName });
      const writable = await handle.createWritable();

      if (liveItem) {
        liveItem.writeChain = liveItem.writeChain.then(async () => {
          for (const part of liveItem.chunks) {
            await writable.write(part);
          }
          liveItem.chunks.length = 0;
          liveItem.writable = writable;
          liveItem.savedToDisk = true;
        });
        await liveItem.writeChain;
        return true;
      }

      if (finished) {
        await writable.write(finished.blob);
        await writable.close();
        this.revokeReceivedBlob(transferId);
        return true;
      }

      await writable.close();
      return false;
    } catch {
      return false;
    }
  }

  private async tryAutoAttachPreArmedFile(item: IncomingTransferBuffer) {
    if (!this.preArmedDirHandle) return;
    try {
      const safeName = item.fileName.replace(/[<>:"/\\|?*]/g, '_') || `flashlink_${Date.now()}`;
      const fh = await this.preArmedDirHandle.getFileHandle(safeName, { create: true });
      const writable = await fh.createWritable();
      item.writeChain = item.writeChain.then(async () => {
        for (const c of item.chunks) {
          await writable.write(c);
        }
        item.chunks.length = 0;
        item.writable = writable;
        item.savedToDisk = true;
      });
    } catch {
      this.preArmedDirHandle = null;
    }
  }

  private attachDataChannelListeners(channel: RTCDataChannel) {
    this.dataChannel = channel;
    this.dataChannel.binaryType = 'arraybuffer';
    this.dataChannel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;

    this.dataChannel.onopen = () => {
      console.log('[WebRTC] DataChannel open (128 KB Zero-RAM P2P streaming ready)');
      this.updateState('connected');
    };

    this.dataChannel.onclose = () => {
      this.updateState('disconnected');
    };

    this.dataChannel.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          const ctrl = JSON.parse(event.data);
          if (ctrl.type === 'file-start') {
            const newItem: IncomingTransferBuffer = {
              transferId: ctrl.transferId,
              fileName: ctrl.fileName,
              fileSize: ctrl.fileSize,
              mimeType: ctrl.mimeType || 'application/octet-stream',
              chatId: ctrl.chatId,
              chunks: [],
              writable: null,
              writeChain: Promise.resolve(),
              savedToDisk: false,
              receivedBytes: 0,
              startedAt: Date.now(),
            };
            this.incomingQueue.push(newItem);
            this.tryAutoAttachPreArmedFile(newItem);
            this.receiveProgressCallback?.({
              transferId: newItem.transferId,
              fileName: newItem.fileName,
              bytesTransferred: 0,
              totalBytes: newItem.fileSize,
              progressPercent: 0,
              speedMBs: 0,
              etaSeconds: undefined,
              savedToDisk: newItem.savedToDisk,
              canSaveToDisk: supportsDirectDiskStream(),
            });
          } else if (ctrl.type === 'file-end') {
            const idx = this.incomingQueue.findIndex((i) => i.transferId === ctrl.transferId);
            if (idx !== -1) {
              const item = this.incomingQueue.splice(idx, 1)[0];
              item.writeChain.then(async () => {
                if (item.writable) {
                  await item.writable.close();
                  this.fileReceivedCallback?.({
                    transferId: item.transferId,
                    fileName: item.fileName,
                    fileSize: item.fileSize,
                    mimeType: item.mimeType,
                    blobUrl: '',
                    savedToDisk: true,
                    chatId: item.chatId,
                  });
                  return;
                }

                // Mobile / non-FSApi chunked Blob fallback
                const blob = new Blob(item.chunks, { type: item.mimeType });
                item.chunks.length = 0;
                const blobUrl = URL.createObjectURL(blob);
                this.receivedBlobs.set(item.transferId, { blob, url: blobUrl, fileName: item.fileName });
                this.fileReceivedCallback?.({
                  transferId: item.transferId,
                  fileName: item.fileName,
                  fileSize: item.fileSize,
                  mimeType: item.mimeType,
                  blobUrl,
                  savedToDisk: false,
                  chatId: item.chatId,
                });
              });
            }
          }
        } catch {
          // Ignore malformed control frame
        }
        return;
      }

      const active = this.incomingQueue[0];
      if (!active) return;
      const chunkByteLen =
        event.data instanceof ArrayBuffer
          ? event.data.byteLength
          : event.data instanceof Blob
            ? event.data.size
            : 0;

      if (active.writable) {
        active.writeChain = active.writeChain.then(() => active.writable.write(event.data));
      } else {
        active.chunks.push(event.data);
      }
      active.receivedBytes += chunkByteLen;

      const elapsed = Math.max(0.001, (Date.now() - active.startedAt) / 1000);
      const bytesPerSec = active.receivedBytes / elapsed;
      const speedMBs = parseFloat((bytesPerSec / (1024 * 1024)).toFixed(1));
      const remaining = Math.max(0, active.fileSize - active.receivedBytes);
      const etaSeconds = bytesPerSec > 0 ? Math.max(0, Math.ceil(remaining / bytesPerSec)) : undefined;
      const progressPercent =
        active.fileSize > 0 ? Math.min(100, Math.round((active.receivedBytes / active.fileSize) * 100)) : 100;

      this.receiveProgressCallback?.({
        transferId: active.transferId,
        fileName: active.fileName,
        bytesTransferred: active.receivedBytes,
        totalBytes: active.fileSize,
        progressPercent,
        speedMBs,
        etaSeconds,
        savedToDisk: active.savedToDisk,
        canSaveToDisk: supportsDirectDiskStream() && !active.savedToDisk,
      });
    };
  }

  public async createSenderOffer(): Promise<RTCSessionDescriptionInit> {
    this.close();
    this.updateState('connecting');

    this.peerConnection = new RTCPeerConnection({ iceServers: this.getIceServers() });

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate && this.sendSignalCallback) {
        this.sendSignalCallback({ candidate: event.candidate });
      }
    };

    this.peerConnection.onconnectionstatechange = () => {
      const state = this.peerConnection?.connectionState;
      if (state === 'connected') {
        if (this.isP2PConnected()) this.updateState('connected');
      } else if (state === 'failed') {
        this.updateState('failed');
      } else if (state === 'disconnected') {
        this.updateState('disconnected');
      }
    };

    const channel = this.peerConnection.createDataChannel('flashTransfer', { ordered: true });
    this.attachDataChannelListeners(channel);

    const offer = await this.peerConnection.createOffer();
    await this.peerConnection.setLocalDescription(offer);

    return offer;
  }

  public async createReceiverAnswer(offerSdp: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    this.close();
    this.updateState('connecting');

    this.peerConnection = new RTCPeerConnection({ iceServers: this.getIceServers() });

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate && this.sendSignalCallback) {
        this.sendSignalCallback({ candidate: event.candidate });
      }
    };

    this.peerConnection.onconnectionstatechange = () => {
      const state = this.peerConnection?.connectionState;
      if (state === 'connected') {
        if (this.isP2PConnected()) this.updateState('connected');
      } else if (state === 'failed') {
        this.updateState('failed');
      } else if (state === 'disconnected') {
        this.updateState('disconnected');
      }
    };

    this.peerConnection.ondatachannel = (event) => {
      this.attachDataChannelListeners(event.channel);
    };

    await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offerSdp));
    const answer = await this.peerConnection.createAnswer();
    await this.peerConnection.setLocalDescription(answer);

    return answer;
  }

  public async handleAnswer(answerSdp: RTCSessionDescriptionInit) {
    if (this.peerConnection && this.peerConnection.signalingState !== 'closed') {
      await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answerSdp));
    }
  }

  public async handleCandidate(candidate: RTCIceCandidateInit) {
    if (this.peerConnection && this.peerConnection.remoteDescription) {
      try {
        await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (e) {
        console.warn('[WebRTC] ICE candidate addition error:', e);
      }
    }
  }

  private waitForBufferDrain(channel: RTCDataChannel): Promise<void> {
    if (channel.bufferedAmount < BUFFER_HIGH_WATER) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
      };
      const onLow = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        reject(new Error('WebRTC DataChannel closed during transfer'));
      };
      channel.addEventListener('bufferedamountlow', onLow);
      channel.addEventListener('close', onClose);
    });
  }

  /**
   * Unlimited zero-RAM file streaming over WebRTC DataChannel using 128 KB slice reads
   * and bufferedAmountLowThreshold backpressure (supports 500 MB, 2 GB+ smoothly).
   */
  public async sendFile(
    file: File | ArrayBuffer,
    onProgress: (progress: WebRTCTransferProgress) => void,
    options?: { transferId?: string; chatId?: string }
  ): Promise<{ transferId: string }> {
    const channel = this.dataChannel;
    if (!channel || channel.readyState !== 'open') {
      throw new Error('WebRTC DataChannel is not open for direct P2P transfer');
    }

    const isFile = typeof File !== 'undefined' && file instanceof File;
    const totalBytes = isFile ? file.size : (file as ArrayBuffer).byteLength;
    const fileName = isFile ? file.name : 'file.bin';
    const mimeType = isFile ? file.type || 'application/octet-stream' : 'application/octet-stream';
    const transferId = options?.transferId || `p2p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const startTime = Date.now();

    channel.send(
      JSON.stringify({
        type: 'file-start',
        transferId,
        fileName,
        fileSize: totalBytes,
        mimeType,
        chatId: options?.chatId,
      })
    );

    let offset = 0;
    while (offset < totalBytes) {
      if (channel.readyState !== 'open') {
        throw new Error('WebRTC DataChannel closed mid-transfer');
      }
      if (channel.bufferedAmount >= BUFFER_HIGH_WATER) {
        await this.waitForBufferDrain(channel);
      }

      const end = Math.min(offset + CHUNK_SIZE, totalBytes);
      const chunkBuffer = isFile
        ? await file.slice(offset, end).arrayBuffer()
        : (file as ArrayBuffer).slice(offset, end);

      channel.send(chunkBuffer);
      offset = end;

      const elapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
      const bytesPerSec = offset / elapsed;
      const speedMBs = parseFloat((bytesPerSec / (1024 * 1024)).toFixed(1));
      const etaSeconds = bytesPerSec > 0 ? Math.max(0, Math.ceil((totalBytes - offset) / bytesPerSec)) : undefined;

      onProgress({
        transferId,
        bytesTransferred: offset,
        totalBytes,
        progressPercent: totalBytes > 0 ? Math.min(100, Math.round((offset / totalBytes) * 100)) : 100,
        speedMBs,
        etaSeconds,
      });
    }

    channel.send(JSON.stringify({ type: 'file-end', transferId }));
    return { transferId };
  }

  public close() {
    if (this.dataChannel) {
      this.dataChannel.close();
      this.dataChannel = null;
    }
    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.updateState('idle');
  }
}

export const webrtcService = new WebRTCService();
export default webrtcService;
