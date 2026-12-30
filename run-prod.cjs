const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { startCloudflareTunnel } = require('./tunnelHelper.cjs');

const serverDir = path.join(__dirname, 'server');
const serverEntry = path.join(serverDir, 'dist', 'index.js');
const clientEntry = path.join(__dirname, 'dist', 'index.html');

if (!fs.existsSync(serverEntry) || !fs.existsSync(clientEntry)) {
  console.error('❌ Production build files missing. Run "npm run build" and "npm --prefix server run build" first.');
  process.exit(1);
}

console.log('\n======================================================');
console.log('⚡  FLASHLINK X - LIVE SERVER + CLOUDFLARE TUNNEL');
console.log('======================================================');
console.log('💻 Local Browser: http://localhost:3000');
console.log('🌐 Public Tunnel: Starting Cloudflare Tunnel (no password)...');
console.log('======================================================\n');

const serverProcess = spawn(process.execPath, [serverEntry], {
  cwd: serverDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: '3000',
    SERVE_CLIENT: 'true',
  },
});

const tunnelHandle = startCloudflareTunnel(3000, 3000);

const cleanup = () => {
  tunnelHandle.stop();
  serverProcess.kill();
  process.exit();
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('exit', cleanup);
