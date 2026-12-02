// Legacy Discord verification bot. Runs on the same PC as the MTA server (free, no hosting).
const http = require('http');
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, MessageFlags } = require('discord.js');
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
};

const codes = new Map();      // CODE -> { account, exp }
let results = [];             // [{ account, id }]
const TTL = 5 * 60 * 1000;

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once('clientReady', async () => {
  const cmd = new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Link your in-game account to Discord')
    .addStringOption(o => o.setName('codigo').setDescription('The code the game gave you (/linkdiscord)').setRequired(true));
  const rest = new REST({ version: '10' }).setToken(cfg.token);
  console.log('Bot online como', client.user.tag);
  try {
    await rest.put(Routes.applicationGuildCommands(client.user.id, cfg.guildId), { body: [cmd.toJSON()] });
    console.log('Command /verify registered in guild', cfg.guildId);
  } catch (err) {
    console.log('ERRO a registar o comando:', err.status, err.code, err.rawError && err.rawError.message ? err.rawError.message : err.message);
    console.log('Se for Missing Access (50001): convida o bot com o link do OAuth2 (scopes bot + applications.commands). Se for Unknown Guild: GUILD_ID errado.');
  }
});

client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== 'verify') return;
  const eph = { flags: MessageFlags.Ephemeral };
  if (cfg.channelId && !cfg.channelId.startsWith('COLA') && i.channelId !== cfg.channelId) {
    return i.reply({ content: `Use this command in <#${cfg.channelId}>.`, ...eph });
  }
  const code = i.options.getString('codigo').trim().toUpperCase();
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

// HTTP bridge for the MTA server (protected by the secret header)
http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/health') { res.writeHead(200); return res.end('ok'); }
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
  } else { res.writeHead(404); res.end(); }
}).listen(cfg.port, '0.0.0.0', () => console.log('Ponte MTA na porta ' + cfg.port));

setInterval(() => { for (const [k, v] of codes) if (v.exp < Date.now()) codes.delete(k); }, 60000);
client.login(cfg.token);



