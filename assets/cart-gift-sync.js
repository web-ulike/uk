(() => {
  'use strict';

  if (window.syncProductGifts) return;

  const sectionId = 'mini-cart';
  let queue = Promise.resolve();

  function positiveInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  }

  function cartRoute(action) {
    return `${window.Shopify.routes.root}cart/${action}.js`;
  }

  async function readJson(response) {
    const data = await response.json();

    if (!response.ok || Number(data.status) >= 400) {
      throw new Error(
        data.description || data.message || `Cart request failed (${response.status})`
      );
    }

    return data;
  }

  // 获取当前 mini-cart 的 HTML。用于主题未返回 section 或并发操作后的重新核对。
  async function fetchCartSection() {
    const url = new URL(
      `${window.Shopify.routes.root}cart`,
      window.location.origin
    );

    url.searchParams.set('section_id', sectionId);

    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store'
    });

    if (!response.ok) {
      throw new Error(`Could not load cart (${response.status}).`);
    }

    return response.text();
  }

  function readRules(html) {
    const template = document.createElement('template');
    template.innerHTML = html;

    const root = template.content.querySelector('[data-cart-gift-rules]');

    if (!root) {
      throw new Error('Gift rules are missing from the mini-cart section.');
    }

    const purchased = new Map();
    const rules = new Map();
    const giftLines = [];

    for (const element of root.querySelectorAll('[data-cart-gift-row]')) {
      const row = element.dataset;
      const quantity = positiveInteger(row.quantity);

      if (!quantity) continue;

      // 自动加入的赠品，不参与任何活动的购买门槛。
      if (row.owner) {
        giftLines.push({
          owner: row.owner,
          variant: row.variant,
          key: row.key,
          quantity
        });
        continue;
      }

      // 同一商品可能有不同规格，也可能被拆成多条购物车行。
      purchased.set(
        row.product,
        (purchased.get(row.product) || 0) + quantity
      );

      // 活动配置按产品读取一次，避免多个规格重复发赠品。
      if (rules.has(row.product)) continue;

      const entries = Array.from(
        element.querySelectorAll('[data-gift-entry]'),
        entry => entry.dataset
      );

      if (entries.length) {
        rules.set(row.product, { row, entries });
      }
    }

    return { purchased, rules, giftLines };
  }

  function getTargets(purchased, rules) {
    const targets = new Map();

    for (const [owner, { row, entries }] of rules) {
      const buy = positiveInteger(row.buy);
      if (!buy) continue;

      const mainQuantity = purchased.get(owner) || 0;
      let sets = Math.floor(mainQuantity / buy);

      if (row.partner) {
        const partnerBuy = positiveInteger(row.partnerQty);

        // A 和 B 应选择两个不同的产品。
        // 同一产品买多件，用主商品购买门槛配置。
        if (!partnerBuy || row.partner === owner) continue;

        const partnerQuantity = purchased.get(row.partner) || 0;
        const partnerSets = Math.floor(partnerQuantity / partnerBuy);

        sets = Math.min(sets, partnerSets);
      }

      if (sets === 0) continue;

      for (const entry of entries) {
        const give = positiveInteger(entry.give);
        const max = entry.max ? positiveInteger(entry.max) : Infinity;

        if (!entry.variant || !give || max === null) continue;

        const quantity = Math.min(sets * give, max);
        const key = `${owner}:${entry.variant}`;

        // 用字符串保留 Shopify 的完整变体 ID。
        const target = targets.get(key) || {
          owner,
          variant: entry.variant,
          remaining: 0
        };

        target.remaining += quantity;
        targets.set(key, target);
      }
    }

    return targets;
  }

  function nextAction(html) {
    const { purchased, rules, giftLines } = readRules(html);
    const targets = getTargets(purchased, rules);
    const updates = {};
    const items = [];

    // 先核对已经存在的自动赠品。
    // 没有 _gift_for_product 标记的同款商品不会被减数量。
    for (const gift of giftLines) {
      const key = `${gift.owner}:${gift.variant}`;
      const target = targets.get(key);
      const keep = Math.min(gift.quantity, target?.remaining || 0);

      if (keep !== gift.quantity) {
        updates[gift.key] = keep;
      }

      if (target) {
        target.remaining -= keep;
      }
    }

    // 统一减少或移除已超出的赠品，下一轮根据最新购物车行重新计算。
    if (Object.keys(updates).length) {
      return {
        action: 'update',
        payload: { updates }
      };
    }

    // 缺少的多种赠品使用同一个 add.js 请求加入购物车。
    for (const target of targets.values()) {
      if (target.remaining < 1) continue;

      items.push({
        id: target.variant,
        quantity: target.remaining,
        properties: {
          _gift_for_product: target.owner
        }
      });
    }

    return items.length
      ? { action: 'add', payload: { items } }
      : null;
  }

  async function reconcile() {
    let html = await fetchCartSection();
    const attempted = new Set();

    for (;;) {
      const change = nextAction(html);
      if (!change) return html;

      const signature = JSON.stringify(change);

      if (attempted.has(signature) || attempted.size >= 5) {
        throw new Error('Gift quantities could not be synchronized.');
      }

      attempted.add(signature);

      const response = await fetch(cartRoute(change.action), {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({
          ...change.payload,
          sections: [sectionId]
        })
      });

      const result = await readJson(response);
      html = result.sections?.[sectionId] || await fetchCartSection();
    }
  }

  function notifyError(error) {
    // 当前主题会把错误内容插入通知 HTML，因此先转义。
    const message = document.createElement('span');
    message.textContent = error.message;

    document.documentElement.dispatchEvent(
      new CustomEvent('cart-notification:show', {
        bubbles: true,
        cancelable: true,
        detail: {
          status: 'error',
          error: message.innerHTML
        }
      })
    );
  }

  // 所有新增、减量、删除操作共用一个队列。
  // 返回购物车对象表示应刷新抽屉；返回 null 表示沿用主题原流程。
  window.syncProductGifts = function (result = {}) {
    const work = queue.then(async () => {
      const initialHtml = result.sections?.[sectionId];

      if (initialHtml && !nextAction(initialHtml)) {
        return null;
      }

      const html = await reconcile();

      const response = await fetch(`${window.Shopify.routes.root}cart.js`, {
        credentials: 'same-origin',
        cache: 'no-store'
      });

      const cart = await readJson(response);

      cart.sections = {
        ...(result.sections || {}),
        [sectionId]: html
      };

      result.sections = cart.sections;
      return cart;
    });

    queue = work.catch(() => {});

    return work.catch(error => {
      // 原来的主商品操作可能已经成功。让主题重新获取当前购物车，
      // 避免用同步赠品之前的 mini-cart HTML 覆盖实际状态。
      delete result.sections;
      notifyError(error);
      return null;
    });
  };
})();