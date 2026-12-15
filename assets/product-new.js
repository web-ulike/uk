// Liquid 的 product-media-new 仍通过 generateHtmlForVariant() 初始化媒体。
var variantId = '';
let swiperproductNav = null;
let swiperMain = null;

var ProductNewPage = (() => {
  const state = {
    discountCode: '',
    recommendationRequest: null,
    mediaTimer: null,
    paymentTimer: null,
    selectionVersion: 0,
  };
  const shareText = "This is exactly what I've been waiting for—the Ulike Air 10 IPL device gives you long-lasting smooth skin in just 2 weeks. Professional hair removal results at home? Yes, please! Check it out:";
  const shareUrls = {
    facebook: 'https://www.facebook.com/sharer/sharer.php?u={url}&quote={title}',
    twitter: 'https://twitter.com/intent/tweet?url={url}&text={title}',
    pinterest: 'https://pinterest.com/pin/create/button/?url={url}&description={description}',
    email: 'mailto:?subject={title}&body={description}%20{url}',
  };

  function cancelPendingSelection() {
    state.selectionVersion += 1;
    state.recommendationRequest?.abort();
    state.recommendationRequest = null;
    clearTimeout(state.mediaTimer);
    clearTimeout(state.paymentTimer);
  }

  function galleryFormId() {
    return document.querySelector('.product-media-new[data-gallery-form]')?.dataset.galleryForm;
  }

  function bindEvents() {
    $(document)
      .off('.productNew')
      .on('variant:changed.productNew', onVariantChanged);

    // 通用产品组件复用图集，但不绑定旧产品页的结账和优惠逻辑。
    if (document.querySelector('[data-main-product]')) {
      $(document)
        .on('submit.productNew', '[data-main-product] .product-form__buy-buttons form[is="product-form"]', applyMainProductCoupon)
        .on('click.productNew', '[data-main-product] [data-product-buy-now-button]', buyMainProduct)
        .on('click.productNew', '[data-main-product-quantity] [data-quantity-step]', onMainProductQuantityStep)
        .on('change.productNew', '[data-main-product-quantity] input', onMainProductQuantityChanged)
        .on('shopify:section:load.productNew', (event) => {
          if (event.target.querySelector('[data-main-product]')) initializeMainProductPayment();
        });
      initializeMainProductPayment();
      return;
    }

    $(document)
      .on('product:discount-code-changed.productNew', (event) => {
        if (state.discountCode) state.discountCode = event.detail.code;
      })
      .on('cart:refresh.productNew', () => autoDiscountCode(state.discountCode))
      .on('click.productNew', '.product-info-new .btn-copy-block', onCopyDiscount)
      .on('click.productNew', '.product-detail-recommend-item', onRecommendationSelected)
      .on('click.productNew', '.product-info-new .product-detail-recommend-item .product-bundle-add', onBundleAdd)
      .on('click.productNew', '.product-sticky-form .combo-box__option-item', onStickyVariantSelected)
      .on('click.productNew', '.main-image-swiper .share-button', onShare)
      .on('click.productNew', '.product-sticky-up', () => scrollToElement())
      .on('click.productNew', '.button-buy-now', onBuyNow);

    $(window).off('scroll.productNew').on('scroll.productNew', updateScrollButton);
    if (isMobile()) {
      $(document)
        .on('click.productNew', '.main-image-swiper .box-share', onNativeShare)
        .on('click.productNew', '.p-collapsible-container .collapsible-header', onAccordionToggle);
    }
    setTimeout(initializeDiscount, 1000);
  }

  function mainProductCode(form) {
    const layout = form.closest('.product-form--main-layout');
    const coupon = layout?.querySelector('.main-product__coupon:not([hidden]) [data-main-product-auto-apply]');
    return coupon?.dataset.mainProductCopy.trim();
  }

  // 沿用 UK 的购物车链接直购方式。
  function buyMainProduct(event) {
    const button = event.currentTarget;
    const form = button.form;
    if (button.disabled || !form?.reportValidity()) return;
    const id = form.elements.namedItem('id')?.value;
    if (!id) return;
    const quantity = Math.max(1, parseInt(form.elements.namedItem('quantity')?.value, 10) || 1);
    const cart = button.closest('[data-main-product]').dataset.cartUrl;
    const url = new URL(`${cart}/${id}:${quantity}`, location.origin);
    const code = mainProductCode(form);
    if (code) url.searchParams.set('discount', code);
    location.assign(url.href);
  }

  function applyMainProductCoupon(event) {
    const code = mainProductCode(event.target);
    if (code && typeof autoDiscountCode === 'function') autoDiscountCode(code);
  }

  function onVariantChanged(event) {
    const variant = (event.originalEvent?.detail || event.detail)?.variant;
    const mainProduct = event.target.closest('[data-main-product]');
    if (mainProduct) {
      mainProduct.querySelectorAll('[data-offer-variant-id]').forEach((offer) => {
        offer.hidden = offer.dataset.offerVariantId !== String(variant?.id);
      });
      const image = mainProduct.querySelector('.main-product__sticky-image');
      if (image) image.src = variant?.featured_media?.preview_image?.src || variant?.featured_image?.src || image.dataset.fallback;
      updateMainProductPrice(mainProduct, variant);
      updateMainProductPurchase(mainProduct, variant);
    }

    const formId = galleryFormId();
    if (mainProduct && !formId) return;
    if (formId && event.target.getAttribute('id') !== formId) return;

    if (!variant) {
      cancelPendingSelection();
      return;
    }
    $('.main-image-swiper .close-three-btn').click();
    renderVariant(variant.id);
    if (!formId) updateRecommendations(variant);
  }

  // 主题编辑器重新渲染组件时，重新初始化 Shopify 快捷支付。
  function initializeMainProductPayment() {
    if (window.Shopify?.designMode) window.Shopify.PaymentButton?.init();
  }

  // 使用原生数字输入和步进按钮，避免触发旧主题数量组件的埋点。
  function onMainProductQuantityStep(event) {
    const control = event.currentTarget;
    const input = control.closest('[data-main-product-quantity]').querySelector('input');
    if (control.dataset.quantityStep === '-1') input.stepDown();
    else input.stepUp();
  }

  function onMainProductQuantityChanged(event) {
    const input = event.currentTarget;
    input.value = Math.max(Number(input.min), Math.floor(input.valueAsNumber || 1));
  }

  // 规格切换沿用 Liquid 计算的价格与店铺货币格式。
  function updateMainProductPrice(section, variant) {
    const priceList = section.querySelector('[data-main-product-price-list]');
    if (!priceList) return;

    const template = variant && section.querySelector(`template[data-main-product-variant-price="${variant.id}"]`);
    priceList.replaceChildren();
    if (template) priceList.append(template.content.cloneNode(true));

    const priceTag = section.querySelector('[data-main-product-price-tag]');
    if (priceTag) {
      const variantTag = variant && section.querySelector(`template[data-variant-price-tag="${variant.id}"]`);
      if (variantTag) {
        priceTag.replaceChildren(variantTag.content.cloneNode(true));
      } else {
        priceTag.textContent = variant ? priceTag.dataset.mainProductPriceTag : '';
      }
      priceTag.hidden = !priceTag.hasChildNodes();
    }

    const stickyPrice = section.querySelector('[data-main-product-sticky-price]');
    if (!stickyPrice) return;

    const price = priceList.querySelector('[data-main-product-price-value]');
    stickyPrice.innerHTML = price?.innerHTML ?? '';
    const stickyDiscount = section.querySelector('[data-main-product-sticky-discount]');
    const savings = price?.dataset.savings;
    stickyDiscount.textContent = savings
      ? stickyDiscount.dataset.mainProductStickyDiscount.replace('__savings__', savings)
      : '';
    stickyDiscount.hidden = !savings;
  }

  // 缺货由 fieldset 禁用，避免共享表单在加购请求结束时重新启用缺货按钮。
  function updateMainProductPurchase(section, variant) {
    const available = Boolean(variant?.available);

    section.querySelectorAll('[data-main-product-purchase]').forEach((container) => {
      container.dataset.available = String(available);
      const button = container.querySelector('[data-product-add-to-cart-button]');
      const label = button.querySelector('.loader-button__text') || button;
      button.type = available ? 'submit' : 'button';
      container.querySelector('[data-main-product-stock-control]').disabled = !available;
      label.textContent = available
        ? button.dataset.buttonContent
        : variant
          ? button.dataset.soldOutContent
          : window.themeVariables.strings.productFormUnavailable;

      const buyNow = container.querySelector('[data-product-buy-now-button]');
      if (buyNow) buyNow.disabled = !available;
    });
  }

  function updateRecommendations(variant) {
    const $items = $('.product-new .product-detail-recommend-item');
    if (!$items.length) return;
    const $first = $items.first();
    let hasMatchingItem = false;
    $items.not(':first').each(function () {
      const $item = $(this);
      const matches = String($item.attr('s_vid')) === String(variant.id);
      hasMatchingItem ||= matches;
      $item.toggleClass('hidden-item', !matches);
      $item.closest('.product-recommend-card-wrapper').toggleClass('hidden-item', !matches);
    });
    $first.toggleClass('hidden-item', !hasMatchingItem);
    $first.closest('.product-recommend-card-wrapper').toggleClass('hidden-item', !hasMatchingItem);
    if (!hasMatchingItem) return;
    $items.removeClass('active');
    $first.addClass('active').attr('pid', variant.id);
    if (variant.featured_image?.src) {
      $first.find('.product-item__primary-image').attr('src', variant.featured_image.src);
    }
  }

  function onCopyDiscount() {
    const $button = $(this);
    const code = $button.find('.code').text();
    copyTextFallback(code);
    state.discountCode = code;
    autoDiscountCode(code);
    $button.hide().nextAll('.copy-success').addClass('show');
    setTimeout(() => {
      $button.nextAll('.copy-success').removeClass('show');
      $button.show();
    }, 3000);
  }

  async function onRecommendationSelected() {
    const $item = $(this);
    const pid = ($item.attr('pid') || '').trim();
    if (!pid) return;
    $('.product-new .product-detail-recommend-item').removeClass('active');
    $item.addClass('active');
    $(".product-form__buy-buttons [name='product-id']").val($item.attr('product-id'));
    $(".product-form__buy-buttons [name='id']").val(pid);
    state.discountCode = $item.data('code') || '';

    const handle = $item.data('handle');
    if (!handle) {
      state.discountCode = $('.p-box-discount-code').attr('auto-code') || '';
      renderVariant(pid);
      return false;
    }

    cancelPendingSelection();
    updateRecommendationImage($item.data('image'));
    const controller = new AbortController();
    const version = state.selectionVersion;
    state.recommendationRequest = controller;
    const root = window.Shopify?.routes?.root || '/';
    try {
      const response = await fetch(`${root}products/${encodeURIComponent(handle)}?view=metafields-json`, {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Product request failed: ${response.status}`);
      const data = await response.json();
      if (version !== state.selectionVersion) return;
      const variants = data.variants || [];
      const requestedId = $item.attr('add-vid');
      const variant = variants.find((item) => requestedId &&
        (String(item.id) === String(requestedId) || String(item.variant_id) === String(requestedId))) || variants[0];
      if (!variant) return;
      const custom = variant.metafields?.custom || {};
      updatePrice(custom, true);
      updateTitle(custom.variant_title || custom.variantTitle || data.title);
      $('.product-info-new .product-subinfo').html(data.description_html || '');
      $('.product-info-new .p-box-price .information').hide();
    } catch (error) {
      if (error.name !== 'AbortError') console.error('Unable to load recommended product', error);
    } finally {
      if (state.recommendationRequest === controller) state.recommendationRequest = null;
    }
  }

  function updateRecommendationImage(image) {
    if (!image) return;
    const largeImage = convertShopifyImageUrl(image, '870x');
    $('.swiper_nav .product__media-image:first').attr('src', convertShopifyImageUrl(image, '80x'));
    const $slide = $('.swiper_main .swiper-slide[data-swiper-slide-index="0"]');
    $slide.find('.product__media-image').attr('src', largeImage);
    $slide.find('a').attr('data-pswp-src', image);
    $slide.find('source').attr('srcset', largeImage);
    swiperMain?.slideToLoop(0);
    swiperproductNav?.slideToLoop(0);
  }

  function onBundleAdd(event) {
    event.preventDefault();
    event.stopPropagation();
    const $button = $(this);
    if ($button.hasClass('is-loading')) return;
    const $item = $button.closest('.product-detail-recommend-item');
    const code = $item.attr('data-code');
    commonGtmEvent(`bundle ${$item.attr('data-event-name')}`, '', 'Product');
    $(".product-form__buy-buttons [name='product-id']").val($item.attr('product-id'));
    $button.addClass('is-loading');
    try {
      addToCart($item.attr('pid'), '', {}, code);
    } catch (error) {
      console.error(error);
      $button.removeClass('is-loading');
      return;
    }
    setTimeout(() => $button.removeClass('is-loading'), 4000);
    if (!code) applyDiscountWithDelay(state.discountCode);
  }

  function applyDiscountWithDelay(code, delay = 1500) {
    setCookie('discount_code', code, 1);
    autoDiscountCode(code);
    setTimeout(() => {
      setCookie('discount_code', code, 1);
      autoDiscountCode(code);
    }, delay);
  }

  function initializeDiscount() {
    const params = new URLSearchParams(window.location.search);
    const addDiscount = params.get('add-discount');
    const discount = params.get('discount');
    if (addDiscount || discount) {
      const code = addDiscount || discount;
      setCookie('discount_code', code, 1);
      setTimeout(() => {
        if (addDiscount) addToCart(variantId);
        autoDiscountCode(code);
      }, addDiscount ? 2000 : 3000);
      return;
    }
    const $discount = $('.p-box-discount-code');
    if ($discount.attr('auto-apply') === 'true') {
      state.discountCode = $discount.attr('auto-code') || '';
      setCookie('discount_code', state.discountCode, 1);
      autoDiscountCode(state.discountCode);
    }
    const $items = $('.product-new .product-detail-recommend-item');
    if ($items.length) {
      $items.first().attr('data-code', state.discountCode);
      if ($('.product-recommend-card-wrapper:not(.hidden-item)').length) {
        $('.product-new .product-recommend-card-wrapper').first().removeClass('hidden-item');
      }
    }
  }

  function onBuyNow() {
    const $button = $(this);
    const $label = $button.children('span').length ? $button.children('span').first() : $button;
    const originalText = $label.text();
    const pid = $button.closest('.product-form__buy-buttons').find("[name='id']").val()
      || $(".product-form__buy-buttons [name='id']").val();
    if (!pid || typeof buyProduct !== 'function') return;

    const code = $('.p-box-discount-code').attr('auto-code');
    $label.text('');
    $button.attr('aria-busy', 'true');
    try {
      buyProduct(pid, {}, code);
    } finally {
      setTimeout(() => {
        $label.text(originalText);
        $button.attr('aria-busy', 'false');
      }, 2000);
    }
  }

  function onStickyVariantSelected() {
    const name = $(this).attr('value');
    $(this).attr('aria-selected', true).siblings().attr('aria-selected', false);
    $('.color-swatch').filter(function () {
      return $(this).attr('value') === name;
    }).find('[type="radio"]').click();
  }

  function onShare() {
    const network = $(this).data('network');
    const template = shareUrls[network];
    if (!template) return;
    const url = template.replace('{url}', encodeURIComponent(window.location.href))
      .replace('{title}', '').replace('{description}', encodeURIComponent(shareText));
    if (network === 'email') {
      const link = document.getElementById('hiddenMailtoLink');
      if (!link) return;
      link.href = url;
      link.click();
    } else {
      window.open(url, '_blank');
    }
  }

  function onNativeShare() {
    if (!navigator.share) return;
    navigator.share({ title: '', text: shareText, url: window.location.href })
      .catch((error) => {
        if (error.name !== 'AbortError') console.error('Unable to share product', error);
      });
  }

  function onAccordionToggle() {
    const $content = $(this).next('.collapsible-content');
    const visible = $content.is(':visible');
    $content[visible ? 'slideUp' : 'slideDown'](300);
    $(this).find('.toggle-btn').text(visible ? '+' : '−');
  }

  function updateScrollButton() {
    const selector = isMobile() ? '.p-evaluate-carousel' : '.box-how-to-use';
    const $target = $(selector).first();
    const footerOffset = $('.footer').first().offset();
    const threshold = $target.length ? $target.offset().top : (footerOffset?.top || 400) - 400;
    const show = $(window).scrollTop() > threshold;
    $('.product-sticky-up').stop(true, true)[show ? 'fadeIn' : 'fadeOut']();
  }

  function getPriceAmount(price) {
    const element = document.createElement('div');
    element.innerHTML = price || '';
    return element.textContent.replace(/[£$]/g, '');
  }

  // 主产品与推荐商品沿用原有货币展示、分期组件的参数约定。
  function updatePrice(variant, isRecommendation = false) {
    const price = variant.price || '';
    const originalPrice = variant.original_price || '';
    const hasDiscountPrice = price !== '' && variant.page_price != null && variant.page_price !== '';
    const isOriginalPrice = variant.isOriginalPrice === 'true' || variant.isOriginalPrice === true;
    const prefix = isRecommendation ? 'US' : '';
    let displayPrice = price;
    let comparePrice = '';
    let paymentAmount = getPriceAmount(price);

    if (isOriginalPrice) {
      comparePrice = isRecommendation && price === originalPrice ? '' : originalPrice;
      paymentAmount = isRecommendation ? getPriceAmount(price) : price;
    } else if (hasDiscountPrice) {
      displayPrice = formatMoney(variant.page_price);
      comparePrice = prefix + price;
      paymentAmount = variant.page_price;
    }
    $('.p-box-price .price').html(price ? prefix + displayPrice : '');
    $('.p-box-price .original_price').html(comparePrice);
    $('.pay-button').attr('data-pp-amount', paymentAmount);
    if (isRecommendation) {
      $('.affirm-as-low-as').attr('data-amount', paymentAmount);
      if (isOriginalPrice) $('klarna-placement').attr('data-purchase-amount', paymentAmount);
    } else {
      const klarnaAmount = !isOriginalPrice && hasDiscountPrice ? variant.page_price * 100 : getPriceAmount(price);
      $('klarna-placement').attr('data-purchase-amount', klarnaAmount);
      clearTimeout(state.paymentTimer);
      if (!isOriginalPrice && hasDiscountPrice) {
        state.paymentTimer = setTimeout(() => $('klarna-placement').attr('data-purchase-amount', klarnaAmount), 2000);
      }
    }
  }

  function updateTitle(title) {
    if (title) $('.product-info-new .product-meta__title').html(title);
  }

  function updateAddToCartText(variant) {
    $('.product-form .btn-add-to-cart').each(function () {
      const $button = $(this);
      const $text = $button.find('span').first();
      const parts = ($button.attr('data-button-content') || $text.text()).split('-');
      if (parts.length > 1 && $button.data('add-text') == 2) {
        $text.html(parts[0] + '-' + formatMoney(variant.page_price));
      }
    });
  }

  function resolveVariant(id) {
    const variants = typeof variantArr === 'undefined' ? [] : variantArr;
    const selectedId = id || getUrlParameter('variant');
    return variants.find((variant) => String(variant.vid) === String(selectedId)) || variants[0];
  }

  function buildMediaSlides(variant) {
    const media = typeof productMediaArr === 'undefined' ? [] : productMediaArr;
    const main = [];
    const thumbnails = [];
    const start = Math.max(0, (Number(variant.position) || 1) - 1);
    const end = Math.min(Number(variant.max) || media.length, media.length);
    for (let index = start; index < end; index += 1) {
      const item = media[index];
      if (!item) continue;
      const alt = escapeProductAttribute(item.alt || 'Ulike Product Image');
      const loading = index === start ? 'fetchpriority="high"' : 'loading="lazy"';
      const image = item.media_type === 'video' ? item.preview_image?.src : item.src;
      const src = escapeProductAttribute(image || '');
      const content = item.media_type === 'video' ? generateVideoHtml(item.sources || []) : `
        <a data-id="${index}" data-pswp-src="${src}" rel="nofollow" data-pswp-width="${item.width}" data-pswp-height="${item.height}" alt="${alt}">
          <picture>
            <source media="(max-width: 768px)" srcset="${escapeProductAttribute(convertShopifyImageUrl(image, '870x') || '')}">
            <img class="product__media-image" ${loading} src="${escapeProductAttribute(convertShopifyImageUrl(image, '870x') || '')}" alt="${alt}" media_type="${escapeProductAttribute(item.media_type)}">
          </picture>
        </a>`;
      main.push(`<div class="swiper-slide">${content}</div>`);
      thumbnails.push(`<div class="swiper-slide"><div class="responsive-clip-path">
        <img class="product__media-image" width="68px" height="63px" ${loading} src="${escapeProductAttribute(convertShopifyImageUrl(image, '80x') || '')}" alt="${alt}" media_type="${escapeProductAttribute(item.media_type)}">
      </div></div>`);
    }
    return { main: main.join(''), thumbnails: thumbnails.join('') };
  }

  function renderVariant(id) {
    cancelPendingSelection();
    const variant = resolveVariant(id);
    if (!variant) return;
    variantId = variant.vid;
    const slides = buildMediaSlides(variant);
    state.mediaTimer = setTimeout(() => {
      const gallery = document.querySelector('.product-media-new[data-gallery-form]') || document;
      destroyImages();
      $('.swiper_main .swiper-wrapper', gallery).html(slides.main);
      $('.swiper_nav .swiper-wrapper', gallery).html(slides.thumbnails);
      initImages();
      $('.product-slider-btn-model', gallery).attr('attr-model-url', variant.url || '').toggle(Boolean(variant.url));
      if (galleryFormId()) return;

      updatePrice(variant);
      updateTitle(variant.variantTitle || variant.title);
      updateAddToCartText(variant);
      document.querySelectorAll('ulike-variant-discounts').forEach((element) => {
        if (element.querySelector(`template[data-variant-discounts="${variant.vid}"]`)) element.updateDiscounts(variant.vid);
      });
    }, 10);
  }

  function destroyImages() {
    swiperMain?.destroy(true, true);
    swiperproductNav?.destroy(true, true);
    swiperMain = null;
    swiperproductNav = null;
  }

  function initImages() {
    if (typeof Swiper === 'undefined' || !document.querySelector('.product-media-new .swiper_main')) return;
    const gallery = document.querySelector('.product-media-new[data-gallery-form]');
    const main = gallery?.querySelector('.swiper_main');
    const thumbs = gallery?.querySelector('.swiper_nav');
    destroyImages();
    swiperproductNav = new Swiper(thumbs || '.product-media-new .swiper_nav', {
      slidesPerView: 'auto', spaceBetween: thumbs ? 8 : 10, freeMode: true,
      simulateTouch: true, mousewheel: true,
      watchSlidesVisibility: true, watchSlidesProgress: true,
      breakpoints: { 769: { direction: 'horizontal', spaceBetween: 10 }, 1024: { direction: 'vertical', spaceBetween: 10 } },
    });
    swiperMain = new Swiper(main || '.product-media-new .swiper_main', {
      spaceBetween: main ? 10 : 0,
      ...(main ? { breakpoints: { 769: { spaceBetween: 0 } } } : {}),
      lazy: { loadPrevNext: true },
      loop: main ? main.querySelectorAll('.swiper-wrapper > .swiper-slide').length > 1 : true,
      pagination: { el: main?.querySelector('.swiper-pagination') || '.swiper-pagination', clickable: true },
      navigation: {
        nextEl: main?.querySelector('.swiper-button-next') || '.swiper_main .swiper-button-next',
        prevEl: main?.querySelector('.swiper-button-prev') || '.swiper_main .swiper-button-prev',
      },
      thumbs: { swiper: swiperproductNav },
    });
    if (gallery) {
      // Swiper 也把只露出一部分的缩略图算作可见，补齐被边缘裁切的选中图。
      swiperMain.on('slideChange resize', (slider) => {
        const nav = slider.thumbs.swiper;
        if (!nav.isVertical()) return;
        const index = slider.realIndex;
        const top = nav.slidesGrid[index] + nav.translate;
        if (top < 0 || top + nav.slidesSizesGrid[index] > nav.height) {
          nav.slideTo(index);
        }
      });
    }
  }

  // UK 异步加载 Swiper，首次渲染时脚本可能尚未就绪。
  if (typeof Swiper === 'undefined' && galleryFormId()) {
    window.addEventListener('load', () => {
      if (!swiperMain && galleryFormId()) initImages();
    }, { once: true });
  }

  $(bindEvents);
  return { renderVariant, initImages };
})();

// 保留现有模板与脚本使用的入口。
function generateHtmlForVariant(id) {
  ProductNewPage.renderVariant(id);
}

function initProductImages() {
  ProductNewPage.initImages();
}

function getUrlParameter(name) {
  return new URLSearchParams(window.location.search).get(name);
}

function escapeProductAttribute(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function convertShopifyImageUrl(url, size) {
  // 将尺寸放在扩展名前，保留 Shopify 的版本查询参数。
  return typeof url === 'string' ? url.replace(/(\.[^/.?#]+)(?=[?#]|$)/, `_${size}$1`) : url;
}

function generateVideoHtml(sources) {
  const videos = Object.values(filterAndFindMaxWidth(sources));
  const html = videos.map((video) => `<source src="${escapeProductAttribute(video.url)}" type="${escapeProductAttribute(video.mime_type)}">`).join('');
  return `<video autoplay muted loop playsinline controls>${html}Your browser does not support the video tag.</video>`;
}

function filterAndFindMaxWidth(sources) {
  return sources.reduce((result, source) => {
    if (!result[source.mime_type] || source.width > result[source.mime_type].width) {
      result[source.mime_type] = source;
    }
    return result;
  }, {});
}

function formatMoney(cents, format = "") {
  if (typeof cents === "string") {
    cents = cents.replace(".", "");
  }
  const placeholderRegex = /\{\{\s*(\w+)\s*\}\}/, formatString = format || window.themeVariables.settings.moneyFormat;
  function defaultTo(value2, defaultValue) {
    return value2 == null || value2 !== value2 ? defaultValue : value2;
  }
  function formatWithDelimiters(number, precision, thousands, decimal) {
    precision = defaultTo(precision, 2);
    thousands = defaultTo(thousands, ",");
    decimal = defaultTo(decimal, ".");
    if (isNaN(number) || number == null) {
      return 0;
    }
    number = (number / 100).toFixed(precision);
    let parts = number.split("."), dollarsAmount = parts[0].replace(/(\d)(?=(\d\d\d)+(?!\d))/g, "$1" + thousands), centsAmount = parts[1] ? decimal + parts[1] : "";
    return dollarsAmount + centsAmount;
  }
  let value = "";
  switch (formatString.match(placeholderRegex)[1]) {
    case "amount":
      value = formatWithDelimiters(cents, 2);
      break;
    case "amount_no_decimals":
      value = formatWithDelimiters(cents, 0);
      break;
    case "amount_with_space_separator":
      value = formatWithDelimiters(cents, 2, " ", ".");
      break;
    case "amount_with_comma_separator":
      value = formatWithDelimiters(cents, 2, ".", ",");
      break;
    case "amount_with_apostrophe_separator":
      value = formatWithDelimiters(cents, 2, "'", ".");
      break;
    case "amount_no_decimals_with_comma_separator":
      value = formatWithDelimiters(cents, 0, ".", ",");
      break;
    case "amount_no_decimals_with_space_separator":
      value = formatWithDelimiters(cents, 0, " ");
      break;
    case "amount_no_decimals_with_apostrophe_separator":
      value = formatWithDelimiters(cents, 0, "'");
      break;
  }
  return formatString.replace(placeholderRegex, value);
}
// 产品页：变体折扣提示、折扣值和优惠码，空值回退到组件配置。
if (!customElements.get('ulike-variant-discounts')) {
  customElements.define('ulike-variant-discounts', class extends HTMLElement {
    connectedCallback() {
      this.onVariantChanged = (event) => {
        if (event.target.id === this.getAttribute('form-id')) {
          this.updateDiscounts(event.detail?.variant?.id);
        }
      };
      this.addEventListener('variant:changed', this.onVariantChanged);
    }

    updateDiscounts(variantId) {
      const template = Array.from(this.querySelectorAll('template[data-variant-discounts]'))
        .find((item) => item.dataset.variantDiscounts === String(variantId));
      const information = template?.content.querySelector('[data-discount-information]')?.innerHTML || '';
      const discountText = template?.content.querySelector('[data-discount-text]')?.textContent || '';
      const discountCode = template?.content.querySelector('[data-discount-code]')?.textContent.trim() || '';
      this.querySelectorAll('[data-variant-discount-information]').forEach((element) => {
        const value = information.trim() ? information : element.dataset.default || '';
        element.innerHTML = value;
        element.style.display = value.trim() ? '' : 'none';
      });
      this.querySelectorAll('[data-variant-discount-text]').forEach((element) => {
        element.textContent = discountText.trim() ? discountText : element.dataset.default || '';
      });
      this.querySelectorAll('[data-variant-discount-code]').forEach((element) => {
        element.textContent = discountCode || element.dataset.default || '';
      });
      this.querySelectorAll('[data-variant-auto-code]').forEach((element) => {
        element.setAttribute('auto-code', discountCode || element.dataset.defaultAutoCode || '');
      });
      const codeElement = this.querySelector('[data-variant-discount-code]');
      if (codeElement) {
        this.dispatchEvent(new CustomEvent('product:discount-code-changed', {
          bubbles: true,
          detail: { code: codeElement.textContent },
        }));
      }
    }

    disconnectedCallback() {
      this.removeEventListener('variant:changed', this.onVariantChanged);
    }
  });
}

// 活动券倒计时读取配置，区块移除时清理定时器。
if (!customElements.get('ulike-coupon-countdown')) {
  customElements.define('ulike-coupon-countdown', class extends HTMLElement {
    connectedCallback() {
      const end = this.dataset.end?.trim().replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T');
      const endTime = Date.parse(end);
      if (!Number.isFinite(endTime)) return;

      const parts = [
        ['days', 86400],
        ['hours', 3600],
        ['minutes', 60],
        ['seconds', 1]
      ].map(([unit, seconds]) => [this.querySelector(`[data-countdown-part="${unit}"]`), seconds]);

      const update = () => {
        const remaining = Math.max(0, Math.ceil((endTime - Date.now()) / 1000));
        let seconds = remaining;

        for (const [part, unitSeconds] of parts) {
          part.textContent = String(Math.floor(seconds / unitSeconds)).padStart(2, '0');
          seconds %= unitSeconds;
        }

        return remaining;
      };

      const remaining = update();
      this.hidden = remaining === 0;
      if (remaining > 0) {
        this.timer = window.setInterval(() => {
          if (update() === 0) {
            this.hidden = true;
            window.clearInterval(this.timer);
          }
        }, 1000);
      }
    }

    disconnectedCallback() {
      window.clearInterval(this.timer);
    }
  });
}

// 优惠券复制共用一个委托监听，主题编辑器重新渲染区块后仍可使用。
const mainProductCouponCopyTimers = new WeakMap();

document.addEventListener('click', async (event) => {
  const button = event.target.closest?.('[data-main-product-copy]');
  const code = button?.dataset.mainProductCopy.trim();
  if (!code) return;

  try {
    await navigator.clipboard.writeText(code);
  } catch {
    // 剪贴板权限受限时回退到选中文本复制，并恢复原来的焦点。
    const activeElement = document.activeElement;
    const input = document.createElement('textarea');
    input.value = code;
    input.readOnly = true;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.append(input);
    input.select();

    try {
      if (!document.execCommand('copy')) return;
    } catch {
      return;
    } finally {
      input.remove();
      activeElement?.focus({ preventScroll: true });
    }
  }

  const label = button.querySelector('[data-main-product-copy-label]');
  const status = button.closest('.main-product__coupon').querySelector('[data-copy-status]');
  const copiedLabel = status.dataset.copyStatus;
  const previous = mainProductCouponCopyTimers.get(button);
  const defaultLabel = previous?.label ?? label.textContent;

  window.clearTimeout(previous?.timer);
  label.textContent = copiedLabel;
  status.textContent = copiedLabel;
  const timer = window.setTimeout(() => {
    label.textContent = defaultLabel;
    status.textContent = '';
    mainProductCouponCopyTimers.delete(button);
  }, 1800);
  mainProductCouponCopyTimers.set(button, { timer, label: defaultLabel });
});
