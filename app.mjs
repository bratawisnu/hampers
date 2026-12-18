import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export async function initializeDatabase(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS owner_sessions (
      token TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_attempts (
      address TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS operating_expenses (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, amount INTEGER NOT NULL, created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, cost INTEGER NOT NULL, stock INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS packages (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS package_images (
      package_id INTEGER PRIMARY KEY REFERENCES packages(id), mime TEXT NOT NULL, bytes BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS resellers (
      id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
      business TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','active','rejected','disabled'))
    );
    CREATE TABLE IF NOT EXISTS reseller_sessions (
      token TEXT PRIMARY KEY, reseller_id TEXT NOT NULL REFERENCES resellers(id),
      csrf TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, method TEXT NOT NULL,
      recipient TEXT NOT NULL, address TEXT NOT NULL, message TEXT NOT NULL,
      total INTEGER NOT NULL, created TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL
    );
    INSERT OR IGNORE INTO items (id,name,cost,stock) VALUES (1,'Teh melati',28000,24),(2,'Madu',35000,18),
      (3,'Kukis mentega',48000,16),(4,'Brownies',55000,12),(5,'Cokelat',29000,20);
    INSERT OR IGNORE INTO packages (id,name,description,price) VALUES
      (1,'Teman Teh','Teh melati, madu, dan kukis mentega',185000),
      (2,'Manis Berbagi','Brownies, kukis mentega, dan cokelat',235000);
  `);
  await db.transaction(async db => {
    for (const table of ['items', 'packages']) {
      if (!(await db.all('PRAGMA table_info(' + table + ')')).some(column => column.name === 'active')) {
        await db.exec('ALTER TABLE ' + table + ' ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
      }
    }
    for (const [table, column, type] of [
      ['packages', 'reseller_price', 'INTEGER'],
      ['orders', 'reseller_id', 'TEXT REFERENCES resellers(id)']
    ]) {
      if (!(await db.all('PRAGMA table_info(' + table + ')')).some(entry => entry.name === column)) {
        await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
    }
    await db.exec('CREATE INDEX IF NOT EXISTS orders_reseller ON orders (reseller_id, created)');
    if (!(await db.all('PRAGMA table_info(items)')).some(column => column.name === 'sell_price')) {
      await db.exec('ALTER TABLE items ADD COLUMN sell_price INTEGER');
    }
    if (!(await db.all('PRAGMA table_info(packages)')).some(column => column.name === 'components')) {
      await db.exec("ALTER TABLE packages ADD COLUMN components TEXT NOT NULL DEFAULT '[]'");
      await db.exec("UPDATE packages SET components = '[1,2,3]' WHERE id = 1; UPDATE packages SET components = '[3,4,5]' WHERE id = 2");
    }
    if (!(await db.all('PRAGMA table_info(orders)')).some(column => column.name === 'dp')) {
      await db.exec('ALTER TABLE orders ADD COLUMN dp INTEGER NOT NULL DEFAULT 0');
    }
  });
}

export function createApp({ db, username, password, hosted = false, vercelRouting = false, secureCookies = false, clientAddressHeader, stylesheet, script, firebase, loginScript, googleMark, paymentInstructions }) {
  const statuses = ['Menunggu pembayaran', 'Diproses', 'Siap diserahkan', 'Selesai'];
  const isArchivedOrder = status => status === statuses.at(-1) || status === 'Dibatalkan';
  const sessionLifetime = 8 * 60 * 60 * 1000;
  const id = () => randomBytes(12).toString('hex');
  const rupiah = n => 'Rp' + new Intl.NumberFormat('id-ID').format(n);
  const escape = value => String(value).replace(/[&<>"']/g, char => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[char]);
  const digest = value => createHash('sha256').update(value).digest();
  const same = (actual, expected) => timingSafeEqual(digest(actual), digest(expected));
  const products = (connection = db) => connection.all('SELECT packages.*, EXISTS (SELECT 1 FROM package_images WHERE package_id = packages.id) AS has_image FROM packages ORDER BY id');
  const activeProducts = async (connection = db) => (await products(connection)).filter(product => product.active);
  const componentsOf = product => JSON.parse(product.components);
  const inventory = (connection = db) => connection.all('SELECT * FROM items ORDER BY id');
  function availability(product, items) {
    const components = componentsOf(product);
    return components.length ? Math.min(...components.map(key => items.find(item => item.id === key && item.active)?.stock ?? 0)) : 0;
  }
  const methods = {
    pickup: {label: 'Ambil di lokasi', fee: 'Gratis'},
    cod: {label: 'COD area Prambanan dan sekitarnya', fee: 'Gratis'},
    delivery: {label: 'Antar ke lokasi', fee: 'Biaya menyesuaikan'}
  };
  const methodLabel = method => method === 'ship' ? 'Pengiriman' : methods[method]?.label || '';
  const orderAmount = order => order.method === 'delivery'
    ? 'Subtotal paket ' + rupiah(order.total) + ' + ongkir dikonfirmasi penjual'
    : 'Total ' + rupiah(order.total);
  const maxImageMegabytes = hosted ? 4 : 5;
  const maxImageBytes = maxImageMegabytes * 1024 * 1024;
  const dateFormat = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' });

  function layout(title, contents) {
    return `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} | Pesan Hampers</title><link rel="stylesheet" href="/style.css"><script src="/checkout.js" defer></script>
    <body>
    <main class="shell">${contents}</main><footer class="shell">Powered by Digitech x SeraGold</footer></body></html>`;
  }

  async function storefront(message = '', values = new URLSearchParams(), reseller = null) {
    const items = await inventory();
    const cards = (await activeProducts()).map(product => {
      const price = reseller ? product.reseller_price : product.price;
      const stock = price === null ? 0 : availability(product, items);
      const quantity = Math.min(stock, Math.max(0, Number(values.get('qty' + product.id)) || 0));
      return `<article class="product">
        <div class="catalog-card-media"><button class="catalog-preview-trigger" type="button" aria-haspopup="dialog" aria-label="Perbesar foto ${escape(product.name)}" data-preview-title="${escape(product.name)}">
        ${product.has_image
          ? `<img class="catalog-photo" src="/foto-paket/${product.id}" alt="Paket ${escape(product.name)}" loading="lazy">`
          : `<span class="art art-${product.id}" aria-hidden="true"><span class="gift"><i></i></span></span>`}
        </button>
        <button class="catalog-preview-icon catalog-download-icon catalog-card-download" type="button" aria-label="Unduh foto ${escape(product.name)}" title="Unduh foto"></button></div>
        <div class="product-info"><p class="meta">${price === null ? 'Belum tersedia untuk reseller' : stock ? stock + ' paket tersedia' : 'Stok habis'}</p>
        <h3>${escape(product.name)}</h3><p>${escape(product.description)}</p>${price === null ? '' : reseller && product.reseller_price !== null
          ? `<span class="price-stack"><del>${rupiah(product.price)}</del><strong>${rupiah(price)}</strong></span>`
          : `<strong>${rupiah(price)}</strong>`}
        <label class="quantity">Jumlah paket <input type="number" name="qty${product.id}" min="0" max="${stock}" value="${quantity}" data-price="${price ?? 0}" data-name="${escape(product.name)}" ${stock ? '' : 'disabled'}></label></div>
      </article>`;
    }).join('');
    const field = (key, label, attrs = '') => `<label>${label}<input name="${key}" ${attrs} maxlength="100" value="${escape(values.get(key) || '')}"></label>`;
    const heading = reseller
      ? resellerHeader(reseller, 'Portal reseller')
      : `<section class="hero"><div><h1>Siapkan hampers<br>untuk Lebaran.</h1><p>Pilih hampers dan sertakan ucapan Lebaran untuk keluarga, sahabat, dan rekan kerja.</p></div><div class="art" aria-hidden="true"><span class="gift"><i></i></span></div></section>`;
    const orderMethods = reseller ? Object.entries(methods).filter(([key]) => key !== 'cod') : Object.entries(methods);
    return layout(reseller ? 'Portal reseller' : 'Katalog', `${heading}
      <form action="${reseller ? '/reseller/pesan' : '/pesan'}" method="post" id="checkout">
      ${reseller ? csrfField(reseller) : ''}
      <h2 id="katalog">Katalog hampers</h2><div class="products">${cards || '<p>Belum ada paket tersedia.</p>'}</div>
      <section class="checkout" id="keranjang"><h2>Keranjang dan pemesanan</h2>
      ${message ? `<p role="alert" class="error">${escape(message)}</p>` : ''}
      <div class="checkout-grid"><div><fieldset><legend>Data pemesan</legend>
        ${reseller ? `<p>${escape(reseller.username)} · ${escape(reseller.phone)}</p>` :
          field('name','Nama lengkap','required autocomplete="name"') + field('phone','Nomor WhatsApp','required type="tel" autocomplete="tel"')}
      </fieldset><fieldset><legend>Pemenuhan</legend>
        <label>Metode<select name="method">${orderMethods.map(([key, method]) =>
        `<option value="${key}"${values.get('method') === key ? ' selected' : ''}>${method.label} - ${method.fee}</option>`).join('')}</select></label>
        <div id="delivery">${field('recipient','Nama penerima')}${reseller ? field('recipientPhone','Nomor telepon penerima','type="tel"') : ''}<label>${reseller ? 'Alamat penerima' : 'Alamat dan kontak penerima'}<textarea name="address" maxlength="500" rows="2">${escape(values.get('address') || '')}</textarea></label></div>
        ${reseller ? '' : `<label>Ucapan untuk penerima <small>Opsional</small><textarea name="message" maxlength="300" rows="2">${escape(values.get('message') || '')}</textarea></label>`}
      </fieldset></div>
      <aside class="summary"><h3>Ringkasan pesanan</h3><p id="cart-items">Pilih jumlah paket di katalog.</p>
        <dl><div><dt>Subtotal</dt><dd id="subtotal">Rp0</dd></div><div><dt>Ongkir</dt><dd id="shipping">Rp0</dd></div>
        <div><dt id="total-label">Total</dt><dd id="total" aria-live="polite">Rp0</dd></div>
        <div><dt>DP 50%</dt><dd id="dp" aria-live="polite">Rp0</dd></div><div><dt>Sisa pembayaran</dt><dd id="remaining" aria-live="polite">Rp0</dd></div></dl>
        <input type="hidden" name="orderId" value="${id()}"><button class="button" type="submit">Buat pesanan</button>
      </aside></div></section></form>
      <dialog class="catalog-preview" id="catalog-preview" aria-labelledby="catalog-preview-title">
        <header><h2 id="catalog-preview-title"></h2>
        <div class="catalog-preview-actions">
          <a class="catalog-preview-icon catalog-download-icon" aria-label="Unduh foto" title="Unduh foto" download hidden></a>
          <form method="dialog"><button class="catalog-preview-icon catalog-close-icon" type="submit" aria-label="Tutup" title="Tutup" autofocus></button></form>
        </div></header>
        <div class="catalog-preview-media"></div>
      </dialog>`);
  }

  class InputError extends Error {}

  async function createOrder(fields, reseller = null) {
    const orderId = fields.get('orderId') || '';
    if (!/^[a-f0-9]{24}$/.test(orderId)) throw new InputError('Muat ulang formulir untuk membuat pesanan.');
    return db.transaction(async db => {
      if (reseller && !(await db.get("SELECT id FROM resellers WHERE id = ? AND status = 'active'", reseller.reseller_id))) {
        throw new InputError('Akun reseller tidak aktif.');
      }
      const existing = await db.get('SELECT reseller_id FROM orders WHERE id = ?', orderId);
      if (existing) {
        if (existing.reseller_id === (reseller?.reseller_id ?? null)) return orderId;
        throw new InputError('Muat ulang formulir untuk membuat pesanan.');
      }
      const read = (key, max) => {
        const value = (fields.get(key) || '').trim();
        if (value.length > max) throw new InputError('Periksa panjang data yang diisi.');
        return value;
      };
      const name = reseller?.username ?? read('name', 100);
      const phone = reseller?.phone ?? read('phone', 100);
      const method = read('method', 10);
      const needsAddress = method === 'cod' || method === 'delivery';
      const recipient = needsAddress ? read('recipient', 100) : '';
      const address = needsAddress ? read('address', 500) : '';
      const recipientPhone = reseller && needsAddress ? read('recipientPhone', 25) : '';
      const message = read('message', 300);
      if (!name || !/^[+0-9() -]{7,25}$/.test(phone)) throw new InputError('Isi nama dan nomor WhatsApp yang valid.');
      if (!Object.hasOwn(methods, method) || (reseller && method === 'cod') || (needsAddress && (!recipient || !address))) {
        throw new InputError('Lengkapi metode dan data penerima.');
      }
      if (reseller && needsAddress && !/^[+0-9() -]{7,25}$/.test(recipientPhone)) {
        throw new InputError('Isi nomor telepon penerima yang valid.');
      }
      const lines = [];
      const needed = new Map();
      const costs = new Map((await inventory(db)).map(item => [item.id, item.cost]));
      for (const product of await products(db)) {
        const qty = Number(fields.get('qty' + product.id) || 0);
        if (!Number.isSafeInteger(qty) || qty < 0 || qty > 10000) throw new InputError('Jumlah paket tidak valid.');
        if (!qty) continue;
        const components = componentsOf(product);
        if (!product.active || !components.length) throw new InputError('Paket sudah tidak tersedia.');
        const unitCost = components.reduce((sum, itemId) => sum + (costs.get(itemId) ?? 0), 0);
        const price = reseller ? product.reseller_price : product.price;
        if (price === null) throw new InputError('Paket belum memiliki harga reseller.');
        lines.push({ name: product.name, price, qty, components, unitCost });
        for (const itemId of components) needed.set(itemId, (needed.get(itemId) || 0) + qty);
      }
      if (!lines.length) throw new InputError('Tambahkan minimal satu paket.');
      for (const [key, quantity] of needed) {
        if (!(await db.run('UPDATE items SET stock = stock - ? WHERE id = ? AND stock >= ? AND active = 1', quantity, key, quantity)).changes) throw new InputError('Stok komponen tidak cukup. Kurangi jumlah paket dan coba lagi.');
      }
      const total = lines.reduce((sum, line) => sum + line.price * line.qty, 0);
      const dp = Math.ceil(total / 2);
      await db.run(`INSERT INTO orders (id,name,phone,method,recipient,address,message,total,dp,created,status,lines,reseller_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, orderId, name, phone, method, recipient,
        recipientPhone ? address + ' · ' + recipientPhone : address, message, total, dp, new Date().toISOString(), statuses[0],
        JSON.stringify(lines), reseller?.reseller_id ?? null);
      return orderId;
    });
  }

  function login(error = '') {
    return layout('Masuk penjual', `<section class="panel login"><h1>Masuk penjual</h1>
      ${error ? `<p class="error" role="alert">${error}</p>` : ''}
      <form action="/owner/login" method="post">
      <label>Username<input name="username" required autocomplete="username"></label>
      <label>Password<input name="password" required type="password" autocomplete="current-password"></label>
      <button class="button">Masuk</button></form></section>`);
  }

  function ownerShell(session, tab, contents) {
    const tabs = { pesanan: 'Pesan', paket: 'Katalog', barang: 'Stok', laporan: 'Laporan', reseller: 'Reseller' };
    return layout('Panel penjual', `<section class="owner-window" aria-label="Panel penjual">
      <aside class="owner-sidebar">
        <div class="owner-header">
          <button type="button" id="owner-toggle" aria-expanded="false" aria-controls="owner-menu" aria-label="Menu penjual" hidden>
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 5h18M3 12h18M3 19h18"/></svg>
          </button>
          <div><strong>PESAN HAMPERS</strong><small>Panel penjual</small></div>
        </div>
        <nav class="owner-nav" id="owner-menu" aria-label="Menu penjual">
          ${Object.entries(tabs).map(([key, label]) =>
            `<a href="/owner?tab=${key}" ${tab === key ? 'aria-current="page"' : ''}>${label}</a>`).join('')}
          <form action="/owner/logout" method="post">
            <input type="hidden" name="csrf" value="${session.csrf}"><button>Logout</button>
          </form>
        </nav>
      </aside>
      <div class="owner-content">${contents}</div></section>`);
  }

  const orderSources = {
    semua: { label: 'Semua', clause: '', empty: '' },
    umum: { label: 'Pembeli umum', clause: 'AND reseller_id IS NULL', empty: ' dari pembeli umum' },
    reseller: { label: 'Reseller', clause: 'AND reseller_id IS NOT NULL', empty: ' dari reseller' }
  };
  const orderSource = value => Object.hasOwn(orderSources, value) ? value : 'semua';

  async function ownerOrders(session, notice, history, source) {
    const csrf = `<input type="hidden" name="csrf" value="${session.csrf}">`;
    const activeStatuses = statuses.slice(0, -1);
    const orders = await db.all(`SELECT * FROM orders WHERE status ${history ? 'NOT IN' : 'IN'} (?,?,?)
      ${orderSources[source].clause} ORDER BY created DESC`, ...activeStatuses);
    const sourceFilter = source === 'semua' ? '' : '&amp;source=' + source;
    const currentView = history ? '&amp;view=riwayat' : '';
    const actionLabels = ['Tandai lunas', 'Tandai siap diserahkan', 'Selesaikan pesanan'];
    const orderCards = orders.map(order => {
      const stage = statuses.indexOf(order.status);
      const next = statuses[stage + 1];
      const tone = stage === 0 ? ' owner-order-pending' : order.status === 'Dibatalkan' ? ' owner-order-cancelled' : '';
      return `<article class="panel owner-order">
        <div class="owner-order-top"><div class="owner-order-name">
          <h3>${escape(order.name)}</h3>
          ${order.reseller_id ? '<span class="owner-badge">Reseller</span>' : ''}
        </div>
          <span class="owner-badge${tone}">${escape(order.status)}</span></div>
        <p class="meta">PH-${escape(order.id.toUpperCase())} · ${dateFormat.format(new Date(order.created))}</p>
        <p>${escape(order.phone)} · ${methodLabel(order.method)}</p>
        ${order.recipient ? `<p>${escape(order.recipient)} · ${escape(order.address)}</p>` : ''}
        ${order.message ? `<p>Ucapan · ${escape(order.message)}</p>` : ''}
        <ul>${JSON.parse(order.lines).map(line => `<li>${line.qty} × ${escape(line.name)} · ${rupiah(line.price)} / paket</li>`).join('')}</ul>
        <footer class="owner-order-footer">
        <p>${order.method === 'delivery' ? orderAmount(order) : `Total <strong>${rupiah(order.total)}</strong>`}</p>
        <p class="owner-order-payment">DP 50% <strong>${rupiah(order.dp ?? Math.ceil(order.total / 2))}</strong> · Sisa <strong>${rupiah(order.total - (order.dp ?? Math.ceil(order.total / 2)))}</strong></p>
        ${history ? '' : `<form method="post" action="/owner/status" class="owner-actions">${csrf}
          <input type="hidden" name="source" value="${source}">
          <input type="hidden" name="id" value="${escape(order.id)}">
          ${stage === 0 ? '<button name="status" value="Dibatalkan">Batalkan</button>' : ''}
          <button class="button" name="status" value="${next}">${actionLabels[stage]}</button>
        </form>`}</footer></article>`;
    }).join('');
    const empty = history ? 'Belum ada riwayat pesanan' : 'Belum ada pesanan aktif';
    return ownerShell(session, 'pesanan', `<div class="owner-heading"><h1>Pesanan</h1></div>
      <div class="owner-order-toolbar">
        <nav class="owner-order-nav" aria-label="Tampilan pesanan">
          <a href="/owner?tab=pesanan${sourceFilter}" ${history ? '' : 'aria-current="page"'}>Aktif</a>
          <a href="/owner?tab=pesanan&amp;view=riwayat${sourceFilter}" ${history ? 'aria-current="page"' : ''}>Riwayat</a>
        </nav>
        <form class="owner-order-filter" method="get" action="/owner">
          <input type="hidden" name="tab" value="pesanan">
          ${history ? '<input type="hidden" name="view" value="riwayat">' : ''}
          <label for="order-source">Sumber</label>
          <select id="order-source" name="source">${Object.entries(orderSources).map(([key, item]) =>
            `<option value="${key}" ${key === source ? 'selected' : ''}>${item.label}</option>`).join('')}</select>
          <button id="order-source-submit" type="submit">Terapkan</button>
        </form>
      </div>${notice}
      <div class="owner-list">${orderCards || `<section class="owner-orders-empty">
        <h2>${empty}${orderSources[source].empty}</h2>
        ${source === 'semua' ? `<p>${history ? 'Pesanan selesai atau dibatalkan akan tampil di sini.' : 'Pesanan yang perlu ditangani akan muncul di sini.'}</p>` :
          `<a href="/owner?tab=pesanan${currentView}">Lihat semua pesanan</a>`}
      </section>`}</div>`);
  }

  async function ownerReport(session, notice, fields) {
    const expenses = await db.all('SELECT name, amount, created FROM operating_expenses ORDER BY created DESC');
    const operatingCost = expenses.reduce((sum, expense) => sum + expense.amount, 0);
    const currentCosts = new Map((await inventory()).map(item => [item.id, item.cost]));
    const orders = await db.all('SELECT lines FROM orders WHERE status IN (?,?,?)', ...statuses.slice(1));
    const sales = new Map();
    let quantity = 0;
    let revenue = 0;
    let cogs = 0;
    let estimated = false;
    for (const order of orders) {
      for (const line of JSON.parse(order.lines)) {
        const amount = line.qty * line.price;
        const current = sales.get(line.name) || { qty: 0, amount: 0 };
        current.qty += line.qty;
        current.amount += amount;
        sales.set(line.name, current);
        quantity += line.qty;
        revenue += amount;
        const hasCost = Number.isSafeInteger(line.unitCost);
        if (!hasCost) estimated = true;
        const unitCost = hasCost ? line.unitCost :
          line.components.reduce((sum, itemId) => sum + currentCosts.get(itemId), 0);
        cogs += unitCost * line.qty;
      }
    }
    const breakdown = [...sales.entries()].sort((a, b) => b[1].amount - a[1].amount)
      .map(([name, line]) => `<tr><th scope="row">${escape(name)}</th><td>${line.qty}</td><td>${rupiah(line.amount)}</td></tr>`).join('');
    const gross = revenue - cogs;
    const total = amount => Number.isFinite(amount) ? rupiah(amount) : 'Data harga awal belum lengkap';
    const expenseRows = expenses.map(expense => `<tr><th scope="row">${escape(expense.name)}
      <small>${dateFormat.format(new Date(expense.created))}</small></th><td>${rupiah(expense.amount)}</td></tr>`).join('');
    return ownerShell(session, 'laporan', `<h1>Laporan penjualan</h1>${notice}
      <p class="owner-description">Seluruh periode · Pesanan yang sudah ditandai lunas · Laba paket di luar ongkir dan biaya operasional</p>
      <dl class="owner-report">
        <div><dt>Pesanan lunas</dt><dd>${orders.length}</dd></div>
        <div><dt>Paket terjual</dt><dd>${quantity}</dd></div>
        <div><dt>Pendapatan paket</dt><dd>${rupiah(revenue)}</dd></div>
        <div><dt>Harga pokok penjualan</dt><dd>${total(cogs)}</dd></div>
        <div><dt>Laba kotor</dt><dd>${total(gross)}</dd></div>
        <div><dt>Laba bersih</dt><dd>${total(gross)}</dd></div>
      </dl>
      ${estimated ? '<p class="owner-description">Laba mencakup estimasi untuk pesanan lama berdasarkan harga awal komponen saat ini.</p>' : ''}
      ${breakdown ? `<table class="owner-sales"><caption>Penjualan per paket</caption>
        <thead><tr><th scope="col">Paket</th><th scope="col">Jumlah</th><th scope="col">Pendapatan</th></tr></thead>
        <tbody>${breakdown}</tbody></table>` : '<p>Belum ada pesanan lunas.</p>'}
      <section class="owner-expenses">
        <h2>Biaya operasional</h2>
        <p class="owner-description">Total biaya tercatat ${rupiah(operatingCost)}. Biaya ini dicatat terpisah dari laba paket.</p>
        <form class="owner-editor" action="/owner/expense" method="post">
          <input type="hidden" name="csrf" value="${session.csrf}">
          <input type="hidden" name="expenseId" value="${id()}">
          <label>Nama biaya<input name="name" maxlength="100" required value="${escape(fields?.get('name') ?? '')}"></label>
          <label>Jumlah (Rp)<input type="number" name="amount" min="1" max="1000000000" required value="${escape(fields?.get('amount') ?? '')}"></label>
          <div class="owner-actions"><button class="button">Catat biaya</button></div>
        </form>
        ${expenseRows ? `<table class="owner-sales"><caption>Riwayat biaya</caption>
          <thead><tr><th scope="col">Biaya</th><th scope="col">Jumlah</th></tr></thead><tbody>${expenseRows}</tbody></table>` : '<p>Belum ada biaya operasional tercatat.</p>'}
      </section>`);
  }

  async function ownerPage(session, query, error = '', fields) {
    const tab = ['barang', 'paket', 'laporan', 'reseller'].includes(query.get('tab')) ? query.get('tab') : 'pesanan';
    const notice = error ? `<p class="error" role="alert">${escape(error)}</p>` :
      query.get('saved') === '1' ? '<p class="owner-notice" role="status">Perubahan tersimpan.</p>' : '';
    if (tab === 'pesanan') return ownerOrders(session, notice, query.get('view') === 'riwayat', orderSource(query.get('source')));
    if (tab === 'reseller') return ownerResellers(session, notice);
    if (tab === 'laporan') return ownerReport(session, notice, fields);

    const isItem = tab === 'barang';
    const kind = isItem ? 'item' : 'package';
    const label = isItem ? 'barang' : 'paket';
    const base = '/owner?tab=' + tab;
    const action = query.get('action');
    const csrf = `<input type="hidden" name="csrf" value="${session.csrf}">`;
    const items = await inventory();
    const entries = isItem ? items : await products();
    const entry = entries.find(row => row.id === Number(query.get('id')));
    const back = `<a class="owner-control" href="${base}">Batal</a>`;

    if (action === 'add' || (action === 'edit' && entry?.active)) {
      const value = key => escape(fields?.get(key) ?? entry?.[key] ?? '');
      const selected = fields ? fields.getAll('component').map(Number) : entry && !isItem ? componentsOf(entry) : [];
      const options = isItem ? '' : items.filter(item => item.active).map(item =>
        `<label class="component"><input type="checkbox" name="component" value="${item.id}" ${selected.includes(item.id) ? 'checked' : ''}> ${escape(item.name)}</label>`).join('');
      const editor = `<form class="owner-editor" method="post" action="/owner/${kind}" ${isItem ? '' : 'enctype="multipart/form-data"'}>${csrf}
        ${entry && action === 'edit' ? `<input type="hidden" name="id" value="${entry.id}">${isItem ? `<input type="hidden" name="previousStock" value="${entry.stock}">` : ''}` : ''}
        <label>Nama ${label}<input name="name" maxlength="100" required value="${value('name')}"></label>
        ${isItem ? `
          <label>Harga awal per item (Rp)<input type="number" name="cost" min="0" max="100000000" required value="${value('cost')}"></label>
          <label>Harga jual per item (Rp)<input type="number" name="sell_price" min="0" max="100000000" required value="${value('sell_price')}"></label>
          <label>Stok tersedia<input type="number" name="stock" min="0" max="1000000" required value="${value('stock')}"></label>` : `
          <label>Harga jual paket (Rp)<input type="number" name="price" min="1" max="100000000" required value="${value('price')}"></label>
          <label>Harga reseller (Rp) <small>Kosongkan jika paket belum ditawarkan ke reseller</small>
            <input type="number" name="reseller_price" min="1" max="100000000" value="${value('reseller_price')}"></label>
          <label>Deskripsi<textarea name="description" maxlength="500" rows="3" required>${value('description')}</textarea></label>
          ${entry?.has_image ? `<img class="owner-photo" src="/foto-paket/${entry.id}" alt="Foto paket saat ini">
            <label class="component"><input type="checkbox" name="removeImage" value="1" ${fields?.get('removeImage') === '1' ? 'checked' : ''}> Hapus foto saat ini</label>` : ''}
          <label>Foto katalog <small>JPG, PNG, atau WebP · Maksimal ${maxImageMegabytes} MB</small>
            <input type="file" name="image" accept="image/jpeg,image/png,image/webp"></label>
          <fieldset><legend>Komponen paket</legend>${options || '<p>Tambahkan barang terlebih dahulu.</p>'}</fieldset>`}
        <div class="owner-actions">${back}<button class="button" ${isItem || options ? '' : 'disabled'}>Simpan</button></div>
      </form>`;
      return ownerShell(session, tab, `<h1>${action === 'edit' ? 'Edit' : 'Tambah'} ${label}</h1>${notice}${editor}`);
    }

    const archiveForm = (row, button) => `<form method="post" action="/owner/${kind}/archive">${csrf}
      <input type="hidden" name="id" value="${row.id}"><input type="hidden" name="active" value="${row.active ? 0 : 1}">
      <button type="submit">${button}</button></form>`;

    if (action === 'archive' && entry?.active) {
      return ownerShell(session, tab, `<h1>Arsipkan ${escape(entry.name)}?</h1>${notice}
        <p class="owner-description">Data dapat diaktifkan kembali melalui Arsip.</p>
        <div class="owner-actions">${back}${archiveForm(entry, 'Arsipkan')}</div>`);
    }

    const record = row => {
      const stock = isItem ? row.stock : availability(row, items);
      const name = escape(row.name);
      const badge = row.active ? `<span class="owner-badge${stock < 5 ? ' owner-low' : ''}">${stock} tersedia</span>` : '';
      const actionLink = (action, label) => `<a class="owner-control${isItem ? ' owner-icon-control' : ''}"
        href="${base}&amp;action=${action}&amp;id=${row.id}"${isItem ? ` aria-label="${label} ${name}" title="${label}"` : ''}>${isItem
          ? `<span class="owner-icon owner-icon-${action}" aria-hidden="true"></span>` : label}</a>`;
      const actions = row.active ? actionLink('edit', 'Edit') + actionLink('archive', 'Arsipkan') : archiveForm(row, 'Aktifkan kembali');
      if (isItem) return `<article class="owner-record owner-stock-card">
        <div class="owner-stock-heading"><h3>${name}</h3>${badge}</div>
        <div class="owner-stock-details">
          <dl class="owner-stock-prices">
            <div><dt>Harga awal</dt><dd>${rupiah(row.cost)}</dd></div>
            <div><dt>Harga jual</dt><dd>${row.sell_price === null ? 'Belum diisi' : rupiah(row.sell_price)}</dd></div>
          </dl>
          <div class="owner-actions">${actions}</div>
        </div>
      </article>`;
      return `<article class="owner-record"><h3>${name}</h3>
        <div class="owner-record-meta"><strong>${rupiah(row.price)} / paket</strong>${badge}</div>
        ${row.reseller_price === null ? '' : `<p>Harga reseller · ${rupiah(row.reseller_price)}</p>`}
        <p class="owner-description">${escape(row.description)}</p>
        <div class="owner-actions">${actions}</div>
      </article>`;
    };
    const active = entries.filter(row => row.active);
    const archived = entries.filter(row => !row.active);
    return ownerShell(session, tab, `<div class="owner-heading"><h1>${isItem ? 'Daftar barang' : 'Paket hampers'}</h1>
      <a class="button" href="${base}&amp;action=add">+ ${isItem ? 'Barang' : 'Paket'}</a></div>${notice}
      <div class="owner-list">${active.map(record).join('') || '<p>Belum ada data aktif.</p>'}</div>
      <details class="owner-archive" ${error ? 'open' : ''}><summary>Arsip (${archived.length})</summary>
        <div class="owner-list">${archived.map(record).join('') || '<p>Arsip kosong.</p>'}</div></details>`);
  }

  function respond(res, status, body, type = 'text/html; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': type });
    res.end(body);
  }

  function redirect(res, path) {
    res.writeHead(303, { Location: path });
    res.end();
  }

  async function form(req, allowImage = false) {
    const contentType = req.headers['content-type'] || '';
    if (allowImage && contentType.startsWith('multipart/form-data;')) {
      const chunks = [];
      let size = 0;
      const limit = maxImageBytes + 16 * 1024;
      const declaredSize = Number(req.headers['content-length']);
      if (declaredSize > limit) {
        req.resume();
        throw new InputError(`Foto katalog maksimal ${maxImageMegabytes} MB.`);
      }
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > limit) {
          req.resume();
          throw new InputError(`Foto katalog maksimal ${maxImageMegabytes} MB.`);
        }
        chunks.push(chunk);
      }
      try {
        return await new Response(Buffer.concat(chunks), {headers: {'Content-Type': contentType}}).formData();
      } catch {
        throw new InputError('Unggahan foto tidak valid.');
      }
    }
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) {
      body += chunk.toString();
      if (body.length > 12000) throw new InputError('Formulir terlalu panjang.');
    }
    return new URLSearchParams(body);
  }

  function cookie(res, value, ttl) {
    res.setHeader('Set-Cookie', `owner_session=${value}; Path=/owner; HttpOnly; SameSite=Strict; Max-Age=${ttl}${(hosted || secureCookies) ? '; Secure' : ''}`);
  }

  async function updateStatus(fields) {
    await db.transaction(async db => {
      const order = await db.get('SELECT * FROM orders WHERE id = ?', fields.get('id'));
      if (!order) throw new InputError('Pesanan tidak ditemukan.');
      const desired = fields.get('status');
      const next = statuses[statuses.indexOf(order.status) + 1];
      const cancellation = order.status === statuses[0] && desired === 'Dibatalkan';
      if (!cancellation && (!statuses.includes(order.status) || !next || desired !== next)) throw new InputError('Perubahan status tidak valid.');
      if (cancellation) {
        for (const line of JSON.parse(order.lines)) {
          for (const itemId of line.components) await db.run('UPDATE items SET stock = stock + ? WHERE id = ?', line.qty, itemId);
        }
      }
      await db.run('UPDATE orders SET status = ? WHERE id = ?', desired, order.id);
    });
  }

  function integer(fields, key, minimum, maximum) {
    const raw = fields.get(key);
    const value = Number(raw);
    if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw new InputError('Nilai barang atau harga tidak valid.');
    return value;
  }

  async function catalogImage(file) {
    if (file === null || file === '' || (file instanceof File && !file.size)) return null;
    if (!(file instanceof File) || file.size > maxImageBytes) {
      throw new InputError(`Pilih foto katalog yang berukuran maksimal ${maxImageMegabytes} MB.`);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { mime: 'image/png', bytes };
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { mime: 'image/jpeg', bytes };
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', bytes };
    throw new InputError('Gunakan foto JPG, PNG, atau WebP.');
  }

  async function saveCatalogEntry(isItem, fields) {
    const key = fields.has('id') ? integer(fields, 'id', 1, Number.MAX_SAFE_INTEGER) : null;
    const name = String(fields.get('name') || '').trim();
    if (!name || name.length > 100) throw new InputError('Isi nama dengan maksimal 100 karakter.');
    if (isItem) {
      const cost = integer(fields, 'cost', 0, 100000000);
      const sellPrice = fields.has('sell_price') ? integer(fields, 'sell_price', 0, 100000000) : null;
      const stock = integer(fields, 'stock', 0, 1000000);
      if (key === null) {
        await db.run('INSERT INTO items (name,cost,stock,sell_price) VALUES (?,?,?,?)', name, cost, stock, sellPrice);
      } else {
        const previous = integer(fields, 'previousStock', 0, Number.MAX_SAFE_INTEGER);
        const result = await db.run('UPDATE items SET name = ?, cost = ?, stock = ?, sell_price = COALESCE(?, sell_price) WHERE id = ? AND stock = ?', name, cost, stock, sellPrice, key, previous);
        if (!result.changes) throw new InputError('Stok berubah atau barang tidak ditemukan. Buka ulang panel penjual.');
      }
      return;
    }
    const description = String(fields.get('description') || '').trim();
    const price = integer(fields, 'price', 1, 100000000);
    const resellerPrice = fields.get('reseller_price') ? integer(fields, 'reseller_price', 1, price) : null;
    const components = [...new Set(fields.getAll('component').map(Number))];
    if (!description || description.length > 500 || !components.length) throw new InputError('Isi deskripsi dan pilih minimal satu komponen.');
    const image = await catalogImage(fields.get('image'));
    await db.transaction(async db => {
      const items = await inventory(db);
      if (!components.every(component => items.some(item => item.id === component && item.active))) {
        throw new InputError('Pilih komponen yang masih aktif.');
      }
      const recipe = JSON.stringify(components);
      let packageId = key;
      if (key === null) {
        packageId = (await db.run('INSERT INTO packages (name,description,price,components,reseller_price) VALUES (?,?,?,?,?)', name, description, price, recipe, resellerPrice)).lastInsertRowid;
      } else if (!(await db.run('UPDATE packages SET name = ?, description = ?, price = ?, components = ?, reseller_price = CASE WHEN ? THEN ? ELSE reseller_price END WHERE id = ?', name, description, price, recipe, Number(fields.has('reseller_price')), resellerPrice, key)).changes) {
        throw new InputError('Paket tidak ditemukan.');
      }
      if (image) await db.run('INSERT OR REPLACE INTO package_images (package_id,mime,bytes) VALUES (?,?,?)', packageId, image.mime, image.bytes);
      else if (fields.get('removeImage') === '1') await db.run('DELETE FROM package_images WHERE package_id = ?', packageId);
    });
  }

  async function archiveCatalogEntry(isItem, fields) {
    const key = integer(fields, 'id', 1, Number.MAX_SAFE_INTEGER);
    const active = integer(fields, 'active', 0, 1);
    const table = isItem ? 'items' : 'packages';
    await db.transaction(async db => {
      if (isItem && !active && (await activeProducts(db)).some(product => componentsOf(product).includes(key))) {
        throw new InputError('Barang masih dipakai paket aktif. Ubah komposisi atau arsipkan paket terlebih dahulu.');
      }
      if (!isItem && active) {
        const product = (await products(db)).find(entry => entry.id === key);
        const items = await inventory(db);
        if (!product || !componentsOf(product).every(component => items.some(item => item.id === component && item.active))) {
          throw new InputError('Aktifkan kembali semua komponen sebelum mengaktifkan paket.');
        }
      }
      if (!(await db.run('UPDATE ' + table + ' SET active = ? WHERE id = ?', active, key)).changes) throw new InputError('Data tidak ditemukan.');
    });
  }

  const resellerStatuses = {
    draft: 'Lengkapi pengajuan',
    pending: 'Menunggu persetujuan',
    active: 'Aktif',
    rejected: 'Pengajuan ditolak',
    disabled: 'Akun dinonaktifkan'
  };
  const csrfField = session => `<input type="hidden" name="csrf" value="${session.csrf}">`;
  const resellerLogout = (session, label = 'Keluar') => `<form action="/reseller/logout" method="post">
    ${csrfField(session)}<button class="owner-control">${label}</button></form>`;

  function resellerHeader(session, title, history = false) {
    return `<header class="panel reseller-header">
      <div><h1>${title}</h1>${history ? '<a class="reseller-back" href="/reseller">Kembali ke katalog reseller</a>' : ''}</div>
      <details class="reseller-account" data-reseller-account>
        <summary aria-label="Menu akun reseller" title="Menu akun reseller"><span class="reseller-account-icon" aria-hidden="true"></span></summary>
        <div class="reseller-account-popover">
          <div class="reseller-account-info">
            <strong>${escape(session.username)}</strong>
            <span>${escape(session.email)}</span>
            <span>${escape(session.phone)}</span>
          </div>
          <nav aria-label="Akun reseller">
            <a href="/reseller?view=riwayat"${history ? ' aria-current="page"' : ''}>Riwayat pesanan</a>
            ${resellerLogout(session)}
          </nav>
        </div>
      </details>
    </header>`;
  }

  function resellerLogin(csrf) {
    return layout('Masuk ke akun reseller', `<section class="panel reseller-login" aria-labelledby="reseller-login-title">
      <h1 id="reseller-login-title">Masuk ke akun reseller</h1>
      <p class="reseller-login-intro">Lihat harga khusus dan pantau pesanan Anda.</p>
      ${firebase ? `<div class="reseller-login-action">
        <button id="google-sign-in" class="google-sign-in" type="button" disabled
          data-firebase="${escape(JSON.stringify(firebase.config))}" data-csrf="${csrf}">
          ${googleMark ? '<img src="/google-mark.png" alt="" width="18" height="18">' : ''}
          <span>login dengan google</span>
        </button>
        <p role="alert" id="login-error" class="reseller-login-error"></p>
        <noscript>Aktifkan JavaScript untuk masuk dengan Google.</noscript>
        <script type="module" src="/reseller-login.js"></script>
      </div>` : '<p>Firebase Authentication belum dikonfigurasi.</p>'}
      <a class="reseller-login-back" href="/"><span aria-hidden="true">←</span> Kembali ke katalog</a>
    </section>`);
  }

  function resellerApplication(session, error = '', fields) {
    const application = `<form id="reseller-application" action="/reseller/daftar" method="post">${csrfField(session)}
      <label>Username<input name="username" autocomplete="username" maxlength="100" required value="${escape(fields?.get('username') || '')}"></label>
      <label>Nomor WhatsApp<input name="phone" type="tel" maxlength="25" required value="${escape(fields?.get('phone') || '')}"></label></form>`;
    const statusMessage = session.status === 'pending' ? '<span data-auto-approve aria-hidden="true"></span>' : '';
    const checkStatus = session.status !== 'draft' ? `<form action="/reseller/cek-status" method="post">${csrfField(session)}<button class="button" type="submit">Cek status persetujuan</button></form>` : '';
    const accountActions = session.status !== 'draft'
      ? `<div class="reseller-account-actions">${checkStatus}${resellerLogout(session)}</div>`
      : `<div class="reseller-account-actions">${resellerLogout(session, 'Batal')}<button class="button" type="submit" form="reseller-application">Ajukan akses</button></div>`;
    return layout('Akun reseller', `<section class="panel login"><h1>${resellerStatuses[session.status]}</h1>
      <p>${escape(session.email)}</p>
      ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ''}
      ${statusMessage}
      ${session.status === 'draft' ? application : '<p>Hubungi penjual jika ada pertanyaan tentang akses reseller.</p>'}
      ${accountActions}</section>`);
  }

  async function ownerResellers(session, notice) {
    const accounts = await db.all(`SELECT id, email, phone, status, business AS username FROM resellers WHERE status <> 'draft'
      ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, business, id`);
    const cards = accounts.map(account => {
      const actions = account.status === 'pending' ? { active: 'Setujui', rejected: 'Tolak' } :
        account.status === 'active' ? { disabled: 'Nonaktifkan' } : { active: 'Aktifkan' };
      return `<article class="panel owner-order owner-reseller-card"><div class="owner-reseller-info"><h3>${escape(account.username)}</h3>
        <p>${escape(account.email)} · ${escape(account.phone)}</p>
        <p class="meta">${resellerStatuses[account.status]}</p></div>
        <div class="owner-reseller-actions"><form action="/owner/reseller/status" method="post" class="owner-actions">${csrfField(session)}
          <input type="hidden" name="id" value="${account.id}">
          <input type="hidden" name="previous" value="${account.status}">
          ${Object.entries(actions).map(([status, label]) => `<button name="status" value="${status}">${label}</button>`).join('')}
        </form>
          <button class="icon-button danger" type="button" aria-label="Hapus ${escape(account.username)}" title="Hapus user" data-delete-dialog="delete-${account.id}">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>
          </button>
        </div>
        <dialog class="delete-dialog" id="delete-${account.id}">
          <form action="/owner/reseller/delete" method="post">${csrfField(session)}
            <input type="hidden" name="id" value="${account.id}">
            <h3>Hapus user reseller?</h3><p>${escape(account.email)}</p>
            <label>Password owner<input type="password" name="ownerPassword" required autocomplete="current-password"></label>
            <div class="dialog-actions"><button type="button" data-dialog-cancel>Cancel</button><button class="danger-action" name="delete" value="1">Delete</button></div>
          </form>
        </dialog></article>`;
    }).join('');
    return ownerShell(session, 'reseller', `<h1>Akun reseller</h1>${notice}
      <div class="owner-list">${cards || '<p>Belum ada pengajuan reseller.</p>'}</div>`);
  }

  async function resellerOrders(session, selectedId) {
    const orders = await db.all('SELECT * FROM orders WHERE reseller_id = ? ORDER BY created DESC', session.reseller_id);
    const cards = orders.map(order => `<article class="panel owner-order" id="order-${order.id}">
      <h2>PH-${order.id.toUpperCase()}</h2>
      <p class="meta">${dateFormat.format(new Date(order.created))} · ${escape(order.status)}</p>
      <ul>${JSON.parse(order.lines).map(line => `<li>${line.qty} × ${escape(line.name)} · ${rupiah(line.price)} / paket</li>`).join('')}</ul>
      <p>${methodLabel(order.method)}${order.recipient ? ' · ' + escape(order.recipient) + ' · ' + escape(order.address) : ''}</p>
      <strong>${orderAmount(order)}</strong>
      <p>DP 50% ${rupiah(order.dp ?? Math.ceil(order.total / 2))} · Sisa ${rupiah(order.total - (order.dp ?? Math.ceil(order.total / 2)))}</p>
      ${order.status === statuses[0] ? `<p>${escape(paymentInstructions || 'Hubungi penjual untuk instruksi pembayaran.')}</p>` : ''}
    </article>`).join('');
    return layout('Riwayat pesanan reseller', `${resellerHeader(session, 'Riwayat pesanan', true)}
      ${orders.some(order => order.id === selectedId) ? '<p role="status">Pesanan tercatat.</p>' : ''}
      <div class="owner-list">${cards || '<p>Belum ada pesanan.</p>'}</div>`);
  }

  function setResellerCookie(res, name, value, path, ttl) {
    const cookie = `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${ttl}${hosted || secureCookies ? '; Secure' : ''}`;
    const current = res.getHeader('Set-Cookie');
    const cookies = current ? (Array.isArray(current) ? current : [current]) : [];
    res.setHeader('Set-Cookie', [...cookies, cookie]);
  }

  async function handleReseller(req, res, path, query) {
    const cookies = req.headers.cookie || '';
    const token = /(?:^|;\s*)reseller_session=([a-f0-9]{24})(?:;|$)/.exec(cookies)?.[1];
    const session = token ? await db.get(`SELECT reseller_sessions.csrf, reseller_sessions.reseller_id,
      resellers.email, resellers.business AS username, resellers.phone, resellers.status
      FROM reseller_sessions JOIN resellers ON resellers.id = reseller_sessions.reseller_id
      WHERE token = ? AND expires > ?`, token, Date.now()) : null;

    if (req.method === 'GET') {
      if (path === '/login') {
        if (session) return redirect(res, '/reseller');
        const csrf = id();
        if (firebase) {
          const authOrigin = 'https://' + firebase.config.authDomain;
          res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' https://www.gstatic.com https://apis.google.com; connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com; frame-src ${authOrigin}; frame-ancestors 'none'; form-action 'self'`);
          res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
          setResellerCookie(res, 'reseller_login', csrf, '/login/firebase', 600);
        }
        return respond(res, 200, resellerLogin(csrf));
      }
      if (path === '/reseller') {
        if (!session) return redirect(res, '/login');
        if (session.status !== 'active') return respond(res, 200, resellerApplication(session));
        if (query.get('view') === 'riwayat') return respond(res, 200, await resellerOrders(session, query.get('pesanan')));
        return respond(res, 200, await storefront('', undefined, session));
      }
    }

    if (req.method === 'POST' && path === '/login/firebase' && firebase) {
      const fields = await form(req);
      const csrf = /(?:^|;\s*)reseller_login=([a-f0-9]{24})(?:;|$)/.exec(cookies)?.[1];
      if (!csrf || !same(fields.get('csrf') || '', csrf)) {
        return respond(res, 403, 'Permintaan ditolak.', 'text/plain');
      }
      let identity;
      try {
        identity = await firebase.finish(fields.get('token') || '');
      } catch {
        return respond(res, 502, 'Firebase belum dapat memverifikasi akun.', 'text/plain');
      }
      if (!identity) return respond(res, 401, 'Token Firebase tidak valid.', 'text/plain');
      const fresh = id();
      const now = Date.now();
      await db.transaction(async db => {
        await db.run(`INSERT INTO resellers (id,google_sub,email) VALUES (?,?,?)
          ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email`, id(), identity.sub, identity.email);
        const account = await db.get('SELECT id FROM resellers WHERE google_sub = ?', identity.sub);
        await db.run('DELETE FROM reseller_sessions WHERE expires <= ? OR token = ?', now, token ?? '');
        await db.run('INSERT INTO reseller_sessions (token,reseller_id,csrf,expires) VALUES (?,?,?,?)',
          fresh, account.id, id(), now + sessionLifetime);
      });
      setResellerCookie(res, 'reseller_session', fresh, '/', sessionLifetime / 1000);

      setResellerCookie(res, 'reseller_login', '', '/login/firebase', 0);
      return respond(res, 204, '');
    }

    if (req.method === 'POST' && ['/reseller/logout', '/reseller/daftar', '/reseller/cek-status', '/reseller/auto-approve', '/reseller/pesan'].includes(path)) {
      if (!session) return redirect(res, '/login');
      const fields = await form(req);
      if (fields.get('csrf') !== session.csrf) return respond(res, 403, 'Permintaan ditolak.', 'text/plain');
      if (path === '/reseller/logout') {
        await db.run('DELETE FROM reseller_sessions WHERE token = ?', token);
        setResellerCookie(res, 'reseller_session', '', '/', 0);
        return redirect(res, '/login');
      }
      if (path === '/reseller/cek-status') {
        const current = await db.get('SELECT status FROM resellers WHERE id = ?', session.reseller_id);
        if (current?.status === 'active') return redirect(res, '/reseller');
        return respond(res, 200, resellerApplication({...session, status: current?.status || session.status}));
      }
      if (path === '/reseller/auto-approve') {
        await db.run("UPDATE resellers SET status = 'active' WHERE id = ? AND status = 'pending'", session.reseller_id);
        return respond(res, 204, '');
      }
      if (path === '/reseller/daftar') {
        if (session.status !== 'draft') return redirect(res, '/reseller');
        const username = (fields.get('username') || '').trim();
        const phone = (fields.get('phone') || '').trim();
        if (!username || username.length > 100 || !/^[+0-9() -]{7,25}$/.test(phone)) {
          return respond(res, 422, resellerApplication(session, 'Isi username dan nomor WhatsApp yang valid.', fields));
        }
        await db.run("UPDATE resellers SET business = ?, phone = ?, status = 'pending' WHERE id = ? AND status = 'draft'",
          username, phone, session.reseller_id);
        return redirect(res, '/reseller');
      }
      if (session.status !== 'active') return respond(res, 403, resellerApplication(session));
      try {
        const orderId = await createOrder(fields, session);
        return redirect(res, '/reseller?view=riwayat&pesanan=' + orderId + '#order-' + orderId);
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        const active = await db.get("SELECT id FROM resellers WHERE id = ? AND status = 'active'", session.reseller_id);
        if (!active) return redirect(res, '/reseller');
        return respond(res, 422, await storefront(error.message, fields, session));
      }
    }
    return respond(res, 404, 'Halaman tidak ditemukan.', 'text/plain');
  }

  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, 'http://localhost');
      const routedPath = url.searchParams.get('__pesan_path');
      const path = vercelRouting && url.pathname === '/api/index' && routedPath?.startsWith('/') ? routedPath : url.pathname;
      const method = req.method;
      if (path === '/login' || path.startsWith('/login/') || path === '/reseller' || path.startsWith('/reseller/')) {
        return await handleReseller(req, res, path, url.searchParams);
      }
      if (method === 'GET' && path === '/style.css' && stylesheet) return respond(res, 200, stylesheet, 'text/css');
      if (method === 'GET' && path === '/google-mark.png' && googleMark) return respond(res, 200, googleMark, 'image/png');
      if (method === 'GET' && path === '/reseller-login.js' && loginScript) return respond(res, 200, loginScript, 'text/javascript');
      if (method === 'GET' && path === '/checkout.js' && script) return respond(res, 200, script, 'text/javascript');
      const photo = /^\/foto-paket\/(\d+)$/.exec(path);
      if (method === 'GET' && photo) {
        const image = await db.get('SELECT mime,bytes FROM package_images WHERE package_id = ?', photo[1]);
        if (!image) return respond(res, 404, 'Foto tidak ditemukan.', 'text/plain');
        return respond(res, 200, Buffer.from(image.bytes), image.mime);
      }
      if (method === 'GET' && path === '/') return respond(res, 200, await storefront());
      if (method === 'POST' && path === '/pesan') {
        const fields = await form(req);
        try { return redirect(res, '/pesanan/' + await createOrder(fields)); }
        catch (error) {
          if (!(error instanceof InputError)) throw error;
          return respond(res, 422, await storefront(error.message, fields));
        }
      }
      if (method === 'GET' && /^\/pesanan\/[a-f0-9]{24}$/.test(path)) {
        const order = await db.get('SELECT id,total,status,lines,method FROM orders WHERE id = ? AND reseller_id IS NULL', path.slice(9));
        if (order) return respond(res, 200, layout('Ringkasan pesanan', `<section class="panel confirmation"><p class="meta">PH-${order.id.toUpperCase()}</p><h1>Pesanan tercatat</h1>
          <p>${escape(order.status)}</p><ul>${JSON.parse(order.lines).map(line => `<li>${line.qty} × ${escape(line.name)}</li>`).join('')}</ul>
          <p>${methodLabel(order.method)}</p><strong>${orderAmount(order)}</strong><p>Simpan halaman ini untuk memeriksa status pesanan.</p>
          <a class="button" href="/">Kembali ke katalog</a></section>`));
      }
      if (path === '/owner' || path.startsWith('/owner/')) {
        const now = Date.now();
        const token = /(?:^|;\s*)owner_session=([a-f0-9]{24})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        const session = token ? await db.get('SELECT csrf FROM owner_sessions WHERE token = ? AND expires > ?', token, now) : null;
        if (method === 'GET' && path === '/owner/login') return redirect(res, '/owner');
        if (method === 'POST' && path === '/owner/login') {
          const fields = await form(req);
          const remote = (clientAddressHeader ? req.headers[clientAddressHeader]?.split(',')[0]?.trim() : req.socket.remoteAddress) || 'unknown';
          const correctUser = same(fields.get('username') || '', username);
          const correctPassword = same(fields.get('password') || '', password);
          const result = await db.transaction(async db => {
            await db.run('DELETE FROM owner_attempts WHERE expires <= ?', now);
            await db.run('DELETE FROM owner_sessions WHERE expires <= ?', now);
            const entry = await db.get('SELECT count,expires FROM owner_attempts WHERE address = ?', remote);
            if (entry?.count >= 8) return { status: 429, error: 'Terlalu banyak percobaan. Coba lagi dalam beberapa menit.' };
            if (!correctUser || !correctPassword) {
              await db.run('INSERT OR REPLACE INTO owner_attempts VALUES (?,?,?)', remote, (entry?.count || 0) + 1, entry?.expires || now + 300000);
              return { status: 401, error: 'Username atau password tidak sesuai.' };
            }
            await db.run('DELETE FROM owner_attempts WHERE address = ?', remote);
            if (token) await db.run('DELETE FROM owner_sessions WHERE token = ?', token);
            const fresh = id();
            await db.run('INSERT INTO owner_sessions VALUES (?,?,?)', fresh, id(), now + sessionLifetime);
            return { fresh };
          });
          if (result.error) return respond(res, result.status, login(result.error));
          cookie(res, result.fresh, sessionLifetime / 1000);
          return redirect(res, '/owner');
        }
        if (method === 'GET' && (path === '/owner' || path === '/owner/')) return respond(res, 200, session ? await ownerPage(session, url.searchParams) : login());
        if (!session) return respond(res, 401, login('Masuk terlebih dahulu.'));
        if (method === 'POST') {
          const fields = await form(req, path === '/owner/package');
          if (fields.get('csrf') !== session.csrf) return respond(res, 403, 'Permintaan ditolak.', 'text/plain');
          if (path === '/owner/logout') {
            await db.run('DELETE FROM owner_sessions WHERE token = ?', token);
            cookie(res, '', 0);
            return redirect(res, '/owner');
          }
          const tab = path.startsWith('/owner/reseller/') ? 'reseller' : path === '/owner/expense' ? 'laporan' : path === '/owner/status' ? 'pesanan' : path.startsWith('/owner/package') ? 'paket' : 'barang';
          try {
            if (path === '/owner/expense') {
              const expenseId = fields.get('expenseId') || '';
              const name = (fields.get('name') || '').trim();
              if (!/^[a-f0-9]{24}$/.test(expenseId) || !name || name.length > 100) throw new InputError('Isi nama biaya yang valid.');
              const amount = integer(fields, 'amount', 1, 1000000000);
              await db.run('INSERT OR IGNORE INTO operating_expenses (id,name,amount,created) VALUES (?,?,?,?)',
                expenseId, name, amount, new Date().toISOString());
            } else if (path === '/owner/reseller/status') {
              const previous = fields.get('previous');
              const status = fields.get('status');
              const transitions = { pending: ['active', 'rejected'], active: ['disabled'], rejected: ['active'], disabled: ['active'] };
              if (!Object.hasOwn(transitions, previous) || !transitions[previous].includes(status)) {
                throw new InputError('Perubahan status reseller tidak valid.');
              }
              const result = await db.run('UPDATE resellers SET status = ? WHERE id = ? AND status = ?',
                status, fields.get('id'), previous);
              if (!result.changes) throw new InputError('Status reseller sudah berubah. Muat ulang panel.');
            } else if (path === '/owner/reseller/delete') {
              if (!same(fields.get('ownerPassword') || '', password)) throw new InputError('Password owner salah.');
              const reseller = await db.get('SELECT id FROM resellers WHERE id = ?', fields.get('id'));
              if (!reseller) throw new InputError('Akun reseller tidak ditemukan.');
              const orders = await db.get('SELECT COUNT(*) AS total FROM orders WHERE reseller_id = ?', reseller.id);
              if (orders.total) throw new InputError('Akun memiliki pesanan. Nonaktifkan akun agar riwayat pesanan tetap aman.');
              await db.run('DELETE FROM reseller_sessions WHERE reseller_id = ?', reseller.id);
              await db.run('DELETE FROM resellers WHERE id = ?', reseller.id);
            } else if (path === '/owner/status') await updateStatus(fields);
            else if (path === '/owner/item' || path === '/owner/package') await saveCatalogEntry(tab === 'barang', fields);
            else if (path === '/owner/item/archive' || path === '/owner/package/archive') await archiveCatalogEntry(tab === 'barang', fields);
            else return respond(res, 404, 'Halaman tidak ditemukan.', 'text/plain');
          } catch (error) {
            if (!(error instanceof InputError)) throw error;
            const query = new URLSearchParams({tab});
            if (tab === 'pesanan') query.set('source', orderSource(fields.get('source')));
            if (path === '/owner/item' || path === '/owner/package') query.set('action', fields.has('id') ? 'edit' : 'add');
            if (path.endsWith('/archive') && fields.get('active') === '0') query.set('action', 'archive');
            if (fields.has('id')) query.set('id', fields.get('id'));
            const draft = error.message.startsWith('Stok berubah') ? undefined : fields;
            return respond(res, 422, await ownerPage(session, query, error.message, draft));
          }
          const view = path === '/owner/status' && isArchivedOrder(fields.get('status')) ? '&view=riwayat' : '';
          const source = tab === 'pesanan' ? orderSource(fields.get('source')) : 'semua';
          const filter = source === 'semua' ? '' : '&source=' + source;
          return redirect(res, '/owner?tab=' + tab + view + filter + '&saved=1');
        }
      }
      respond(res, 404, 'Halaman tidak ditemukan.', 'text/plain');
    } catch (error) {
      if (error instanceof InputError) return respond(res, 422, escape(error.message), 'text/plain');
      console.error(error);
      respond(res, 500, 'Terjadi kesalahan. Coba kembali.', 'text/plain');
    }
  };
}
