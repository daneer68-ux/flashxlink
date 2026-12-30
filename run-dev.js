const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const VIRTUAL_ADAPTER_PATTERN = /vethernet|wsl|virtualbox|vmware|docker|hyper-v|vbox|loopback|tailscale|zerotier/i;

function getPrimaryLanIp() {
  const interfaces = os.networkInterfaces();
  const preferred = [];
  const fallback = [];
  for (const name of Object.keys(interfaces)) {
    const isVirtual = VIRTUAL_ADAPTER_PATTERN.test(name);
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (!isVirtual) {
          if (iface.address.startsWith('192.168.') || iface.address.startsWith('10.') || iface.address.startsWith('172.')) {
            preferred.push(iface.address);
          } else {
            fallback.push(iface.address);
          }
        } else {
          fallback.push(iface.address);
        }
      }
    }
  }
  return preferred[0] || fallback[0] || '127.0.0.1';
}

const lanIp = getPrimaryLanIp();
console.log('\n======================================================');
console.log('⚡  FLASHLINK X - ALL-IN-ONE DEV SERVER');
console.log('======================================================');
console.log(`💻 This Computer:     http://localhost:3000`);
console.log(`📱 Same Wi-Fi / LAN:  http://${lanIp}:3000`);
console.log(`🌍 Share Anywhere:    Run "npm run share" in another terminal`);
console.log('------------------------------------------------------');
console.log('💡 Tip: If mobile browser spins and does not load:');
console.log('   1) Ensure phone & PC are on the EXACT same Wi-Fi/Hotspot');
console.log('   2) Allow port 3000 in Windows Firewall (see Private Wi-Fi)');
console.log('======================================================\n');

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';
const npxCmd = isWindows ? 'npx.cmd' : 'npx';

// 1. Start Node.js Express + Socket.IO Server (Port 4000)
const serverDir = path.join(__dirname, 'server');
const serverProcess = spawn(npmCmd, ['run', 'dev'], {
  cwd: serverDir,
  stdio: 'inherit',
  shell: true,
});

// 2. Start Vite React Frontend (Port 3000)
const clientProcess = spawn(npxCmd, ['vite', '--host'], {
  cwd: __dirname,
  stdio: 'inherit',
  shell: true,
});

const cleanup = () => {
  console.log('\nShutting down FlashLink X services...');
  serverProcess.kill();
  clientProcess.kill();
  process.exit();
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('exit', cleanup);
