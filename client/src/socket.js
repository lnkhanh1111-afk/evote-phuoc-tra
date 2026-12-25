import { io } from 'socket.io-client';

// Tự động kết nối tới cùng origin (hoạt động ổn định qua HTTPS, Docker custom port, LAN và Vite dev proxy)
const getSocketUrl = () => {
  if (typeof window === 'undefined') return 'http://localhost:5000';
  return window.location.origin;
};

export const socket = io(getSocketUrl(), {
  autoConnect: true,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  timeout: 20000,
  transports: ['polling', 'websocket']
});

export const API_URL = getSocketUrl();
