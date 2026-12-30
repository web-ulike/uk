(() => {
  const section = 'mini-cart';
  let queue = Promise.resolve();

  function nextAction(html) {
    if (!html || !html.includes('data-cart-gift-row')) return null;

    const template = document.createElement('template');
    template.innerHTML = html;

    const rules = new Map();
    const gifts = [];

    for (const element of template.content.querySelectorAll('[data-cart-gift-row]')) {
      const row = element.dataset;

      if (row.owner) {
        gifts.push(row);
      } else {
        const rule = rules.get(row.product) || { row, quantity: 0 };
        rule.quantity += Number(row.quantity);
        rules.set(row.product, rule);
      }
    }

    const updates = {};
    const items = [];

    for (const [product, { row, quantity }] of rules) {
      const target = Math.min(
        row.max ? Number(row.max) : Infinity,
        Math.floor(quantity / Number(row.buy)) * Number(row.give)
      );

      const matching = gifts.filter(
        gift => gift.owner === product && gift.variant === row.gift
      );

      const current = matching.reduce(
        (sum, gift) => sum + Number(gift.quantity),
        0
      );

      if (current < target) {
        items.push({
          id: row.gift,
          quantity: target - current,
          properties: { _gift_for_product: product }
        });
      }

      let excess = current - target;

      for (const gift of matching) {
        if (excess <= 0) break;

        const remove = Math.min(Number(gift.quantity), excess);
        updates[gift.key] = Number(gift.quantity) - remove;
        excess -= remove;
      }
    }

    // 主商品已经移除，或活动换了赠品，清理原来的自动赠品行。
    for (const gift of gifts) {
      if (rules.get(gift.owner)?.row.gift !== gift.variant) {
        updates[gift.key] = 0;
      }
    }

    if (Object.keys(updates).length) {
      return { route: 'update', body: { updates } };
    }

    return items.length ? { route: 'add', body: { items } } : null;
  }

  async function freshSection() {
    const url = new URL(window.themeVariables.routes.cartUrl, location.origin);
    url.searchParams.set('section_id', section);

    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not read the cart.');

    return response.text();
  }

  async function reconcile() {
    let html = await freshSection();
    const attempted = new Set();

    for (;;) {
      const action = nextAction(html);
      if (!action) return html;

      const signature = JSON.stringify(action);
      if (attempted.has(signature) || attempted.size >= 5) {
        throw new Error('Could not synchronize gifts.');
      }
      attempted.add(signature);

      const response = await fetch(
        window.Shopify.routes.root + 'cart/' + action.route + '.js',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...action.body, sections: [section] })
        }
      );

      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.description || 'Gift unavailable.');
      }

      html = result.sections?.[section] || await freshSection();
    }
  }

  window.syncProductGifts = async function (result) {
    const html = result.sections?.[section];
    if (html && !nextAction(html)) return null;

    const work = queue.then(reconcile);
    queue = work.catch(() => {});

    try {
      const sections = { [section]: await work };
      const response = await fetch(window.Shopify.routes.root + 'cart.js', {
        cache: 'no-store'
      });

      if (!response.ok) throw new Error('Could not refresh the cart.');

      const cart = await response.json();
      cart.sections = sections;
      result.sections = sections;
      return cart;
    } catch (error) {
      delete result.sections;

      document.documentElement.dispatchEvent(
        new CustomEvent('cart-notification:show', {
          bubbles: true,
          cancelable: true,
          detail: { status: 'error', error: error.message }
        })
      );

      return null;
    }
  };
})();