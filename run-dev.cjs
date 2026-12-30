const { spawn } = require('child_process');
const path = require('path');
const { startCloudflareTunnel } = require('./tunnelHelper.cjs');

console.log('\n======================================================');
console.log('⚡  FLASHLINK X - DEV SERVER + CLOUDFLARE TUNNEL');
console.log('======================================================');
console.log('💻 Local Browser: http://localhost:3000');
console.log('🌐 Public Tunnel: Starting Cloudflare Tunnel...');
console.log('======================================================\n');

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';
const npxCmd = isWindows ? 'npx.cmd' : 'npx';

// 1. Start Node.js Express + Socket.IO Server in /server (Port 4000)
const serverDir = path.join(__dirname, 'server');
const serverProcess = spawn(npmCmd, ['run', 'dev'], {
  cwd: serverDir,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    PORT: process.env.PORT || '4000',
    SERVE_CLIENT: 'false',
  },
});

// 2. Start Vite React Frontend (Port 3000)
const clientProcess = spawn(npxCmd, ['vite', '--host'], {
  cwd: __dirname,
  stdio: 'inherit',
  shell: true,
});

// 3. Start Cloudflare Tunnel pointing to Port 3000 & register URL with backend API on Port 4000
const tunnelHandle = startCloudflareTunnel(3000, 4000);

const cleanup = () => {
  console.log('\nShutting down FlashLink X services & Cloudflare Tunnel...');
  tunnelHandle.stop();
  serverProcess.kill();
  clientProcess.kill();
  process.exit();
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('exit', cleanup);
