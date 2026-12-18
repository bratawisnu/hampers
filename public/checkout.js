const form = document.getElementById('checkout');
const autoApprove = document.querySelector('[data-auto-approve]');
for (const trigger of document.querySelectorAll('[data-delete-dialog]')) {
  const dialog = document.getElementById(trigger.dataset.deleteDialog);
  if (!dialog) continue;
  trigger.addEventListener('click', () => dialog.showModal());
  dialog.querySelector('[data-dialog-cancel]')?.addEventListener('click', () => dialog.close());
}
if (autoApprove) {
  const csrf = document.querySelector('form[action="/reseller/cek-status"] input[name="csrf"]')?.value ||
    document.querySelector('form[action="/reseller/logout"] input[name="csrf"]')?.value;
  if (csrf) setTimeout(async () => {
    const response = await fetch('/reseller/auto-approve', {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({csrf})
    });
    if (response.ok) window.location.assign('/reseller');
  }, 5000);
}
if (form) {
  const delivery = document.getElementById('delivery');
  const quantities = [...form.querySelectorAll('[data-price]')];
  const rupiah = value => 'Rp' + new Intl.NumberFormat('id-ID').format(value);
  function render() {
    const method = form.elements.method.value;
    const shipping = method === 'cod' || method === 'delivery';
    delivery.hidden = !shipping;
    form.elements.recipient.required = shipping;
    form.elements.address.required = shipping;
    if (form.elements.recipientPhone) form.elements.recipientPhone.required = shipping;
    const selected = quantities.filter(input => input.valueAsNumber > 0);
    const subtotal = selected.reduce((sum, input) => sum + input.valueAsNumber * Number(input.dataset.price), 0);
    const feePending = method === 'delivery';
    document.getElementById('cart-items').textContent = selected.map(input =>
      input.valueAsNumber + ' × ' + input.dataset.name).join(', ') || 'Pilih jumlah paket di katalog.';
    document.getElementById('subtotal').textContent = rupiah(subtotal);
    document.getElementById('shipping').textContent = feePending ? 'Dikonfirmasi penjual' : 'Gratis';
    document.getElementById('total').textContent = rupiah(subtotal);
    document.getElementById('total-label').textContent = feePending ? 'Subtotal sebelum ongkir' : 'Total';
    const dp = Math.ceil(subtotal / 2);
    document.getElementById('dp').textContent = rupiah(dp);
    document.getElementById('remaining').textContent = rupiah(subtotal - dp);
  }
  form.addEventListener('input', render);
  render();
}

function illustrationDownload(art) {
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 1000;
  const context = canvas.getContext('2d');
  const gift = getComputedStyle(art.querySelector('.gift'));
  const box = gift.getPropertyValue('--box').trim();
  const lid = gift.getPropertyValue('--lid').trim();
  const ribbon = gift.getPropertyValue('--ribbon').trim();
  context.fillStyle = getComputedStyle(art).backgroundColor;
  context.fillRect(0, 0, 800, 1000);
  context.translate(400, 500);
  const rotation = new DOMMatrix(gift.transform);
  context.transform(rotation.a, rotation.b, rotation.c, rotation.d, rotation.e, rotation.f);
  context.fillStyle = box;
  context.fillRect(-150, -91, 300, 205);
  context.fillStyle = lid;
  context.fillRect(-165, -114, 330, 52);
  context.fillStyle = ribbon;
  context.fillRect(-23, -114, 46, 228);
  context.strokeStyle = ribbon;
  context.lineWidth = 8;
  for (const side of [-1, 1]) {
    context.beginPath();
    context.moveTo(0, -114);
    context.bezierCurveTo(side * 135, -155, side * 33, -221, 0, -114);
    context.stroke();
  }
  return canvas.toDataURL('image/png');
}

function setPhotoDownload(link, trigger) {
  const artwork = trigger.firstElementChild;
  const isPhoto = artwork.tagName === 'IMG';
  link.href = isPhoto ? artwork.src : illustrationDownload(artwork);
  link.download = isPhoto ? '' : trigger.dataset.previewTitle + '.png';
}

const preview = document.getElementById('catalog-preview');
if (form && preview) {
  const title = document.getElementById('catalog-preview-title');
  const download = preview.querySelector('.catalog-download-icon');
  const media = preview.querySelector('.catalog-preview-media');
  form.addEventListener('click', event => {
    const cardDownload = event.target.closest('.catalog-card-download');
    if (cardDownload) {
      const link = document.createElement('a');
      setPhotoDownload(link, cardDownload.previousElementSibling);
      link.click();
      return;
    }
    const trigger = event.target.closest('.catalog-preview-trigger');
    if (!trigger) return;
    const expanded = trigger.firstElementChild.cloneNode(true);
    expanded.removeAttribute('loading');
    title.textContent = trigger.dataset.previewTitle;
    setPhotoDownload(download, trigger);
    download.hidden = false;
    media.replaceChildren(expanded);
    preview.showModal();
  });
  media.addEventListener('click', event => {
    if (event.target === media) preview.close();
  });
  preview.addEventListener('close', () => media.replaceChildren());
}

const orderSourceSelect = document.getElementById('order-source');
if (orderSourceSelect) {
  document.getElementById('order-source-submit').hidden = true;
  orderSourceSelect.addEventListener('change', () => orderSourceSelect.form.requestSubmit());
}

const resellerAccount = document.querySelector('[data-reseller-account]');
if (resellerAccount) {
  document.addEventListener('click', event => {
    if (resellerAccount.open && !resellerAccount.contains(event.target)) resellerAccount.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !resellerAccount.open) return;
    const restoreFocus = resellerAccount.contains(document.activeElement);
    resellerAccount.open = false;
    if (restoreFocus) resellerAccount.querySelector('summary').focus();
  });
}

const ownerToggle = document.getElementById('owner-toggle');
if (ownerToggle) {
  const sidebar = ownerToggle.closest('.owner-sidebar');
  const isOpen = () => ownerToggle.getAttribute('aria-expanded') === 'true';
  const setOpen = open => ownerToggle.setAttribute('aria-expanded', String(open));
  ownerToggle.hidden = false;
  ownerToggle.addEventListener('click', () => setOpen(!isOpen()));
  for (const event of ['click', 'focusin']) {
    document.addEventListener(event, e => {
      if (isOpen() && !sidebar.contains(e.target)) setOpen(false);
    });
  }
  sidebar.addEventListener('keydown', e => {
    if (e.key === 'Escape' && isOpen()) {
      setOpen(false);
      ownerToggle.focus();
    }
  });
}
