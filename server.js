const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'database.json');

const BOT_TOKEN = process.env.BOT_TOKEN || '';
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || '';

const DEFAULT_CREDS = {
  login: 'admin',
  password: 'admin123'
};

function resolveHtmlEntry() {
  const candidates = ['index.html', 'index_3.html', 'Index.html'];
  for (const name of candidates) {
    const fullPath = path.join(__dirname, name);
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return path.join(__dirname, 'index.html');
}

const ENTRY_HTML = resolveHtmlEntry();

app.use(express.json({ limit: '25mb' }));

// Отключаем кэширование HTML и статики, чтобы обновления быстрее доходили до пользователей
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

app.use(express.static(__dirname, { etag: false, maxAge: 0 }));

function createInitialDB() {
  return {
    storeName: 'MORPH',
    managerTg: '@morph_admin',
    adminCreds: { ...DEFAULT_CREDS },
    products: [],
    orders: []
  };
}

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initialData = createInitialDB();
    saveDB(initialData);
    return initialData;
  }

  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const db = {
      storeName: parsed.storeName || 'MORPH',
      managerTg: parsed.managerTg || '@morph_admin',
      adminCreds:
        parsed.adminCreds && parsed.adminCreds.login && parsed.adminCreds.password
          ? parsed.adminCreds
          : { ...DEFAULT_CREDS },
      products: Array.isArray(parsed.products) ? parsed.products : [],
      orders: Array.isArray(parsed.orders) ? parsed.orders : []
    };

    if (db.adminCreds.login === 'admin' && db.adminCreds.password === '123') {
      db.adminCreds.password = DEFAULT_CREDS.password;
      saveDB(db);
    }

    return db;
  } catch (err) {
    console.error('Ошибка чтения database.json, создаём чистую базу:', err.message);
    const fallback = createInitialDB();
    saveDB(fallback);
    return fallback;
  }
}

function saveDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
}

async function notifyTelegramAdmin(order, storeName) {
  if (!BOT_TOKEN || !ADMIN_CHAT_ID) return;

  const itemsText = (order.items || [])
    .map((item, i) => `${i + 1}. ${item.brand || storeName} ${item.title} (${item.size || 'OS'}, ${item.city || 'KZ'}) — ${item.price} ₸`)
    .join('\n');

  const text =
    `🛍 Новый заказ #${order.id} в ${storeName}\n\n` +
    `👤 Покупатель: ${order.buyerTelegram}\n` +
    `📦 Состав заказа:\n${itemsText}\n\n` +
    `💰 Итого: ${order.total} ₸\n` +
    `🕒 Время: ${order.createdAt}`;

  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: ADMIN_CHAT_ID,
        text
      })
    });
  } catch (err) {
    console.error('Ошибка отправки уведомления в Telegram:', err.message);
  }
}

app.get('/api/state', (req, res) => {
  const db = loadDB();
  res.json({
    storeName: db.storeName,
    managerTg: db.managerTg,
    products: db.products,
    orders: db.orders
  });
});

app.post('/api/admin/login', (req, res) => {
  const { login, password } = req.body || {};
  const db = loadDB();

  if (login === db.adminCreds.login && password === db.adminCreds.password) {
    return res.json({ success: true });
  }
  return res.status(401).json({ success: false, message: 'Неверный логин или пароль' });
});

app.post('/api/admin/credentials', (req, res) => {
  const { login, password } = req.body || {};
  if (!login || !password) {
    return res.status(400).json({ success: false });
  }
  const db = loadDB();
  db.adminCreds = { login: String(login).trim(), password: String(password) };
  saveDB(db);
  res.json({ success: true });
});

app.post('/api/settings', (req, res) => {
  const { storeName, managerTg } = req.body || {};
  const db = loadDB();
  if (storeName) db.storeName = String(storeName).trim().toUpperCase();
  if (managerTg) db.managerTg = String(managerTg).trim();
  saveDB(db);
  res.json({ success: true });
});

app.post('/api/products', (req, res) => {
  const { products } = req.body || {};
  if (!Array.isArray(products)) {
    return res.status(400).json({ success: false });
  }
  const db = loadDB();
  db.products = products;
  saveDB(db);
  res.json({ success: true });
});

app.post('/api/orders', async (req, res) => {
  const order = req.body;
  if (!order || !Array.isArray(order.items)) {
    return res.status(400).json({ success: false });
  }
  const db = loadDB();
  db.orders.unshift(order);
  saveDB(db);

  await notifyTelegramAdmin(order, db.storeName);
  res.json({ success: true, orderId: order.id });
});

// Полная перезапись базы с сервера (например, при импорте JSON)
app.post('/api/import', (req, res) => {
  const { storeName, managerTg, products, orders } = req.body || {};
  if (!Array.isArray(products)) {
    return res.status(400).json({ success: false });
  }
  const db = loadDB();
  if (storeName) db.storeName = String(storeName).trim().toUpperCase();
  if (managerTg) db.managerTg = String(managerTg).trim();
  db.products = products;
  if (Array.isArray(orders)) db.orders = orders;
  saveDB(db);
  res.json({ success: true });
});

app.use((req, res) => {
  res.sendFile(ENTRY_HTML, err => {
    if (err) {
      res.status(404).send('HTML-файл магазина не найден рядом с server.js');
    }
  });
});

app.listen(PORT, () => {
  const db = loadDB();
  console.log(`Сервер магазина запущен: http://localhost:${PORT}`);
  console.log(`HTML-файл: ${path.basename(ENTRY_HTML)}`);
  console.log(`Вход в админку: http://localhost:${PORT}/#admin (логин: ${db.adminCreds.login}, пароль: ${db.adminCreds.password})`);
});
```[cite: 2, 3]

### 2. `index.html`

```html
<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>MORPH — Архивный и streetwear ресейл Казахстан</title>
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&family=Space+Grotesk:wght@700&family=Unbounded:wght@800;900&display=swap" rel="stylesheet">
  <style>
    * {
      box-sizing: border-box;
      -webkit-tap-highlight-color: transparent;
    }

    body {
      margin: 0;
      padding: 0;
      background-color: #DCDCD6;
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
      color: #0F0F10;
      display: flex;
      justify-content: center;
      min-height: 100vh;
    }

    svg { max-width: 100%; height: auto; }
    svg[width="12"] { width: 12px; height: 12px; }
    svg[width="13"] { width: 13px; height: 13px; }
    svg[width="15"] { width: 15px; height: 15px; }
    svg[width="16"] { width: 16px; height: 16px; }
    svg[width="17"] { width: 17px; height: 17px; }
    svg[width="18"] { width: 18px; height: 18px; }
    svg[width="19"] { width: 19px; height: 19px; }
    svg[width="20"] { width: 20px; height: 20px; }
    svg[width="21"] { width: 21px; height: 21px; }
    svg[width="24"] { width: 24px; height: 24px; }
    .hidden { display: none !important; }

    .app-shell {
      width: 100%;
      max-width: 430px;
      background-color: #F3F2EE;
      min-height: 100vh;
      position: relative;
      box-shadow: 0 0 48px rgba(15, 15, 16, 0.08);
      overflow-x: hidden;
      padding-bottom: 94px;
    }

    .no-scrollbar::-webkit-scrollbar {
      display: none;
    }

    .no-scrollbar {
      -ms-overflow-style: none;
      scrollbar-width: none;
    }

    .store-logo {
      font-family: 'Unbounded', 'Space Grotesk', sans-serif;
      font-weight: 900;
      letter-spacing: -0.04em;
      line-height: 1;
      user-select: none;
    }

    @keyframes cardFadeIn {
      from {
        opacity: 0;
        transform: translateY(10px) scale(0.98);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }

    .product-card-anim {
      animation: cardFadeIn 0.28s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }

    .sheet-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 15, 16, 0.52);
      backdrop-filter: blur(4px);
      z-index: 50;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.25s ease;
      display: flex;
      justify-content: center;
      align-items: flex-end;
    }

    .sheet-backdrop.active {
      opacity: 1;
      pointer-events: auto;
    }

    .sheet-panel {
      width: 100%;
      max-width: 430px;
      background: #F3F2EE;
      border-top-left-radius: 26px;
      border-top-right-radius: 26px;
      padding: 12px 16px 28px;
      transform: translateY(100%);
      transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
      max-height: 92vh;
      overflow-y: auto;
      overflow-x: hidden;
      box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.18);
    }

    .sheet-backdrop.active .sheet-panel {
      transform: translateY(0);
    }

    .full-screen-view {
      position: fixed;
      inset: 0;
      z-index: 55;
      background: #F3F2EE;
      display: flex;
      justify-content: center;
      overflow-y: auto;
      overflow-x: hidden;
      transform: translateX(100%);
      transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .full-screen-view.active {
      transform: translateX(0);
    }

    .full-screen-inner {
      width: 100%;
      max-width: 430px;
      min-height: 100vh;
      background: #F3F2EE;
    }

    .drawer-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 15, 16, 0.52);
      backdrop-filter: blur(4px);
      z-index: 60;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.25s ease;
      display: flex;
      justify-content: center;
    }

    .drawer-backdrop.active {
      opacity: 1;
      pointer-events: auto;
    }

    .drawer-container {
      width: 100%;
      max-width: 430px;
      position: relative;
      height: 100%;
      overflow: hidden;
    }

    .drawer-panel {
      position: absolute;
      top: 0;
      right: 0;
      width: 82%;
      max-width: 330px;
      height: 100%;
      background: #F3F2EE;
      padding: 20px 20px 32px;
      transform: translateX(100%);
      transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      box-shadow: -8px 0 30px rgba(0, 0, 0, 0.14);
    }

    .drawer-backdrop.active .drawer-panel {
      transform: translateX(0);
    }

    @keyframes heartPop {
      0% { transform: scale(1); }
      45% { transform: scale(1.3); }
      100% { transform: scale(1); }
    }

    .heart-pop {
      animation: heartPop 0.28s ease;
    }

    .toast-pill {
      position: fixed;
      top: 18px;
      left: 50%;
      transform: translate(-50%, -80px);
      background: #0F0F10;
      color: #C8F542;
      padding: 10px 18px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 700;
      z-index: 95;
      opacity: 0;
      transition: all 0.28s cubic-bezier(0.22, 1, 0.36, 1);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
      white-space: nowrap;
      pointer-events: none;
    }

    .toast-pill.show {
      transform: translate(-50%, 0);
      opacity: 1;
    }

    .floating-dock {
      position: fixed;
      bottom: 16px;
      left: 50%;
      transform: translateX(-50%);
      width: 100%;
      max-width: 430px;
      padding: 0 16px;
      z-index: 40;
      pointer-events: none;
      display: flex;
      justify-content: center;
    }

    .floating-dock > div {
      pointer-events: auto;
    }
  </style>
</head>
<body>

  <div class="app-shell" id="appShell">
    <div class="bg-[#0F0F10] text-[#C8F542] text-[10.5px] font-bold uppercase tracking-[0.12em] py-1.5 px-4 flex items-center justify-between">
      <span id="marqueeStoreName">MORPH ARCHIVE KZ</span>
      <span>•</span>
      <span>ОПЛАТА KASPI • ДОСТАВКА ПО РК</span>
    </div>

    <header class="sticky top-0 z-30 bg-[#F3F2EE]/95 backdrop-blur-md px-4 pt-3.5 pb-2.5 border-b border-[#E4E3DD]">
      <div class="flex items-center justify-between">
        <button onclick="handleLogoTap()" class="store-logo text-[23px] text-[#0F0F10] focus:outline-none text-left" aria-label="Логотип магазина">
          <span id="headerStoreName">MORPH</span>
        </button>

        <div class="flex items-center gap-2.5 text-[#0F0F10]">
          <button onclick="toggleSearchBar()" class="p-2 rounded-full bg-white border border-[#E4E3DD] hover:border-[#0F0F10] transition active:scale-95" aria-label="Поиск">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="7.5"></circle>
              <line x1="20.5" y1="20.5" x2="16.35" y2="16.35"></line>
            </svg>
          </button>

          <button onclick="openFavoritesSheet()" class="relative p-2 rounded-full bg-white border border-[#E4E3DD] hover:border-[#0F0F10] transition active:scale-95" aria-label="Избранное">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572"></path>
            </svg>
            <span id="favBadge" class="hidden absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#0F0F10] text-[#C8F542] text-[10px] font-extrabold flex items-center justify-center">0</span>
          </button>

          <button onclick="openCartScreen()" class="relative p-2 rounded-full bg-white border border-[#E4E3DD] hover:border-[#0F0F10] transition active:scale-95" aria-label="Корзина">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 7h14l-.8 12.2a2 2 0 0 1-2 1.8H7.8a2 2 0 0 1-2-1.8L5 7z"></path>
              <path d="M9 10.5a3 3 0 0 0 6 0"></path>
            </svg>
            <span id="cartBadge" class="hidden absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#0F0F10] text-[#C8F542] text-[10px] font-extrabold flex items-center justify-center">0</span>
          </button>

          <button onclick="openMenuDrawer()" class="p-2 rounded-full bg-white border border-[#E4E3DD] hover:border-[#0F0F10] transition active:scale-95" aria-label="Меню">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
              <line x1="4" y1="7" x2="20" y2="7"></line>
              <line x1="4" y1="12" x2="20" y2="12"></line>
              <line x1="4" y1="17" x2="20" y2="17"></line>
            </svg>
          </button>
        </div>
      </div>

      <div id="searchBarContainer" class="overflow-hidden transition-all duration-300 max-h-0 opacity-0">
        <div class="pt-3 pb-1 relative">
          <input
            type="text"
            id="searchInput"
            placeholder="Поиск по названию, бренду или городу..."
            oninput="handleSearch(this.value)"
            class="w-full bg-white border border-[#DCDCD5] text-[#0F0F10] placeholder-[#8A8A84] text-[14px] rounded-2xl pl-10 pr-9 py-2.5 focus:outline-none focus:border-[#0F0F10]"
          />
          <svg class="w-4 h-4 text-[#777772] absolute left-3.5 top-[24px]" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="7.5"></circle>
            <line x1="20.5" y1="20.5" x2="16.35" y2="16.35"></line>
          </svg>
          <button id="clearSearchBtn" onclick="clearSearch()" class="hidden absolute right-3 top-[22px] text-[#777772] hover:text-[#0F0F10] p-0.5">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      </div>
    </header>

    <main class="px-4 pt-3">
      <div class="bg-[#E5E4DE] p-1 rounded-[16px] grid grid-cols-2 gap-1 select-none" role="tablist">
        <button
          onclick="switchTab('in_stock')"
          id="tab-in_stock"
          class="tab-btn py-2.5 px-2 rounded-[13px] text-[12.5px] font-semibold transition-all duration-200 bg-[#0F0F10] text-[#C8F542] shadow-sm flex items-center justify-center gap-1.5"
        >
          <span>В наличии</span>
          <span class="opacity-80 text-[11px]" id="tab-count-in_stock">0</span>
        </button>

        <button
          onclick="switchTab('pre_order')"
          id="tab-pre_order"
          class="tab-btn py-2.5 px-2 rounded-[13px] text-[12.5px] font-semibold transition-all duration-200 text-[#222222] flex items-center justify-center gap-1.5"
        >
          <span>Под заказ</span>
          <span class="opacity-65 text-[11px]" id="tab-count-pre_order">0</span>
        </button>
      </div>

      <div class="flex items-center gap-2 overflow-x-auto no-scrollbar py-3.5 -mx-4 px-4">
        <button onclick="openFilterSheet('size')" id="filter-btn-size" class="shrink-0 bg-white border border-[#E2E1DB] text-[#0F0F10] text-[13px] font-medium px-3.5 py-2 rounded-full flex items-center gap-1.5 transition active:scale-95">
          <span id="filter-label-size">Размер</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>

        <button onclick="openFilterSheet('category')" id="filter-btn-category" class="shrink-0 bg-white border border-[#E2E1DB] text-[#0F0F10] text-[13px] font-medium px-3.5 py-2 rounded-full flex items-center gap-1.5 transition active:scale-95">
          <span id="filter-label-category">Вещь</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>

        <button onclick="openFilterSheet('city')" id="filter-btn-city" class="shrink-0 bg-white border border-[#E2E1DB] text-[#0F0F10] text-[13px] font-medium px-3.5 py-2 rounded-full flex items-center gap-1.5 transition active:scale-95">
          <span id="filter-label-city">Город</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>

        <button onclick="openFilterSheet('price')" id="filter-btn-price" class="shrink-0 bg-white border border-[#E2E1DB] text-[#0F0F10] text-[13px] font-medium px-3.5 py-2 rounded-full flex items-center gap-1.5 transition active:scale-95">
          <span id="filter-label-price">Цена (₸)</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>

        <button onclick="resetAllFilters()" id="resetFiltersPill" class="hidden shrink-0 bg-[#0F0F10] text-[#C8F542] text-[12.5px] font-semibold px-3 py-2 rounded-full items-center gap-1 transition active:scale-95">
          <span>Сброс</span>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>

      <div class="flex items-center justify-between pt-0.5 pb-3 text-[11px] font-bold tracking-[0.06em] uppercase text-[#6E6E68]">
        <div id="itemsCounterLabel">0 ВЕЩЕЙ</div>
        <button onclick="openSortSheet()" class="flex items-center gap-1 hover:text-[#0F0F10] transition">
          <span id="sortLabel">НОВЫЕ ДРОПЫ</span>
          <span id="sortArrow" class="text-[12px] leading-none">↓</span>
        </button>
      </div>

      <div id="productsGrid" class="grid grid-cols-2 gap-x-3 gap-y-4"></div>

      <div id="emptyState" class="hidden py-14 px-4 text-center bg-white rounded-[24px] border border-[#E4E3DD] mt-2">
        <div class="w-14 h-14 mx-auto mb-3.5 rounded-2xl bg-[#0F0F10] text-[#C8F542] flex items-center justify-center">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M20.38 3.46L16 2a4 4 0 01-8 0L3.62 3.46a2 2 0 00-1.34 2.23l.58 3.47a1 1 0 00.99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 002-2V10h2.15a1 1 0 00.99-.84l.58-3.47a2 2 0 00-1.34-2.23z"></path>
          </svg>
        </div>
        <p id="emptyStateTitle" class="text-[16px] font-extrabold text-[#0F0F10]">Витрина пока пуста</p>
        <p id="emptyStateDesc" class="text-[13px] text-[#757570] mt-1.5 max-w-[270px] mx-auto">
          Скоро здесь появятся новые вещи в наличии и под заказ.
        </p>
        <button id="emptyResetBtn" onclick="resetAllFilters()" class="hidden mt-4 bg-[#0F0F10] text-white text-[13px] font-semibold px-5 py-2.5 rounded-full">
          Сбросить фильтры
        </button>
      </div>
    </main>

    <div class="floating-dock">
      <div class="bg-[#0F0F10]/95 backdrop-blur-md text-white px-2.5 py-2 rounded-full shadow-[0_12px_30px_rgba(0,0,0,0.22)] flex items-center gap-1.5 border border-white/10">
        <button onclick="scrollToTop()" class="px-3.5 py-2 rounded-full text-[12px] font-semibold bg-white/10 hover:bg-white/15 transition">
          Витрина
        </button>
        <button onclick="openFavoritesSheet()" class="px-3.5 py-2 rounded-full text-[12px] font-semibold hover:bg-white/10 transition flex items-center gap-1.5">
          <span>Избранное</span>
          <span id="dockFavCount" class="text-[#C8F542]">0</span>
        </button>
        <button onclick="openCartScreen()" class="px-4 py-2 rounded-full text-[12px] font-extrabold bg-[#C8F542] text-[#0F0F10] hover:brightness-95 transition flex items-center gap-1.5">
          <span>Корзина</span>
          <span id="dockCartCount">0</span>
        </button>
      </div>
    </div>
  </div>

  <div id="cartScreen" class="full-screen-view">
    <div class="full-screen-inner px-4 pt-4 pb-10">
      <div class="flex items-center gap-3 mb-5">
        <button onclick="closeCartScreen()" class="w-10 h-10 rounded-full bg-white border border-[#E2E1DB] flex items-center justify-center text-[#0F0F10] active:scale-95 transition" aria-label="Назад">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>
        <div>
          <h1 class="store-logo text-[22px] text-[#0F0F10] leading-none">Корзина</h1>
          <div id="cartScreenCountLabel" class="text-[11px] font-bold uppercase tracking-[0.06em] text-[#757570] mt-1">0 ВЕЩЕЙ</div>
        </div>
      </div>
      <div id="cartScreenBody"></div>
    </div>
  </div>

  <div id="orderSuccessScreen" class="full-screen-view">
    <div class="full-screen-inner px-4 pt-6 pb-10 flex flex-col justify-between min-h-screen">
      <div id="orderSuccessContent"></div>
    </div>
  </div>

  <div id="adminLoginSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'adminLoginSheet')">
    <div class="sheet-panel">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-4"></div>
      <div class="flex items-center gap-3 mb-4">
        <div class="w-11 h-11 rounded-2xl bg-[#0F0F10] text-[#C8F542] flex items-center justify-center shrink-0">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
          </svg>
        </div>
        <div>
          <h3 class="text-[18px] font-extrabold text-[#0F0F10]">Вход для администратора</h3>
          <p class="text-[12px] text-[#757570]">Доступ только для владельца магазина</p>
        </div>
      </div>

      <form onsubmit="submitAdminLogin(event)" class="space-y-3">
        <div>
          <label class="block text-[11.5px] font-bold uppercase tracking-wider text-[#6E6E68] mb-1">Логин</label>
          <input type="text" id="adminLoginInput" required autocomplete="username" placeholder="Введите логин" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-4 py-3 text-[14px] focus:outline-none focus:border-[#0F0F10]" />
        </div>
        <div>
          <label class="block text-[11.5px] font-bold uppercase tracking-wider text-[#6E6E68] mb-1">Пароль</label>
          <input type="password" id="adminPasswordInput" required autocomplete="current-password" placeholder="Введите пароль" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-4 py-3 text-[14px] focus:outline-none focus:border-[#0F0F10]" />
        </div>
        <div id="adminLoginError" class="hidden text-[12.5px] font-semibold text-red-600 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
          Неверный логин или пароль
        </div>
        <button type="submit" class="w-full bg-[#0F0F10] text-[#C8F542] font-extrabold text-[14px] py-3.5 rounded-2xl active:scale-[0.99] transition">
          Войти в админ-панель
        </button>
      </form>
    </div>
  </div>

  <div id="adminSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'adminSheet')">
    <div class="sheet-panel !max-h-[93vh]">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-3"></div>
      <div class="flex items-center justify-between mb-4">
        <div>
          <span class="text-[10.5px] font-extrabold uppercase tracking-[0.1em] bg-[#C8F542] text-[#0F0F10] px-2 py-0.5 rounded-md">ADMIN PANEL KZ</span>
          <h3 class="text-[19px] font-extrabold text-[#0F0F10] mt-1">Управление магазином</h3>
        </div>
        <div class="flex items-center gap-1.5">
          <button onclick="logoutAdmin()" class="px-3 py-1.5 rounded-full bg-red-50 text-red-600 text-[12px] font-bold hover:bg-red-100">Выйти</button>
          <button onclick="closeSheet('adminSheet')" class="w-9 h-9 rounded-full bg-[#E5E4DE] flex items-center justify-center text-[#0F0F10]">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
      </div>

      <div class="grid grid-cols-4 gap-1 bg-[#E5E4DE] p-1 rounded-2xl mb-4 text-[11.5px] font-bold">
        <button onclick="switchAdminSubTab('add')" id="admin-subtab-add" class="py-2 rounded-xl bg-[#0F0F10] text-[#C8F542] transition">+ Вещь</button>
        <button onclick="switchAdminSubTab('list')" id="admin-subtab-list" class="py-2 rounded-xl text-[#222222] transition">Товары (<span id="adminTotalProductsCount">0</span>)</button>
        <button onclick="switchAdminSubTab('orders')" id="admin-subtab-orders" class="py-2 rounded-xl text-[#222222] transition">Заказы (<span id="adminTotalOrdersCount">0</span>)</button>
        <button onclick="switchAdminSubTab('settings')" id="admin-subtab-settings" class="py-2 rounded-xl text-[#222222] transition">Настройки</button>
      </div>

      <form id="adminAddProductForm" onsubmit="handleAdminAddProduct(event)" class="flex flex-col gap-3.5 w-full">
        <div class="w-full">
          <label class="block text-[12px] font-bold text-[#0F0F10] mb-1.5">Фото вещи *</label>
          <div class="grid grid-cols-2 gap-2.5 w-full">
            <label class="cursor-pointer bg-white border-2 border-dashed border-[#C8C7C0] hover:border-[#0F0F10] rounded-2xl p-3 flex flex-col items-center justify-center text-center min-h-[116px] transition">
              <input type="file" id="adminPhotoFile" accept="image/*" onchange="handlePhotoUpload(event)" class="hidden" />
              <div id="photoUploadPlaceholder" class="flex flex-col items-center">
                <div class="w-9 h-9 rounded-full bg-[#F3F2EE] flex items-center justify-center mb-1.5">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="3" y="3" width="18" height="18" rx="3"></rect>
                    <circle cx="8.5" cy="8.5" r="1.5"></circle>
                    <polyline points="21 15 16 10 5 21"></polyline>
                  </svg>
                </div>
                <span class="text-[12px] font-bold text-[#0F0F10]">Загрузить фото</span>
                <span class="text-[10.5px] text-[#757570] mt-0.5">С телефона или ПК</span>
              </div>
              <img id="adminPhotoPreview" src="" alt="Превью" class="hidden w-full h-24 object-cover rounded-xl" />
            </label>

            <div class="flex flex-col justify-between bg-white border border-[#E2E1DB] rounded-2xl p-3 min-w-0">
              <span class="text-[11px] font-semibold text-[#757570]">Или вставьте URL фото:</span>
              <input type="url" id="adminPhotoUrl" placeholder="https://..." oninput="handlePhotoUrlInput(this.value)" class="w-full bg-[#F3F2EE] rounded-xl px-2.5 py-2 text-[12px] focus:outline-none focus:ring-1 focus:ring-[#0F0F10] mt-1.5" />
              <button type="button" onclick="clearAdminPhoto()" class="text-[11px] text-[#757570] hover:text-red-600 text-left mt-1.5">Очистить фото</button>
            </div>
          </div>
        </div>

        <div class="w-full">
          <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Название вещи *</label>
          <input type="text" id="adminTitle" required placeholder="Например: Zip-Hoodie Camo / Кроссовки Forum" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3.5 py-3 text-[14px] focus:outline-none focus:border-[#0F0F10]" />
        </div>

        <div class="grid grid-cols-2 gap-2.5 w-full">
          <div class="min-w-0">
            <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Бренд / Тег</label>
            <input type="text" id="adminBrand" placeholder="DEVIL NUT / NIKE" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3.5 py-2.5 text-[13.5px] focus:outline-none focus:border-[#0F0F10]" />
          </div>
          <div class="min-w-0">
            <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Раздел</label>
            <select id="adminTab" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3 py-2.5 text-[13.5px] focus:outline-none focus:border-[#0F0F10]">
              <option value="in_stock">В наличии</option>
              <option value="pre_order">Под заказ</option>
            </select>
          </div>
        </div>

        <div class="w-full">
          <div class="flex items-center justify-between mb-1.5">
            <label class="text-[12px] font-bold text-[#0F0F10]">Размеры в наличии *</label>
            <span id="selectedSizesHint" class="text-[11px] font-semibold text-[#757570]">Выберите размеры</span>
          </div>
          <div class="flex flex-wrap gap-1.5 mb-2" id="adminSizePills">
            <button type="button" onclick="toggleAdminSize('XS', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">XS</button>
            <button type="button" onclick="toggleAdminSize('S', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">S</button>
            <button type="button" onclick="toggleAdminSize('M', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">M</button>
            <button type="button" onclick="toggleAdminSize('L', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">L</button>
            <button type="button" onclick="toggleAdminSize('XL', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">XL</button>
            <button type="button" onclick="toggleAdminSize('XXL', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">XXL</button>
            <button type="button" onclick="toggleAdminSize('38', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">38</button>
            <button type="button" onclick="toggleAdminSize('39', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">39</button>
            <button type="button" onclick="toggleAdminSize('40', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">40</button>
            <button type="button" onclick="toggleAdminSize('41', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">41</button>
            <button type="button" onclick="toggleAdminSize('42', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">42</button>
            <button type="button" onclick="toggleAdminSize('43', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">43</button>
            <button type="button" onclick="toggleAdminSize('44', this)" class="size-pill px-3 py-1.5 rounded-xl bg-white border border-[#DCDCD5] text-[12.5px] font-bold">44</button>
          </div>
          <div class="flex items-center gap-2 w-full">
            <input type="text" id="adminCustomSize" placeholder="Свой размер (напр. 42.5 или OS)" class="flex-1 min-w-0 bg-white border border-[#DCDCD5] rounded-xl px-3 py-2 text-[12.5px] focus:outline-none focus:border-[#0F0F10]" />
            <button type="button" onclick="addCustomAdminSize()" class="shrink-0 bg-[#0F0F10] text-white text-[12px] font-semibold px-3.5 py-2 rounded-xl whitespace-nowrap">+ Размер</button>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2.5 w-full">
          <div class="min-w-0">
            <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Цена (₸) *</label>
            <input type="number" id="adminPrice" required min="1" placeholder="25000" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3.5 py-2.5 text-[14px] font-bold focus:outline-none focus:border-[#0F0F10]" />
          </div>
          <div class="min-w-0">
            <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Старая цена (₸)</label>
            <input type="number" id="adminOldPrice" min="0" placeholder="32000" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3.5 py-2.5 text-[14px] focus:outline-none focus:border-[#0F0F10]" />
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2.5 w-full">
          <div class="min-w-0">
            <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Город (Казахстан)</label>
            <select id="adminCity" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3 py-2.5 text-[13.5px] focus:outline-none focus:border-[#0F0F10]">
              <option value="АЛМ">АЛМ (Алматы)</option>
              <option value="АСТ">АСТ (Астана)</option>
              <option value="ШЫМ">ШЫМ (Шымкент)</option>
              <option value="ЭКБ">ЭКБ (Экибастуз)</option>
              <option value="ПВЛ">ПВЛ (Павлодар)</option>
              <option value="КРГ">КРГ (Караганда)</option>
            </select>
          </div>
          <div class="min-w-0">
            <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Категория</label>
            <select id="adminCategory" class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3 py-2.5 text-[13.5px] focus:outline-none focus:border-[#0F0F10]">
              <option value="Худи и зипки">Худи и зипки</option>
              <option value="Куртки">Куртки</option>
              <option value="Обувь">Обувь</option>
              <option value="Штаны и джинсы">Штаны и джинсы</option>
              <option value="Футболки и лонги">Футболки и лонги</option>
              <option value="Аксессуары">Аксессуары</option>
            </select>
          </div>
        </div>

        <div class="w-full">
          <label class="block text-[12px] font-bold text-[#0F0F10] mb-1">Описание / Замеры (необязательно)</label>
          <textarea id="adminDesc" rows="2" placeholder="Состояние 9.5/10, длина 70 см, ширина 60 см..." class="w-full bg-white border border-[#DCDCD5] rounded-2xl px-3.5 py-2.5 text-[13px] focus:outline-none focus:border-[#0F0F10]"></textarea>
        </div>

        <button type="submit" class="w-full bg-[#0F0F10] text-[#C8F542] font-extrabold text-[14.5px] py-3.5 rounded-2xl active:scale-[0.99] transition shadow-md mt-1">
          Опубликовать вещь в каталог
        </button>
      </form>

      <div id="adminProductsListTab" class="hidden space-y-2.5">
        <div id="adminProductsListContainer" class="space-y-2.5 max-h-[58vh] overflow-y-auto pr-0.5"></div>
      </div>

      <div id="adminOrdersListTab" class="hidden space-y-2.5">
        <div id="adminOrdersListContainer" class="space-y-2.5 max-h-[58vh] overflow-y-auto pr-0.5"></div>
      </div>

      <div id="adminSettingsTab" class="hidden space-y-3.5">
        <div class="bg-white border border-[#E2E1DB] rounded-2xl p-3.5">
          <label class="block text-[11px] font-extrabold uppercase tracking-wider text-[#6E6E68] mb-1.5">Название магазина</label>
          <div class="flex items-center gap-2">
            <input type="text" id="adminStoreNameInput" maxlength="22" placeholder="Например: MORPH или QAZAQ DROP" class="flex-1 min-w-0 bg-[#F3F2EE] border border-[#DCDCD5] rounded-xl px-3 py-2.5 text-[14px] font-extrabold uppercase text-[#0F0F10] focus:outline-none focus:border-[#0F0F10]" />
            <button type="button" onclick="saveStoreNameFromAdmin()" class="shrink-0 bg-[#0F0F10] text-[#C8F542] text-[12px] font-bold px-3.5 py-2.5 rounded-xl">Сохранить</button>
          </div>
        </div>

        <div class="bg-white border border-[#E2E1DB] rounded-2xl p-3.5">
          <label class="block text-[11px] font-extrabold uppercase tracking-wider text-[#6E6E68] mb-1.5">Telegram менеджера (для заявок)</label>
          <div class="flex items-center gap-2">
            <input type="text" id="adminManagerTgInput" placeholder="@morph_admin" class="flex-1 min-w-0 bg-[#F3F2EE] border border-[#DCDCD5] rounded-xl px-3 py-2.5 text-[14px] font-semibold text-[#0F0F10] focus:outline-none focus:border-[#0F0F10]" />
            <button type="button" onclick="saveManagerTgFromAdmin()" class="shrink-0 bg-[#0F0F10] text-[#C8F542] text-[12px] font-bold px-3.5 py-2.5 rounded-xl">Сохранить</button>
          </div>
        </div>

        <div class="bg-white border border-[#E2E1DB] rounded-2xl p-3.5 space-y-2.5">
          <div class="text-[11px] font-extrabold uppercase tracking-wider text-[#6E6E68]">Резервная копия базы (JSON)</div>
          <div class="grid grid-cols-2 gap-2">
            <button type="button" onclick="exportDatabaseJson()" class="bg-[#F3F2EE] border border-[#DCDCD5] text-[#0F0F10] text-[12px] font-bold py-2.5 rounded-xl">Скачать базу</button>
            <label class="cursor-pointer bg-[#F3F2EE] border border-[#DCDCD5] text-[#0F0F10] text-[12px] font-bold py-2.5 rounded-xl text-center">
              Загрузить базу
              <input type="file" accept=".json,application/json" onchange="importDatabaseJson(event)" class="hidden" />
            </label>
          </div>
        </div>

        <div class="bg-white border border-[#E2E1DB] rounded-2xl p-3.5 space-y-2.5">
          <div class="text-[11px] font-extrabold uppercase tracking-wider text-[#6E6E68]">Смена логина и пароля админа</div>
          <input type="text" id="adminNewLoginInput" placeholder="Новый логин" class="w-full bg-[#F3F2EE] border border-[#DCDCD5] rounded-xl px-3 py-2.5 text-[13.5px] focus:outline-none focus:border-[#0F0F10]" />
          <input type="password" id="adminNewPassInput" placeholder="Новый пароль (минимум 3 символа)" class="w-full bg-[#F3F2EE] border border-[#DCDCD5] rounded-xl px-3 py-2.5 text-[13.5px] focus:outline-none focus:border-[#0F0F10]" />
          <button type="button" onclick="saveNewAdminCredentials()" class="w-full bg-[#0F0F10] text-[#C8F542] text-[13px] font-bold py-2.5 rounded-xl">Обновить логин и пароль</button>
        </div>
      </div>
    </div>
  </div>

  <div id="filterSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'filterSheet')">
    <div class="sheet-panel">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-4"></div>
      <div class="flex items-center justify-between mb-4">
        <h3 id="filterSheetTitle" class="text-[17px] font-extrabold text-[#0F0F10]">Фильтр</h3>
        <button onclick="clearCurrentFilter()" class="text-[13px] font-semibold text-[#757570] hover:text-[#0F0F10]">Сбросить</button>
      </div>
      <div id="filterSheetOptions" class="space-y-2 mb-5"></div>
      <button onclick="closeSheet('filterSheet')" class="w-full bg-[#0F0F10] text-[#C8F542] font-bold text-[14px] py-3.5 rounded-2xl">Применить</button>
    </div>
  </div>

  <div id="sortSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'sortSheet')">
    <div class="sheet-panel">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-4"></div>
      <h3 class="text-[17px] font-extrabold text-[#0F0F10] mb-3">Сортировка</h3>
      <div class="space-y-1.5" id="sortOptionsList"></div>
    </div>
  </div>

  <div id="productDetailSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'productDetailSheet')">
    <div class="sheet-panel !pt-3">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-3"></div>
      <div id="productDetailContent"></div>
    </div>
  </div>

  <div id="favoritesSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'favoritesSheet')">
    <div class="sheet-panel">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-4"></div>
      <div class="flex items-center justify-between mb-4">
        <h3 class="text-[18px] font-extrabold text-[#0F0F10]">Избранное</h3>
        <span id="favSheetCount" class="text-[13px] text-[#757570]">0 вещей</span>
      </div>
      <div id="favoritesList" class="space-y-3 max-h-[60vh] overflow-y-auto pr-0.5"></div>
    </div>
  </div>

  <div id="menuDrawer" class="drawer-backdrop" onclick="closeDrawerOnBackdrop(event)">
    <div class="drawer-container">
      <div class="drawer-panel">
        <div>
          <div class="flex items-center justify-between mb-7">
            <span id="drawerStoreName" class="store-logo text-[21px] text-[#0F0F10]">MORPH</span>
            <button onclick="closeMenuDrawer()" class="p-2 rounded-full bg-[#E5E4DE] text-[#0F0F10]">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>

          <nav class="space-y-2">
            <button onclick="showInfoModal('about')" class="w-full text-left px-3.5 py-3 rounded-2xl hover:bg-[#E5E4DE] font-semibold text-[14.5px] flex items-center justify-between transition">
              <span>О магазине</span>
              <span class="text-[#8E8E89]">→</span>
            </button>
            <button onclick="showInfoModal('delivery')" class="w-full text-left px-3.5 py-3 rounded-2xl hover:bg-[#E5E4DE] font-semibold text-[14.5px] flex items-center justify-between transition">
              <span>Доставка по Казахстану и Kaspi</span>
              <span class="text-[#8E8E89]">→</span>
            </button>
            <button onclick="showInfoModal('legit')" class="w-full text-left px-3.5 py-3 rounded-2xl hover:bg-[#E5E4DE] font-semibold text-[14.5px] flex items-center justify-between transition">
              <span>Гарантия оригинала</span>
              <span class="text-[#8E8E89]">→</span>
            </button>
          </nav>
        </div>

        <div class="bg-[#0F0F10] text-white rounded-2xl p-4">
          <div class="text-[11px] font-bold uppercase tracking-wider text-[#C8F542] mb-1">Казахстан • KZ</div>
          <div id="drawerBotName" class="text-[13.5px] font-bold">MORPH Store KZ</div>
          <div class="text-[12px] text-white/70 mt-1">Отправка Казпочтой, СДЭК, Яндекс Доставкой и InDrive по всему РК.</div>
        </div>
      </div>
    </div>
  </div>

  <div id="infoSheet" class="sheet-backdrop" onclick="closeSheetOnBackdrop(event, 'infoSheet')">
    <div class="sheet-panel">
      <div class="w-10 h-1 bg-[#D2D1CB] rounded-full mx-auto mb-4"></div>
      <div id="infoSheetContent"></div>
    </div>
  </div>

  <div id="toastPill" class="toast-pill">Готово</div>

  <script>
    function safeJsonParse(raw, fallback) {
      try {
        const parsed = JSON.parse(raw);
        return parsed ?? fallback;
      } catch (e) {
        return fallback;
      }
    }

    const STORAGE_KEYS = {
      FAVORITES: 'morph_kz_favorites_v2',
      CART: 'morph_kz_cart_v2',
      ADMIN_SESSION: 'morph_kz_admin_session_v2'
    };

    const rawFavs = safeJsonParse(localStorage.getItem(STORAGE_KEYS.FAVORITES) || '[]', []);
    const rawCart = safeJsonParse(localStorage.getItem(STORAGE_KEYS.CART) || '[]', []);

    const state = {
      storeName: 'MORPH',
      managerTg: '@morph_admin',
      isAdminAuthenticated: sessionStorage.getItem(STORAGE_KEYS.ADMIN_SESSION) === 'true',
      products: [],
      orders: [],
      activeTab: 'in_stock',
      searchQuery: '',
      filters: { size: null, category: null, city: null, price: null },
      activeFilterType: null,
      sortBy: 'newest',
      favorites: new Set(Array.isArray(rawFavs) ? rawFavs : []),
      cart: Array.isArray(rawCart) ? rawCart : [],
      selectedDetailSize: null,
      buyerTelegram: '',
      adminForm: {
        photoData: '',
        selectedSizes: []
      }
    };

    function initTelegramUser() {
      try {
        if (window.Telegram && window.Telegram.WebApp) {
          const tg = window.Telegram.WebApp;
          tg.ready();
          tg.expand();
          const user = tg.initDataUnsafe && tg.initDataUnsafe.user;
          if (user && user.username) {
            state.buyerTelegram = '@' + user.username;
          } else if (user && user.first_name) {
            state.buyerTelegram = user.first_name;
          }
        }
      } catch (e) {}
    }

    async function syncFromServer() {
      try {
        const res = await fetch('/api/state?_=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) return;
        const data = await res.json();
        if (data.storeName) {
          state.storeName = data.storeName;
        }
        if (data.managerTg) {
          state.managerTg = data.managerTg;
        }
        if (Array.isArray(data.products)) {
          state.products = data.products;
        }
        if (Array.isArray(data.orders)) {
          state.orders = data.orders;
        }
        applyStoreBranding();
        renderProducts();
        if (state.isAdminAuthenticated) {
          renderAdminProductsList();
          renderAdminOrdersList();
        }
      } catch (e) {}
    }

    async function saveProductsToServer() {
      try {
        const res = await fetch('/api/products', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ products: state.products })
        });
        if (!res.ok) {
          showToast('Ошибка сохранения товаров на сервере');
        }
      } catch (e) {
        showToast('Нет связи с сервером');
      }
    }

    function saveFavoritesToStorage() {
      localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify([...state.favorites]));
    }

    function saveCartToStorage() {
      localStorage.setItem(STORAGE_KEYS.CART, JSON.stringify(state.cart));
    }

    function applyStoreBranding() {
      const name = (state.storeName || 'MORPH').trim().toUpperCase();
      document.title = `${name} — Ресейл и одежда Казахстан`;

      const headerEl = document.getElementById('headerStoreName');
      const marqueeEl = document.getElementById('marqueeStoreName');
      const drawerEl = document.getElementById('drawerStoreName');
      const drawerBotEl = document.getElementById('drawerBotName');
      const adminInput = document.getElementById('adminStoreNameInput');
      const managerInput = document.getElementById('adminManagerTgInput');

      if (headerEl) headerEl.textContent = name;
      if (marqueeEl) marqueeEl.textContent = `${name} KZ`;
      if (drawerEl) drawerEl.textContent = name;
      if (drawerBotEl) drawerBotEl.textContent = `${name} • Казахстан`;
      if (adminInput) adminInput.value = name;
      if (managerInput) managerInput.value = state.managerTg;
    }

    let logoTapCount = 0;
    let logoTapTimer = null;

    function handleLogoTap() {
      logoTapCount++;
      clearTimeout(logoTapTimer);
      logoTapTimer = setTimeout(() => {
        logoTapCount = 0;
      }, 1500);

      if (logoTapCount >= 5) {
        logoTapCount = 0;
        openAdminEntry();
      } else {
        scrollToTop();
      }
    }

    function openAdminEntry() {
      if (state.isAdminAuthenticated) {
        openAdminSheet();
      } else {
        document.getElementById('adminLoginError').classList.add('hidden');
        document.getElementById('adminLoginInput').value = '';
        document.getElementById('adminPasswordInput').value = '';
        openSheet('adminLoginSheet');
      }
    }

    async function submitAdminLogin(e) {
      e.preventDefault();
      const login = document.getElementById('adminLoginInput').value.trim();
      const password = document.getElementById('adminPasswordInput').value;
      const errorEl = document.getElementById('adminLoginError');

      let isValid = false;
      try {
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ login, password })
        });
        const ct = res.headers.get('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json();
          isValid = Boolean(data.success);
        }
      } catch (err) {
        isValid = false;
      }

      if (isValid) {
        state.isAdminAuthenticated = true;
        sessionStorage.setItem(STORAGE_KEYS.ADMIN_SESSION, 'true');
        closeSheet('adminLoginSheet');
        await syncFromServer();
        openAdminSheet();
        showToast('Добро пожаловать в админку');
      } else {
        errorEl.classList.remove('hidden');
      }
    }

    function logoutAdmin() {
      state.isAdminAuthenticated = false;
      sessionStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION);
      closeSheet('adminSheet');
      showToast('Вы вышли из админки');
    }

    async function saveNewAdminCredentials() {
      const newLogin = document.getElementById('adminNewLoginInput').value.trim();
      const newPass = document.getElementById('adminNewPassInput').value.trim();

      if (!newLogin || newPass.length < 3) {
        showToast('Укажите логин и пароль (от 3 символов)');
        return;
      }

      try {
        const res = await fetch('/api/admin/credentials', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ login: newLogin, password: newPass })
        });
        if (res.ok) {
          document.getElementById('adminNewLoginInput').value = '';
          document.getElementById('adminNewPassInput').value = '';
          showToast('Логин и пароль обновлены на сервере');
        } else {
          showToast('Ошибка обновления данных');
        }
      } catch (e) {
        showToast('Нет связи с сервером');
      }
    }

    async function saveStoreNameFromAdmin() {
      const input = document.getElementById('adminStoreNameInput');
      const val = input.value.trim();
      if (!val) {
        showToast('Введите название магазина');
        return;
      }
      const nextName = val.toUpperCase();
      try {
        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ storeName: nextName, managerTg: state.managerTg })
        });
        if (res.ok) {
          state.storeName = nextName;
          applyStoreBranding();
          showToast(`Название сохранено: ${state.storeName}`);
        } else {
          showToast('Ошибка сохранения на сервере');
        }
      } catch (e) {
        showToast('Нет связи с сервером');
      }
    }

    async function saveManagerTgFromAdmin() {
      const input = document.getElementById('adminManagerTgInput');
      let val = input.value.trim();
      if (!val) {
        showToast('Введите @username менеджера');
        return;
      }
      if (!val.startsWith('@')) val = '@' + val;
      try {
        const res = await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ storeName: state.storeName, managerTg: val })
        });
        if (res.ok) {
          state.managerTg = val;
          applyStoreBranding();
          showToast(`Менеджер сохранён: ${state.managerTg}`);
        } else {
          showToast('Ошибка сохранения на сервере');
        }
      } catch (e) {
        showToast('Нет связи с сервером');
      }
    }

    function exportDatabaseJson() {
      const payload = {
        storeName: state.storeName,
        managerTg: state.managerTg,
        products: state.products,
        orders: state.orders
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${state.storeName.toLowerCase()}_database.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Файл базы скачан');
    }

    function importDatabaseJson(event) {
      const file = event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async function (e) {
        const parsed = safeJsonParse(e.target.result, null);
        if (!parsed || !Array.isArray(parsed.products)) {
          showToast('Неверный формат JSON-файла');
          return;
        }
        try {
          const res = await fetch('/api/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(parsed)
          });
          if (res.ok) {
            await syncFromServer();
            showToast('База загружена на сервер');
          } else {
            showToast('Ошибка загрузки на сервер');
          }
        } catch (err) {
          showToast('Нет связи с сервером');
        }
      };
      reader.readAsText(file);
      event.target.value = '';
    }

    function formatPrice(num) {
      return Number(num || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
    }

    function getRussianNoun(number, one, two, five) {
      let n = Math.abs(number) % 100;
      if (n >= 5 && n <= 20) return five;
      n %= 10;
      if (n === 1) return one;
      if (n >= 2 && n <= 4) return two;
      return five;
    }

    function getFilteredProducts() {
      let list = state.products.filter(item => item && item.tab === state.activeTab);

      if (state.searchQuery.trim() !== '') {
        const q = state.searchQuery.toLowerCase().trim();
        list = list.filter(
          item =>
            (item.brand && String(item.brand).toLowerCase().includes(q)) ||
            (item.title && String(item.title).toLowerCase().includes(q)) ||
            (item.city && String(item.city).toLowerCase().includes(q)) ||
            (item.category && String(item.category).toLowerCase().includes(q))
        );
      }

      if (state.filters.size) {
        list = list.filter(item => Array.isArray(item.sizes) && item.sizes.includes(state.filters.size));
      }
      if (state.filters.category) {
        list = list.filter(item => item.category === state.filters.category);
      }
      if (state.filters.city) {
        list = list.filter(item => item.city === state.filters.city);
      }
      if (state.filters.price) {
        const { min, max } = state.filters.price;
        list = list.filter(item => Number(item.price) >= min && Number(item.price) <= max);
      }

      if (state.sortBy === 'price_asc') {
        list = [...list].sort((a, b) => Number(a.price) - Number(b.price));
      } else if (state.sortBy === 'price_desc') {
        list = [...list].sort((a, b) => Number(b.price) - Number(a.price));
      } else {
        list = [...list].sort((a, b) => Number(b.id) - Number(a.id));
      }

      return list;
    }

    function hasActiveFilters() {
      return Boolean(
        state.filters.size ||
        state.filters.category ||
        state.filters.city ||
        state.filters.price ||
        state.searchQuery.trim() !== ''
      );
    }

    function updateTabCounts() {
      const counts = { in_stock: 0, pre_order: 0 };
      state.products.forEach(p => {
        if (p && counts[p.tab] !== undefined) counts[p.tab]++;
      });
      document.getElementById('tab-count-in_stock').textContent = counts.in_stock;
      document.getElementById('tab-count-pre_order').textContent = counts.pre_order;
      document.getElementById('adminTotalProductsCount').textContent = state.products.length;
      document.getElementById('adminTotalOrdersCount').textContent = state.orders.length;
    }

    function renderProducts() {
      updateTabCounts();
      const grid = document.getElementById('productsGrid');
      const emptyState = document.getElementById('emptyState');
      const counterLabel = document.getElementById('itemsCounterLabel');
      const resetPill = document.getElementById('resetFiltersPill');

      const items = getFilteredProducts();
      const word = getRussianNoun(items.length, 'ВЕЩЬ', 'ВЕЩИ', 'ВЕЩЕЙ');
      counterLabel.textContent = `${items.length} ${word}`;

      if (hasActiveFilters()) {
        resetPill.classList.remove('hidden');
        resetPill.classList.add('inline-flex');
      } else {
        resetPill.classList.add('hidden');
        resetPill.classList.remove('inline-flex');
      }

      updateFilterButtonsUI();

      if (items.length === 0) {
        grid.innerHTML = '';
        emptyState.classList.remove('hidden');

        const titleEl = document.getElementById('emptyStateTitle');
        const descEl = document.getElementById('emptyStateDesc');
        const resetBtn = document.getElementById('emptyResetBtn');

        if (hasActiveFilters()) {
          titleEl.textContent = 'Ничего не найдено';
          descEl.textContent = 'Попробуйте изменить параметры фильтра или поисковый запрос.';
          resetBtn.classList.remove('hidden');
        } else {
          titleEl.textContent = 'В этом разделе пока пуста';
          descEl.textContent = 'Скоро здесь появятся новые вещи в наличии и под заказ.';
          resetBtn.classList.add('hidden');
        }
        return;
      }

      emptyState.classList.add('hidden');

      grid.innerHTML = items
        .map((item, idx) => {
          const isFav = state.favorites.has(item.id);
          const sizesText = Array.isArray(item.sizes) ? item.sizes.join(' • ') : item.size || 'OS';

          return `
            <article
              onclick="openProductDetail(${item.id})"
              style="animation-delay: ${idx * 35}ms"
              class="product-card-anim cursor-pointer group select-none bg-white p-2 rounded-[20px] border border-[#E4E3DD] hover:border-[#0F0F10] transition-colors"
            >
              <div class="relative aspect-[1/1.05] w-full rounded-[14px] overflow-hidden bg-[#E7E6E0] mb-2.5">
                <img
                  src="${item.image}"
                  alt="${item.title}"
                  class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                  loading="lazy"
                />

                <div class="absolute top-2 left-2 bg-[#0F0F10]/85 backdrop-blur-sm text-white text-[9.5px] font-extrabold tracking-wider px-2 py-[3px] rounded-[7px]">
                  ${item.city || 'KZ'}
                </div>

                <button
                  onclick="toggleFavorite(event, ${item.id})"
                  aria-label="В избранное"
                  class="absolute top-2 right-2 w-7 h-7 rounded-full bg-white/90 backdrop-blur-sm flex items-center justify-center transition active:scale-90 shadow-sm"
                >
                  <svg
                    id="heart-icon-${item.id}"
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="${isFav ? '#FF3B30' : 'none'}"
                    stroke="${isFav ? '#FF3B30' : '#0F0F10'}"
                    stroke-width="2"
                  >
                    <path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572"></path>
                  </svg>
                </button>

                <div class="absolute bottom-2 left-2 right-2 flex">
                  <span class="bg-[#C8F542] text-[#0F0F10] text-[10px] font-extrabold px-2.5 py-[3px] rounded-full truncate max-w-full shadow-sm">
                    ${sizesText}
                  </span>
                </div>
              </div>

              <div class="px-1 pb-0.5">
                <div class="text-[10px] font-extrabold tracking-[0.06em] uppercase text-[#757570] leading-tight truncate">
                  ${item.brand || state.storeName}
                </div>
                <div class="text-[13.5px] font-semibold text-[#0F0F10] mt-0.5 leading-snug truncate">
                  ${item.title}
                </div>
                <div class="flex items-baseline gap-1.5 mt-1.5">
                  <span class="text-[14.5px] font-black text-[#0F0F10] tracking-tight">
                    ${formatPrice(item.price)}
                  </span>
                  ${
                    item.oldPrice && item.oldPrice > item.price
                      ? `<span class="text-[11px] font-medium text-[#8E8E89] line-through">${formatPrice(item.oldPrice)}</span>`
                      : ''
                  }
                </div>
              </div>
            </article>
          `;
        })
        .join('');
    }

    function updateFilterButtonsUI() {
      const mapping = [
        { key: 'size', defaultText: 'Размер', value: state.filters.size },
        { key: 'category', defaultText: 'Вещь', value: state.filters.category },
        { key: 'city', defaultText: 'Город', value: state.filters.city },
        { key: 'price', defaultText: 'Цена (₸)', value: state.filters.price ? state.filters.price.label : null }
      ];

      mapping.forEach(({ key, defaultText, value }) => {
        const btn = document.getElementById(`filter-btn-${key}`);
        const label = document.getElementById(`filter-label-${key}`);
        if (value) {
          label.textContent = value;
          btn.classList.remove('bg-white', 'text-[#0F0F10]', 'border-[#E2E1DB]');
          btn.classList.add('bg-[#0F0F10]', 'text-[#C8F542]', 'border-[#0F0F10]');
        } else {
          label.textContent = defaultText;
          btn.classList.add('bg-white', 'text-[#0F0F10]', 'border-[#E2E1DB]');
          btn.classList.remove('bg-[#0F0F10]', 'text-[#C8F542]', 'border-[#0F0F10]');
        }
      });
    }

    function updateBadges() {
      const favBadge = document.getElementById('favBadge');
      const cartBadge = document.getElementById('cartBadge');
      const dockFav = document.getElementById('dockFavCount');
      const dockCart = document.getElementById('dockCartCount');

      dockFav.textContent = state.favorites.size;
      dockCart.textContent = state.cart.length;

      if (state.favorites.size > 0) {
        favBadge.textContent = state.favorites.size;
        favBadge.classList.remove('hidden');
      } else {
        favBadge.classList.add('hidden');
      }

      if (state.cart.length > 0) {
        cartBadge.textContent = state.cart.length;
        cartBadge.classList.remove('hidden');
      } else {
        cartBadge.classList.add('hidden');
      }
    }

    function switchTab(tabKey) {
      state.activeTab = tabKey;
      document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.remove('bg-[#0F0F10]', 'text-[#C8F542]', 'shadow-sm');
        btn.classList.add('text-[#222222]');
      });

      const activeBtn = document.getElementById(`tab-${tabKey}`);
      activeBtn.classList.add('bg-[#0F0F10]', 'text-[#C8F542]', 'shadow-sm');
      activeBtn.classList.remove('text-[#222222]');
      renderProducts();
    }

    let searchOpen = false;
    function toggleSearchBar() {
      const container = document.getElementById('searchBarContainer');
      const input = document.getElementById('searchInput');
      searchOpen = !searchOpen;
      if (searchOpen) {
        container.style.maxHeight = '64px';
        container.style.opacity = '1';
        setTimeout(() => input.focus(), 180);
      } else {
        container.style.maxHeight = '0px';
        container.style.opacity = '0';
        if (state.searchQuery) clearSearch();
      }
    }

    function handleSearch(val) {
      state.searchQuery = val;
      const clearBtn = document.getElementById('clearSearchBtn');
      clearBtn.classList.toggle('hidden', val.length === 0);
      renderProducts();
    }

    function clearSearch() {
      document.getElementById('searchInput').value = '';
      handleSearch('');
    }

    const FILTER_CONFIG = {
      size: {
        title: 'Выберите размер',
        options: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '38', '39', '40', '41', '42', '43', '44']
      },
      category: {
        title: 'Категория вещи',
        options: ['Худи и зипки', 'Куртки', 'Обувь', 'Штаны и джинсы', 'Футболки и лонги', 'Аксессуары']
      },
      city: {
        title: 'Город отправки (Казахстан)',
        options: [
          { value: 'АЛМ', label: 'АЛМ — Алматы' },
          { value: 'АСТ', label: 'АСТ — Астана' },
          { value: 'ШЫМ', label: 'ШЫМ — Шымкент' },
          { value: 'ЭКБ', label: 'ЭКБ — Экибастуз' },
          { value: 'ПВЛ', label: 'ПВЛ — Павлодар' },
          { value: 'КРГ', label: 'КРГ — Караганда' }
        ]
      },
      price: {
        title: 'Диапазон цены (₸)',
        options: [
          { label: 'До 25 000 ₸', min: 0, max: 25000 },
          { label: '25 000 – 45 000 ₸', min: 25000, max: 45000 },
          { label: 'От 45 000 ₸', min: 45000, max: 9999999 }
        ]
      }
    };

    function openFilterSheet(type) {
      state.activeFilterType = type;
      const cfg = FILTER_CONFIG[type];
      document.getElementById('filterSheetTitle').textContent = cfg.title;
      const container = document.getElementById('filterSheetOptions');

      if (type === 'size') {
        const dynamicSizes = new Set(cfg.options);
        state.products.forEach(p => (p.sizes || []).forEach(s => dynamicSizes.add(s)));

        container.innerHTML = `
          <div class="grid grid-cols-4 gap-2">
            ${[...dynamicSizes]
              .map(opt => {
                const selected = state.filters.size === opt;
                return `
                  <button
                    onclick="selectFilterOption('size', '${opt}')"
                    class="py-2.5 rounded-2xl text-[13.5px] font-bold border transition ${
                      selected
                        ? 'bg-[#0F0F10] text-[#C8F542] border-[#0F0F10]'
                        : 'bg-white text-[#0F0F10] border-[#E2E1DB]'
                    }"
                  >
                    ${opt}
                  </button>
                `;
              })
              .join('')}
          </div>
        `;
      } else if (type === 'category') {
        container.innerHTML = cfg.options
          .map(opt => {
            const selected = state.filters.category === opt;
            return `
              <button
                onclick="selectFilterOption('category', '${opt}')"
                class="w-full px-4 py-3 rounded-2xl text-left text-[14px] font-semibold flex items-center justify-between transition ${
                  selected ? 'bg-[#0F0F10] text-[#C8F542]' : 'bg-white text-[#0F0F10]'
                }"
              >
                <span>${opt}</span>
                ${selected ? '<span>✓</span>' : ''}
              </button>
            `;
          })
          .join('');
      } else if (type === 'city') {
        container.innerHTML = cfg.options
          .map(opt => {
            const selected = state.filters.city === opt.value;
            return `
              <button
                onclick="selectFilterOption('city', '${opt.value}')"
                class="w-full px-4 py-3 rounded-2xl text-left text-[14px] font-semibold flex items-center justify-between transition ${
                  selected ? 'bg-[#0F0F10] text-[#C8F542]' : 'bg-white text-[#0F0F10]'
                }"
              >
                <span>${opt.label}</span>
                ${selected ? '<span>✓</span>' : ''}
              </button>
            `;
          })
          .join('');
      } else if (type === 'price') {
        container.innerHTML = cfg.options
          .map((opt, idx) => {
            const selected = state.filters.price && state.filters.price.label === opt.label;
            return `
              <button
                onclick="selectPriceFilter(${idx})"
                class="w-full px-4 py-3 rounded-2xl text-left text-[14px] font-semibold flex items-center justify-between transition ${
                  selected ? 'bg-[#0F0F10] text-[#C8F542]' : 'bg-white text-[#0F0F10]'
                }"
              >
                <span>${opt.label}</span>
                ${selected ? '<span>✓</span>' : ''}
              </button>
            `;
          })
          .join('');
      }

      openSheet('filterSheet');
    }

    function selectFilterOption(type, value) {
      state.filters[type] = state.filters[type] === value ? null : value;
      renderProducts();
      openFilterSheet(type);
    }

    function selectPriceFilter(idx) {
      const opt = FILTER_CONFIG.price.options[idx];
      state.filters.price = state.filters.price && state.filters.price.label === opt.label ? null : opt;
      renderProducts();
      openFilterSheet('price');
    }

    function clearCurrentFilter() {
      if (state.activeFilterType) {
        state.filters[state.activeFilterType] = null;
        renderProducts();
        openFilterSheet(state.activeFilterType);
      }
    }

    function resetAllFilters() {
      state.filters = { size: null, category: null, city: null, price: null };
      if (state.searchQuery) clearSearch();
      else renderProducts();
      showToast('Фильтры сброшены');
    }

    const SORT_OPTIONS = [
      { id: 'newest', label: 'Новые дропы', arrow: '↓' },
      { id: 'price_asc', label: 'Сначала дешевле', arrow: '↑' },
      { id: 'price_desc', label: 'Сначала дороже', arrow: '↓' }
    ];

    function openSortSheet() {
      const list = document.getElementById('sortOptionsList');
      list.innerHTML = SORT_OPTIONS.map(opt => {
        const active = state.sortBy === opt.id;
        return `
          <button
            onclick="selectSort('${opt.id}')"
            class="w-full px-4 py-3.5 rounded-2xl text-left text-[14px] font-semibold flex items-center justify-between transition ${
              active ? 'bg-[#0F0F10] text-[#C8F542]' : 'bg-white text-[#0F0F10]'
            }"
          >
            <span>${opt.label}</span>
            <span>${active ? '✓' : opt.arrow}</span>
          </button>
        `;
      }).join('');
      openSheet('sortSheet');
    }

    function selectSort(sortId) {
      state.sortBy = sortId;
      const found = SORT_OPTIONS.find(s => s.id === sortId);
      document.getElementById('sortLabel').textContent = found.label.toUpperCase();
      document.getElementById('sortArrow').textContent = found.arrow;
      renderProducts();
      closeSheet('sortSheet');
    }

    function openProductDetail(productId) {
      const item = state.products.find(p => p.id === productId);
      if (!item) return;

      const sizes = Array.isArray(item.sizes) && item.sizes.length > 0 ? item.sizes : ['OS'];
      if (!state.selectedDetailSize || !sizes.includes(state.selectedDetailSize)) {
        state.selectedDetailSize = sizes[0];
      }

      const isFav = state.favorites.has(item.id);
      const inCart = state.cart.some(c => c.id === item.id && c.chosenSize === state.selectedDetailSize);
      const content = document.getElementById('productDetailContent');

      content.innerHTML = `
        <div class="relative aspect-square w-full rounded-[20px] overflow-hidden bg-[#E7E6E0] mb-4">
          <img src="${item.image}" alt="${item.title}" class="w-full h-full object-cover" />
          <div class="absolute top-3 left-3 bg-[#0F0F10]/85 text-white text-[11px] font-extrabold px-2.5 py-1 rounded-[8px]">
            Город: ${item.city}
          </div>
          ${
            item.oldPrice && item.oldPrice > item.price
              ? `<div class="absolute top-3 right-3 bg-[#C8F542] text-[#0F0F10] text-[11px] font-extrabold px-2.5 py-1 rounded-full">-${Math.round(((item.oldPrice - item.price) / item.oldPrice) * 100)}%</div>`
              : ''
          }
        </div>

        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="text-[11px] font-extrabold tracking-[0.06em] uppercase text-[#757570]">${item.brand || state.storeName} • ${item.category}</div>
            <h2 class="text-[20px] font-extrabold text-[#0F0F10] mt-0.5">${item.title}</h2>
          </div>
          <button
            onclick="toggleFavorite(event, ${item.id}); openProductDetail(${item.id});"
            class="w-10 h-10 rounded-full bg-white border border-[#E2E1DB] flex items-center justify-center shrink-0 active:scale-90 transition"
          >
            <svg width="19" height="19" viewBox="0 0 24 24" fill="${isFav ? '#FF3B30' : 'none'}" stroke="${isFav ? '#FF3B30' : '#0F0F10'}" stroke-width="2">
              <path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572"></path>
            </svg>
          </button>
        </div>

        <div class="flex items-baseline gap-2.5 mt-2 mb-4">
          <span class="text-[22px] font-black text-[#0F0F10]">${formatPrice(item.price)}</span>
          ${item.oldPrice && item.oldPrice > item.price ? `<span class="text-[14px] text-[#8E8E89] line-through">${formatPrice(item.oldPrice)}</span>` : ''}
        </div>

        <div class="mb-4">
          <div class="text-[11.5px] font-bold uppercase tracking-wider text-[#6E6E68] mb-2">Размеры в наличии:</div>
          <div class="flex flex-wrap gap-2">
            ${sizes
              .map(sz => {
                const active = sz === state.selectedDetailSize;
                return `
                  <button
                    onclick="selectDetailSize(${item.id}, '${sz}')"
                    class="px-4 py-2 rounded-xl text-[13px] font-extrabold border transition ${
                      active
                        ? 'bg-[#0F0F10] text-[#C8F542] border-[#0F0F10]'
                        : 'bg-white text-[#0F0F10] border-[#DCDCD5]'
                    }"
                  >
                    ${sz}
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>

        ${
          item.description
            ? `<div class="bg-white rounded-2xl p-3.5 text-[13px] text-[#333330] border border-[#E2E1DB] mb-4 leading-relaxed">${item.description}</div>`
            : ''
        }

        <div class="grid grid-cols-2 gap-2.5">
          <button
            onclick="addToCart(${item.id}); openProductDetail(${item.id});"
            class="py-3.5 px-4 rounded-2xl font-extrabold text-[13.5px] transition active:scale-[0.98] ${
              inCart ? 'bg-[#E5E4DE] text-[#0F0F10]' : 'bg-[#0F0F10] text-[#C8F542]'
            }"
          >
            ${inCart ? 'В корзине ✓' : 'В корзину'}
          </button>
          <button
            onclick="buyNowSingle(${item.id})"
            class="py-3.5 px-4 rounded-2xl font-bold text-[13.5px] bg-white border border-[#0F0F10] text-[#0F0F10] transition active:scale-[0.98]"
          >
            Оформить сразу
          </button>
        </div>
      `;

      openSheet('productDetailSheet');
    }

    function selectDetailSize(productId, sz) {
      state.selectedDetailSize = sz;
      openProductDetail(productId);
    }

    function buyNowSingle(productId) {
      const item = state.products.find(p => p.id === productId);
      if (!item) return;
      const chosenSize = state.selectedDetailSize || (item.sizes && item.sizes[0]) || 'OS';
      if (!state.cart.some(c => c.id === item.id && c.chosenSize === chosenSize)) {
        state.cart.push({ ...item, chosenSize });
        saveCartToStorage();
        updateBadges();
      }
      closeSheet('productDetailSheet');
      openCartScreen();
    }

    function toggleFavorite(event, productId) {
      if (event) event.stopPropagation();
      const icon = document.getElementById(`heart-icon-${productId}`);
      if (icon) {
        icon.classList.remove('heart-pop');
        void icon.offsetWidth;
        icon.classList.add('heart-pop');
      }

      if (state.favorites.has(productId)) {
        state.favorites.delete(productId);
        showToast('Удалено из избранного');
      } else {
        state.favorites.add(productId);
        showToast('Добавлено в избранное');
      }

      saveFavoritesToStorage();
      updateBadges();
      renderProducts();
    }

    function openFavoritesSheet() {
      const listEl = document.getElementById('favoritesList');
      const countEl = document.getElementById('favSheetCount');
      const favItems = state.products.filter(p => state.favorites.has(p.id));

      countEl.textContent = `${favItems.length} ${getRussianNoun(favItems.length, 'вещь', 'вещи', 'вещей')}`;

      if (favItems.length === 0) {
        listEl.innerHTML = `<div class="py-10 text-center text-[#757570] text-[14px]">В избранном пока пусто.</div>`;
      } else {
        listEl.innerHTML = favItems
          .map(
            item => `
            <div class="flex items-center gap-3 bg-white p-2.5 rounded-2xl border border-[#E2E1DB]">
              <img src="${item.image}" onclick="closeSheet('favoritesSheet'); openProductDetail(${item.id});" class="w-16 h-16 rounded-xl object-cover cursor-pointer shrink-0" />
              <div class="flex-1 min-w-0 cursor-pointer" onclick="closeSheet('favoritesSheet'); openProductDetail(${item.id});">
                <div class="text-[10px] font-extrabold uppercase text-[#757570]">${item.brand || state.storeName} • ${(item.sizes || []).join(', ')}</div>
                <div class="text-[14px] font-bold text-[#0F0F10] truncate">${item.title}</div>
                <div class="text-[13.5px] font-black text-[#0F0F10] mt-0.5">${formatPrice(item.price)}</div>
              </div>
              <button onclick="addToCart(${item.id})" class="px-3 py-2 rounded-xl bg-[#0F0F10] text-[#C8F542] text-[12px] font-bold shrink-0">
                В корзину
              </button>
            </div>
          `
          )
          .join('');
      }
      openSheet('favoritesSheet');
    }

    function addToCart(productId) {
      const item = state.products.find(p => p.id === productId);
      if (!item) return;
      const chosenSize = state.selectedDetailSize || (item.sizes && item.sizes[0]) || 'OS';

      if (!state.cart.some(c => c.id === productId && c.chosenSize === chosenSize)) {
        state.cart.push({ ...item, chosenSize });
        saveCartToStorage();
        updateBadges();
        showToast(`Добавлено (${chosenSize})`);
      } else {
        openCartScreen();
      }
    }

    function removeFromCart(index) {
      state.cart.splice(index, 1);
      saveCartToStorage();
      updateBadges();
      renderCartScreen();
    }

    function clearCart() {
      state.cart = [];
      saveCartToStorage();
      updateBadges();
      renderCartScreen();
    }

    function openCartScreen() {
      closeSheet('favoritesSheet');
      closeSheet('productDetailSheet');
      renderCartScreen();
      document.getElementById('cartScreen').classList.add('active');
    }

    function closeCartScreen() {
      document.getElementById('cartScreen').classList.remove('active');
    }

    function renderCartScreen() {
      const body = document.getElementById('cartScreenBody');
      const countLabel = document.getElementById('cartScreenCountLabel');
      const count = state.cart.length;
      countLabel.textContent = `${count} ${getRussianNoun(count, 'ВЕЩЬ', 'ВЕЩИ', 'ВЕЩЕЙ')}`;

      if (count === 0) {
        body.innerHTML = `
          <div class="bg-white border border-[#E2E1DB] rounded-[24px] p-8 text-center mt-4">
            <div class="w-14 h-14 mx-auto mb-3 rounded-2xl bg-[#F3F2EE] flex items-center justify-center text-[#0F0F10]">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M5 7h14l-.8 12.2a2 2 0 0 1-2 1.8H7.8a2 2 0 0 1-2-1.8L5 7z"></path>
                <path d="M9 10.5a3 3 0 0 0 6 0"></path>
              </svg>
            </div>
            <h3 class="text-[17px] font-extrabold text-[#0F0F10]">Корзина пуста</h3>
            <p class="text-[13px] text-[#757570] mt-1 mb-5">Добавьте вещи из каталога, чтобы оформить заявку</p>
            <button onclick="closeCartScreen()" class="w-full bg-[#0F0F10] text-[#C8F542] font-extrabold text-[14px] py-3.5 rounded-2xl">
              Вернуться к покупкам
            </button>
          </div>
        `;
        return;
      }

      const total = state.cart.reduce((sum, i) => sum + Number(i.price), 0);

      body.innerHTML = `
        <div class="space-y-3 mb-5">
          ${state.cart
            .map(
              (item, idx) => `
              <div class="bg-white border border-[#E2E1DB] rounded-[20px] p-3 flex items-center gap-3.5 relative">
                <img src="${item.image}" alt="${item.title}" class="w-[72px] h-[72px] rounded-[14px] object-cover shrink-0 bg-[#E7E6E0]" />
                <div class="flex-1 min-w-0 pr-6">
                  <div class="text-[10.5px] font-extrabold tracking-[0.06em] uppercase text-[#757570]">
                    ${item.brand || state.storeName} &nbsp;•&nbsp; ${item.city}
                  </div>
                  <div class="text-[15px] font-bold text-[#0F0F10] mt-0.5 truncate">
                    ${item.title} • ${item.chosenSize}
                  </div>
                  <div class="text-[16px] font-black text-[#0F0F10] mt-1">
                    ${formatPrice(item.price)}
                  </div>
                </div>
                <button
                  onclick="removeFromCart(${idx})"
                  aria-label="Убрать"
                  class="absolute top-3.5 right-3.5 w-7 h-7 rounded-full hover:bg-[#F3F2EE] flex items-center justify-center text-[#757570] hover:text-[#0F0F10] transition"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              </div>
            `
            )
            .join('')}
        </div>

        <div class="border-t border-b border-[#E2E1DB] py-4 mb-5">
          <div class="flex items-center justify-between text-[14px] text-[#555550] mb-1.5">
            <span>Вещи</span>
            <span class="font-semibold text-[#0F0F10]">${formatPrice(total)}</span>
          </div>
          <p class="text-[12.5px] text-[#757570] leading-snug">
            Доставка по Казахстану оплачивается отдельно, способ и сумму обсудим после заказа
          </p>
        </div>

        <div class="flex items-baseline justify-between mb-5">
          <span class="text-[12px] font-extrabold uppercase tracking-[0.08em] text-[#555550]">ИТОГО</span>
          <span class="store-logo text-[25px] text-[#0F0F10]">${formatPrice(total)}</span>
        </div>

        <div class="bg-white border border-[#E2E1DB] rounded-[20px] p-4 mb-5">
          <label for="buyerTelegramInput" class="block text-[10.5px] font-extrabold uppercase tracking-[0.08em] text-[#757570] mb-2">
            ВАШ TELEGRAM
          </label>
          <input
            type="text"
            id="buyerTelegramInput"
            value="${state.buyerTelegram}"
            oninput="state.buyerTelegram = this.value"
            placeholder="@username"
            class="w-full bg-[#ECECE6] text-[#184E43] font-bold text-[15px] rounded-xl px-3.5 py-3 focus:outline-none focus:ring-2 focus:ring-[#184E43]/30"
          />
          <p class="text-[11.5px] text-[#757570] mt-2 leading-snug">
            Менеджер напишет вам сюда в Telegram для подтверждения наличия и отправки реквизитов Kaspi.
          </p>
        </div>

        <div class="flex items-center gap-2.5 mb-4">
          <button
            onclick="submitCartOrder()"
            class="flex-1 bg-[#184E43] hover:bg-[#144238] text-white font-extrabold text-[13px] tracking-[0.06em] uppercase py-4 px-4 rounded-[16px] flex items-center justify-center gap-2 transition active:scale-[0.99] shadow-sm"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="22" y1="2" x2="11" y2="13"></line>
              <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
            </svg>
            <span>ОФОРМИТЬ ЗАКАЗ</span>
          </button>

          <button
            onclick="openManagerDirectChat()"
            aria-label="Написать менеджеру"
            class="w-[54px] h-[54px] shrink-0 rounded-[16px] bg-white border border-[#DCDCD5] flex items-center justify-center text-[#0F0F10] active:scale-95 transition"
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
            </svg>
          </button>
        </div>

        <div class="text-center text-[11px] font-bold uppercase tracking-[0.06em] text-[#757570]">
          <button onclick="openManagerDirectChat()" class="underline hover:text-[#0F0F10]">ТЕЛЕГРАМ</button>
          <span class="mx-2">•</span>
          <button onclick="clearCart()" class="hover:text-[#0F0F10]">ОЧИСТИТЬ</button>
        </div>
      `;
    }

    async function submitCartOrder() {
      const inputEl = document.getElementById('buyerTelegramInput');
      let nick = (inputEl ? inputEl.value : state.buyerTelegram).trim();

      if (!nick) {
        showToast('Укажите ваш @username в Telegram');
        if (inputEl) inputEl.focus();
        return;
      }
      if (!nick.startsWith('@')) nick = '@' + nick;
      state.buyerTelegram = nick;

      const items = [...state.cart];
      const total = items.reduce((sum, i) => sum + Number(i.price), 0);
      const order = {
        id: Math.floor(1000 + Math.random() * 9000),
        buyerTelegram: nick,
        items: items.map(i => ({
          title: i.title,
          brand: i.brand || state.storeName,
          size: i.chosenSize,
          city: i.city,
          price: i.price
        })),
        total,
        createdAt: new Date().toLocaleString('ru-RU')
      };

      try {
        const res = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(order)
        });
        if (!res.ok) {
          showToast('Ошибка отправки заказа на сервер');
          return;
        }
      } catch (e) {
        showToast('Нет связи с сервером');
        return;
      }

      state.orders.unshift(order);
      state.cart = [];
      saveCartToStorage();
      updateBadges();
      updateTabCounts();

      closeCartScreen();
      openOrderSuccessScreen(order);
    }

    function openOrderSuccessScreen(order) {
      const content = document.getElementById('orderSuccessContent');
      const itemsSummary = order.items
        .map(i => `${i.brand} ${i.title} (${i.size}) — ${formatPrice(i.price)}`)
        .join('%0A');
      const managerHandle = state.managerTg.replace('@', '');
      const tgText = `Здравствуйте! Оформил заказ %23${order.id} в ${state.storeName}:%0A${itemsSummary}%0AИтого: ${formatPrice(order.total)}%0AМой Telegram: ${order.buyerTelegram}`;
      const tgUrl = `https://t.me/${managerHandle}?text=${tgText}`;

      content.innerHTML = `
        <div class="bg-white rounded-[28px] border border-[#E2E1DB] p-6 shadow-sm">
          <div class="w-16 h-16 rounded-full bg-[#00C875]/15 flex items-center justify-center mx-auto mb-4">
            <div class="w-11 h-11 rounded-full bg-[#00C875] text-white flex items-center justify-center shadow-sm">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </div>
          </div>

          <div class="text-center mb-5">
            <div class="text-[10.5px] font-extrabold uppercase tracking-[0.08em] text-[#757570]">
              ЗАЯВКА #${order.id} ПРИНЯТА • ЧЕРЕЗ МЕНЕДЖЕРА
            </div>
            <h2 class="text-[24px] font-black text-[#0F0F10] mt-1">Напишем вам сами</h2>
            <p class="text-[13px] text-[#757570] mt-2 leading-relaxed">
              Заявка сохранена и передана менеджеру в Telegram (<span class="font-semibold text-[#0F0F10]">${order.buyerTelegram}</span>). Никуда переходить не нужно — ответим в ближайшее время.
            </p>
          </div>

          <div class="border border-[#0F0F10] rounded-[18px] p-4 mb-4">
            <div class="flex items-center justify-between pb-3 border-b border-[#E2E1DB]">
              <span class="text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-[#757570]">ВАШ НИКНЕЙМ:</span>
              <span class="text-[14px] font-extrabold text-[#184E43]">${order.buyerTelegram}</span>
            </div>
            <div class="flex items-center justify-between pt-3">
              <span class="text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-[#757570]">ИТОГ К ОПЛАТЕ:</span>
              <span class="text-[17px] font-black text-[#0F0F10]">${formatPrice(order.total)}</span>
            </div>
          </div>

          <div class="border border-[#E2E1DB] rounded-[18px] p-4 mb-5 space-y-4">
            <div class="flex items-start gap-3">
              <div class="w-6 h-6 rounded-full bg-[#00C875] text-white flex items-center justify-center shrink-0 mt-0.5">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"></polyline></svg>
              </div>
              <div>
                <div class="text-[13.5px] font-bold text-[#0F0F10]">Заявка отправлена</div>
                <div class="text-[12px] text-[#757570]">Состав и размеры — у менеджера</div>
              </div>
            </div>

            <div class="flex items-start gap-3">
              <div class="w-6 h-6 rounded-full border-2 border-[#184E43] flex items-center justify-center shrink-0 mt-0.5">
                <div class="w-2.5 h-2.5 rounded-full bg-[#184E43]"></div>
              </div>
              <div>
                <div class="text-[13.5px] font-bold text-[#0F0F10]">Реквизиты для предоплаты</div>
                <div class="text-[12px] text-[#757570]">Менеджер подтвердит наличие, уточнит доставку и пришлёт реквизиты Kaspi</div>
              </div>
            </div>

            <div class="flex items-start gap-3 opacity-55">
              <div class="w-6 h-6 rounded-full border border-[#C8C7C0] shrink-0 mt-0.5"></div>
              <div>
                <div class="text-[13.5px] font-bold text-[#0F0F10]">Перевод и чек в чат</div>
                <div class="text-[12px] text-[#757570]">После подтверждения вещь бронируется за вами</div>
              </div>
            </div>

            <div class="flex items-start gap-3 opacity-55">
              <div class="w-6 h-6 rounded-full border border-[#C8C7C0] shrink-0 mt-0.5"></div>
              <div>
                <div class="text-[13.5px] font-bold text-[#0F0F10]">Отправка по Казахстану</div>
                <div class="text-[12px] text-[#757570]">Казпочта · СДЭК · Яндекс · InDrive — трек в чате</div>
              </div>
            </div>
          </div>

          <a
            href="${tgUrl}"
            target="_blank"
            rel="noopener"
            class="block w-full text-center border border-[#DCDCD5] hover:border-[#0F0F10] rounded-[16px] py-3.5 text-[12px] font-extrabold uppercase tracking-[0.06em] text-[#0F0F10] transition mb-3"
          >
            НАПИСАТЬ МЕНЕДЖЕРУ (ОПЦИОНАЛЬНО)
          </a>

          <button
            onclick="closeOrderSuccessScreen()"
            class="w-full py-2 text-[11.5px] font-bold uppercase tracking-[0.08em] text-[#757570] hover:text-[#0F0F10]"
          >
            ВЕРНУТЬСЯ В МАГАЗИН
          </button>
        </div>
      `;

      document.getElementById('orderSuccessScreen').classList.add('active');
    }

    function closeOrderSuccessScreen() {
      document.getElementById('orderSuccessScreen').classList.remove('active');
    }

    function openManagerDirectChat() {
      const managerHandle = state.managerTg.replace('@', '');
      window.open(`https://t.me/${managerHandle}`, '_blank');
    }

    function openAdminSheet() {
      if (!state.isAdminAuthenticated) {
        openAdminEntry();
        return;
      }
      applyStoreBranding();
      switchAdminSubTab('add');
      openSheet('adminSheet');
    }

    function switchAdminSubTab(tab) {
      const tabs = ['add', 'list', 'orders', 'settings'];
      tabs.forEach(t => {
        const btn = document.getElementById(`admin-subtab-${t}`);
        if (t === tab) {
          btn.classList.add('bg-[#0F0F10]', 'text-[#C8F542]');
          btn.classList.remove('text-[#222222]');
        } else {
          btn.classList.remove('bg-[#0F0F10]', 'text-[#C8F542]');
          btn.classList.add('text-[#222222]');
        }
      });

      document.getElementById('adminAddProductForm').classList.toggle('hidden', tab !== 'add');
      document.getElementById('adminProductsListTab').classList.toggle('hidden', tab !== 'list');
      document.getElementById('adminOrdersListTab').classList.toggle('hidden', tab !== 'orders');
      document.getElementById('adminSettingsTab').classList.toggle('hidden', tab !== 'settings');

      if (tab === 'list') renderAdminProductsList();
      if (tab === 'orders') renderAdminOrdersList();
    }

    function handlePhotoUpload(event) {
      const file = event.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = function (e) {
        const img = new Image();
        img.onload = function () {
          const canvas = document.createElement('canvas');
          const maxSide = 800;
          let w = img.width;
          let h = img.height;
          if (w > maxSide || h > maxSide) {
            if (w > h) {
              h = Math.round((h * maxSide) / w);
              w = maxSide;
            } else {
              w = Math.round((w * maxSide) / h);
              h = maxSide;
            }
          }
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.84);
          setAdminPhotoPreview(compressedDataUrl);
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    }

    function handlePhotoUrlInput(url) {
      const trimmed = url.trim();
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        setAdminPhotoPreview(trimmed);
      }
    }

    function setAdminPhotoPreview(src) {
      state.adminForm.photoData = src;
      const preview = document.getElementById('adminPhotoPreview');
      const placeholder = document.getElementById('photoUploadPlaceholder');
      preview.src = src;
      preview.classList.remove('hidden');
      placeholder.classList.add('hidden');
    }

    function clearAdminPhoto() {
      state.adminForm.photoData = '';
      document.getElementById('adminPhotoFile').value = '';
      document.getElementById('adminPhotoUrl').value = '';
      document.getElementById('adminPhotoPreview').classList.add('hidden');
      document.getElementById('photoUploadPlaceholder').classList.remove('hidden');
    }

    function toggleAdminSize(size, btnEl) {
      const idx = state.adminForm.selectedSizes.indexOf(size);
      if (idx > -1) {
        state.adminForm.selectedSizes.splice(idx, 1);
        btnEl.classList.remove('bg-[#0F0F10]', 'text-[#C8F542]', 'border-[#0F0F10]');
        btnEl.classList.add('bg-white', 'text-[#0F0F10]', 'border-[#DCDCD5]');
      } else {
        state.adminForm.selectedSizes.push(size);
        btnEl.classList.add('bg-[#0F0F10]', 'text-[#C8F542]', 'border-[#0F0F10]');
        btnEl.classList.remove('bg-white', 'text-[#0F0F10]', 'border-[#DCDCD5]');
      }
      updateSelectedSizesHint();
    }

    function addCustomAdminSize() {
      const input = document.getElementById('adminCustomSize');
      const val = input.value.trim().toUpperCase();
      if (!val) return;
      if (!state.adminForm.selectedSizes.includes(val)) {
        state.adminForm.selectedSizes.push(val);
        const container = document.getElementById('adminSizePills');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'size-pill px-3 py-1.5 rounded-xl bg-[#0F0F10] text-[#C8F542] border border-[#0F0F10] text-[12.5px] font-bold';
        btn.textContent = val;
        btn.onclick = function () {
          toggleAdminSize(val, btn);
        };
        container.appendChild(btn);
      }
      input.value = '';
      updateSelectedSizesHint();
    }

    function updateSelectedSizesHint() {
      const hint = document.getElementById('selectedSizesHint');
      if (state.adminForm.selectedSizes.length === 0) {
        hint.textContent = 'Выберите размеры';
        hint.classList.remove('text-[#0F0F10]');
      } else {
        hint.textContent = `Выбрано: ${state.adminForm.selectedSizes.join(', ')}`;
        hint.classList.add('text-[#0F0F10]');
      }
    }

    async function handleAdminAddProduct(event) {
      event.preventDefault();

      if (!state.adminForm.photoData) {
        showToast('Добавьте фото вещи');
        return;
      }
      if (state.adminForm.selectedSizes.length === 0) {
        showToast('Выберите хотя бы 1 размер в наличии');
        return;
      }

      const title = document.getElementById('adminTitle').value.trim();
      const brand = document.getElementById('adminBrand').value.trim().toUpperCase() || state.storeName;
      const tab = document.getElementById('adminTab').value;
      const price = Number(document.getElementById('adminPrice').value);
      const oldPrice = Number(document.getElementById('adminOldPrice').value) || 0;
      const city = document.getElementById('adminCity').value;
      const category = document.getElementById('adminCategory').value;
      const description = document.getElementById('adminDesc').value.trim();

      const newProduct = {
        id: Date.now(),
        tab,
        brand,
        title,
        sizes: [...state.adminForm.selectedSizes],
        price,
        oldPrice,
        city,
        category,
        description,
        image: state.adminForm.photoData
      };

      state.products.unshift(newProduct);
      await saveProductsToServer();

      document.getElementById('adminAddProductForm').reset();
      clearAdminPhoto();
      state.adminForm.selectedSizes = [];
      document.querySelectorAll('#adminSizePills .size-pill').forEach(btn => {
        btn.classList.remove('bg-[#0F0F10]', 'text-[#C8F542]', 'border-[#0F0F10]');
        btn.classList.add('bg-white', 'text-[#0F0F10]', 'border-[#DCDCD5]');
      });
      updateSelectedSizesHint();

      switchTab(tab);
      closeSheet('adminSheet');
      showToast('Вещь опубликована на сервере!');
    }

    function renderAdminProductsList() {
      const container = document.getElementById('adminProductsListContainer');
      if (state.products.length === 0) {
        container.innerHTML = `<div class="py-10 text-center text-[13.5px] text-[#757570]">Каталог пуст. Добавьте первую вещь во вкладке «+ Вещь».</div>`;
        return;
      }

      const tabNames = { in_stock: 'В наличии', pre_order: 'Под заказ' };

      container.innerHTML = state.products
        .map(
          item => `
          <div class="flex items-center gap-3 bg-white p-2.5 rounded-2xl border border-[#E2E1DB]">
            <img src="${item.image}" class="w-14 h-14 rounded-xl object-cover shrink-0" />
            <div class="flex-1 min-w-0">
              <div class="text-[10px] font-extrabold uppercase text-[#757570]">${tabNames[item.tab] || 'В наличии'} • ${item.city}</div>
              <div class="text-[13.5px] font-bold text-[#0F0F10] truncate">${item.title}</div>
              <div class="text-[12px] text-[#555550]">
                <span class="font-extrabold text-[#0F0F10]">${formatPrice(item.price)}</span> • Размеры: ${(item.sizes || []).join(', ')}
              </div>
            </div>
            <button onclick="deleteProduct(${item.id})" class="p-2 rounded-xl bg-red-50 text-red-600 hover:bg-red-100 text-[12px] font-bold shrink-0">
              Удалить
            </button>
          </div>
        `
        )
        .join('');
    }

    async function deleteProduct(productId) {
      state.products = state.products.filter(p => p.id !== productId);
      state.favorites.delete(productId);
      state.cart = state.cart.filter(c => c.id !== productId);
      await saveProductsToServer();
      saveFavoritesToStorage();
      saveCartToStorage();
      updateBadges();
      renderProducts();
      renderAdminProductsList();
      showToast('Вещь удалена с сервера');
    }

    function renderAdminOrdersList() {
      const container = document.getElementById('adminOrdersListContainer');
      if (state.orders.length === 0) {
        container.innerHTML = `<div class="py-10 text-center text-[13.5px] text-[#757570]">Заказов пока нет.</div>`;
        return;
      }

      container.innerHTML = state.orders
        .map(
          ord => `
          <div class="bg-white p-3.5 rounded-2xl border border-[#E2E1DB] space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-[12px] font-black text-[#0F0F10]">Заказ #${ord.id}</span>
              <span class="text-[11px] text-[#757570]">${ord.createdAt}</span>
            </div>
            <div class="text-[13px] font-bold text-[#184E43]">Покупатель: ${ord.buyerTelegram}</div>
            <div class="text-[12.5px] text-[#333330] space-y-1 border-t border-b border-[#F0EFEA] py-2">
              ${ord.items
                .map(i => `<div class="flex justify-between"><span>${i.brand} ${i.title} (${i.size})</span><span class="font-bold">${formatPrice(i.price)}</span></div>`)
                .join('')}
            </div>
            <div class="flex items-center justify-between">
              <span class="text-[12px] font-bold text-[#757570]">Итого:</span>
              <span class="text-[14.5px] font-black text-[#0F0F10]">${formatPrice(ord.total)}</span>
            </div>
          </div>
        `
        )
        .join('');
    }

    function openMenuDrawer() {
      document.getElementById('menuDrawer').classList.add('active');
    }

    function closeMenuDrawer() {
      document.getElementById('menuDrawer').classList.remove('active');
    }

    function closeDrawerOnBackdrop(e) {
      if (e.target.id === 'menuDrawer' || e.target.classList.contains('drawer-container')) {
        closeMenuDrawer();
      }
    }

    function showInfoModal(section) {
      closeMenuDrawer();
      const content = document.getElementById('infoSheetContent');
      const name = state.storeName;

      const sections = {
        about: {
          title: `О магазине ${name}`,
          body: `${name} — магазин селективного streetwear и архивных вещей в Казахстане. Все позиции проходят проверку перед публикацией в каталог.`
        },
        delivery: {
          title: 'Доставка по Казахстану и оплата',
          body: 'Оплата через Kaspi Gold / Kaspi QR. Отправляем по всему Казахстану: Казпочта, СДЭК, Яндекс Доставка, курьерские службы и InDrive.'
        },
        legit: {
          title: 'Гарантия оригинала',
          body: 'Каждая вещь проверяется по биркам, швам и фурнитуре. Перед отправкой по запросу присылаем дополнительные фото и видеообзор.'
        }
      };

      const data = sections[section];
      content.innerHTML = `
        <h3 class="text-[18px] font-extrabold text-[#0F0F10] mb-2.5">${data.title}</h3>
        <p class="text-[14px] leading-relaxed text-[#444440] mb-5">${data.body}</p>
        <button onclick="closeSheet('infoSheet')" class="w-full bg-[#0F0F10] text-[#C8F542] font-bold text-[14px] py-3.5 rounded-2xl">
          Понятно
        </button>
      `;
      openSheet('infoSheet');
    }

    function scrollToTop() {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function openSheet(id) {
      document.getElementById(id).classList.add('active');
    }

    function closeSheet(id) {
      document.getElementById(id).classList.remove('active');
    }

    function closeSheetOnBackdrop(event, id) {
      if (event.target.id === id) closeSheet(id);
    }

    let toastTimer = null;
    function showToast(text) {
      const pill = document.getElementById('toastPill');
      pill.textContent = text;
      pill.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => pill.classList.remove('show'), 2200);
    }

    window.addEventListener('DOMContentLoaded', () => {
      initTelegramUser();
      applyStoreBranding();
      renderProducts();
      updateBadges();
      syncFromServer();

      if (window.location.hash === '#admin') {
        openAdminEntry();
      }
    });
  </script>
</body>
</html>
```[cite: 1, 2, 3]

### Важно для работы на хостинге
* На хостинге должен быть запущен именно Node.js-процесс (`node server.js` или менеджер процессов хостинга), а `database.json` должен лежать в постоянной (не временной/эфемеридной) файловой системе сервера.
* Если перед хостингом включён Cloudflare или другой CDN, после обновления файлов на сервере нажмите **Purge Everything / Очистить кэш**, иначе у посетителей может открываться старый `index.html`.