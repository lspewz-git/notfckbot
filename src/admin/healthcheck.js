// Probe the actual panel listener. Telegram and external catalog availability are independent.
require('dotenv').config({ override: true, quiet: true });
const { readFileSync } = require('node:fs');
const { X509Certificate } = require('node:crypto');
const { PANEL_TLS_CERT: cert } = process.env;
const client = cert ? require('node:https') : require('node:http');
const options = { host: '127.0.0.1', port: 3000, path: '/healthz', method: 'HEAD', agent: false };

if (cert) {
    // The local certificate names the VM, not loopback. Pin the configured leaf for this probe.
    const leaf = new X509Certificate(readFileSync(cert));
    options.ca = leaf.toString();
    options.allowPartialTrustChain = true;
    options.checkServerIdentity = (_, peer) =>
        leaf.raw.equals(peer.raw) ? undefined : new Error('Unexpected panel certificate');
}

process.exitCode = 1;
const request = client.request(options, (response) => {
    if (response.statusCode === 204) process.exitCode = 0;
    response.resume();
});
request.on('error', (err) => process.stderr.write(`${err.message}\n`));
request.setTimeout(3500, () => request.destroy(new Error('Panel timeout')));
request.end();
