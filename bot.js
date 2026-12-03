const { Bot, InlineKeyboard } = require('grammy');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = Number(process.env.ADMIN_ID || '6006668545');
const PORT = Number(process.env.PORT || 3000);
const WEB_APP_URL = process.env.WEB_APP_URL || '';

if (!TOKEN) throw new Error('Set BOT_TOKEN in the hosting environment.');

const bot = new Bot(TOKEN);
const app = express();
app.use(express.json({ limit: '20kb' }));
app.use(express.static(__dirname));

const DATA_DIR = process.env.DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'orders.json');

function loadOrders() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return {}; }
}
let orders = loadOrders();

function saveOrders() {
  const temp = DB_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(orders, null, 2));
  fs.renameSync(temp, DB_FILE);
}

function validUsername(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_]{5,32}$/.test(value.replace(/^@/, ''));
}

app.get('/health', (_req, res) => res.json({ ok: true }));

// Создаёт настоящий Telegram Stars invoice link.
// Цена задаётся только на сервере — клиент не может подменить сумму.
app.post('/api/create-invoice', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim().replace(/^@/, '');
    if (!validUsername(username)) {
      return res.status(400).json({ error: 'Проверьте Telegram username.' });
    }

    const orderId = randomUUID();
    const payload = 'gram_' + orderId;
    orders[payload] = {
      id: orderId,
      product: 'gram_0_1',
      username,
      amount: 75,
      currency: 'XTR',
      status: 'awaiting_payment',
      createdAt: new Date().toISOString()
    };
    saveOrders();

    const invoiceUrl = await bot.api.createInvoiceLink(
      'Карточка Gram',
      'Зачисление 0,1 Gram на Telegram-аккаунт',
      payload,
      '',
      'XTR',
      [{ label: '0,1 Gram', amount: 75 }]
    );

    return res.json({ invoice_url: invoiceUrl });
  } catch (error) {
    console.error('Invoice creation failed:', error);
    return res.status(500).json({ error: 'Не удалось создать счёт Telegram. Попробуйте позже.' });
  }
});

const intro = '💎 Gram Активатор\n\nПришлю 0,1 Gram на твой @username.\n\n⭐️ Цена: 75 Stars\n🔐 Нужен только ник — никаких паролей и кодов.';

bot.command('start', async (ctx) => {
  // Сайт GitHub Pages передаёт username через deep link:
  // https://t.me/<bot>?start=buy_<username>
  const startPayload = String(ctx.match || '').trim();

  if (startPayload.startsWith('buy_')) {
    const username = startPayload.slice(4).replace(/^@/, '');

    if (!validUsername(username)) {
      await ctx.reply('Не удалось распознать username. Вернитесь на сайт и проверьте его.');
      return;
    }

    try {
      const orderId = randomUUID();
      const payload = 'gram_' + orderId;
      orders[payload] = {
        id: orderId,
        userId: ctx.from.id,
        product: 'gram_0_1',
        username,
        amount: 75,
        currency: 'XTR',
        status: 'awaiting_payment',
        createdAt: new Date().toISOString()
      };
      saveOrders();

      const invoiceUrl = await bot.api.createInvoiceLink(
        'Карточка Gram',
        'Зачисление 0,1 Gram на Telegram-аккаунт @' + username,
        payload,
        '',
        'XTR',
        [{ label: '0,1 Gram', amount: 75 }]
      );

      await ctx.reply(
        '💎 Заказ создан!\\n\\nПолучатель: @' + username +
        '\\nК оплате: 75 ⭐️\\n\\nНажмите кнопку ниже, чтобы оплатить:',
        { reply_markup: new InlineKeyboard().url('⭐️ Оплатить 75 Stars', invoiceUrl) }
      );
    } catch (error) {
      console.error('Deep-link invoice creation failed:', error);
      await ctx.reply('Не удалось создать счёт. Попробуйте ещё раз позже.');
    }
    return;
  }

  const keyboard = new InlineKeyboard();
  if (WEB_APP_URL) keyboard.url('🌐 Открыть магазин', WEB_APP_URL);
  else keyboard.text('⭐️ Оплатить 75 Stars', 'pay');
  await ctx.reply(intro, { reply_markup: keyboard });
});

// Резервный сценарий оплаты непосредственно в чате с ботом.
bot.callbackQuery('pay', async (ctx) => {
  await ctx.answerCallbackQuery();
  const payload = 'chat_gram_' + randomUUID();
  orders[payload] = {
    userId: ctx.from.id,
    status: 'awaiting_payment',
    product: 'gram_0_1',
    amount: 75,
    currency: 'XTR',
    createdAt: new Date().toISOString()
  };
  saveOrders();
  await ctx.api.sendInvoice(
    ctx.chat.id,
    '💎 Gram Активатор',
    'Активация 0,1 Gram',
    payload,
    'XTR',
    [{ label: 'Активация Gram', amount: 75 }]
  );
});

bot.on('pre_checkout_query', async (ctx) => {
  const q = ctx.preCheckoutQuery;
  const order = orders[q.invoice_payload];
  const valid = order &&
    order.status === 'awaiting_payment' &&
    q.currency === 'XTR' &&
    q.total_amount === order.amount &&
    (!order.userId || order.userId === q.from.id);

  await ctx.answerPreCheckoutQuery(
    valid,
    valid ? undefined : 'Счёт недействителен или уже использован. Создайте новый заказ.'
  );
});

bot.on('message:successful_payment', async (ctx) => {
  const payment = ctx.message.successful_payment;
  const order = orders[payment.invoice_payload];

  if (!order ||
      order.status !== 'awaiting_payment' ||
      payment.currency !== 'XTR' ||
      payment.total_amount !== order.amount ||
      (order.userId && order.userId !== ctx.from.id)) {
    console.error('Unmatched successful payment:', payment.invoice_payload);
    await ctx.reply('Платёж получен Telegram, но заказ не удалось автоматически сопоставить. Свяжитесь с администратором.');
    return;
  }

  order.status = 'paid_waiting_manual_fulfillment';
  order.userId = ctx.from.id;
  order.telegramPaymentChargeId = payment.telegram_payment_charge_id;
  order.providerPaymentChargeId = payment.provider_payment_charge_id;
  order.paidAt = new Date().toISOString();
  saveOrders();

  await ctx.reply(
    '✅ Оплата 75 Stars получена!\n\n' +
    'Получатель: @' + order.username + '\n' +
    'Заказ передан на обработку. После фактической отправки Gram статус будет подтверждён.'
  );

  await ctx.api.sendMessage(
    ADMIN_ID,
    '💎 НОВАЯ ОПЛАЧЕННАЯ ЗАЯВКА\n\n' +
    'Username: @' + order.username + '\n' +
    'Telegram ID покупателя: ' + ctx.from.id + '\n' +
    'Оплачено: ' + order.amount + ' Stars\n' +
    'Заказ: 0,1 Gram\n' +
    'Order ID: ' + order.id + '\n' +
    'Статус: ожидает ручной отправки.'
  );
});

bot.command('activate', async (ctx) => {
  if (ctx.from.id !== ADMIN_ID) return;
  const targetId = Number(ctx.match.trim());
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    await ctx.reply('Использование: /activate TELEGRAM_ID');
    return;
  }

  const order = Object.values(orders).find(o =>
    o.userId === targetId && o.status === 'paid_waiting_manual_fulfillment'
  );
  if (!order) {
    await ctx.reply('Не найдена оплаченная заявка, ожидающая отправки.');
    return;
  }

  order.status = 'activated';
  order.activatedAt = new Date().toISOString();
  saveOrders();

  await ctx.api.sendMessage(
    targetId,
    '✅ Карточка Gram активирована!\n\n💎 0,1 Gram отправлен на ваш аккаунт.'
  );
  await ctx.reply('Готово: карточка Gram активирована для пользователя ' + targetId + '.');
});

app.listen(PORT, () => console.log('Gram Activator web server listening on port ' + PORT));

bot.catch((err) => console.error('Bot error:', err));
bot.start();
console.log('Gram Activator bot is running.');
