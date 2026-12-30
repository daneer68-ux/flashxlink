const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { Tunnel } = require('cloudflared');

const TUNNEL_FILE_PATH = path.join(__dirname, 'server', '.tunnel-url');

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function probeHttpsEndpoint(targetUrl) {
  return new Promise((resolve) => {
    try {
      const req = https.get(`${targetUrl}/api/network/info`, { timeout: 5000 }, (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 400);
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

async function waitUntilReachable(targetUrl, maxWaitMs = 24000, isCancelled = () => false) {
  // Brief initial wait allows fresh TryCloudflare DNS records to publish without poisoning local cache
  await waitMs(2500);
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (isCancelled()) return false;
    const ok = await probeHttpsEndpoint(targetUrl);
    if (ok) return true;
    await waitMs(2000);
  }
  return false;
}

function clearStaleTunnelFile() {
  try {
    if (fs.existsSync(TUNNEL_FILE_PATH)) {
      fs.unlinkSync(TUNNEL_FILE_PATH);
    }
  } catch {}
}

function writeTunnelFile(url) {
  try {
    fs.writeFileSync(TUNNEL_FILE_PATH, url, 'utf8');
  } catch {}
}

function registerUrlWithServer(apiPort, publicUrl, attempt = 0) {
  const payload = JSON.stringify({ publicUrl });
  const req = http.request(
    {
      hostname: '127.0.0.1',
      port: apiPort,
      path: '/api/network/tunnel',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    },
    (res) => {
      if (res.statusCode !== 200 && attempt < 10) {
        setTimeout(() => registerUrlWithServer(apiPort, publicUrl, attempt + 1), 1000);
      }
    }
  );

  req.on('error', () => {
    if (attempt < 15) {
      setTimeout(() => registerUrlWithServer(apiPort, publicUrl, attempt + 1), 1000);
    }
  });

  req.write(payload);
  req.end();
}

function getSshBinary() {
  const winSsh = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
  if (process.platform === 'win32' && fs.existsSync(winSsh)) {
    return winSsh;
  }
  return 'ssh';
}

function startSshFallbackTunnel(localPort, apiEndpointPort, onUrl, onFail) {
  const sshBin = getSshBinary();
  console.log('🔄 Switching to backup no-password tunnel (localhost.run)...');

  const nullFile = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const child = spawn(
    sshBin,
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      `UserKnownHostsFile=${nullFile}`,
      '-o',
      'ServerAliveInterval=30',
      '-R',
      `80:127.0.0.1:${localPort}`,
      'nokey@localhost.run',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let found = false;
  const handleOutput = (chunk) => {
    const text = String(chunk);
    const match = text.match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
    if (match && !found) {
      found = true;
      onUrl(match[0], 'localhost.run');
    }
  };

  child.stdout.on('data', handleOutput);
  child.stderr.on('data', handleOutput);
  child.on('error', (err) => {
    if (!found && onFail) onFail(err);
  });
  child.on('exit', (code) => {
    if (!found && onFail) onFail(new Error(`SSH tunnel exited with code ${code}`));
    else if (found && onFail) onFail(new Error(`SSH tunnel disconnected (code ${code})`), true);
  });

  return child;
}

function startCloudflareTunnel(localPort, apiEndpointPort) {
  clearStaleTunnelFile();

  let latestUrl = null;
  let candidateUrl = null;
  let tunnel = null;
  let fallbackChild = null;
  let fallbackStarted = false;
  let stopped = false;
  let recentErrors = [];

  const publishLiveUrl = (rawUrl, providerLabel) => {
    latestUrl = rawUrl.trim().replace(/\/+$/, '');
    writeTunnelFile(latestUrl);
    registerUrlWithServer(apiEndpointPort, latestUrl);

    console.log('\n======================================================');
    console.log(`🌍 LIVE PUBLIC TUNNEL READY (${providerLabel} - NO PASSWORD!)`);
    console.log('======================================================');
    console.log(`🔗 Public URL: ${latestUrl}`);
    console.log('📱 QR Codes & Share Links on the dashboard now use this URL automatically!');
    console.log('======================================================\n');
  };

  const launchBackupTunnel = (reason) => {
    if (stopped || fallbackStarted || latestUrl) return;
    fallbackStarted = true;
    if (reason) console.warn(reason);
    try {
      if (tunnel) tunnel.stop();
    } catch {}
    fallbackChild = startSshFallbackTunnel(
      localPort,
      apiEndpointPort,
      async (url, label) => {
        const clean = url.trim().replace(/\/+$/, '');
        const reachable = await waitUntilReachable(clean, 20000, () => stopped || Boolean(latestUrl));
        if (!stopped && !latestUrl) {
          publishLiveUrl(clean, reachable ? label : `${label} (pending DNS)`);
        }
      },
      (err, wasConnected) => {
        console.warn('⚠️ Backup tunnel notice:', err.message || err);
        if (!stopped && wasConnected) {
          latestUrl = null;
          fallbackStarted = false;
          setTimeout(() => launchBackupTunnel('🔄 Reconnecting backup tunnel...'), 3000);
        }
      }
    );
  };

  const startPrimaryCloudflare = () => {
    if (stopped) return;
    recentErrors = [];
    console.log(`🌐 Starting Cloudflare Tunnel (HTTP/2, no password) -> http://127.0.0.1:${localPort} ...`);
    tunnel = Tunnel.quick(`http://127.0.0.1:${localPort}`, {
      '--protocol': 'http2',
      '--metrics': '127.0.0.1:0',
    });

    tunnel.on('url', async (url) => {
      const clean = url.trim().replace(/\/+$/, '');
      if (stopped || candidateUrl === clean || latestUrl) return;
      candidateUrl = clean;
      console.log(`⏳ Verifying live Cloudflare endpoint: ${clean} ...`);
      const reachable = await waitUntilReachable(clean, 22000, () => stopped || fallbackStarted || Boolean(latestUrl));
      if (stopped || fallbackStarted || latestUrl) return;
      if (reachable) {
        publishLiveUrl(clean, 'Cloudflare Tunnel');
      } else {
        launchBackupTunnel('⚠️ Cloudflare Tunnel URL failed reachability check; switching to backup tunnel...');
      }
    });

    tunnel.on('stderr', (chunk) => {
      const line = String(chunk).trim();
      if (/ERR|failed|error/i.test(line)) {
        recentErrors.push(line);
        if (recentErrors.length > 5) recentErrors.shift();
      }
    });

    tunnel.on('error', (err) => {
      console.error('⚠️ Cloudflare Tunnel error:', err.message || err);
    });

    tunnel.on('exit', (code) => {
      if (stopped || latestUrl || fallbackStarted) return;
      if (code !== 0 && code !== null) {
        const errSummary = recentErrors.length > 0 ? `\n${recentErrors.join('\n')}` : '';
        launchBackupTunnel(`⚠️ Cloudflare Tunnel unavailable (code ${code})${errSummary}`);
      }
    });
  };

  startPrimaryCloudflare();

  return {
    getUrl: () => latestUrl,
    stop: () => {
      stopped = true;
      clearStaleTunnelFile();
      try {
        tunnel.stop();
      } catch {}
      try {
        if (fallbackChild) fallbackChild.kill();
      } catch {}
    },
  };
}

module.exports = { startCloudflareTunnel, clearStaleTunnelFile };
