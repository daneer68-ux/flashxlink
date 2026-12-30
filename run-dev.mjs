import { spawn } from 'child_process';
const path = require('path');

console.log('⚡ Starting FlashLink X Client and Server Concurrently...');

// Start Express + Socket.IO Server
const serverDir = path.join(__dirname, 'server');
const serverProcess = spawn('npm.cmd', ['run', 'dev'], {
  cwd: serverDir,
  stdio: 'inherit',
  shell: true
});

// Start Vite Client
const clientProcess = spawn('npx.cmd', ['vite'], {
  cwd: __dirname,
  stdio: 'inherit',
  shell: true
});

process.on('SIGINT', () => {
  console.log('Shutting down services...');
  serverProcess.kill();
  clientProcess.kill();
  process.exit();
});
