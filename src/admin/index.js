/**
 * The admin panel's server: static files from admin/ and the JSON API under /api.
 * Each route file owns one area of the panel; the bot instance reaches handlers via
 * req.app.get('bot').
 */
const express = require('express');
const compression = require('compression');
const path = require('path');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { isIP } = require('node:net');
const { panelOnly } = require('./panel-only');
const { localHttpsRedirect } = require('./http-redirect');
const { guard } = require('../account/guard');
const { panelUrl } = require('../account/auth');
const { useBot } = require('../account/members');
const { sweepPosters } = require('./posters');
const { sweepChanges } = require('../chat-changes');
const { log } = require('../log');

const app = express();
// Node's own parser: every query here is flat (?year=2026&q=…), and the nested one (qs) has known
// ways to be slowed down by a crafted string, read before anyone has signed in
app.set('query parser', 'simple');
const PORT = 3000;
const REDIRECT_PORT = 3001;

app.use((req, res, next) => {
    res.set({
        // Scripts only from the panel's own files (no inline ones, no other site's): text that slipped
        // past escapeHtml into the page can't run. Styles and pictures are left as they are
        'Content-Security-Policy':
            "script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self' https://web.telegram.org",
        'X-Content-Type-Options': 'nosniff'
    });
    next();
});

// The container checks this listener directly, even when the panel requires a proxy.
app.head('/healthz', (req, res) => {
    const local = ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress);
    res.status(local ? 204 : 404).end();
});

// The public origin is available through Caddy. Local HTTPS clients can still use the LAN address.
app.use((req, res, next) => {
    const origin = app.get('panel proxy origin');
    if (!origin) return next();
    const publicHost = `https://${req.headers.host}` === origin;
    const trustedPeer = app.get('trust proxy fn')(req.socket.remoteAddress, 0);
    if (!trustedPeer && !publicHost && !app.get('panel proxy only')) return next();
    if (!trustedPeer || !publicHost || !req.secure) return res.sendStatus(403);
    req.panelProxyOrigin = origin;
    next();
});

// Brotli (light, level 4) or gzip, whichever the browser takes, for the page, its modules, styles
// and the API's JSON: 685 KB of panel files go as ~200 KB (measured 25.10). Pictures (posters,
// recap cards) are left alone: they are compressed already
app.use(compression());

// No CORS: the panel is served from here, and no other site may call the API
app.use('/api', panelOnly);
// Then a session: admins get the whole panel, users their own chats (src/account/)
app.use('/api', guard);
// Only the API reads a body: a malformed one elsewhere has nothing to fail in
app.use('/api', express.json());

const adminDir = path.join(__dirname, '../../admin');
app.use(
    '/assets',
    express.static(path.join(adminDir, 'dist/assets'), {
        maxAge: '1y',
        immutable: true,
        index: false,
        fallthrough: false
    })
);
// Read the current HTML on each navigation: deploying frontend files needs no process restart.
app.get(['/', '/index.html', '/login/:token'], (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const built = path.join(adminDir, 'dist/index.html');
    res.sendFile(fs.existsSync(built) ? built : path.join(adminDir, 'index.html'));
});
app.use(express.static(adminDir, { index: false }));

// Signing in and the users' own pages
app.use(require('../account/routes').router);

app.use(require('./routes/stats'));
app.use(require('./routes/data'));
app.use(require('./routes/details'));
app.use(require('./routes/logs'));
app.use(require('./routes/health').router);
app.use(require('./routes/actions'));
app.use(require('./routes/records'));
app.use(require('./routes/chat-stats'));
app.use(require('./routes/recap'));
app.use(require('./routes/recap-cards'));
app.use(require('./routes/recap-schedule'));
app.use(require('./routes/config'));
app.use(require('./routes/services'));
app.use(require('./routes/history'));
app.use(require('./routes/settings'));
app.use(require('./routes/access'));
app.use(require('./routes/alerts'));

// Malformed JSON and the like: a short answer, never Express's page with the stack
// eslint-disable-next-line no-unused-vars
app.use('/api', (err, req, res, next) => {
    res.status(err.status && err.status < 500 ? err.status : 500).json({ error: 'Bad request' });
});
// The same outside the API (a path the static files can't decode): without it Express answers
// with the error's stack, the server's paths in it, to anyone
app.use((err, req, res, next) => {
    // Mid-answer (a file that broke while being sent): Express closes the connection
    if (res.headersSent) return next(err);
    const refused = err.status && err.status < 500;
    // Express's page was also how a server fault reached the log
    if (!refused) log.error({ err }, `[Admin] ${req.method} ${req.path} failed`);
    res.status(refused ? err.status : 500)
        .type('text')
        .send(refused ? 'Bad request' : 'Server error');
});

function startAdminServer(bot) {
    app.set('bot', bot);
    useBot(bot);
    const { PANEL_PROXY_IP: proxyIp, PANEL_TLS_CERT: cert, PANEL_TLS_KEY: key } = process.env;
    if (proxyIp) {
        const origin = panelUrl();
        if (!isIP(proxyIp) || !origin) {
            log.error('[Admin] Proxy mode requires a valid PANEL_PROXY_IP and HTTPS PANEL_URL');
            return;
        }
        app.set('trust proxy', proxyIp);
        app.set('panel proxy origin', origin);
        app.set('panel proxy only', !cert && !key);
    }
    if (!cert && !key) {
        const bindAddress = proxyIp ? '0.0.0.0' : '127.0.0.1';
        app.listen(PORT, bindAddress, () => log.info(`Admin panel listening on HTTP ${bindAddress}:${PORT}`));
    } else {
        try {
            const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, app);
            server.listen(PORT, () => {
                log.info(`Admin panel listening on HTTPS port ${PORT}`);
                const origin = panelUrl();
                if (origin) {
                    const redirect = http.createServer(localHttpsRedirect);
                    redirect.on('error', (err) => log.error(`[Admin] HTTP redirect failed: ${err.message}`));
                    redirect.listen(REDIRECT_PORT);
                }
            });
        } catch (err) {
            log.error(`[Admin] TLS configuration failed: ${err.message}`);
        }
    }
    // Posters on disk (./posters.js): what nobody opened for months goes, once a day
    const sweep = () =>
        sweepPosters()
            .then((n) => n && log.info(`[Posters] Removed ${n} unused from the disk cache`))
            .catch((err) => log.error(`[Posters] Sweep failed: ${err.message}`));
    // The chats' settings changes past the time their change log keeps (src/chat-changes.js)
    const sweepLog = () =>
        sweepChanges()
            .then((n) => n && log.info(`[Changes] Removed ${n} old settings change(s)`))
            .catch((err) => log.error(`[Changes] Sweep failed: ${err.message}`));
    const daily = () => {
        sweep();
        sweepLog();
    };
    daily();
    setInterval(daily, 24 * 60 * 60 * 1000).unref();
}

module.exports = { startAdminServer, app };
