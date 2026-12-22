const fs = require('fs');
const {
  Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder,
  TextInputStyle, REST, Routes, SlashCommandBuilder, PermissionFlagsBits,
} = require('discord.js');
const cfg = require('./config');
const djs = require('discord.js');
const { LabelBuilder, FileUploadBuilder } = djs;
// رفع الملفات داخل النافذة يحتاج نسخة حديثة من المكتبة
const HAS_UPLOAD = Boolean(LabelBuilder && FileUploadBuilder);

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });

// ---------- التخزين (التحذيرات المؤقتة) ----------
const DB = './data.json';
const load = () => (fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB, 'utf8')) : []);
const save = (d) => fs.writeFileSync(DB, JSON.stringify(d, null, 2));

// ---------- سجل دائم لكل الإجراءات (للمعرفة من حاسب اللاعب) ----------
const HIST = './history.json';
const loadHist = () => {
  try { return JSON.parse(fs.readFileSync(HIST, 'utf8')); } catch { return []; }
};
function addHistory(entry) {
  try {
    const h = loadHist();
    h.push({ ...entry, createdAt: Date.now() });
    fs.writeFileSync(HIST, JSON.stringify(h.slice(-5000), null, 2));
  } catch (e) {
    console.error('تعذر حفظ السجل:', e.message);
  }
}

// ---------- جلسات تعبئة البيانات (لكل رقابي) ----------
const sessions = new Map();
const LEVEL_NAMES = ['الأول', 'الثاني', 'الثالث'];

// أسماء التحاذير الموجودة في سجل (من الرولات المحفوظة)
function warnNames(w) {
  const p = Object.values(cfg.packages).find((x) => x.label === w.pkgLabel);
  const ids = w.roleIds || [w.roleId];
  const lv = p ? ids.map((id) => p.roles.indexOf(id) + 1).filter((n) => n > 0).sort((a, b) => a - b) : [];
  const list = lv.length ? lv : [w.level];
  return list.map((l) => `التحذير ${LEVEL_NAMES[l - 1]}`).join(' + ');
}
const newSession = (type = 'warn') => ({ type, evidence: null, levels: [], target: null, reason: null, pkg: null, ms: null, durLabel: null });

// ---------- أدوات ----------
function parseDuration(text) {
  const m = text.trim().toLowerCase().match(/^(\d+)\s*(d|h|m|يوم|أيام|ايام|ساعة|ساعات|دقيقة|دقائق)$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const u = m[2];
  let ms, label;
  if (['d', 'يوم', 'أيام', 'ايام'].includes(u)) { ms = n * 86400000; label = `${n} يوم`; }
  else if (['h', 'ساعة', 'ساعات'].includes(u)) { ms = n * 3600000; label = `${n} ساعة`; }
  else { ms = n * 60000; label = `${n} دقيقة`; }
  return ms > 0 ? { ms, label } : null;
}

const isInspector = (member) => member.roles.cache.has(cfg.inspectorRoleId);
const canView = (member) =>
  isInspector(member) ||
  (cfg.viewerRoleIds || []).some((id) => member.roles.cache.has(id)) ||
  member.permissions.has(PermissionFlagsBits.Administrator);

function buildUI(s) {
  const complete = s.target && s.reason && s.pkg && s.ms && (s.type === 'pull' || s.levels.length)
    && (!cfg.evidenceRequired || s.evidence);
  const evText = !s.evidence
    ? (cfg.evidenceRequired ? '❌ لم يرفق' : 'لا يوجد')
    : [s.evidence.fileName && `📎 ${s.evidence.fileName}`, s.evidence.link && '🔗 رابط'].filter(Boolean).join(' + ');

  const embed = new EmbedBuilder()
    .setTitle(s.type === 'pull' ? 'تعبئة بيانات سحب حزمة' : 'تعبئة البيانات')
    .setColor(0xe67e22)
    .setDescription(
      [
        `**اللاعب:** ${s.target ? `<@${s.target}>` : '❌ لم يحدد'}`,
        `**السبب:** ${s.reason ?? '❌ لم يكتب'}`,
        `**الدليل:** ${evText}`,
        `**الحزمة:** ${s.pkg ? cfg.packages[s.pkg].label : '❌ لم تحدد'}`,
        ...(s.type === 'pull' ? [] : [`**التحاذير:** ${s.levels.length ? (s.levels.includes('all') ? 'جميع التحاذير' : s.levels.map((l) => `التحذير ${LEVEL_NAMES[l - 1]}`).join('، ')) : '❌ لم تحدد'}`]),
        `**${s.type === 'pull' ? 'مدة السحب' : 'مدة التحذير'}:** ${s.durLabel ?? '❌ لم تحدد'}`,
      ].join('\n')
    );

  const userMenu = new UserSelectMenuBuilder()
    .setCustomId('sel_user')
    .setPlaceholder('قم بمنشن اللاعب')
    .setMaxValues(1);
  if (s.target) userMenu.setDefaultUsers([s.target]);

  const pkgMenu = new StringSelectMenuBuilder()
    .setCustomId('sel_pkg')
    .setPlaceholder('قم بتحديد حزمة اللاعب')
    .addOptions(
      Object.entries(cfg.packages).map(([key, p]) => {
        const o = { label: p.label, value: key, default: s.pkg === key };
        if (p.emoji) o.emoji = p.emoji;
        return o;
      })
    );

  const durMenu = new StringSelectMenuBuilder()
    .setCustomId('sel_dur')
    .setPlaceholder(s.type === 'pull' ? 'مدة سحب الحزمة' : 'مدة التحذير')
    .addOptions([
      ...cfg.durations.map((d) => ({ label: d.label, value: String(d.days), default: s.durLabel === d.label })),
      { label: 'مخصص (حدد الوقت بنفسك)', value: 'custom', emoji: '⏱️' },
    ]);

  const levelMenu = new StringSelectMenuBuilder()
    .setCustomId('sel_level')
    .setPlaceholder('حدد التحاذير')
    .setMinValues(1)
    .setMaxValues(4)
    .addOptions([
      { label: 'تحذير أول', value: '1', default: s.levels.includes('1') },
      { label: 'تحذير ثاني', value: '2', default: s.levels.includes('2') },
      { label: 'تحذير ثالث', value: '3', default: s.levels.includes('3') },
      { label: 'جميع التحاذير', value: 'all', default: s.levels.includes('all') },
    ]);

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('reason').setLabel('كتابة السبب').setStyle(ButtonStyle.Primary).setEmoji('📝'),
    new ButtonBuilder().setCustomId('evidence').setLabel('إرفاق دليل').setStyle(ButtonStyle.Secondary).setEmoji('🎥'),
    new ButtonBuilder().setCustomId('approve').setLabel('موافقة').setStyle(ButtonStyle.Success).setEmoji('✅').setDisabled(!complete),
    new ButtonBuilder().setCustomId('cancel').setLabel('إلغاء').setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(userMenu),
      new ActionRowBuilder().addComponents(pkgMenu),
      ...(s.type === 'pull' ? [] : [new ActionRowBuilder().addComponents(levelMenu)]),
      new ActionRowBuilder().addComponents(durMenu),
      buttons,
    ],
  };
}

// ---------- واجهة إزالة التحاذير ----------
const rmSessions = new Map();

function buildRemoveUI(r) {
  const complete = r.target && r.pkg && r.levels.length;
  const levelText = r.levels.length
    ? (r.levels.includes('all') ? 'جميع التحاذير' : r.levels.map((l) => `التحذير ${LEVEL_NAMES[l - 1]}`).join('، '))
    : '❌ لم تحدد';

  const embed = new EmbedBuilder()
    .setTitle('إزالة تحاذير للاعب')
    .setColor(0x1abc9c)
    .setDescription(
      [
        `**اللاعب:** ${r.target ? `<@${r.target}>` : '❌ لم يحدد'}`,
        `**الحزمة:** ${r.pkg ? cfg.packages[r.pkg].label : '❌ لم تحدد'}`,
        `**التحاذير المراد إزالتها:** ${levelText}`,
      ].join('\n')
    );

  const userMenu = new UserSelectMenuBuilder().setCustomId('rm_user').setPlaceholder('قم بمنشن اللاعب').setMaxValues(1);
  if (r.target) userMenu.setDefaultUsers([r.target]);

  const pkgMenu = new StringSelectMenuBuilder()
    .setCustomId('rm_pkg')
    .setPlaceholder('قم بتحديد الحزمة')
    .addOptions(
      Object.entries(cfg.packages).map(([key, p]) => {
        const o = { label: p.label, value: key, default: r.pkg === key };
        if (p.emoji) o.emoji = p.emoji;
        return o;
      })
    );

  const levelMenu = new StringSelectMenuBuilder()
    .setCustomId('rm_levels')
    .setPlaceholder('حدد التحاذير المراد إزالتها')
    .setMinValues(1)
    .setMaxValues(4)
    .addOptions([
      { label: 'تحذير أول', value: '1', default: r.levels.includes('1') },
      { label: 'تحذير ثاني', value: '2', default: r.levels.includes('2') },
      { label: 'تحذير ثالث', value: '3', default: r.levels.includes('3') },
      { label: 'جميع التحاذير', value: 'all', default: r.levels.includes('all') },
    ]);

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('rm_confirm').setLabel('موافقة').setStyle(ButtonStyle.Success).setEmoji('✅').setDisabled(!complete),
    new ButtonBuilder().setCustomId('rm_cancel').setLabel('إلغاء').setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder().addComponents(userMenu),
      new ActionRowBuilder().addComponents(pkgMenu),
      new ActionRowBuilder().addComponents(levelMenu),
      buttons,
    ],
  };
}

// ---------- إرسال اللوق مع الدليل ----------
async function sendLog(channel, payload, ev, embed) {
  if (ev?.link) embed.addFields({ name: 'رابط الدليل', value: ev.link });
  if (ev?.fileUrl) {
    try {
      // نعيد رفع المقطع داخل رسالة اللوق عشان يظل موجود ويشوفه المسؤولين
      await channel.send({ ...payload, files: [{ attachment: ev.fileUrl, name: ev.fileName || 'evidence' }] });
      return true;
    } catch (e) {
      console.error('تعذر رفع الدليل للوق:', e.message);
      embed.addFields({ name: 'الدليل', value: ev.fileUrl });
    }
  }
  try {
    await channel.send(payload);
    return true;
  } catch (e) {
    console.error('تعذر إرسال اللوق:', e.message);
    return false;
  }
}

const LOG_FAIL_NOTE = '\n⚠️ تم تنفيذ الإجراء لكن تعذر إرسال اللوق، تأكد أن البوت يشوف روم اللوق ويقدر يرسل فيه ويضمّن الروابط ويرفق الملفات.';

// ---------- تشغيل ----------
client.once('ready', async () => {
  const rest = new REST({ version: '10' }).setToken(cfg.token);
  await rest.put(Routes.applicationGuildCommands(cfg.clientId, cfg.guildId), {
    body: [
      new SlashCommandBuilder()
        .setName('setup')
        .setDescription('إرسال بانل محاسبة اللاعبين')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .toJSON(),
    ],
  });
  console.log(`✅ شغال باسم ${client.user.tag}`);
  console.log(HAS_UPLOAD ? '📎 رفع المقاطع داخل النافذة: مدعوم' : '⚠️ رفع المقاطع غير مدعوم (روابط فقط). حدّث المكتبة: npm install discord.js@14');
  setInterval(checkExpired, 60 * 1000);
  checkExpired();
});

// ---------- إزالة التحذيرات المنتهية ----------
async function checkExpired() {
  const data = load();
  const now = Date.now();
  const remaining = [];
  const stillPulled = (uid) => data.some((x) => x.type === 'pull' && x.userId === uid && x.expiresAt > now);
  const guild = await client.guilds.fetch(cfg.guildId).catch(() => null);
  if (!guild) return;

  for (const w of data) {
    if (w.expiresAt > now) { remaining.push(w); continue; }
    const member = await guild.members.fetch(w.userId).catch(() => null);
    const isPull = w.type === 'pull';
    if (member) {
      if (isPull) {
        await member.roles.add(w.roleId, 'انتهاء مدة سحب الحزمة').catch(() => {});
        if (w.markerRoleId && !stillPulled(w.userId)) {
          await member.roles.remove(w.markerRoleId, 'انتهاء مدة سحب الحزمة').catch(() => {});
        }
      }
      else await member.roles.remove(w.roleIds || [w.roleId], 'انتهاء مدة التحذير').catch(() => {});
    }
    const log = await guild.channels.fetch(cfg.logChannelId).catch(() => null);
    if (log) {
      log.send({
        embeds: [new EmbedBuilder().setColor(0x2ecc71).setTitle(isPull ? 'انتهاء سحب حزمة' : 'انتهاء تحذير')
          .setDescription(isPull ? `انتهت مدة سحب حزمة (${w.pkgLabel}) من <@${w.userId}> وتم إرجاعها له.` : `انتهت مدة تحذير <@${w.userId}> (${w.pkgLabel} - ${warnNames(w)}) وتمت إزالة رولات التحذير.`)],
      }).catch(() => {});
    }
  }
  if (remaining.length !== data.length) save(remaining);
}

// ---------- التفاعلات ----------
client.on('interactionCreate', async (i) => {
  try {
    // أمر السيتب
    if (i.isChatInputCommand() && i.commandName === 'setup') {
      const embed = new EmbedBuilder()
        .setTitle('نظام الرقابة والتفتيش | محاسبة اللاعبين ⚔️')
        .setColor(0xe74c3c)
        .setDescription(
          [
            '📋 **نظام الرقابة والتفتيش**',
            'أهلاً بك في نظام الرقابة، المنصة المخصصة لمتابعة اللاعبين ورصد المخالفات الإدارية، وتنظيم الإجراءات الرقابية بما يضمن تطبيق الأنظمة واللوائح المعتمدة.',
            '',
            '🟢 **حالة النظام:** يعمل',
            '',
            '📌 **المهام الرقابية**',
            '👁️ رصد ومتابعة اللاعبين',
            '📑 مراجعة المخالفات والتقارير',
            '⚖️ التأكد من تطبيق القوانين',
            '🛡️ المحافظة على الانضباط والنظام',
            '📂 توثيق الإجراءات الرقابية',
            '🔍 متابعة الشكاوي والتحقق منها',
            '',
            '🏛️ **التزام الرقابة**',
            'تعمل الرقابة على تحقيق العدالة، وضمان الالتزام بالأنظمة، والمحافظة على بيئة منظمة يسودها الانضباط والشفافية.',
            '',
            '⚠️ **تنبيه:** يُرجى استخدام النظام وفق الصلاحيات الإدارية الممنوحة، والالتزام باللوائح والتعليمات المعتمدة.',
          ].join('\n')
        );
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('open').setLabel('محاسبة لاعب').setStyle(ButtonStyle.Danger).setEmoji('⚖️'),
        new ButtonBuilder().setCustomId('open_pull').setLabel('سحب حزمة').setStyle(ButtonStyle.Secondary).setEmoji('📤'),
        new ButtonBuilder().setCustomId('remaining').setLabel('الوقت المتبقي للاعب').setStyle(ButtonStyle.Primary).setEmoji('⏱️')
      );
      const row2 = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('remove_warn').setLabel('إزالة تحاذير للاعب').setStyle(ButtonStyle.Secondary).setEmoji('🧹'),
        new ButtonBuilder().setCustomId('whois').setLabel('معرفة الرقابي المسؤول').setStyle(ButtonStyle.Secondary).setEmoji('🕵️'),
        new ButtonBuilder().setCustomId('record').setLabel('سجل اللاعب').setStyle(ButtonStyle.Success).setEmoji('📋')
      );
      await i.channel.send({ embeds: [embed], components: [row, row2] });
      return i.reply({ content: 'تم إرسال البانل ✅', ephemeral: true });
    }

    // حماية: الرقابة فقط
    if (i.isButton() || i.isAnySelectMenu() || i.isModalSubmit()) {
      const isWhois = ['whois', 'sel_whois', 'record', 'sel_record'].includes(i.customId);
      if (isWhois ? !canView(i.member) : !isInspector(i.member)) {
        return i.reply({
          content: isWhois
            ? '❌ هذا الزر خاص بالرقابة والإدارة العليا والمسؤولين فقط.'
            : '❌ هذا النظام خاص بقسم الرقابة والتفتيش فقط.',
          ephemeral: true,
        });
      }
    }

    // فتح القائمة
    if (i.isButton() && (i.customId === 'open' || i.customId === 'open_pull')) {
      sessions.set(i.user.id, newSession(i.customId === 'open_pull' ? 'pull' : 'warn'));
      return i.reply({ ...buildUI(sessions.get(i.user.id)), ephemeral: true });
    }

    // ===== سجل اللاعب =====
    const recordMenu = (defaultId) => {
      const m = new UserSelectMenuBuilder().setCustomId('sel_record').setPlaceholder('قم بمنشن اللاعب').setMaxValues(1);
      if (defaultId) m.setDefaultUsers([defaultId]);
      return new ActionRowBuilder().addComponents(m);
    };

    if (i.isButton() && i.customId === 'record') {
      return i.reply({
        content: '📋 منشن اللاعب لعرض سجله:',
        components: [recordMenu()],
        ephemeral: true,
      });
    }

    if (i.isUserSelectMenu() && i.customId === 'sel_record') {
      const user = i.users.first();
      const now = Date.now();

      const hist = loadHist().filter((h) => h.userId === user.id);
      const warns = hist.filter((h) => h.action === 'warn').sort((a, b) => b.createdAt - a.createdAt);
      const pullsCount = hist.filter((h) => h.action === 'pull').length;
      const countOf = (h) => String(h.detail).split(' + ').length;
      const totalWarns = warns.reduce((n, h) => n + countOf(h), 0);

      const active = load().filter((r) => r.type !== 'pull' && r.userId === user.id && r.expiresAt > now);
      const activeCount = active.reduce((n, r) => n + (r.roleIds || [r.roleId]).length, 0);

      const embed = new EmbedBuilder()
        .setTitle('سجل اللاعب')
        .setColor(activeCount ? 0xe74c3c : warns.length ? 0xe67e22 : 0x2ecc71)
        .addFields({ name: 'اسم اللاعب', value: `<@${user.id}> (${user.username})` });

      // تنبيه: عليه تحاذير فعالة الآن
      if (activeCount) {
        embed.setDescription(`🚨 **تنبيه:** اللاعب عليه الآن **${activeCount}** تحذير فعال!`);
        embed.addFields({
          name: 'التحاذير الفعالة حالياً',
          value: active
            .map((r) => `• ${warnNames(r)} - ${r.pkgLabel} (ينتهي <t:${Math.floor(r.expiresAt / 1000)}:R>)`)
            .join('\n')
            .slice(0, 1024),
        });
      } else {
        embed.setDescription('✅ ما عليه أي تحذير فعال حالياً.');
      }

      // التحاذير السابقة
      if (warns.length) {
        const shown = warns.slice(0, 10);
        let list = shown
          .map((h) => `• <t:${Math.floor(h.createdAt / 1000)}:d> - ${h.detail} - ${h.pkgLabel}`)
          .join('\n');
        if (warns.length > shown.length) list += `\n… و${warns.length - shown.length} إجراء أقدم`;
        embed.addFields({ name: `تحاذير اللاعب السابقة (الإجمالي: ${totalWarns} تحذير)`, value: list.slice(0, 1024) });

        const last = warns[0];
        const ts = Math.floor(last.createdAt / 1000);
        embed.addFields({
          name: 'آخر تحذير للاعب',
          value: `${last.detail} - ${last.pkgLabel}\n<t:${ts}:F> (<t:${ts}:R>)`,
        });
      } else {
        embed.addFields({ name: 'تحاذير اللاعب السابقة', value: 'نظيف ✅ ما عليه أي تحاذير سابقة.' });
      }

      if (pullsCount) embed.addFields({ name: 'سحب حزم سابقة', value: `${pullsCount}`, inline: true });
      embed.setFooter({ text: 'السجل يبدأ من تاريخ تفعيل هذا النظام' });

      return i.update({ content: '', embeds: [embed], components: [recordMenu(user.id)] });
    }

    // ===== معرفة الرقابي المسؤول =====
    const whoisMenu = (defaultId) => {
      const m = new UserSelectMenuBuilder().setCustomId('sel_whois').setPlaceholder('قم بمنشن اللاعب').setMaxValues(1);
      if (defaultId) m.setDefaultUsers([defaultId]);
      return new ActionRowBuilder().addComponents(m);
    };

    if (i.isButton() && i.customId === 'whois') {
      return i.reply({
        content: '🕵️ منشن اللاعب لمعرفة الرقابي اللي حاسبه:',
        components: [whoisMenu()],
        ephemeral: true,
      });
    }

    if (i.isUserSelectMenu() && i.customId === 'sel_whois') {
      const user = i.users.first();
      const rows = loadHist()
        .filter((h) => h.userId === user.id)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 5);

      const embed = new EmbedBuilder().setTitle('معرفة الرقابي المسؤول').setColor(0x9b59b6);
      if (!rows.length) {
        embed.setDescription(`ما فيه أي سجل محاسبة للاعب <@${user.id}> ✅`);
      } else {
        embed.setDescription(`آخر ${rows.length} إجراءات على اللاعب <@${user.id}>`).addFields(
          rows.map((h) => {
            const ts = Math.floor(h.createdAt / 1000);
            const title =
              h.action === 'pull' ? '📤 سحب حزمة'
              : h.action === 'remove' ? `🧹 إزالة تحاذير (${h.detail})`
              : `⚠️ محاسبة (${h.detail})`;
            return {
              name: `${title} - ${h.pkgLabel}`,
              value:
                `**الرقابي:** <@${h.inspectorId}>\n` +
                `**قبل:** <t:${ts}:R> (<t:${ts}:f>)` +
                (h.duration ? `\n**المدة:** ${h.duration}` : ''),
            };
          })
        );
      }
      return i.update({ content: '', embeds: [embed], components: [whoisMenu(user.id)] });
    }

    // ===== إزالة تحاذير للاعب =====
    if (i.isButton() && i.customId === 'remove_warn') {
      rmSessions.set(i.user.id, { target: null, pkg: null, levels: [] });
      return i.reply({ ...buildRemoveUI(rmSessions.get(i.user.id)), ephemeral: true });
    }

    if (i.customId && i.customId.startsWith('rm_')) {
      const r = rmSessions.get(i.user.id);
      if (!r) return i.reply({ content: '⚠️ انتهت الجلسة، اضغط زر إزالة تحاذير للاعب من جديد.', ephemeral: true });

      if (i.isUserSelectMenu() && i.customId === 'rm_user') {
        const user = i.users.first();
        if (user.bot) return i.reply({ content: '❌ ما تقدر تختار بوت.', ephemeral: true });
        r.target = user.id;
        return i.update(buildRemoveUI(r));
      }
      if (i.isStringSelectMenu() && i.customId === 'rm_pkg') {
        r.pkg = i.values[0];
        return i.update(buildRemoveUI(r));
      }
      if (i.isStringSelectMenu() && i.customId === 'rm_levels') {
        r.levels = i.values;
        return i.update(buildRemoveUI(r));
      }
      if (i.isButton() && i.customId === 'rm_cancel') {
        rmSessions.delete(i.user.id);
        return i.update({ content: 'تم الإلغاء.', embeds: [], components: [] });
      }
      if (i.isButton() && i.customId === 'rm_confirm') {
        if (!(r.target && r.pkg && r.levels.length)) {
          return i.reply({ content: '⚠️ لازم تعبي كل البيانات أول.', ephemeral: true });
        }
        await i.deferUpdate();

        const member = await i.guild.members.fetch(r.target).catch(() => null);
        if (!member) return i.editReply({ content: '❌ اللاعب مو موجود بالسيرفر.', embeds: [], components: [] });

        const pkg = cfg.packages[r.pkg];
        const levels = r.levels.includes('all') ? [1, 2, 3] : r.levels.map(Number).sort();
        const owned = levels.filter((l) => member.roles.cache.has(pkg.roles[l - 1]));
        if (!owned.length) {
          return i.editReply({
            content: `⚠️ اللاعب <@${r.target}> ما عنده أي تحذير من اللي حددتها في حزمة **${pkg.label}**.`,
            embeds: [], components: [],
          });
        }
        const ownedIds = owned.map((l) => pkg.roles[l - 1]);
        await member.roles.remove(ownedIds, `إزالة تحاذير - ${pkg.label} - بواسطة ${i.user.tag}`);

        // نحدّث السجلات عشان البوت ما يحاول يشيلها مرة ثانية
        const data = load()
          .map((rec) => {
            if (rec.type === 'pull') return rec;
            let ids = rec.roleIds || [rec.roleId];
            if (rec.userId !== r.target) return { ...rec, roleIds: ids };
            ids = ids.filter((id) => !ownedIds.includes(id));
            const p = Object.values(cfg.packages).find((x) => x.label === rec.pkgLabel);
            const lv = p ? Math.max(0, ...ids.map((id) => p.roles.indexOf(id) + 1)) : rec.level;
            return { ...rec, roleIds: ids, level: lv || rec.level };
          })
          .filter((rec) => rec.type === 'pull' || rec.roleIds.length);
        save(data);

        const removedText = owned.map((l) => `التحذير ${LEVEL_NAMES[l - 1]}`).join('، ');
        addHistory({ action: 'remove', userId: r.target, inspectorId: i.user.id, pkgLabel: pkg.label, detail: removedText });
        const logEmbed = new EmbedBuilder()
          .setTitle('إزالة تحاذير')
          .setColor(0x1abc9c)
          .addFields(
            { name: 'اللاعب', value: `<@${r.target}>`, inline: true },
            { name: 'الرقابي', value: `<@${i.user.id}>`, inline: true },
            { name: 'الحزمة', value: pkg.label, inline: true },
            { name: 'التحاذير المزالة', value: removedText }
          )
          .setTimestamp();
        const logCh = await i.guild.channels.fetch(cfg.logChannelId).catch(() => null);
        const logOk = logCh ? await sendLog(logCh, { content: `<@${r.target}>`, embeds: [logEmbed] }, null, logEmbed) : false;

        rmSessions.delete(i.user.id);
        return i.editReply({
          content: `✅ تم إزالة (${removedText}) من <@${r.target}> في حزمة **${pkg.label}**.${logOk ? '' : LOG_FAIL_NOTE}`,
          embeds: [], components: [],
        });
      }
    }

    // ===== الوقت المتبقي للاعب =====
    const remainingMenu = (defaultId) => {
      const m = new UserSelectMenuBuilder().setCustomId('sel_remaining').setPlaceholder('اختر اللاعب').setMaxValues(1);
      if (defaultId) m.setDefaultUsers([defaultId]);
      return new ActionRowBuilder().addComponents(m);
    };

    if (i.isButton() && i.customId === 'remaining') {
      return i.reply({
        content: '⏱️ اختر اللاعب لمعرفة الوقت المتبقي على تحذيراته:',
        components: [remainingMenu()],
        ephemeral: true,
      });
    }

    if (i.isUserSelectMenu() && i.customId === 'sel_remaining') {
      const user = i.users.first();
      const names = ['الأول', 'الثاني', 'الثالث'];
      const records = load()
        .filter((w) => w.userId === user.id && w.expiresAt > Date.now())
        .sort((a, b) => a.expiresAt - b.expiresAt);

      const embed = new EmbedBuilder().setTitle('الوقت المتبقي للاعب').setColor(0x3498db);
      if (!records.length) {
        embed.setDescription(`اللاعب <@${user.id}> ما عنده أي تحذير أو سحب حزمة فعال حالياً ✅`);
      } else {
        embed.setDescription(`اللاعب <@${user.id}>`).addFields(
          records.map((w) => ({
            name: w.type === 'pull'
              ? `📤 سحب حزمة - ${w.pkgLabel}`
              : `⚠️ ${warnNames(w)} - ${w.pkgLabel}`,
            value: `${w.type === 'pull' ? 'ترجع الحزمة' : 'ينتهي'} <t:${Math.floor(w.expiresAt / 1000)}:R>\n(<t:${Math.floor(w.expiresAt / 1000)}:F>)`,
          }))
        );
      }
      return i.update({ content: '', embeds: [embed], components: [remainingMenu(user.id)] });
    }

    const s = sessions.get(i.user.id);
    if (!s && (i.isButton() || i.isAnySelectMenu() || i.isModalSubmit())) {
      return i.reply({ content: '⚠️ انتهت الجلسة، اضغط زر محاسبة لاعب من جديد.', ephemeral: true });
    }

    // اختيار اللاعب
    if (i.isUserSelectMenu() && i.customId === 'sel_user') {
      const user = i.users.first();
      if (user.bot) return i.reply({ content: '❌ ما تقدر تحاسب بوت.', ephemeral: true });
      s.target = user.id;
      return i.update(buildUI(s));
    }

    // اختيار الحزمة
    if (i.isStringSelectMenu() && i.customId === 'sel_pkg') {
      s.pkg = i.values[0];
      return i.update(buildUI(s));
    }

    // اختيار رقم التحذير
    if (i.isStringSelectMenu() && i.customId === 'sel_level') {
      s.levels = i.values;
      return i.update(buildUI(s));
    }

    // اختيار المدة
    if (i.isStringSelectMenu() && i.customId === 'sel_dur') {
      if (i.values[0] === 'custom') {
        const modal = new ModalBuilder().setCustomId('modal_dur').setTitle('تخصيص مدة التحذير')
          .addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('dur').setLabel('المدة (مثال: 5d أو 12h أو 30m)')
              .setPlaceholder('5d = 5 أيام | 12h = 12 ساعة | 30m = 30 دقيقة')
              .setStyle(TextInputStyle.Short).setRequired(true)
          ));
        return i.showModal(modal);
      }
      const days = parseInt(i.values[0], 10);
      s.ms = days * 86400000;
      s.durLabel = cfg.durations.find((d) => d.days === days).label;
      return i.update(buildUI(s));
    }

    // مودال المدة المخصصة
    if (i.isModalSubmit() && i.customId === 'modal_dur') {
      const parsed = parseDuration(i.fields.getTextInputValue('dur'));
      if (!parsed) return i.reply({ content: '❌ صيغة المدة غلط. مثال: `5d` أو `12h` أو `30m`', ephemeral: true });
      s.ms = parsed.ms;
      s.durLabel = `${parsed.label} (مخصص)`;
      return i.update(buildUI(s));
    }

    // زر إرفاق دليل
    if (i.isButton() && i.customId === 'evidence') {
      const modal = new ModalBuilder().setCustomId('modal_evidence').setTitle('إرفاق دليل المحاسبة');
      if (HAS_UPLOAD) {
        modal.addLabelComponents(
          new LabelBuilder()
            .setLabel('ارفع مقطع الدليل (فيديو أو صورة)')
            .setFileUploadComponent(
              new FileUploadBuilder().setCustomId('evidence_file').setMinValues(0).setMaxValues(1).setRequired(false)
            ),
          new LabelBuilder()
            .setLabel('أو ضع رابط الدليل (ميدل / يوتيوب ...)')
            .setTextInputComponent(
              new TextInputBuilder().setCustomId('evidence_link').setStyle(TextInputStyle.Short).setRequired(false)
            )
        );
      } else {
        modal.addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('evidence_link').setLabel('رابط الدليل (ميدل / يوتيوب ...)')
            .setStyle(TextInputStyle.Short).setRequired(true)
        ));
      }
      return i.showModal(modal);
    }

    if (i.isModalSubmit() && i.customId === 'modal_evidence') {
      let fileUrl = null, fileName = null;
      if (HAS_UPLOAD) {
        const f = i.fields.getUploadedFiles('evidence_file', false)?.first();
        if (f) {
          if (f.contentType && !/^(video|image)\//.test(f.contentType)) {
            return i.reply({ content: '❌ المرفق لازم يكون فيديو أو صورة.', ephemeral: true });
          }
          fileUrl = f.url; fileName = f.name;
        }
      }
      const link = (i.fields.getTextInputValue('evidence_link') || '').trim();
      if (link && !/^https?:\/\//i.test(link)) {
        return i.reply({ content: '❌ الرابط لازم يبدأ بـ http:// أو https://', ephemeral: true });
      }
      if (!fileUrl && !link) return i.reply({ content: '⚠️ ما أرفقت أي دليل.', ephemeral: true });
      s.evidence = { fileUrl, fileName, link: link || null };
      return i.update(buildUI(s));
    }

    // زر كتابة السبب
    if (i.isButton() && i.customId === 'reason') {
      const modal = new ModalBuilder().setCustomId('modal_reason').setTitle('سبب المحاسبة')
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('reason').setLabel('قم بكتابة سبب محاسبة اللاعب')
            .setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true)
        ));
      return i.showModal(modal);
    }

    if (i.isModalSubmit() && i.customId === 'modal_reason') {
      s.reason = i.fields.getTextInputValue('reason');
      return i.update(buildUI(s));
    }

    // إلغاء
    if (i.isButton() && i.customId === 'cancel') {
      sessions.delete(i.user.id);
      return i.update({ content: 'تم الإلغاء.', embeds: [], components: [] });
    }

    // موافقة
    if (i.isButton() && i.customId === 'approve') {
      if (!(s.target && s.reason && s.pkg && s.ms && (s.type === 'pull' || s.levels.length) && (!cfg.evidenceRequired || s.evidence))) {
        return i.reply({ content: '⚠️ لازم تعبي كل البيانات أول.', ephemeral: true });
      }
      await i.deferUpdate();

      const member = await i.guild.members.fetch(s.target).catch(() => null);
      if (!member) return i.editReply({ content: '❌ اللاعب مو موجود بالسيرفر.', embeds: [], components: [] });

      const pkg = cfg.packages[s.pkg];

      // ===== سحب حزمة =====
      if (s.type === 'pull') {
        if (!member.roles.cache.has(pkg.packageRoleId)) {
          return i.editReply({
            content: `⚠️ اللاعب <@${s.target}> ما عنده حزمة **${pkg.label}** (أو انسحبت منه بالفعل).`,
            embeds: [], components: [],
          });
        }
        await member.roles.remove(pkg.packageRoleId, `سحب حزمة ${pkg.label} - بواسطة ${i.user.tag}`);
        // رول (سحب حزمة)
        if (cfg.pullRoleId) await member.roles.add(cfg.pullRoleId, `سحب حزمة ${pkg.label}`).catch(() => {});

        const expiresAt = Date.now() + s.ms;
        const data = load();
        data.push({ type: 'pull', userId: s.target, roleId: pkg.packageRoleId, markerRoleId: cfg.pullRoleId || null, pkgLabel: pkg.label, expiresAt });
        save(data);

        addHistory({ action: 'pull', userId: s.target, inspectorId: i.user.id, pkgLabel: pkg.label, detail: pkg.label, duration: s.durLabel, reason: s.reason });

        const pullLog = new EmbedBuilder()
          .setTitle('سحب حزمة')
          .setColor(0xc0392b)
          .addFields(
            { name: 'اللاعب', value: `<@${s.target}>`, inline: true },
            { name: 'الرقابي', value: `<@${i.user.id}>`, inline: true },
            { name: 'الحزمة المسحوبة', value: pkg.label, inline: true },
            { name: 'المدة', value: s.durLabel, inline: true },
            { name: 'ترجع', value: `<t:${Math.floor(expiresAt / 1000)}:R>`, inline: true },
            { name: 'السبب', value: s.reason }
          )
          .setTimestamp();
        const logCh = await i.guild.channels.fetch(cfg.logChannelId).catch(() => null);
        const logOk = logCh ? await sendLog(logCh, { content: `<@${s.target}>`, embeds: [pullLog] }, s.evidence, pullLog) : false;

        sessions.delete(i.user.id);
        return i.editReply({
          content: `✅ تم سحب حزمة **${pkg.label}** من <@${s.target}> لمدة ${s.durLabel}.${logOk ? '' : LOG_FAIL_NOTE}`,
          embeds: [], components: [],
        });
      }

      // التحاذير اللي حددها الرقابي (يقدر يختار أكثر من واحد أو جميعها)
      const levels = (s.levels.includes('all') ? [1, 2, 3] : s.levels.map(Number)).sort((x, y) => x - y);
      const roleIds = levels.map((l) => pkg.roles[l - 1]);
      const missing = roleIds.filter((id) => !member.roles.cache.has(id));
      if (!missing.length) {
        return i.editReply({
          content: `⚠️ اللاعب <@${s.target}> عنده كل التحاذير المحددة بالفعل في حزمة **${pkg.label}**.`,
          embeds: [], components: [],
        });
      }
      const level = Math.max(...levels);
      const warnText = levels.map((l) => `التحذير ${LEVEL_NAMES[l - 1]}`).join(' + ');
      await member.roles.add(missing, `${warnText} - ${pkg.label} - بواسطة ${i.user.tag}`);

      const expiresAt = Date.now() + s.ms;
      // نشيل هذي الرولات من السجلات القديمة للاعب عشان كلها تنتهي مع بعض بوقت التحذير الجديد
      const data = load()
        .map((r) => {
          if (r.type === 'pull') return r;
          const ids = r.roleIds || [r.roleId];
          if (r.userId !== s.target) return { ...r, roleIds: ids };
          return { ...r, roleIds: ids.filter((id) => !roleIds.includes(id)) };
        })
        .filter((r) => r.type === 'pull' || r.roleIds.length);
      data.push({ userId: s.target, roleIds, level, pkgLabel: pkg.label, expiresAt });
      save(data);

      addHistory({ action: 'warn', userId: s.target, inspectorId: i.user.id, pkgLabel: pkg.label, detail: warnText, duration: s.durLabel, reason: s.reason });

      const names = LEVEL_NAMES;
      const logEmbed = new EmbedBuilder()
        .setTitle('محاسبة لاعب')
        .setColor(0xe74c3c)
        .addFields(
          { name: 'اللاعب', value: `<@${s.target}>`, inline: true },
          { name: 'الرقابي', value: `<@${i.user.id}>`, inline: true },
          { name: 'الحزمة', value: pkg.label, inline: true },
          { name: 'التحاذير', value: warnText, inline: true },
          { name: 'المدة', value: s.durLabel, inline: true },
          { name: 'ينتهي', value: `<t:${Math.floor(expiresAt / 1000)}:R>`, inline: true },
          { name: 'السبب', value: s.reason }
        )
        .setTimestamp();

      const log = await i.guild.channels.fetch(cfg.logChannelId).catch(() => null);
      const logOk = log ? await sendLog(log, { content: `<@${s.target}>`, embeds: [logEmbed] }, s.evidence, logEmbed) : false;

      sessions.delete(i.user.id);
      return i.editReply({
        content: `✅ تم إعطاء <@${s.target}> (${warnText}) في حزمة **${pkg.label}**.${logOk ? '' : LOG_FAIL_NOTE}`,
        embeds: [], components: [],
      });
    }
  } catch (err) {
    console.error('❌ خطأ في التفاعل:', err);
    let hint = '';
    if (err.code === 50013 || err.code === 50001) hint = '\nتأكد أن رتبة البوت أعلى من الرولات، وأن عنده صلاحية إدارة الرولات.';
    const msg = `❌ صار خطأ: ${err.message}${hint}`.slice(0, 1900);
    try {
      if (i.deferred || i.replied) await i.editReply({ content: msg, embeds: [], components: [] });
      else if (i.isRepliable()) await i.reply({ content: msg, ephemeral: true });
    } catch (e) {
      console.error('تعذر الرد على الخطأ:', e.message);
    }
  }
});

client.login(cfg.token);