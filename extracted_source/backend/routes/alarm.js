// =====================================================================
//  routes/alarm.js - Kontrol Alarm, Pengaturan Server (Lokal <-> Firebase),
//  Pemilihan 3 Mode Jalur & AutoSync (Offline <-> Online <-> Cloud)
// =====================================================================
const express = require('express');

module.exports = function alarmRouter(engine, monitor, getWsHub, onSecurityMode, getSyncEngine) {
  const r = express.Router();

  r.get('/alarm/active', (req, res) =>
    res.json({ online: monitor.online, ...engine.getLineModeInfo(), alarms: engine.list() })
  );

  r.get('/line-mode', (req, res) => {
    const syncEng = getSyncEngine ? getSyncEngine() : null;
    res.json({
      ok: true,
      ...engine.getLineModeInfo(),
      serverSettings: syncEng ? syncEng.getSettings() : null,
      sync: syncEng ? syncEng.getStatus() : null,
    });
  });

  const updateLineMode = async (req, res, next) => {
    try {
      const { lineMode } = req.body || {};
      const by = (req.user && (req.user.email || req.user.name)) || 'Admin Dashboard';
      const syncEng = getSyncEngine ? getSyncEngine() : null;
      if (syncEng) {
        const settings = await syncEng.updateSettings({ lineMode }, by, 'dashboard-local');
        return res.json({ ok: true, ...engine.getLineModeInfo(), serverSettings: settings, sync: syncEng.getStatus() });
      }
      const info = engine.setLineMode(lineMode, by);
      res.json({ ok: true, ...info });
    } catch (e) { next(e); }
  };
  r.post('/line-mode', updateLineMode);
  r.put('/line-mode', updateLineMode);

  // ---------- Pengaturan Server Identik (Lokal <-> Firebase Cloud) & AutoSync ----------
  r.get('/server-settings', (req, res) => {
    const syncEng = getSyncEngine ? getSyncEngine() : null;
    res.json({
      ok: true,
      settings: syncEng ? syncEng.getSettings() : engine.getLineModeInfo(),
      sync: syncEng ? syncEng.getStatus() : { online: monitor.online },
    });
  });

  const updateServerSettings = async (req, res, next) => {
    try {
      const syncEng = getSyncEngine ? getSyncEngine() : null;
      const by = (req.user && (req.user.email || req.user.name)) || 'Admin Dashboard';
      if (!syncEng) {
        const info = req.body && req.body.lineMode ? engine.setLineMode(req.body.lineMode, by) : engine.getLineModeInfo();
        return res.json({ ok: true, settings: info });
      }
      const settings = await syncEng.updateSettings(req.body || {}, by, 'dashboard-local');
      res.json({ ok: true, settings, sync: syncEng.getStatus() });
    } catch (e) { next(e); }
  };
  r.post('/server-settings', updateServerSettings);
  r.put('/server-settings', updateServerSettings);

  r.post('/sync/now', async (req, res, next) => {
    try {
      const syncEng = getSyncEngine ? getSyncEngine() : null;
      const by = (req.user && (req.user.email || req.user.name)) || 'Admin Dashboard';
      if (!syncEng) return res.json({ ok: true, sync: { online: monitor.online } });
      const out = await syncEng.syncNow(by);
      res.json(out);
    } catch (e) { next(e); }
  });

  // Endpoint Simulasi Uji Putus Ping 15 Detik ESP32 Warga (untuk pengujian Watchdog Fisik/Kabel)
  r.post('/watchdog/simulate', (req, res) => {
    const wsHub = getWsHub ? getWsHub() : null;
    if (!wsHub || !wsHub.simulateEsp32WargaTimeout) {
      return res.status(503).json({ error: 'WebSocket Hub belum siap.' });
    }
    const { key = 'malang', house = 'A-12', name = 'ESP32 Warga' } = req.body || {};
    const out = wsHub.simulateEsp32WargaTimeout({ key: String(key), house: String(house), name: String(name) });
    res.json(out);
  });

  r.get('/system', (req, res) => {
    const wsHub = getWsHub ? getWsHub() : null;
    const syncEng = getSyncEngine ? getSyncEngine() : null;
    res.json({
      online: monitor.online,
      ...engine.getLineModeInfo(),
      serverSettings: syncEng ? syncEng.getSettings() : null,
      sync: syncEng ? syncEng.getStatus() : null,
      wsClients: wsHub ? wsHub.connectedClients : 0,
      dedupBlocked: engine.duplicatesBlocked || 0,
      uptime: Math.round(process.uptime()),
      serverTime: new Date().toISOString(),
      local: Boolean(req.user && req.user.local),
      alarms: engine.list(),
      devices: engine.deviceList(),
    });
  });

  r.get('/alarm/log', (req, res) => res.json({ items: engine.readLog(Math.min(Number(req.query.limit) || 30, 100)) }));
  r.get('/net', (req, res) => res.json({ online: monitor.online }));

  r.post('/alarm/finish', async (req, res, next) => {
    try {
      const { key, actionId } = req.body || {};
      if (!key) return res.status(400).json({ error: 'key perumahan wajib diisi.' });
      const out = await engine.finish(String(key), (req.user && req.user.email) || 'Admin Dashboard', {
        actionId,
        via: 'dashboard',
      });
      res.json(out);
    } catch (e) { next(e); }
  });

  r.post('/alarm/test', async (req, res, next) => {
    try {
      const { key, priority, eventId } = req.body || {};
      if (!key) return res.status(400).json({ error: 'key perumahan wajib diisi.' });
      const modeNames = {
        firebase: 'Khusus Firebase',
        websocket: 'Khusus WebSocket Lokal',
        dual: 'Dual-Line (Firebase + WS)',
      };
      const out = await engine.trigger(String(key), {
        eventId,
        via: 'dashboard',
        source: 'dashboard-test',
        priority: ['darurat', 'penting', 'biasa'].includes(priority) ? priority : 'darurat',
        name: 'Uji Coba Sistem',
        houseNumber: 'TEST',
        message: `Uji coba alarm [${modeNames[engine.lineMode] || engine.lineMode}] dari Dashboard`,
      });
      res.json(out);
    } catch (e) { next(e); }
  });

  r.post('/mode', (req, res) => {
    const { key, house, mode, actionId } = req.body || {};
    if (!key || !house || !['ARMED', 'DISARMED'].includes(mode)) {
      return res.status(400).json({ error: 'key, house, mode (ARMED|DISARMED) wajib.' });
    }
    if (onSecurityMode) onSecurityMode(String(key), String(house), mode, actionId);
    res.json({ ok: true, key, house, mode });
  });

  return r;
};
