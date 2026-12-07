const form = document.getElementById('checkout');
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
    const selected = quantities.filter(input => input.valueAsNumber > 0);
    const subtotal = selected.reduce((sum, input) => sum + input.valueAsNumber * Number(input.dataset.price), 0);
    const feePending = method === 'delivery';
    document.getElementById('cart-items').textContent = selected.map(input =>
      input.valueAsNumber + ' × ' + input.dataset.name).join(', ') || 'Pilih jumlah paket di katalog.';
    document.getElementById('subtotal').textContent = rupiah(subtotal);
    document.getElementById('shipping').textContent = feePending ? 'Dikonfirmasi penjual' : 'Gratis';
    document.getElementById('total').textContent = rupiah(subtotal);
    document.getElementById('total-label').textContent = feePending ? 'Subtotal sebelum ongkir' : 'Total';
  }
  form.addEventListener('input', render);
  render();
}

const preview = document.getElementById('catalog-preview');
if (form && preview) {
  const title = document.getElementById('catalog-preview-title');
  const media = preview.querySelector('.catalog-preview-media');
  form.addEventListener('click', event => {
    const trigger = event.target.closest('.catalog-preview-trigger');
    if (!trigger) return;
    const expanded = trigger.firstElementChild.cloneNode(true);
    expanded.removeAttribute('loading');
    title.textContent = trigger.dataset.previewTitle;
    media.replaceChildren(expanded);
    preview.showModal();
  });
  media.addEventListener('click', event => {
    if (event.target === media) preview.close();
  });
  preview.addEventListener('close', () => media.replaceChildren());
}
