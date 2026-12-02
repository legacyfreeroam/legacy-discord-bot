// Legacy Discord verification bot. Runs on the same PC as the MTA server (free, no hosting).
const http = require('http');
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, MessageFlags, EmbedBuilder } = require('discord.js');
let file = {};
try { file = require('./config.json'); } catch {}
const E = process.env;
const cfg = {
  token: E.DISCORD_TOKEN || file.token,
  guildId: E.GUILD_ID || file.guildId,
  channelId: E.CHANNEL_ID || file.channelId || '',
  roleId: E.ROLE_ID || file.roleId || '',
  secret: E.BRIDGE_SECRET || file.secret,
  port: Number(E.PORT || file.port || 3100),
  reportChannel: E.REPORT_CHANNEL_ID || file.reportChannel || '',
  ghToken: E.GITHUB_TOKEN || file.ghToken || '',
  ghRepo: E.GITHUB_REPO || file.ghRepo || '',   // owner/name
  statusChannel: E.STATUS_CHANNEL_ID || file.statusChannel || '',
  serverAddress: E.SERVER_ADDRESS || file.serverAddress || '26.47.11.0:22003',
};

const codes = new Map();      // CODE -> { account, exp }
let results = [];             // [{ account, id }]
const TTL = 5 * 60 * 1000;

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildPresences] });

client.once('clientReady', async () => {
  const cmd = new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Link your in-game account to Discord')
    .addStringOption(o => o.setName('code').setDescription('The code the game gave you (/linkdiscord)').setRequired(true));
  const rest = new REST({ version: '10' }).setToken(cfg.token);
  console.log('Bot online como', client.user.tag);
  try {
    const playersCmd = new SlashCommandBuilder().setName('players').setDescription('Who is online on the server right now');
    await rest.put(Routes.applicationGuildCommands(client.user.id, cfg.guildId), { body: [cmd.toJSON(), playersCmd.toJSON()] });
    console.log('Commands /verify and /players registered in guild', cfg.guildId);
  } catch (err) {
    console.log('ERRO a registar o comando:', err.status, err.code, err.rawError && err.rawError.message ? err.rawError.message : err.message);
    console.log('Se for Missing Access (50001): convida o bot com o link do OAuth2 (scopes bot + applications.commands). Se for Unknown Guild: GUILD_ID errado.');
  }
  if (cfg.statusChannel) { updateLive(); setInterval(updateLive, 2000); }
});

client.on('interactionCreate', async (i) => {
  if (i.isChatInputCommand() && i.commandName === 'players') {
    return i.reply({ embeds: [liveEmbed()] });
  }
  if (!i.isChatInputCommand() || i.commandName !== 'verify') return;
  const eph = { flags: MessageFlags.Ephemeral };
  if (cfg.channelId && !cfg.channelId.startsWith('COLA') && i.channelId !== cfg.channelId) {
    return i.reply({ content: `Use this command in <#${cfg.channelId}>.`, ...eph });
  }
  const code = i.options.getString('code').trim().toUpperCase();
  const e = codes.get(code);
  if (!e || e.exp < Date.now()) {
    codes.delete(code);
    return i.reply({ content: 'Invalid or expired code. Type /linkdiscord in game to get a new one.', ...eph });
  }
  codes.delete(code);
  results.push({ account: e.account, id: i.user.id });
  if (cfg.roleId) { try { await i.member.roles.add(cfg.roleId); } catch (err) { console.log('role:', err.message); } }
  i.reply({ content: `Account **${e.account}** linked! Go back to the game, your avatar shows up in a few seconds.`, ...eph });
});

// ---- live server status: the game posts it every 30 s, the bot keeps ONE message up to date
let live = { at: 0, data: null };
const bootAt = Date.now();
let lastSig = '', updating = false;
// Modern status card: brand colour, slot bar, stat row, monospace player table, event chips
function liveEmbed() {
  const d = live.data;
  const fresh = d && Date.now() - live.at < 120000;
  const g = client.guilds.cache.get(cfg.guildId);
  const icon = g && g.iconURL ? g.iconURL({ size: 128 }) : undefined;
  const showIp = String(E.SHOW_SERVER_ADDRESS || '').toLowerCase() === 'true';
  const emb = new EmbedBuilder()
    .setAuthor({ name: 'LEGACY FREEROAM', iconURL: icon })
    .setFooter({ text: 'legacy-live · updates automatically' })
    .setTimestamp(live.at || bootAt);
  if (icon) emb.setThumbnail(icon);
  if (!fresh) {
    return emb.setColor(0xe74c3c).setTitle('🔴  Server offline')
      .setDescription('The server is restarting or temporarily unavailable.\nThis card updates by itself as soon as it is back.');
  }
  const online = Number(d.online) || 0, max = Number(d.max) || 0;
  const slots = 16, filled = max ? Math.min(slots, Math.round((online / max) * slots)) : 0;
  const bar = '▰'.repeat(filled) + '▱'.repeat(slots - filled);
  emb.setColor(0xf26522).setTitle('🟢  Server online')
    .setDescription(`\`${bar}\`  **${online}** / ${max} players`);
  const pl = Array.isArray(d.players) ? d.players : [];
  const wars = d.wars || [];
  const evCount = (d.ctf && d.ctf.open ? 1 : 0) + wars.length;
  emb.addFields(
    { name: '👥 Online', value: `**${online}** / ${max}`, inline: true },
    { name: '🏆 Top player', value: d.top ? `**${d.top.name}**\nLevel ${d.top.level}` : '—', inline: true },
    { name: '🎮 Events', value: evCount ? `**${evCount}** live` : 'None right now', inline: true },
  );
  if (pl.length) {
    // Discord only colours text inside ```ansi blocks: map the in-game reputation colour to the closest of its 8 colours
    const ESC = String.fromCharCode(27);
    const ANSI = [[30, [90, 96, 108]], [31, [220, 50, 47]], [32, [133, 175, 0]], [33, [210, 160, 0]],
      [34, [38, 139, 210]], [35, [211, 54, 190]], [36, [42, 175, 170]], [37, [235, 235, 240]]];
    const nearest = (c) => {
      const col = Array.isArray(c) && c.length >= 3 ? c : [0, 180, 255];
      let best = 37, bd = 1e9;
      for (const [code, rgb] of ANSI) {
        const dd = (rgb[0] - col[0]) ** 2 + (rgb[1] - col[1]) ** 2 + (rgb[2] - col[2]) ** 2;
        if (dd < bd) { bd = dd; best = code; }
      }
      return best;
    };
    const STAFF = ['owner', 'admin', 'administrator', 'mod', 'moderator', 'super', 'superadmin', 'warden', 'warde', 'developer', 'dev'];
    const glyph = (b) => (STAFF.includes(String(b)) ? '★' : String(b).startsWith('vip') ? '◆' : '⬢');
    const rows = pl.slice(0, 15).map(p => {
      const nm = String(p.name).slice(0, 15).padEnd(15);
      const cl = p.clan ? String(p.clan).slice(0, 12) : '';
      const code = nearest(p.color);
      const rep = `${glyph(p.badge)} ${String(p.rep || '0.00')}`.padEnd(9);
      return `${ESC}[0;30m${String(p.level).padStart(3)}${ESC}[0m  ${ESC}[1;37m${nm}${ESC}[0m ${ESC}[0;${code}m${rep}${ESC}[0m ${ESC}[0;30m${cl}${ESC}[0m`.trimEnd();
    });
    if (pl.length > 15) rows.push(`    … +${pl.length - 15} more`);
    emb.addFields({ name: '📋 Players', value: '```ansi\n' + `${ESC}[0;30m LV  PLAYER          REP       CLAN${ESC}[0m\n` + rows.join('\n') + '\n```' });
  } else {
    emb.addFields({ name: '📋 Players', value: '*Nobody online right now. Be the first!*' });
  }
  const ev = [];
  if (d.ctf && d.ctf.open) {
    ev.push(`🚩 **Capture The Flag** · ${d.ctf.state}\n> ${d.ctf.nameA} **${d.ctf.scoreA}** – **${d.ctf.scoreB}** ${d.ctf.nameB}${d.ctf.map ? ` · ${d.ctf.map}` : ''} · ${d.ctf.players} playing`);
  }
  for (const w of wars) {
    ev.push(`⚔️ **Clan war**${w.rounds ? ` · round ${w.round}/${w.rounds}` : ''}\n> [${w.tagA}] **${w.scoreA}** – **${w.scoreB}** [${w.tagB}]`);
  }
  if (ev.length) emb.addFields({ name: '🔥 Live events', value: ev.join('\n') });
  if (showIp) emb.addFields({ name: '🔗 Connect', value: '`mtasa://' + cfg.serverAddress + '`' });
  return emb;
}
function liveEmbedOld() {
  const d = live.data;
  const fresh = d && Date.now() - live.at < 120000;
  const emb = new EmbedBuilder().setFooter({ text: 'legacy-live' }).setTimestamp(live.at || bootAt);
  if (!fresh) return emb.setColor(0xe74c3c).setTitle('Legacy Freeroam').setDescription('🔴 The server is offline or restarting.').addFields({ name: '🔗 Connect', value: '`mtasa://' + cfg.serverAddress + '`' });
  emb.setColor(0x2ecc71).setTitle('Legacy Freeroam — Live').setDescription(`🟢 **${d.online}/${d.max}** players online`);
  const pl = Array.isArray(d.players) ? d.players : [];
  let lines = pl.slice(0, 20).map(p => `\`Lv ${p.level}\` **${p.name}**${p.clan ? ` · ${p.clan}` : ''}`).join('\n');
  if (pl.length > 20) lines += `\n… and ${pl.length - 20} more`;
  emb.addFields({ name: '🔗 Connect', value: '`mtasa://' + cfg.serverAddress + '`\nIP: `' + cfg.serverAddress + '`' });
  emb.addFields({ name: '👥 Players', value: lines || 'Nobody online right now.' });
  if (d.top) emb.addFields({ name: '🏆 Top player online', value: `**${d.top.name}** · Level ${d.top.level}`, inline: true });
  const ev = [];
  if (d.ctf && d.ctf.open) {
    ev.push(`🚩 **CTF** (${d.ctf.state}): ${d.ctf.nameA} ${d.ctf.scoreA} – ${d.ctf.scoreB} ${d.ctf.nameB}${d.ctf.map ? ` · ${d.ctf.map}` : ''} · ${d.ctf.players} playing`);
  }
  for (const w of (d.wars || [])) {
    ev.push(`⚔️ **Clan war**: [${w.tagA}] ${w.scoreA} – ${w.scoreB} [${w.tagB}]${w.rounds ? ` · round ${w.round}/${w.rounds}` : ''}`);
  }
  emb.addFields({ name: '🎮 Events', value: ev.length ? ev.join('\n') : 'No events running right now.' });
  return emb;
}
let statusMsg = null;
async function updateLive() {
  if (updating) return;
  updating = true;
  try {
    const ch = await client.channels.fetch(cfg.statusChannel);
    if (!statusMsg) {
      const msgs = await ch.messages.fetch({ limit: 30 });
      statusMsg = msgs.find(m => m.author.id === client.user.id && m.embeds[0] && m.embeds[0].footer && String(m.embeds[0].footer.text).startsWith('legacy-live')) || null;
      if (!statusMsg) { statusMsg = await ch.send({ embeds: [liveEmbed()] }); try { await statusMsg.pin(); } catch {} return; }
    }
    const emb = liveEmbed();
    const sig = JSON.stringify(emb.toJSON());
    if (sig !== lastSig) { await statusMsg.edit({ embeds: [emb] }); lastSig = sig; }
  } catch (e) { console.log('live status error:', e.message); statusMsg = null; lastSig = ''; }
  finally { updating = false; }
}

// ---- avatar changed on Discord -> tell the game (it re-fetches that player's avatar)
const lastAvatarPush = new Map();
function pushAvatar(id) {
  const now = Date.now();
  if (now - (lastAvatarPush.get(id) || 0) < 20000) return;
  lastAvatarPush.set(id, now);
  console.log('avatar event queued for', id);
  ghEvents.push({ issue: 0, kind: 'avatar', who: String(id), text: '' });
}
client.on('userUpdate', (oldU, newU) => { console.log('userUpdate', newU.id); pushAvatar(newU.id); });
client.on('guildMemberUpdate', (oldM, newM) => { console.log('guildMemberUpdate', newM.id); pushAvatar(newM.id); });

// ---- in-game reports -> Discord channel (+ GitHub issue when configured)
const TYPE_COLOR = { bug: 0xe74c3c, enhancement: 0x3498db, map: 0x2ecc71 };
async function handleReport(r) {
  const type = ['bug', 'enhancement', 'map'].includes(r.type) ? r.type : 'bug';
  const title = String(r.title || '').slice(0, 100);
  const text = String(r.body || '').slice(0, 1800);
  const who = `${String(r.player || '?').slice(0, 40)} (${String(r.account || 'guest').slice(0, 40)})`;
  let issueUrl = null, issueNumber = null, msgId = null;
  if (cfg.ghToken && cfg.ghRepo) {
    try {
      const resp = await fetch(`https://api.github.com/repos/${cfg.ghRepo}/issues`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.ghToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'legacy-bot', 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `[${type}] ${title}`, body: `${text}\n\n---\nReported in game by **${who}**`, labels: [type] }),
      });
      const data = await resp.json();
      if (resp.ok) { issueUrl = data.html_url; issueNumber = data.number; } else console.log('GitHub:', resp.status, data.message);
    } catch (e) { console.log('GitHub error:', e.message); }
  }
  if (cfg.reportChannel) {
    try {
      const ch = await client.channels.fetch(cfg.reportChannel);
      const repoName = cfg.ghRepo ? cfg.ghRepo.split('/')[1] : 'legacy-reports';
      const emb = new EmbedBuilder()
        .setColor(TYPE_COLOR[type])
        .setAuthor({ name: repoName })
        .setTitle(issueNumber ? `[${repoName}] Issue opened: #${issueNumber} ${title}` : `Report: ${title}`)
        .setDescription(`${text}\n\n\nCreated by: **${who}**\n\n**Label:** ${type}`)
        .setFooter({ text: type })
        .setTimestamp();
      if (issueUrl) emb.setURL(issueUrl);
      const sent = await ch.send({ embeds: [emb], allowedMentions: { parse: [] } });
      msgId = sent.id;
    } catch (e) { console.log('Discord report error:', e.message); }
  }
  return { issue: issueNumber, msg: msgId };
}

// ---- report status: close/reopen the GitHub issue and recolour the Discord embed
async function handleStatus(r) {
  const closed = r.status === 'resolved';
  if (cfg.ghToken && cfg.ghRepo && r.issue) {
    try {
      await fetch(`https://api.github.com/repos/${cfg.ghRepo}/issues/${Number(r.issue)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${cfg.ghToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'legacy-bot', 'Content-Type': 'application/json' },
        body: JSON.stringify(closed ? { state: 'closed', state_reason: 'completed' } : { state: 'open' }),
      });
    } catch (e) { console.log('GitHub status error:', e.message); }
  }
  if (cfg.reportChannel && r.msg) {
    try {
      const ch = await client.channels.fetch(cfg.reportChannel);
      const m = await ch.messages.fetch(String(r.msg));
      const emb = EmbedBuilder.from(m.embeds[0]);
      const plain = (emb.data.title || '').replace(/^✅ /, '');
      const type = emb.data.footer && emb.data.footer.text;
      emb.setTitle(closed ? `✅ ${plain}` : plain).setColor(closed ? 0x57f287 : (TYPE_COLOR[type] || 0xe74c3c));
      await m.edit({ embeds: [emb] });
    } catch (e) { console.log('Discord status error:', e.message); }
  }
}

// ---- GitHub webhook -> events for the game (issue closed / reopened / new comment)
const crypto = require('crypto');
let ghEvents = [];
function handleGithub(raw, sig, event) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return false;
  const p = JSON.parse(raw);
  const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ').slice(0, 300);
  if (event === 'issues' && (p.action === 'closed' || p.action === 'reopened')) {
    ghEvents.push({ issue: p.issue.number, kind: p.action, text: '', who: p.sender && p.sender.login });
    postActivity(p, p.action === 'closed' ? 'Issue closed' : 'Issue reopened', null);
  } else if (event === 'issue_comment' && p.action === 'created' && p.comment) {
    ghEvents.push({ issue: p.issue.number, kind: 'comment', text: clean(p.comment.body), who: p.comment.user && p.comment.user.login });
    postActivity(p, 'New comment on issue', p.comment.body);
  }
  return true;
}

// GitHub-style activity card in the Discord channel (like the TFF github-issues room)
async function postActivity(p, label, body) {
  if (!cfg.reportChannel) return;
  try {
    const ch = await client.channels.fetch(cfg.reportChannel);
    const who = (p.comment && p.comment.user) || p.sender || {};
    const emb = new EmbedBuilder()
      .setColor(label === 'Issue closed' ? 0x8957e5 : label === 'Issue reopened' ? 0x3fb950 : 0x58a6ff)
      .setAuthor({ name: who.login || 'GitHub', iconURL: who.avatar_url })
      .setTitle(`[${p.repository.name}] ${label}: #${p.issue.number} ${p.issue.title}`.slice(0, 250))
      .setURL((p.comment && p.comment.html_url) || p.issue.html_url);
    if (body) emb.setDescription(String(body).slice(0, 1500));
    await ch.send({ embeds: [emb], allowedMentions: { parse: [] } });
  } catch (e) { console.log('Discord activity error:', e.message); }
}
// HTTP bridge for the MTA server (protected by the secret header)
http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (req.method === 'POST' && req.url === '/github') {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 200000) req.destroy(); });
    req.on('end', () => {
      try { const ok = handleGithub(raw, req.headers['x-hub-signature-256'], req.headers['x-github-event']); res.writeHead(ok ? 200 : 403); res.end(); }
      catch { res.writeHead(400); res.end(); }
    });
    return;
  }
  if (req.headers['x-secret'] !== cfg.secret) { res.writeHead(403); return res.end(); }
  if (req.method === 'POST' && req.url === '/register') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on('end', () => {
      try {
        const { code, account } = JSON.parse(body);
        if (!code || !account) throw new Error('bad');
        codes.set(String(code).toUpperCase(), { account: String(account), exp: Date.now() + TTL });
        res.writeHead(200); res.end('ok');
      } catch { res.writeHead(400); res.end('bad'); }
    });
  } else if (req.method === 'GET' && req.url === '/results') {
    const out = results.map(r => `${r.account}\t${r.id}`).join('\n');
    results = [];
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(out);
  } else if (req.method === 'POST' && req.url === '/report') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 8000) req.destroy(); });
    req.on('end', () => {
      let data; try { data = JSON.parse(body); } catch { res.writeHead(400); return res.end('bad'); }
      handleReport(data).then(out => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out)); })
        .catch(() => { res.writeHead(500); res.end('err'); });
    });
  } else if (req.method === 'POST' && req.url === '/live') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 60000) req.destroy(); });
    req.on('end', () => {
      try { let d = JSON.parse(body); if (Array.isArray(d)) d = d[0]; if (!live.data) console.log('live status received from the game'); live = { at: Date.now(), data: d }; res.writeHead(200); res.end('ok'); }
      catch { res.writeHead(400); res.end('bad'); }
    });
  } else if (req.method === 'POST' && req.url === '/status') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
    req.on('end', () => {
      try { handleStatus(JSON.parse(body)); res.writeHead(200); res.end('ok'); }
      catch { res.writeHead(400); res.end('bad'); }
    });
  } else if (req.method === 'GET' && req.url === '/events') {
    const out = ghEvents.map(e => `${e.issue}\t${e.kind}\t${e.who || ''}\t${e.text}`).join('\n');
    ghEvents = [];
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(out);
  } else { res.writeHead(404); res.end(); }}).listen(cfg.port, '0.0.0.0', () => console.log('Ponte MTA na porta ' + cfg.port));

setInterval(() => { for (const [k, v] of codes) if (v.exp < Date.now()) codes.delete(k); }, 60000);
client.login(cfg.token);





