// AI Browser - Content Script
// Handles DOM-level operations requested by the background service worker

// Listen for messages from the background script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  switch (request.action) {
    case 'getSnapshot':
      handleGetSnapshot(sendResponse);
      return true; // Keep channel open for async response

    case 'clickElement':
      handleClickElement(request.target, sendResponse);
      return true;

    case 'typeText':
      handleTypeText(request.target, request.text, sendResponse);
      return true;

    case 'extractData':
      handleExtractData(request.selector, sendResponse);
      return true;

    case 'scrollPage':
      handleScrollPage(request.x, request.y, sendResponse);
      return true;

    case 'getPageInfo':
      handleGetPageInfo(sendResponse);
      return true;

    case 'getHTML':
      handleGetHTML(sendResponse);
      return true;

    default:
      sendResponse({ error: `Unknown action: ${request.action}` });
  }
});

function handleGetSnapshot(sendResponse) {
  try {
    // Get page text content with structure
    const snapshot = {
      url: window.location.href,
      title: document.title,
      text: document.body?.innerText || '',
      headings: getHeadings(),
      links: getLinks(),
      meta: getMetaTags()
    };
    sendResponse({ success: true, data: snapshot });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

function handleClickElement(target, sendResponse) {
  try {
    const element = findElement(target);
    if (!element) {
      sendResponse({ success: false, error: `Element not found: ${target}` });
      return;
    }
    element.click();
    sendResponse({ success: true });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

function handleTypeText(target, text, sendResponse) {
  try {
    const element = findElement(target);
    if (!element) {
      sendResponse({ success: false, error: `Element not found: ${target}` });
      return;
    }

    // Focus the element
    element.focus();

    // Clear existing value
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      element.value = '';
    } else {
      element.textContent = '';
    }

    // Set the value
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      element.value = text;
    } else {
      element.textContent = text;
    }

    // Dispatch input events to trigger JS listeners
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));

    sendResponse({ success: true });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

function handleExtractData(selector, sendResponse) {
  try {
    const elements = document.querySelectorAll(selector);
    const results = Array.from(elements).map((el, index) => ({
      index,
      tag: el.tagName,
      text: el.textContent?.trim() || '',
      html: el.innerHTML?.trim() || '',
      href: el.href || undefined,
      src: el.src || undefined,
      alt: el.alt || undefined,
      value: el.value || undefined,
      attributes: getAttributes(el)
    }));
    sendResponse({ success: true, data: results, count: results.length });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

function handleScrollPage(x, y, sendResponse) {
  try {
    window.scrollBy({
      left: x || 0,
      top: y || 0,
      behavior: 'smooth'
    });
    sendResponse({
      success: true,
      scrollX: window.scrollX,
      scrollY: window.scrollY
    });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

function handleGetPageInfo(sendResponse) {
  try {
    sendResponse({
      success: true,
      data: {
        url: window.location.href,
        title: document.title,
        referrer: document.referrer,
        cookies: document.cookie,
        readyState: document.readyState,
        contentType: document.contentType,
        characterSet: document.characterSet,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight
        }
      }
    });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

function handleGetHTML(sendResponse) {
  try {
    sendResponse({
      success: true,
      data: document.documentElement.outerHTML
    });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

// Helper functions

function findElement(target) {
  // Try by text content first
  const byText = Array.from(document.querySelectorAll('a, button, span, div, label, input, textarea'))
    .find(el => el.textContent?.trim() === target || el.textContent?.trim().includes(target));
  if (byText) return byText;

  // Try as CSS selector
  try {
    const bySelector = document.querySelector(target);
    if (bySelector) return bySelector;
  } catch {
    // Invalid selector, ignore
  }

  // Try by placeholder (for inputs)
  const byPlaceholder = document.querySelector(`[placeholder="${target}"]`);
  if (byPlaceholder) return byPlaceholder;

  // Try by aria-label
  const byAria = document.querySelector(`[aria-label="${target}"]`);
  if (byAria) return byAria;

  // Try by name attribute
  const byName = document.querySelector(`[name="${target}"]`);
  if (byName) return byName;

  return null;
}

function getHeadings() {
  const headings = [];
  document.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(h => {
    headings.push({
      level: parseInt(h.tagName[1]),
      text: h.textContent?.trim() || ''
    });
  });
  return headings;
}

function getLinks() {
  const links = [];
  document.querySelectorAll('a[href]').forEach(a => {
    links.push({
      text: a.textContent?.trim() || '',
      href: a.href,
      rel: a.rel || undefined
    });
  });
  return links;
}

function getMetaTags() {
  const meta = {};
  document.querySelectorAll('meta').forEach(m => {
    const name = m.getAttribute('name') || m.getAttribute('property');
    const content = m.getAttribute('content');
    if (name && content) {
      meta[name] = content;
    }
  });
  return meta;
}

function getAttributes(el) {
  const attrs = {};
  for (const attr of el.attributes) {
    attrs[attr.name] = attr.value;
  }
  return attrs;
}
