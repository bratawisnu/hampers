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
    if (!(await db.all('PRAGMA table_info(items)')).some(column => column.name === 'sell_price')) {
      await db.exec('ALTER TABLE items ADD COLUMN sell_price INTEGER');
    }
    if (!(await db.all('PRAGMA table_info(packages)')).some(column => column.name === 'components')) {
      await db.exec("ALTER TABLE packages ADD COLUMN components TEXT NOT NULL DEFAULT '[]'");
      await db.exec("UPDATE packages SET components = '[1,2,3]' WHERE id = 1; UPDATE packages SET components = '[3,4,5]' WHERE id = 2");
    }
  });
}

export function createApp({ db, username, password, hosted = false, vercelRouting = false, secureCookies = false, clientAddressHeader, stylesheet, script }) {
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
    <main class="shell">${contents}</main><footer class="shell">Pesan Hampers</footer></body></html>`;
  }

  async function storefront(message = '', values = new URLSearchParams()) {
    const items = await inventory();
    const cards = (await activeProducts()).map(product => {
      const stock = availability(product, items);
      const quantity = Math.min(stock, Math.max(0, Number(values.get('qty' + product.id)) || 0));
      return `<article class="product">
        <div class="catalog-card-media"><button class="catalog-preview-trigger" type="button" aria-haspopup="dialog" aria-label="Perbesar foto ${escape(product.name)}" data-preview-title="${escape(product.name)}">
        ${product.has_image
          ? `<img class="catalog-photo" src="/foto-paket/${product.id}" alt="Paket ${escape(product.name)}" loading="lazy">`
          : `<span class="art art-${product.id}" aria-hidden="true"><span class="gift"><i></i></span></span>`}
        </button>
        <button class="catalog-preview-icon catalog-download-icon catalog-card-download" type="button" aria-label="Unduh foto ${escape(product.name)}" title="Unduh foto"></button></div>
        <div class="product-info"><p class="meta">${stock ? stock + ' paket tersedia' : 'Stok habis'}</p>
        <h3>${escape(product.name)}</h3><p>${escape(product.description)}</p><strong>${rupiah(product.price)}</strong>
        <label class="quantity">Jumlah paket <input type="number" name="qty${product.id}" min="0" max="${stock}" value="${quantity}" data-price="${product.price}" data-name="${escape(product.name)}" ${stock ? '' : 'disabled'}></label></div>
      </article>`;
    }).join('');
    const field = (key, label, attrs = '') => `<label>${label}<input name="${key}" ${attrs} maxlength="100" value="${escape(values.get(key) || '')}"></label>`;
    return layout('Katalog', `<section class="hero"><div><h1>Siapkan hampers<br>untuk Lebaran.</h1><p>Pilih hampers dan sertakan ucapan Lebaran untuk keluarga, sahabat, dan rekan kerja.</p></div><div class="art" aria-hidden="true"><span class="gift"><i></i></span></div></section>
      <form action="/pesan" method="post" id="checkout">
      <h2 id="katalog">Katalog hampers</h2><div class="products">${cards || '<p>Belum ada paket tersedia.</p>'}</div>
      <section class="checkout" id="keranjang"><h2>Keranjang dan pemesanan</h2>
      ${message ? `<p role="alert" class="error">${escape(message)}</p>` : ''}
      <div class="checkout-grid"><div><fieldset><legend>Data pemesan</legend>
        ${field('name','Nama lengkap','required autocomplete="name"')}
        ${field('phone','Nomor WhatsApp','required type="tel" autocomplete="tel"')}
      </fieldset><fieldset><legend>Pemenuhan</legend>
        <label>Metode<select name="method">${Object.entries(methods).map(([key, method]) =>
        `<option value="${key}"${values.get('method') === key ? ' selected' : ''}>${method.label} - ${method.fee}</option>`).join('')}</select></label>
        <div id="delivery">${field('recipient','Nama penerima')}<label>Alamat dan kontak penerima<textarea name="address" maxlength="500" rows="2">${escape(values.get('address') || '')}</textarea></label></div>
        <label>Ucapan untuk penerima <small>Opsional</small><textarea name="message" maxlength="300" rows="2">${escape(values.get('message') || '')}</textarea></label>
      </fieldset></div>
      <aside class="summary"><h3>Ringkasan pesanan</h3><p id="cart-items">Pilih jumlah paket di katalog.</p>
        <dl><div><dt>Subtotal</dt><dd id="subtotal">Rp0</dd></div><div><dt>Ongkir</dt><dd id="shipping">Rp0</dd></div>
        <div><dt id="total-label">Total</dt><dd id="total" aria-live="polite">Rp0</dd></div></dl>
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

  async function createOrder(fields) {
    const orderId = fields.get('orderId') || '';
    if (!/^[a-f0-9]{24}$/.test(orderId)) throw new InputError('Muat ulang formulir untuk membuat pesanan.');
    return db.transaction(async db => {
      if (await db.get('SELECT id FROM orders WHERE id = ?', orderId)) return orderId;
      const read = (key, max) => {
        const value = (fields.get(key) || '').trim();
        if (value.length > max) throw new InputError('Periksa panjang data yang diisi.');
        return value;
      };
      const name = read('name', 100);
      const phone = read('phone', 100);
      const method = read('method', 10);
      const needsAddress = method === 'cod' || method === 'delivery';
      const recipient = needsAddress ? read('recipient', 100) : '';
      const address = needsAddress ? read('address', 500) : '';
      const message = read('message', 300);
      if (!name || !/^[+0-9() -]{7,25}$/.test(phone)) throw new InputError('Isi nama dan nomor WhatsApp yang valid.');
      if (!Object.hasOwn(methods, method) || (needsAddress && (!recipient || !address))) {
        throw new InputError('Lengkapi metode dan data penerima.');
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
        lines.push({ name: product.name, price: product.price, qty, components, unitCost });
        for (const itemId of components) needed.set(itemId, (needed.get(itemId) || 0) + qty);
      }
      if (!lines.length) throw new InputError('Tambahkan minimal satu paket.');
      for (const [key, quantity] of needed) {
        if (!(await db.run('UPDATE items SET stock = stock - ? WHERE id = ? AND stock >= ? AND active = 1', quantity, key, quantity)).changes) throw new InputError('Stok komponen tidak cukup. Kurangi jumlah paket dan coba lagi.');
      }
      const total = lines.reduce((sum, line) => sum + line.price * line.qty, 0);
      await db.run('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', orderId, name, phone, method, recipient, address, message, total, new Date().toISOString(), statuses[0], JSON.stringify(lines));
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
    const tabs = { pesanan: 'Order', paket: 'Catalog', barang: 'Stok', laporan: 'Laporan' };
    return layout('Panel penjual', `<section class="owner-window" aria-label="Panel penjual">
      <div class="owner-header"><div><strong>pesan hampers</strong><small>Panel penjual</small></div>
        <form action="/owner/logout" method="post"><input type="hidden" name="csrf" value="${session.csrf}"><button>Keluar</button></form></div>
      <nav class="owner-nav" aria-label="Menu penjual">${Object.entries(tabs).map(([key, label]) =>
        `<a href="/owner?tab=${key}" ${tab === key ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
      <div class="owner-content">${contents}</div></section>`);
  }

  async function ownerOrders(session, notice, history) {
    const csrf = `<input type="hidden" name="csrf" value="${session.csrf}">`;
    const activeStatuses = statuses.slice(0, -1);
    const orders = await db.all(history
      ? 'SELECT * FROM orders WHERE status NOT IN (?,?,?) ORDER BY created DESC'
      : 'SELECT * FROM orders WHERE status IN (?,?,?) ORDER BY created DESC', ...activeStatuses);
    const actionLabels = ['Tandai lunas', 'Tandai siap diserahkan', 'Selesaikan order'];
    const orderCards = orders.map(order => {
      const stage = statuses.indexOf(order.status);
      const next = statuses[stage + 1];
      const tone = stage === 0 ? ' owner-order-pending' : order.status === 'Dibatalkan' ? ' owner-order-cancelled' : '';
      return `<article class="panel owner-order">
        <div class="owner-order-top"><h3>${escape(order.name)}</h3>
          <span class="owner-badge${tone}">${escape(order.status)}</span></div>
        <p class="meta">PH-${escape(order.id.toUpperCase())} · ${dateFormat.format(new Date(order.created))}</p>
        <p>${escape(order.phone)} · ${methodLabel(order.method)}</p>
        ${order.recipient ? `<p>${escape(order.recipient)} · ${escape(order.address)}</p>` : ''}
        ${order.message ? `<p>Ucapan · ${escape(order.message)}</p>` : ''}
        <ul>${JSON.parse(order.lines).map(line => `<li>${line.qty} × ${escape(line.name)} · ${rupiah(line.price)} / paket</li>`).join('')}</ul>
        <p><strong>${orderAmount(order)}</strong></p>
        ${history ? '' : `<form method="post" action="/owner/status" class="owner-actions">${csrf}
          <input type="hidden" name="id" value="${escape(order.id)}">
          ${stage === 0 ? '<button name="status" value="Dibatalkan">Batalkan</button>' : ''}
          <button class="button" name="status" value="${next}">${actionLabels[stage]}</button>
        </form>`}</article>`;
    }).join('');
    const empty = history ? 'Belum ada order selesai atau dibatalkan.' : 'Belum ada order yang perlu ditangani.';
    return ownerShell(session, 'pesanan', `<div class="owner-heading"><h1>${history ? 'Riwayat order' : 'Order aktif'}</h1></div>
      <nav class="owner-order-nav" aria-label="Tampilan order">
        <a href="/owner?tab=pesanan" ${history ? '' : 'aria-current="page"'}>Order Aktif</a>
        <a href="/owner?tab=pesanan&amp;view=riwayat" ${history ? 'aria-current="page"' : ''}>Riwayat</a>
      </nav>${notice}
      <div class="owner-list">${orderCards || `<p>${empty}</p>`}</div>`);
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
    const tab = ['barang', 'paket', 'laporan'].includes(query.get('tab')) ? query.get('tab') : 'pesanan';
    const notice = error ? `<p class="error" role="alert">${escape(error)}</p>` :
      query.get('saved') === '1' ? '<p class="owner-notice" role="status">Perubahan tersimpan.</p>' : '';
    if (tab === 'pesanan') return ownerOrders(session, notice, query.get('view') === 'riwayat');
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
        packageId = (await db.run('INSERT INTO packages (name,description,price,components) VALUES (?,?,?,?)', name, description, price, recipe)).lastInsertRowid;
      } else if (!(await db.run('UPDATE packages SET name = ?, description = ?, price = ?, components = ? WHERE id = ?', name, description, price, recipe, key)).changes) {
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
      if (method === 'GET' && path === '/style.css' && stylesheet) return respond(res, 200, stylesheet, 'text/css');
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
        const order = await db.get('SELECT id,total,status,lines,method FROM orders WHERE id = ?', path.slice(9));
        if (order) return respond(res, 200, layout('Ringkasan pesanan', `<section class="panel confirmation"><p class="meta">PH-${order.id.toUpperCase()}</p><h1>Pesanan tercatat</h1>
          <p>${escape(order.status)}</p><ul>${JSON.parse(order.lines).map(line => `<li>${line.qty} × ${escape(line.name)}</li>`).join('')}</ul>
          <p>${methodLabel(order.method)}</p><strong>${orderAmount(order)}</strong><p>Simpan halaman ini untuk memeriksa status pesanan.</p>
          <a class="button" href="/">Kembali ke katalog</a></section>`));
      }
      if (path === '/owner' || path.startsWith('/owner/')) {
        const now = Date.now();
        const token = /(?:^|;\s*)owner_session=([a-f0-9]{24})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        const session = token ? await db.get('SELECT csrf FROM owner_sessions WHERE token = ? AND expires > ?', token, now) : null;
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
          const tab = path === '/owner/expense' ? 'laporan' : path === '/owner/status' ? 'pesanan' : path.startsWith('/owner/package') ? 'paket' : 'barang';
          try {
            if (path === '/owner/expense') {
              const expenseId = fields.get('expenseId') || '';
              const name = (fields.get('name') || '').trim();
              if (!/^[a-f0-9]{24}$/.test(expenseId) || !name || name.length > 100) throw new InputError('Isi nama biaya yang valid.');
              const amount = integer(fields, 'amount', 1, 1000000000);
              await db.run('INSERT OR IGNORE INTO operating_expenses (id,name,amount,created) VALUES (?,?,?,?)',
                expenseId, name, amount, new Date().toISOString());
            } else if (path === '/owner/status') await updateStatus(fields);
            else if (path === '/owner/item' || path === '/owner/package') await saveCatalogEntry(tab === 'barang', fields);
            else if (path === '/owner/item/archive' || path === '/owner/package/archive') await archiveCatalogEntry(tab === 'barang', fields);
            else return respond(res, 404, 'Halaman tidak ditemukan.', 'text/plain');
          } catch (error) {
            if (!(error instanceof InputError)) throw error;
            const query = new URLSearchParams({tab});
            if (path === '/owner/item' || path === '/owner/package') query.set('action', fields.has('id') ? 'edit' : 'add');
            if (path.endsWith('/archive') && fields.get('active') === '0') query.set('action', 'archive');
            if (fields.has('id')) query.set('id', fields.get('id'));
            const draft = error.message.startsWith('Stok berubah') ? undefined : fields;
            return respond(res, 422, await ownerPage(session, query, error.message, draft));
          }
          const view = path === '/owner/status' && isArchivedOrder(fields.get('status')) ? '&view=riwayat' : '';
          return redirect(res, '/owner?tab=' + tab + view + '&saved=1');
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
