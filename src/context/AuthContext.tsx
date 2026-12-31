import React, { createContext, useContext, useEffect, useState, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { apiService } from '../services/apiService';
import { UserProfile, LinkedDevice } from '../types';

interface AuthContextType {
  currentUser: UserProfile | null;
  currentDevice: LinkedDevice | null;
  loading: boolean;
  checkUsernameAvailability: (username: string) => Promise<{ available: boolean; message?: string }>;
  setupUsername: (
    username: string,
    deviceName?: string,
    options?: { accountType?: 'shop' | 'chat'; pin?: string; password?: string }
  ) => Promise<UserProfile>;
  loginWithCredentials: (params: {
    username: string;
    pin?: string;
    password?: string;
  }) => Promise<UserProfile>;
  setOwnerPin: (params: { currentPin?: string; newPin: string }) => Promise<UserProfile>;
  setChatPassword: (params: { currentPassword?: string; newPassword: string }) => Promise<UserProfile>;
  removeTrustedDevice: (deviceId: string) => Promise<void>;
  updateUsername: (username: string) => Promise<UserProfile>;
  autoAssignGuest: (deviceName?: string) => Promise<UserProfile>;
  signOut: () => Promise<void>;
  linkedDevices: LinkedDevice[];
  socket: Socket | null;
  refreshUser: () => Promise<UserProfile | null>;
  refreshLinkedDevices: () => Promise<void>;
  reconnectSocket: (user?: UserProfile | null, device?: LinkedDevice | null) => Socket | undefined;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [currentDevice, setCurrentDevice] = useState<LinkedDevice | null>(null);
  const [linkedDevices, setLinkedDevices] = useState<LinkedDevice[]>([]);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const socketRef = useRef<Socket | null>(null);

  // Initialize or re-register Socket.IO connection
  const initSocketConnection = (user: UserProfile, device?: LinkedDevice | null) => {
    if (socketRef.current && socketRef.current.connected) {
      socketRef.current.emit('device-register', { userId: user.id, deviceId: device?.id });
      return socketRef.current;
    }

    const socketUrl = apiService.getSocketUrl();
    console.log(`[Auth] Connecting to Socket.IO at ${socketUrl}`);

    const socketClient = io(socketUrl, {
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      transports: ['websocket', 'polling'],
    });

    socketClient.on('connect', () => {
      console.log(`[Socket] Connected to backend! ID: ${socketClient.id}`);
      socketClient.emit('device-register', { userId: user.id, deviceId: device?.id });
    });

    socketClient.on('reconnect', () => {
      console.log(`[Socket] Reconnected! ID: ${socketClient.id}`);
      socketClient.emit('device-register', { userId: user.id, deviceId: device?.id });
    });

    socketClient.on('force-logout', () => {
      apiService.setToken(null);
      setCurrentUser(null);
      setCurrentDevice(null);
      setLinkedDevices([]);
      try { socketClient.disconnect(); } catch {}
      socketRef.current = null;
      setSocket(null);
    });

    socketRef.current = socketClient;
    setSocket(socketClient);
    return socketClient;
  };

  const reconnectSocket = (user?: UserProfile | null, device?: LinkedDevice | null) => {
    const targetUser = user || currentUser;
    const targetDevice = device || currentDevice;
    if (!targetUser) return;

    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }

    const socketUrl = apiService.getSocketUrl();
    console.log(`[Auth] Reconnecting Socket.IO to ${socketUrl}`);

    const socketClient = io(socketUrl, {
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      transports: ['websocket', 'polling'],
    });

    socketClient.on('connect', () => {
      console.log(`[Socket] Connected to backend! ID: ${socketClient.id}`);
      socketClient.emit('device-register', { userId: targetUser.id, deviceId: targetDevice?.id });
    });

    socketClient.on('reconnect', () => {
      console.log(`[Socket] Reconnected! ID: ${socketClient.id}`);
      socketClient.emit('device-register', { userId: targetUser.id, deviceId: targetDevice?.id });
    });

    socketClient.on('force-logout', () => {
      apiService.setToken(null);
      setCurrentUser(null);
      setCurrentDevice(null);
      setLinkedDevices([]);
      try { socketClient.disconnect(); } catch {}
      socketRef.current = null;
      setSocket(null);
    });

    socketRef.current = socketClient;
    setSocket(socketClient);
    return socketClient;
  };

  // Auto-restore session on mount if token exists
  useEffect(() => {
    const initAuth = async () => {
      const token = apiService.getToken();
      if (token) {
        try {
          const res = await apiService.get<{ user: UserProfile; device: LinkedDevice }>('/auth/me');
          setCurrentUser(res.user);
          setCurrentDevice(res.device);

          // Fetch linked devices
          const devices = await apiService.get<LinkedDevice[]>('/devices/list');
          setLinkedDevices(devices);

          // Initialize Socket.IO connection
          initSocketConnection(res.user, res.device);
        } catch (err) {
          console.warn('[Auth] Session auto-recovery failed:', err);
          apiService.setToken(null);
          setCurrentUser(null);
          setCurrentDevice(null);
        }
      }
      setLoading(false);
    };
    initAuth();

    return () => {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    };
  }, []);

  const refreshUser = async (): Promise<UserProfile | null> => {
    const token = apiService.getToken();
    if (!token) return null;
    try {
      const res = await apiService.get<{ user: UserProfile; device: LinkedDevice }>('/auth/me');
      setCurrentUser(res.user);
      setCurrentDevice(res.device);
      await refreshLinkedDevices();
      return res.user;
    } catch (err) {
      console.warn('[Auth] Failed to refresh user:', err);
      return null;
    }
  };

  const refreshLinkedDevices = async () => {
    try {
      const list = await apiService.get<LinkedDevice[]>('/devices/list');
      setLinkedDevices(list);
    } catch (err) {
      console.warn('[Auth] Failed to refresh linked devices:', err);
    }
  };

  const handleAuthSuccess = (data: { token: string; user: any; device: any }) => {
    apiService.setToken(data.token);
    
    const profile: UserProfile = {
      id: data.user.id,
      flashId: data.user.flashId || `@${data.user.username}`,
      username: data.user.username,
      displayName: data.user.displayName || data.user.username,
      isOnline: true,
      lastSeen: Date.now(),
      createdAt: new Date(data.user.createdAt).getTime(),
      hasPin: Boolean(data.user.hasPin),
      hasPassword: Boolean(data.user.hasPassword),
      hasShop: Boolean(data.user.hasShop),
    };

    const device: LinkedDevice = {
      id: data.device.id,
      userId: data.device.userId,
      deviceName: data.device.deviceName,
      deviceType: data.device.deviceType as any,
      platform: data.device.platform as any,
      isCurrentDevice: true,
      isOnline: true,
      lastSyncAt: Date.now(),
      linkedAt: Date.now(),
    };

    setCurrentUser(profile);
    setCurrentDevice(device);

    initSocketConnection(profile, device);
    refreshLinkedDevices();
  };

  const checkUsernameAvailability = async (username: string): Promise<{ available: boolean; message?: string }> => {
    if (!username || username.trim().length < 2) {
      return { available: false, message: 'Username must be at least 2 characters.' };
    }
    try {
      const res = await apiService.get<{ available: boolean; message?: string }>(
        `/auth/check-username?username=${encodeURIComponent(username.trim())}`
      );
      return res;
    } catch (err: any) {
      return { available: false, message: err.message || 'Username check failed' };
    }
  };

  const detectClientDeviceInfo = () => {
    const isMobile = typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
    const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad/i.test(navigator.userAgent);
    const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
    return {
      deviceName: isMobile ? 'Mobile Browser' : 'Desktop Browser',
      deviceType: isMobile ? 'phone' : 'laptop',
      platform: isIOS ? 'ios' : isAndroid ? 'android' : 'windows',
    };
  };

  const setupUsername = async (
    username: string,
    deviceName?: string,
    options?: { accountType?: 'shop' | 'chat'; pin?: string; password?: string }
  ): Promise<UserProfile> => {
    setLoading(true);
    try {
      const devInfo = detectClientDeviceInfo();
      const data = await apiService.post<{ token: string; user: any; device: any }>('/auth/join', {
        username: username.trim(),
        deviceName: deviceName || devInfo.deviceName,
        deviceType: devInfo.deviceType,
        platform: devInfo.platform,
        accountType: options?.accountType,
        pin: options?.pin,
        password: options?.password,
      });

      handleAuthSuccess(data);

      return {
        id: data.user.id,
        flashId: data.user.flashId || `@${data.user.username}`,
        username: data.user.username,
        displayName: data.user.displayName || data.user.username,
        isOnline: true,
        lastSeen: Date.now(),
        createdAt: new Date(data.user.createdAt).getTime(),
        hasPin: Boolean(data.user.hasPin),
        hasPassword: Boolean(data.user.hasPassword),
        hasShop: Boolean(data.user.hasShop),
      };
    } catch (err) {
      apiService.setToken(null);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const loginWithCredentials = async (params: {
    username: string;
    pin?: string;
    password?: string;
  }): Promise<UserProfile> => {
    setLoading(true);
    try {
      const devInfo = detectClientDeviceInfo();
      const data = await apiService.post<{ token: string; user: any; device: any }>('/auth/login', {
        username: params.username.trim(),
        pin: params.pin,
        password: params.password,
        ...devInfo,
      });

      handleAuthSuccess(data);
      return {
        id: data.user.id,
        flashId: data.user.flashId || `@${data.user.username}`,
        username: data.user.username,
        displayName: data.user.displayName || data.user.username,
        isOnline: true,
        lastSeen: Date.now(),
        createdAt: new Date(data.user.createdAt).getTime(),
        hasPin: Boolean(data.user.hasPin),
        hasPassword: Boolean(data.user.hasPassword),
        hasShop: Boolean(data.user.hasShop),
      };
    } finally {
      setLoading(false);
    }
  };

  const setOwnerPin = async (params: { currentPin?: string; newPin: string }): Promise<UserProfile> => {
    const res = await apiService.post<{ success: boolean; user: UserProfile }>('/auth/set-pin', params);
    if (res.user) {
      setCurrentUser(res.user);
      return res.user;
    }
    throw new Error('Failed to save PIN');
  };

  const setChatPassword = async (params: {
    currentPassword?: string;
    newPassword: string;
  }): Promise<UserProfile> => {
    const res = await apiService.post<{ success: boolean; user: UserProfile }>('/auth/set-password', params);
    if (res.user) {
      setCurrentUser(res.user);
      return res.user;
    }
    throw new Error('Failed to save password');
  };

  const removeTrustedDevice = async (deviceId: string): Promise<void> => {
    await apiService.delete(`/devices/${encodeURIComponent(deviceId)}`);
    if (currentDevice && currentDevice.id === deviceId) {
      await signOut();
      return;
    }
    await refreshLinkedDevices();
  };

  const autoAssignGuest = async (deviceName?: string): Promise<UserProfile> => {
    setLoading(true);
    try {
      const isMobile = typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
      const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad/i.test(navigator.userAgent);
      const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

      const data = await apiService.post<{ token: string; user: any; device: any }>('/auth/guest', {
        deviceName: deviceName || (isMobile ? 'Mobile Phone' : 'Web Device'),
        deviceType: isMobile ? 'phone' : 'laptop',
        platform: isIOS ? 'ios' : isAndroid ? 'android' : 'windows',
      });

      handleAuthSuccess(data);

      return {
        id: data.user.id,
        flashId: data.user.flashId || `@${data.user.username}`,
        username: data.user.username,
        displayName: data.user.displayName || data.user.username,
        isOnline: true,
        lastSeen: Date.now(),
        createdAt: new Date(data.user.createdAt).getTime(),
      };
    } catch (err) {
      apiService.setToken(null);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const updateUsername = async (username: string): Promise<UserProfile> => {
    const clean = username.trim().replace(/^@+/, '');
    const res = await apiService.post<{ success: boolean; user: UserProfile }>('/auth/update-username', {
      username: clean,
    });
    if (res.user) {
      setCurrentUser(res.user);
      return res.user;
    }
    throw new Error('Failed to update username');
  };

  const signOut = async () => {
    try {
      if (apiService.getToken()) {
        await apiService.post('/auth/logout', {}).catch(() => {});
      }
    } catch {}
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
      setSocket(null);
    }
    apiService.setToken(null);
    setCurrentUser(null);
    setCurrentDevice(null);
    setLinkedDevices([]);
  };

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        currentDevice,
        loading,
        checkUsernameAvailability,
        setupUsername,
        loginWithCredentials,
        setOwnerPin,
        setChatPassword,
        removeTrustedDevice,
        updateUsername,
        autoAssignGuest,
        signOut,
        linkedDevices,
        socket,
        refreshUser,
        refreshLinkedDevices,
        reconnectSocket,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
