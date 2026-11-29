// Account, server and diagnostics.
import { DEV, VERSION } from '../config.js';
import { deviceInfo } from '../platform/device.js';
import { h, toggleClass } from '../util/dom.js';
import { session, signOut, useServer, activateHomeUser, isAdmin, ensureUserRole } from '../session.js';
import { getServers, connect } from '../plex/auth.js';
import { homeRequest, homeUsers, userLabel } from '../plex/home.js';
import * as router from '../router.js';
import { ServerPicker } from './login.js';
import { error } from '../util/log.js';
import { useAmbience } from '../ui/backdrop.js';
import * as store from '../util/store.js';
import { showOptions, toast } from '../ui/options.js';
import { VodSetupScreen } from './vodsetup.js';
import { loadConfig as vodConfig } from '../xtream/api.js';
import { config as sponsorConfig, saveConfig as saveSponsor, verifyConnection, CATEGORIES } from '../player/sponsorblock.js';

const START_LABELS = { home: 'Home', guide: 'Live TV guide', channel: 'Live TV: last channel' };

export function SettingsScreen() {
  const el = h('div', 'screen settings');
  const ambience = useAmbience();
  h('h1', 'settings-title', el).textContent = 'Settings';
  const list = h('div', 'settings-list', el);
  const foot = h('div', 'settings-foot', el);
  foot.textContent = 'EasyPlex ' + (deviceInfo().appVersion || VERSION) + (DEV ? ' (dev)' : '') + ' · ' + (session.server ? session.server.uri.replace(/X-Plex-Token=.*/, '') : '');

  let index = 0;
  let items = [];
  let choosingUser = false;
  async function switchUser() {
    try {
      const users = await homeUsers();
      if (!users.length) throw new Error('No Plex Home profiles found');
      choosingUser = true;
      list.innerHTML = '';
      items = users.map(u => ({
        label: userLabel(u), value: u.protected ? 'PIN required' : 'Select',
        run: async () => {
          try {
            let pin = '';
            if (u.protected || u.hasPassword || u.pin) {
              pin = window.prompt('Enter Plex Home PIN for ' + userLabel(u)) || '';
              if (!pin) return;
              if (!/^\d{4}$/.test(pin)) throw new Error('Enter a four digit PIN');
            }
            const switched = await homeRequest('/api/home/users/' + u.id + '/switch',
              { method:'POST', pin });
            const token = switched.authenticationToken || switched.authToken ||
              (switched.user && switched.user.authToken);
            if (!token) throw new Error('Plex returned no profile token');
            activateHomeUser(token, u);
            const servers = await getServers(token);
            if (servers.length) {
              const uri = await connect(servers[0]);
              useServer(servers[0], uri);
            }
            restart();
          } catch (e) { foot.textContent = e.message; }
        },
      }));
      index = 0;
      items.forEach(it => {
        it.el = h('div', 'setting', list);
        h('span', 'setting-label', it.el).textContent = it.label;
        h('span', 'setting-value', it.el).textContent = it.value;
      });
      render();
    } catch (e) { foot.textContent = e.message; }
  }

  function build() {
    list.innerHTML = '';
    items = [
      { label: 'Server', value: session.server ? session.server.name : '—', run: switchServer },
      { label: 'Plex user', value: session.user ? session.user.title : '—', run: switchUser, action: 'Switch user' },
      { label: 'Unlink Plex account', value: 'Sign out', run: doSignOut },
      { label: 'Start screen', value: START_LABELS[store.get('startScreen', 'home')] || 'Home', run: chooseStart },
      { label: 'Dispatcharr server (Live TV)', value: dispatcharrBaseValue(), run: dispatcharrBaseSettings },
      isAdmin() ? {
        label: 'Dispatcharr VOD', value: vodConfig() ? vodConfig().username + ' @ ' + vodConfig().server.replace(/^https?:\/\//, '') : 'Not set up',
        run: () => router.push(VodSetupScreen({ onSaved: build })),
      } : {
        label: 'Dispatcharr VOD', value: 'Managed by the Plex admin',
        run: () => toast('Switch to the Plex admin profile to change VOD settings'),
      },
      isAdmin() ? {
        label: 'YouTube SponsorBlock', value: sponsorConfig().enabled ? 'On' : 'Off', run: sponsorSettings,
      } : {
        label: 'YouTube SponsorBlock', value: sponsorConfig().enabled ? 'On · admin managed' : 'Off · admin managed',
        run: () => toast('Switch to the Plex admin profile to configure SponsorBlock'),
      },
    ];
    items.forEach(it => {
      it.el = h('div', 'setting', list);
      h('span', 'setting-label', it.el).textContent = it.label;
      h('span', 'setting-value', it.el).textContent = it.value + (it.action ? '  ·  ' + it.action : '');
    });
    render();
  }

  async function sponsorSettings() {
    const c = sponsorConfig();
    showOptions({
      title: 'YouTube SponsorBlock', subtitle: 'Only for the chosen Plex library',
      items: [
        { label: 'Automatic skipping', checked: c.enabled, run: () => {
          c.enabled = !c.enabled; saveSponsor(c); build(); sponsorSettings();
        } },
        { label: 'Tube Archivist address', run: () => {
          const value = window.prompt('Tube Archivist URL (http://IP:port)', c.server);
          if (value == null) return;
          try {
            const url = new URL(value.trim());
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
              throw new Error('Invalid URL');
            c.server = url.origin + url.pathname.replace(/\/$/, '');
            saveSponsor(c); sponsorSettings();
          } catch (e) { toast('Enter a valid http:// or https:// URL'); }
        } },
        { label: 'Tube Archivist API token', run: () => {
          const value = window.prompt('Tube Archivist API token (leave blank to keep current)', '');
          if (value == null) return;
          if (value.trim()) { c.token = value.trim(); saveSponsor(c); }
          sponsorSettings();
        } },
        { label: 'Verify connection', run: async () => {
          if (!c.server || !c.token) { toast('Set the Tube Archivist URL and token first'); return; }
          toast('Checking Tube Archivist…', 1500);
          try {
            const r = await verifyConnection(c.server, c.token);
            toast(r.ok ? 'Tube Archivist connected ✓' : (r.reason || 'Connection failed'), r.ok ? 2500 : 5000);
          } catch (e) { toast('Could not verify: ' + (e && e.message || e), 5000); }
        } },
        { label: 'Plex YouTube library', run: async () => {
          try {
            const sections = await session.server.sections();
            showOptions({
              title: 'Select YouTube library', subtitle: 'SponsorBlock will only run here',
              items: sections.map(section => ({
                label: section.title, checked: String(section.key) === c.sectionId,
                run: () => { c.sectionId = String(section.key); saveSponsor(c); build(); sponsorSettings(); },
              })),
            });
          } catch (e) { toast('Could not load Plex libraries'); }
        } },
        ...CATEGORIES.map(([id, label]) => ({
          label, checked: c.categories.includes(id),
          run: () => {
            c.categories = c.categories.includes(id) ? c.categories.filter(x => x !== id) : [...c.categories, id];
            saveSponsor(c); sponsorSettings();
          },
        })),
      ],
    });
  }

  function chooseStart() {
    const cur = store.get('startScreen', 'home');
    showOptions({
      title: 'Start screen', subtitle: 'What EasyPlex opens on',
      items: Object.keys(START_LABELS).map(k => ({
        label: START_LABELS[k], checked: k === cur, run: () => { store.set('startScreen', k); build(); },
      })),
    });
  }

  // Per-box Dispatcharr base: when this box cannot resolve the hostname Plex
  // reports (e.g. its DNS answers the public address), Live TV re-points the
  // EPG feed, HDHR tuner and stream urls at this LAN address instead.
  function dispatcharrBaseValue() {
    const base = store.get('dispatcharrBase', '') || '';
    return base ? base.replace(/^https?:\/\//, '') : 'Auto (from Plex DVR)';
  }

  function dispatcharrBaseSettings() {
    const cur = store.get('dispatcharrBase', '') || '';
    const opts = [
      { label: 'Set address…', run: () => {
          const value = window.prompt('Dispatcharr address (http://IP:port)', cur);
          if (value == null) return;
          const s = String(value).trim();
          if (!s) { store.set('dispatcharrBase', ''); toast('Dispatcharr server cleared'); }
          else {
            try {
              const u = new URL(/^https?:\/\//i.test(s) ? s : 'http://' + s);
              if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash)
                throw new Error('Invalid URL');
              store.set('dispatcharrBase', u.origin);
              toast('Dispatcharr server saved — Live TV will use it');
            } catch (e) { toast('Enter a valid http:// or https:// address'); }
          }
          build(); dispatcharrBaseSettings();
        } },
      { label: 'Verify connection', run: async () => {
          const base = store.get('dispatcharrBase', '') || '';
          if (!base) { toast('Set the address first'); return; }
          toast('Checking Dispatcharr…', 1500);
          try {
            const r = await fetch(base + '/hdhr/lineup.json');
            const rows = r.ok ? await r.json() : null;
            toast(Array.isArray(rows) ? 'Connected · ' + rows.length + ' channels' : 'No channel list (HTTP ' + r.status + ')', 3000);
          } catch (e) { toast('Could not reach Dispatcharr', 4000); }
        } },
      cur ? { label: 'Clear address', run: () => {
          store.set('dispatcharrBase', ''); toast('Dispatcharr server cleared'); build(); dispatcharrBaseSettings();
        } } : null,
    ].filter(Boolean);
    showOptions({
      title: 'Dispatcharr server (Live TV)',
      subtitle: 'Re-points this box\'s Live TV EPG and streams here. Empty = use the address Plex reports.',
      items: opts,
    });
  }

  function render() {
    items.forEach((it, i) => toggleClass(it.el, 'focus', i === index));
  }

  async function switchServer() {
    try {
      const servers = await getServers(session.token);
      if (servers.length === 1) {
        const uri = await connect(servers[0]);
        useServer(servers[0], uri);
        restart();
        return;
      }
      router.push(ServerPicker({ servers, onDone: restart }));
    } catch (e) {
      error('server list failed', e);
    }
  }

  function doSignOut() {
    signOut();
    restart();
  }

  function restart() {
    // Rebuild from scratch: app.js decides between login and home.
    window.dispatchEvent(new Event('easyplex:restart'));
  }

  build();
  ensureUserRole().then(() => { if (!choosingUser) build(); });

  return {
    el,
    name: 'settings',
    onShow() { ambience.restore(); if (!choosingUser) build(); },
    onKey(action) {
      if (action === 'up') { index = Math.max(0, index - 1); render(); return true; }
      if (action === 'down') { index = Math.min(items.length - 1, index + 1); render(); return true; }
      if (action === 'enter') { items[index].run(); return true; }
      if (action === 'back' && choosingUser) { choosingUser = false; index = 0; build(); return true; }
      return false;
    },
  };
}
