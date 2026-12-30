const CHUNK_SIZE = 64 * 1024; // 64KB chunks

export interface WebRTCTransferProgress {
  bytesTransferred: number;
  totalBytes: number;
  progressPercent: number;
  speedMBs: number;
}

export type P2PConnectionState = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'failed';

export class WebRTCService {
  private peerConnection: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private sendSignalCallback: ((signal: any) => void) | null = null;
  private stateChangeCallback: ((state: P2PConnectionState) => void) | null = null;
  private connectionState: P2PConnectionState = 'idle';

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
    onStateChange?: (state: P2PConnectionState) => void
  ) {
    this.sendSignalCallback = sendSignal;
    if (onStateChange) {
      this.stateChangeCallback = onStateChange;
    }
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

  /**
   * Sender: Creates peer connection, opens DataChannel, creates offer
   */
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

    this.dataChannel = this.peerConnection.createDataChannel('flashTransfer', {
      ordered: true,
    });
    this.dataChannel.binaryType = 'arraybuffer';

    this.dataChannel.onopen = () => {
      console.log('[WebRTC] Sender DataChannel opened successfully! (Direct P2P Active)');
      this.updateState('connected');
    };

    this.dataChannel.onclose = () => {
      console.log('[WebRTC] Sender DataChannel closed');
      this.updateState('disconnected');
    };

    const offer = await this.peerConnection.createOffer();
    await this.peerConnection.setLocalDescription(offer);

    return offer;
  }

  /**
   * Receiver: Receives offer, creates answer
   */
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
      this.dataChannel = event.channel;
      this.dataChannel.binaryType = 'arraybuffer';

      this.dataChannel.onopen = () => {
        console.log('[WebRTC] Receiver DataChannel established! (Direct P2P Active)');
        this.updateState('connected');
      };

      this.dataChannel.onclose = () => {
        console.log('[WebRTC] Receiver DataChannel closed');
        this.updateState('disconnected');
      };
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

  /**
   * Sends binary buffer over the WebRTC DataChannel with progress listener
   */
  public sendFile(
    fileBuffer: ArrayBuffer,
    onProgress: (progress: WebRTCTransferProgress) => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
        reject(new Error('WebRTC DataChannel is not open for direct P2P transfer'));
        return;
      }

      const totalBytes = fileBuffer.byteLength;
      let offset = 0;
      const startTime = Date.now();

      const sendChunk = () => {
        while (offset < totalBytes && this.dataChannel!.bufferedAmount < 16 * 1024 * 1024) {
          const chunk = fileBuffer.slice(offset, offset + CHUNK_SIZE);
          this.dataChannel!.send(chunk);
          offset += chunk.byteLength;

          const elapsed = (Date.now() - startTime) / 1000 || 0.001;
          const speed = (offset / (1024 * 1024)) / elapsed;

          onProgress({
            bytesTransferred: offset,
            totalBytes,
            progressPercent: Math.round((offset / totalBytes) * 100),
            speedMBs: parseFloat(speed.toFixed(1)),
          });
        }

        if (offset < totalBytes) {
          setTimeout(sendChunk, 5);
        } else {
          resolve();
        }
      };

      sendChunk();
    });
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
