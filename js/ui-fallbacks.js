/**
 * Lightweight, 100% offline-capable progressive enhancement fallbacks
 * aligned with Modern Web Guidance:
 * - <dialog closedby="any"> light-dismiss fallback
 * - Invoker Commands (commandfor / command) fallback
 * - Popover API fallback (toggling .:popover-open)
 * - :user-invalid fallback + aria-invalid synchronization
 * - scheduler.yield() main-thread yielding helper
 */

export async function yieldToMain() {
  if ('scheduler' in window && 'yield' in window.scheduler) {
    return window.scheduler.yield();
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function initUiFallbacks() {
  initDialogClosedByFallback();
  initPopoverFallback();
  initInvokerCommandsFallback();
  initAccessibleValidationSync();
}

function initDialogClosedByFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isInside = (
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width
      );
      if (!isInside) {
        dialog.close();
      }
    });
  }
}

function initPopoverFallback() {
  if ('popover' in HTMLElement.prototype) return;

  const openAutoPopovers = new Set();

  const hideAllAuto = (exceptEl) => {
    for (const el of openAutoPopovers) {
      if (el !== exceptEl) el.hidePopover();
    }
  };

  const attachMethods = (el) => {
    if (el.showPopover) return;
    el.showPopover = () => {
      if (el.getAttribute('popover') !== 'manual') {
        hideAllAuto(el);
        openAutoPopovers.add(el);
      }
      el.classList.add(':popover-open');
      el.dispatchEvent(new Event('toggle'));
    };
    el.hidePopover = () => {
      openAutoPopovers.delete(el);
      el.classList.remove(':popover-open');
      el.dispatchEvent(new Event('toggle'));
    };
    el.togglePopover = (force) => {
      const isOpen = el.classList.contains(':popover-open');
      const next = typeof force === 'boolean' ? force : !isOpen;
      if (next) el.showPopover();
      else el.hidePopover();
      return next;
    };
  };

  for (const el of document.querySelectorAll('[popover]')) {
    attachMethods(el);
  }

  // Observe dynamically created toasts
  const mo = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof HTMLElement && node.hasAttribute('popover')) {
          attachMethods(node);
        }
      }
    }
  });
  mo.observe(document.body, { childList: true, subtree: true });

  document.addEventListener('click', (event) => {
    for (const el of openAutoPopovers) {
      const invoker = event.target.closest?.(`[commandfor="${el.id}"], [popovertarget="${el.id}"]`);
      if (!el.contains(event.target) && !invoker) {
        el.hidePopover();
      }
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openAutoPopovers.size > 0) {
      hideAllAuto(null);
    }
  });
}

function initInvokerCommandsFallback() {
  // Always keep aria-expanded synced on popover invokers (even across native/polyfilled differences)
  const syncPopoverExpanded = (popoverEl, isOpen) => {
    if (!popoverEl.id) return;
    const triggers = document.querySelectorAll(`button[commandfor="${popoverEl.id}"]`);
    for (const btn of triggers) {
      if (btn.hasAttribute('aria-expanded')) {
        btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      }
    }
  };

  for (const pop of document.querySelectorAll('[popover]')) {
    pop.addEventListener('toggle', (event) => {
      const isOpen = event.newState
        ? event.newState === 'open'
        : pop.matches(':popover-open') || pop.classList.contains(':popover-open');
      syncPopoverExpanded(pop, isOpen);
    });
  }

  if ('commandForElement' in HTMLButtonElement.prototype) return;

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('button[commandfor]');
    if (!button) return;

    const targetId = button.getAttribute('commandfor');
    const command = button.getAttribute('command');
    const target = targetId ? document.getElementById(targetId) : null;
    if (!target || !command) return;

    if (command === 'show-modal' && target instanceof HTMLDialogElement) {
      if (!target.open) target.showModal();
    } else if (command === 'close' && target instanceof HTMLDialogElement) {
      if (target.open) target.close();
    } else if (command === 'toggle-popover' && typeof target.togglePopover === 'function') {
      target.togglePopover();
    } else if (command === 'show-popover' && typeof target.showPopover === 'function') {
      target.showPopover();
    } else if (command === 'hide-popover' && typeof target.hidePopover === 'function') {
      target.hidePopover();
    }
  });
}

function initAccessibleValidationSync() {
  const supportsUserInvalid = window.CSS && CSS.supports('selector(:user-invalid)');

  if (supportsUserInvalid) {
    const syncAria = (input) => {
      if (!input?.matches?.('input, textarea, select')) return;
      if (input.matches(':user-invalid')) {
        input.setAttribute('aria-invalid', 'true');
      } else {
        input.removeAttribute('aria-invalid');
      }
    };

    document.addEventListener('blur', (e) => syncAria(e.target), true);
    document.addEventListener('focus', (e) => syncAria(e.target), true);
    document.addEventListener('invalid', (e) => syncAria(e.target), true);
    document.addEventListener('input', (e) => {
      const input = e.target;
      if (input?.matches?.('input, textarea, select') && input.getAttribute('aria-invalid') === 'true') {
        syncAria(input);
      }
    });
    return;
  }

  // Fallback for browsers lacking :user-invalid (WeakMap tracks interaction cleanly)
  const dirtyState = new WeakMap();

  const updateFallback = (input) => {
    const isValid = input.checkValidity();
    input.classList.toggle('user-invalid-fallback', !isValid);
    input.classList.toggle('user-valid-fallback', isValid);
    if (!isValid) {
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.removeAttribute('aria-invalid');
    }
  };

  document.addEventListener('input', (e) => {
    const input = e.target;
    if (!input?.matches?.('input, textarea, select')) return;
    const st = dirtyState.get(input) || { interacted: false, blurred: false };
    st.interacted = true;
    dirtyState.set(input, st);
    if (st.blurred) updateFallback(input);
  }, true);

  document.addEventListener('blur', (e) => {
    const input = e.target;
    if (!input?.matches?.('input, textarea, select')) return;
    const st = dirtyState.get(input) || { interacted: false, blurred: false };
    st.blurred = true;
    dirtyState.set(input, st);
    if (st.interacted) updateFallback(input);
  }, true);

  document.addEventListener('invalid', (e) => {
    const input = e.target;
    if (!input?.matches?.('input, textarea, select')) return;
    dirtyState.set(input, { interacted: true, blurred: true });
    updateFallback(input);
  }, true);
}
