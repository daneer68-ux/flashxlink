import React, { useEffect, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useTransfer } from '../../context/TransferContext';
import { useChat } from '../../context/ChatContext';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { qrDecoder } from '../../services/qrDecoder';
import { apiService } from '../../services/apiService';
import { ChatMode } from '../../types';
import {
  Camera,
  RefreshCw,
  Link as LinkIcon,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  ArrowRight,
  Inbox,
  Users,
  QrCode,
  Upload,
} from 'lucide-react';

interface ParsedFlashLinkQR {
  code?: string;
  user?: string;
  origin?: string;
  host?: string;
  port?: number;
  mode?: ChatMode;
  roomName?: string;
  rawPayload: string;
}

export const QRScanModal: React.FC = () => {
  const { isQRScanModalOpen, setQRScanModalOpen } = useTransfer();
  const { startNewChatWithFlashId, collectPeerToDropbox } = useChat();
  const { currentUser, autoAssignGuest, reconnectSocket } = useAuth();
  const { setActiveTab, addToast } = useApp();

  const videoRef = useRef<HTMLVideoElement>(null);
  const qrFileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);

  const [stream, setStream] = useState<MediaStream | null>(null);
  const [manualInput, setManualInput] = useState<string>('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(true);
  const [detectedPairing, setDetectedPairing] = useState<ParsedFlashLinkQR | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);

  // Small box right inside the scanner: "Group Scanner (Collect into my Drop-Box)"
  const [groupScannerMode, setGroupScannerMode] = useState<boolean>(false);
  const [collectedSuccessCount, setCollectedSuccessCount] = useState<number>(0);

  useEffect(() => {
    if (isQRScanModalOpen) {
      setDetectedPairing(null);
      setScanError(null);
      setIsScanning(true);
      setCameraError(null);
      initCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [isQRScanModalOpen]);

  const initCamera = async () => {
    setCameraError(null);
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera access not supported on this device/browser.');
      }

      stopCamera();

      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      streamRef.current = mediaStream;
      setStream(mediaStream);

      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
        videoRef.current.setAttribute('playsinline', 'true');
        videoRef.current.setAttribute('muted', 'true');
        await videoRef.current.play();
        startScanLoop();
      }
    } catch (err: any) {
      console.warn('[Camera] Permission or init error:', err);
      let errorMsg = 'Could not access camera. Please allow camera permissions.';
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        errorMsg = 'Camera permission denied. Please enable camera access in your browser settings.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        errorMsg = 'No camera found on this device.';
      }
      setCameraError(errorMsg);
    }
  };

  const stopCamera = () => {
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setStream(null);
  };

  const startScanLoop = () => {
    const scanFrame = async () => {
      if (!videoRef.current || !streamRef.current) return;

      try {
        const decodedText = await qrDecoder.decodeVideoFrame(videoRef.current);
        if (decodedText) {
          handleDecodedPayload(decodedText);
          return;
        }
      } catch (err) {
        // Continue scanning next frame
      }

      animationFrameRef.current = requestAnimationFrame(scanFrame);
    };

    animationFrameRef.current = requestAnimationFrame(scanFrame);
  };

  const parseFlashLinkPayload = (raw: string): ParsedFlashLinkQR | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('flashlink://')) {
      try {
        const urlStr = trimmed
          .replace('flashlink://pair?', 'http://dummy.local/?')
          .replace('flashlink://?', 'http://dummy.local/?');
        const url = new URL(urlStr);
        const code = url.searchParams.get('code') || undefined;
        const host = url.searchParams.get('host') || undefined;
        const port = url.searchParams.get('port') ? Number(url.searchParams.get('port')) : undefined;
        const user = url.searchParams.get('user') || url.searchParams.get('with') || undefined;
        const mode = (url.searchParams.get('mode') as ChatMode) || undefined;
        const roomName = url.searchParams.get('room') || undefined;

        if (code || user || host) {
          return { code, user, host, port, mode, roomName, rawPayload: trimmed };
        }
      } catch (e) {
        console.warn('Failed to parse flashlink:// URI:', e);
      }
    }

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      try {
        const url = new URL(trimmed);
        const code = url.searchParams.get('code') || url.searchParams.get('pairCode') || undefined;
        const user =
          url.searchParams.get('with') ||
          url.searchParams.get('connectTo') ||
          url.searchParams.get('to') ||
          url.searchParams.get('user') ||
          undefined;
        const host = url.searchParams.get('host') || url.hostname;
        const port = url.searchParams.get('port')
          ? Number(url.searchParams.get('port'))
          : url.port
            ? Number(url.port)
            : url.protocol === 'https:'
              ? 443
              : 80;
        const mode = (url.searchParams.get('mode') as ChatMode) || undefined;
        const roomName = url.searchParams.get('room') || undefined;

        if (code || user) {
          return { code, user, origin: url.origin, host, port, mode, roomName, rawPayload: trimmed };
        }
      } catch (e) {}
    }

    if (trimmed.startsWith('@') || /^[A-Z0-9]{6}$/i.test(trimmed) || /^[a-zA-Z0-9_-]{2,24}$/.test(trimmed)) {
      return {
        user: trimmed.replace(/^@+/, ''),
        code: /^[A-Z0-9]{6}$/i.test(trimmed) ? trimmed.toUpperCase() : undefined,
        rawPayload: trimmed,
      };
    }

    return null;
  };

  const handleDecodedPayload = (decodedText: string) => {
    const parsed = parseFlashLinkPayload(decodedText);
    stopCamera();
    setIsScanning(false);

    if (!parsed) {
      setScanError('Unrecognized QR Code. Please scan a valid FlashLink X pairing QR code.');
      setDetectedPairing(null);
      return;
    }

    setScanError(null);
    setDetectedPairing(parsed);
    executePairing(parsed);
  };

  const executePairing = async (pairing: ParsedFlashLinkQR) => {
    setIsConnecting(true);
    try {
      if (
        pairing.host &&
        pairing.host !== 'localhost' &&
        pairing.host !== '127.0.0.1' &&
        pairing.host !== window.location.hostname
      ) {
        if (pairing.origin) {
          apiService.setServerHost(pairing.origin, pairing.port || 443);
        } else {
          apiService.setServerHost(pairing.host, pairing.port || 3000);
        }
        reconnectSocket();
      }

      if (!currentUser) {
        await autoAssignGuest('Mobile Device');
      }

      const targetIdentifier = pairing.user || pairing.code || pairing.rawPayload;

      // Mode A: Host enabled "Group Scanner" box inside the scanner -> Collect scanned device into Host's single Drop-Box
      if (groupScannerMode) {
        const dropboxChat = await collectPeerToDropbox({
          code: pairing.code,
          flashId: targetIdentifier,
          user: pairing.user,
        });

        if (dropboxChat) {
          setCollectedSuccessCount((c) => c + 1);
          // Stay ready to scan next person or open Drop-Box!
        } else {
          setScanError('Could not add scanned device to Drop-Box.');
        }
        return;
      }

      // Mode B: Standard scan (Direct 1-to-1, or joining scanned Drop-Box / Open Group QR)
      addToast({
        type: 'info',
        title:
          pairing.mode === 'dropbox'
            ? 'Connecting to Drop-Box 📥'
            : pairing.mode === 'group'
              ? 'Joining Open Group 👥'
              : 'Device Found ⚡',
        description: `Connecting to ${pairing.roomName || targetIdentifier}...`,
      });

      const success = await startNewChatWithFlashId({
        code: pairing.code,
        flashId: targetIdentifier,
        user: pairing.user,
        mode: pairing.mode,
      });

      if (success) {
        setQRScanModalOpen(false);
        setActiveTab('chat');
      } else {
        setScanError('Failed to connect. Make sure the host device is online.');
      }
    } catch (err: any) {
      console.error('[QR] Pairing execution error:', err);
      setScanError(err.message || 'Connection failed.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualInput.trim()) return;
    const text = manualInput.trim();
    setManualInput('');
    handleDecodedPayload(text);
  };

  const handleQrImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const decoded = await qrDecoder.decodeImageFile(file);
      if (decoded) {
        handleDecodedPayload(decoded);
      } else {
        setScanError('No valid QR code found in the selected image.');
      }
    } catch (err: any) {
      setScanError(err?.message || 'Could not decode QR from image file.');
    } finally {
      if (qrFileInputRef.current) qrFileInputRef.current.value = '';
    }
  };

  const handleRestartScan = () => {
    setDetectedPairing(null);
    setScanError(null);
    setIsScanning(true);
    initCamera();
  };

  return (
    <Modal isOpen={isQRScanModalOpen} onClose={() => setQRScanModalOpen(false)} title="QR Code Scanner">
      <div className="space-y-4 text-center">
        {/* Small Box inside Scanner: "Group Scanner (Print Shop Drop-Box Collector)" */}
        <label
          className={`flex items-center justify-between gap-3 p-3.5 rounded-2xl border cursor-pointer transition-all text-left select-none ${
            groupScannerMode
              ? 'bg-amber-500/15 border-amber-500/50 shadow-lg shadow-amber-500/10'
              : 'bg-white/5 border-white/10 hover:bg-white/10'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`p-2 rounded-xl flex-shrink-0 ${
                groupScannerMode ? 'bg-amber-500 text-black' : 'bg-white/10 text-slate-300'
              }`}
            >
              <Inbox size={16} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-white">Group Scanner</span>
                {collectedSuccessCount > 0 && groupScannerMode && (
                  <span className="text-[10px] font-mono bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-500/30">
                    {collectedSuccessCount} Collected
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 leading-snug mt-0.5">
                {groupScannerMode
                  ? 'ON: Scanned senders go into your 1 Drop-Box chat. Senders cannot see each other.'
                  : 'Check this box to collect multiple people into 1 private Drop-Box chat.'}
              </p>
            </div>
          </div>

          <input
            type="checkbox"
            checked={groupScannerMode}
            onChange={(e) => setGroupScannerMode(e.target.checked)}
            className="w-5 h-5 accent-amber-500 rounded cursor-pointer flex-shrink-0"
          />
        </label>

        {/* Active Camera Viewfinder */}
        {isScanning && !detectedPairing && (
          <div className="relative w-full h-60 bg-black rounded-3xl overflow-hidden border border-white/20 flex items-center justify-center shadow-2xl">
            <video ref={videoRef} playsInline muted autoPlay className="w-full h-full object-cover" />

            <div
              className={`absolute inset-6 sm:inset-10 border-2 rounded-2xl flex items-center justify-center pointer-events-none ${
                groupScannerMode ? 'border-amber-400' : 'border-[#FF7A00]'
              }`}
            >
              <div
                className={`w-full h-0.5 animate-pulse ${
                  groupScannerMode ? 'bg-amber-400 shadow-[0_0_8px_#fbbf24]' : 'bg-[#FF7A00] shadow-[0_0_8px_#FF7A00]'
                }`}
              />
            </div>

            {cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 bg-slate-950/95 text-center space-y-3 z-10">
                <AlertTriangle className="text-amber-400" size={36} />
                <p className="text-xs sm:text-sm text-slate-300 font-medium">{cameraError}</p>
                <Button size="sm" onClick={initCamera} icon={<RefreshCw size={14} />}>
                  Grant Permission & Retry
                </Button>
              </div>
            )}

            {!stream && !cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-4 bg-slate-950/90 space-y-2">
                <Camera className="text-slate-400 animate-pulse" size={32} />
                <p className="text-xs text-slate-400">Initializing camera...</p>
              </div>
            )}
          </div>
        )}

        {/* Device Found & Group Collector Result Card */}
        {detectedPairing && (
          <div className="p-5 bg-white/5 border border-emerald-500/30 rounded-3xl space-y-4 text-left">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center flex-shrink-0">
                {groupScannerMode ? (
                  <Inbox size={22} />
                ) : detectedPairing.mode === 'group' ? (
                  <Users size={22} />
                ) : (
                  <CheckCircle2 size={22} />
                )}
              </div>
              <div className="min-w-0">
                <span className="text-[10px] font-mono uppercase tracking-widest text-emerald-400 font-bold block">
                  {groupScannerMode
                    ? 'Added to Drop-Box Inbox'
                    : detectedPairing.mode === 'dropbox'
                      ? 'Drop-Box Recognized'
                      : detectedPairing.mode === 'group'
                        ? 'Open Group Recognized'
                        : 'Device Recognized'}
                </span>
                <h3 className="text-base font-bold text-white truncate">
                  {detectedPairing.roomName || `@${detectedPairing.user || detectedPairing.code || 'Peer'}`}
                </h3>
              </div>
            </div>

            {groupScannerMode ? (
              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  size="md"
                  variant="secondary"
                  icon={<QrCode size={16} />}
                  onClick={handleRestartScan}
                >
                  Scan Next Person
                </Button>
                <Button
                  className="flex-1"
                  size="md"
                  icon={<ArrowRight size={16} />}
                  onClick={() => {
                    setQRScanModalOpen(false);
                    setActiveTab('chat');
                  }}
                >
                  Open Drop-Box
                </Button>
              </div>
            ) : (
              <Button
                className="w-full"
                size="lg"
                disabled={isConnecting}
                icon={<ArrowRight size={18} />}
                onClick={() => executePairing(detectedPairing)}
              >
                {isConnecting ? 'Connecting Session...' : 'Connect & Open Chat'}
              </Button>
            )}
          </div>
        )}

        {/* Scan Error Message */}
        {scanError && (
          <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-2xl space-y-2 text-rose-300 text-xs">
            <p className="font-semibold">{scanError}</p>
            <Button size="sm" variant="secondary" onClick={handleRestartScan} icon={<RefreshCw size={14} />}>
              Scan Again
            </Button>
          </div>
        )}

        {/* Manual Input & QR Image Fallback */}
        <form onSubmit={handleManualSubmit} className="flex gap-2 pt-1">
          <div className="relative flex-1 min-w-0">
            <LinkIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input
              type="text"
              placeholder={
                groupScannerMode
                  ? 'Enter sender Flash ID / @username / code...'
                  : 'Or paste QR link, @username, or 6-digit code...'
              }
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              className="w-full min-w-0 bg-white/5 border border-white/10 rounded-2xl pl-10 pr-3 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FF7A00]"
            />
          </div>
          <Button type="submit" size="sm">
            {groupScannerMode ? 'Add' : 'Connect'}
          </Button>
        </form>

        <div className="flex items-center justify-center">
          <input
            ref={qrFileInputRef}
            type="file"
            accept="image/*"
            onChange={handleQrImageUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => qrFileInputRef.current?.click()}
            className="text-[11px] font-medium text-slate-300 hover:text-[#FF7A00] flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 transition-colors"
          >
            <Upload size={13} />
            <span>Upload QR Screenshot / Image</span>
          </button>
        </div>

        <div className="pt-2 border-t border-white/10 flex items-center justify-between text-xs text-slate-500 font-mono">
          <div className="flex items-center gap-1.5 text-emerald-400">
            <ShieldCheck size={14} />
            <span>{groupScannerMode ? 'Group Scanner Active' : 'Direct In-App Scanner'}</span>
          </div>
          {!isScanning && (
            <button onClick={handleRestartScan} className="text-[#FF7A00] hover:underline font-semibold">
              Resume Camera
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
};
