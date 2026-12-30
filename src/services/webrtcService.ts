const MIN_CHUNK_SIZE = 64 * 1024; // 64 KB
const MAX_CHUNK_SIZE = 256 * 1024; // 256 KB
const BUFFER_LOW_THRESHOLD = 512 * 1024; // 512 KB
const BUFFER_HIGH_WATER = 2 * 1024 * 1024; // 2 MB backpressure ceiling

export interface WebRTCTransferProgress {
  transferId?: string;
  bytesTransferred: number;
  totalBytes: number;
  progressPercent: number;
  speedMBs: number;
}

export interface WebRTCReceivedFile {
  transferId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  blobUrl: string;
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
  receivedBytes: number;
  startedAt: number;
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
  private receivedBlobUrls = new Map<string, string>();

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
    return this.receivedBlobUrls.get(transferId);
  }

  public revokeReceivedBlob(transferId: string) {
    const url = this.receivedBlobUrls.get(transferId);
    if (url) {
      try { URL.revokeObjectURL(url); } catch {}
      this.receivedBlobUrls.delete(transferId);
    }
    this.incomingQueue = this.incomingQueue.filter((item) => item.transferId !== transferId);
  }

  private attachDataChannelListeners(channel: RTCDataChannel) {
    this.dataChannel = channel;
    this.dataChannel.binaryType = 'arraybuffer';
    this.dataChannel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;

    this.dataChannel.onopen = () => {
      console.log('[WebRTC] DataChannel open (Direct P2P chunked stream ready)');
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
            this.incomingQueue.push({
              transferId: ctrl.transferId,
              fileName: ctrl.fileName,
              fileSize: ctrl.fileSize,
              mimeType: ctrl.mimeType || 'application/octet-stream',
              chatId: ctrl.chatId,
              chunks: [],
              receivedBytes: 0,
              startedAt: Date.now(),
            });
          } else if (ctrl.type === 'file-end') {
            const idx = this.incomingQueue.findIndex((i) => i.transferId === ctrl.transferId);
            if (idx !== -1) {
              const item = this.incomingQueue.splice(idx, 1)[0];
              const blob = new Blob(item.chunks, { type: item.mimeType });
              const blobUrl = URL.createObjectURL(blob);
              this.receivedBlobUrls.set(item.transferId, blobUrl);
              this.fileReceivedCallback?.({
                transferId: item.transferId,
                fileName: item.fileName,
                fileSize: item.fileSize,
                mimeType: item.mimeType,
                blobUrl,
                chatId: item.chatId,
              });
            }
          }
        } catch {
          // Ignore malformed control messages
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

      active.chunks.push(event.data);
      active.receivedBytes += chunkByteLen;

      const elapsed = Math.max(0.001, (Date.now() - active.startedAt) / 1000);
      const speedMBs = parseFloat((active.receivedBytes / (1024 * 1024) / elapsed).toFixed(1));
      const progressPercent =
        active.fileSize > 0 ? Math.min(100, Math.round((active.receivedBytes / active.fileSize) * 100)) : 100;

      this.receiveProgressCallback?.({
        transferId: active.transferId,
        fileName: active.fileName,
        bytesTransferred: active.receivedBytes,
        totalBytes: active.fileSize,
        progressPercent,
        speedMBs,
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
   * Streams a File over WebRTC DataChannel using 64 KB–256 KB slice reads (never loads full file into RAM)
   * with bufferedAmountLowThreshold backpressure.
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

    // Adaptive chunk size between 64 KB and 256 KB
    const chunkSize = totalBytes >= 4 * 1024 * 1024 ? MAX_CHUNK_SIZE : MIN_CHUNK_SIZE;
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

      const end = Math.min(offset + chunkSize, totalBytes);
      const chunkBuffer = isFile
        ? await file.slice(offset, end).arrayBuffer()
        : (file as ArrayBuffer).slice(offset, end);

      channel.send(chunkBuffer);
      offset = end;

      const elapsed = Math.max(0.001, (Date.now() - startTime) / 1000);
      const speedMBs = parseFloat((offset / (1024 * 1024) / elapsed).toFixed(1));
      onProgress({
        transferId,
        bytesTransferred: offset,
        totalBytes,
        progressPercent: totalBytes > 0 ? Math.min(100, Math.round((offset / totalBytes) * 100)) : 100,
        speedMBs,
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
