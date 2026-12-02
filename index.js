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
    .setName('verificar')
    .setDescription('Liga a tua conta do jogo ao Discord')
    .addStringOption(o => o.setName('codigo').setDescription('O codigo que o jogo te deu (/linkdiscord)').setRequired(true));
  const rest = new REST({ version: '10' }).setToken(cfg.token);
  await rest.put(Routes.applicationGuildCommands(client.user.id, cfg.guildId), { body: [cmd.toJSON()] });
  console.log('Bot online como', client.user.tag);
});

client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== 'verificar') return;
  const eph = { flags: MessageFlags.Ephemeral };
  if (cfg.channelId && !cfg.channelId.startsWith('COLA') && i.channelId !== cfg.channelId) {
    return i.reply({ content: `Usa este comando na sala <#${cfg.channelId}>.`, ...eph });
  }
  const code = i.options.getString('codigo').trim().toUpperCase();
  const e = codes.get(code);
  if (!e || e.exp < Date.now()) {
    codes.delete(code);
    return i.reply({ content: 'Codigo invalido ou expirado. Escreve /linkdiscord no jogo para gerar outro.', ...eph });
  }
  codes.delete(code);
  results.push({ account: e.account, id: i.user.id });
  if (cfg.roleId) { try { await i.member.roles.add(cfg.roleId); } catch (err) { console.log('role:', err.message); } }
  i.reply({ content: `Conta **${e.account}** ligada! Ja podes voltar ao jogo, o teu avatar aparece em segundos.`, ...eph });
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

