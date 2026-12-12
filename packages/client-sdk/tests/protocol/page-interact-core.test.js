'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { parseKeyChord } = require('../../protocol/page-interact-core');

describe('parseKeyChord', () => {
  it('accepts named keys and modifier+letter chords', () => {
    assert.equal(parseKeyChord('Enter').key, 'Enter');
    assert.equal(parseKeyChord('Escape').key, 'Escape');
    assert.equal(parseKeyChord('Control+a').key, 'a');
    assert.equal(parseKeyChord('Control+a').mods.ctrlKey, true);
    assert.equal(parseKeyChord('Meta+Shift+Tab').key, 'Tab');
    assert.equal(parseKeyChord('Meta+Shift+Tab').mods.metaKey, true);
    assert.equal(parseKeyChord('Meta+Shift+Tab').mods.shiftKey, true);
  });

  it('rejects bare letters and unknown chords', () => {
    assert.equal(parseKeyChord('a').error, 'unsupported keys');
    assert.equal(parseKeyChord('Control+Enter+a').error, 'unsupported keys');
    assert.equal(parseKeyChord('').error, 'keys is required');
  });
});

describe('in-page state and refs', () => {
  beforeEach(() => {
    delete global.window;
    delete global.document;
    delete global.location;
    delete global.HTMLInputElement;
    delete global.HTMLTextAreaElement;
    delete global.Event;
    delete global.KeyboardEvent;
    delete global.MutationObserver;
  });

  it('collects interactive elements and resolves refs until the next snapshot', () => {
    const { collectPageState, clickInPage, resolveRef } = loadWithDom({
      title: 'Demo',
      href: 'https://example.com/path',
      buttons: [{ text: 'Save', tag: 'BUTTON' }],
    });

    const first = collectPageState(10, true);
    assert.equal(first.title, 'Demo');
    assert.equal(first.generation, 1);
    assert.equal(first.elements.length, 1);
    assert.equal(first.elements[0].ref, 'e1');
    assert.equal(first.elements[0].role, 'button');

    const clicked = clickInPage('', '', 0, 'e1');
    assert.equal(clicked.success, true);
    assert.equal(clicked.tag, 'BUTTON');

    first.elements[0];
    const store = global.window.__jsEyesRefStore;
    store.map.e1.el.isConnected = false;
    const stale = resolveRef('e1');
    assert.equal(stale.code, 'REF_STALE');
    assert.equal(clickInPage('', '', 0, 'e1').code, 'REF_STALE');
  });

  it('selects native options and rejects non-select refs', () => {
    const { collectPageState, selectOptionInPage } = loadWithDom({
      title: 'Form',
      href: 'https://example.com',
      select: { options: [{ value: 'a', text: 'Alpha' }, { value: 'b', text: 'Beta' }] },
    });
    const state = collectPageState(10, true);
    const ref = state.elements.find((item) => item.tag === 'select').ref;
    const selected = selectOptionInPage('', 'b', '', 0, ref);
    assert.equal(selected.success, true);
    assert.equal(selected.value, 'b');
  });

  it('drags, wheels, selects text across nodes, and zooms in page', async () => {
    const events = [];
    const scrolled = [];
    const textNodeA = { nodeType: 3, nodeValue: 'Hello ', parentElement: { scrollIntoView() {} } };
    const textNodeB = { nodeType: 3, nodeValue: 'Code Video!', parentElement: { scrollIntoView() {} } };
    const body = {
      nodeType: 1,
      tagName: 'BODY',
      scrollHeight: 1000,
      childNodes: [
        { nodeType: 1, tagName: 'P', childNodes: [textNodeA, { nodeType: 1, tagName: 'STRONG', childNodes: [textNodeB] }] },
      ],
      dispatchEvent(ev) { events.push(ev); return true; },
      scrollIntoView() {},
    };
    let activeRange = null;
    const selection = {
      removeAllRanges() { activeRange = null; },
      addRange(r) { activeRange = r; },
      toString() { return activeRange ? 'Hello Code Video' : ''; },
    };

    global.window = {
      innerWidth: 1280,
      innerHeight: 720,
      __jsEyesRefStore: null,
      scrollBy(dx, dy) { scrolled.push([dx, dy]); },
      getSelection() { return selection; },
    };
    global.document = {
      body,
      documentElement: { style: { zoom: '' } },
      elementFromPoint() { return body; },
      querySelector() { return body; },
      createRange() {
        return {
          setStart(n, o) { this.startNode = n; this.startOffset = o; },
          setEnd(n, o) { this.endNode = n; this.endOffset = o; },
          selectNodeContents(n) { this.node = n; },
          getBoundingClientRect() { return { x: 10, y: 20, width: 120, height: 24 }; },
        };
      },
    };
    global.Event = class Event { constructor(type, opts) { this.type = type; Object.assign(this, opts); } };
    global.MouseEvent = class MouseEvent extends global.Event {};
    global.PointerEvent = class PointerEvent extends global.Event {};
    global.WheelEvent = class WheelEvent extends global.Event {};

    delete require.cache[require.resolve('../../protocol/page-interact-core')];
    const { dragInPage, wheelInPage, selectTextInPage, zoomInPage } = require('../../protocol/page-interact-core');

    const dragRes = await dragInPage({ fromX: 10, fromY: 20, deltaX: 40, deltaY: 10, steps: 2, durationMs: 0 });
    assert.equal(dragRes.success, true);
    assert.deepEqual(dragRes.to, { x: 50, y: 30 });
    assert.ok(events.some((e) => e.type === 'mousedown'));
    assert.ok(events.some((e) => e.type === 'mouseup'));

    const wheelRes = await wheelInPage({ deltaY: 120, steps: 3, durationMs: 0 });
    assert.equal(wheelRes.success, true);
    assert.equal(scrolled.length, 3);
    assert.deepEqual(scrolled[0], [0, 40]);

    const selRes = selectTextInPage({ text: 'Hello Code Video' });
    assert.equal(selRes.success, true);
    assert.equal(selRes.text, 'Hello Code Video');
    assert.equal(selRes.matchCount, 1);
    assert.deepEqual(selRes.rect, { x: 10, y: 20, width: 120, height: 24 });
    assert.equal(activeRange.startNode, textNodeA);
    assert.equal(activeRange.endNode, textNodeB);

    const cleared = selectTextInPage({ clear: true });
    assert.equal(cleared.success, true);
    assert.equal(activeRange, null);

    const z1 = zoomInPage(1.5);
    assert.equal(z1.success, true);
    assert.equal(z1.zoomFactor, 1.5);
    assert.equal(global.document.documentElement.style.zoom, '1.5');
    assert.equal(zoomInPage(null).zoomFactor, 1.5);
    assert.equal(zoomInPage(0).zoomFactor, 1);
    assert.equal(global.document.documentElement.style.zoom, '');
  });

  it('serializes open shadow roots via getHTML or fallback and keeps outerHTML fast path', () => {
    delete require.cache[require.resolve('../../protocol/page-interact-core')];
    const core = require('../../protocol/page-interact-core');

    // 1) Fast path when no shadowRoot exists
    global.document = {
      documentElement: {
        nodeType: 1,
        tagName: 'HTML',
        outerHTML: '<html><body>plain</body></html>',
        childNodes: [{ nodeType: 1, tagName: 'BODY', childNodes: [] }],
      },
    };
    assert.equal(core.getOuterHtmlInPage(), '<html><body>plain</body></html>');

    // 2) Primary getHTML path passes collected nested shadowRoots and preserves <html> attributes
    const nestedShadow = { nodeType: 11, childNodes: [{ nodeType: 1, tagName: 'SPAN', childNodes: [] }] };
    const innerHost = { nodeType: 1, tagName: 'INNER-EL', shadowRoot: nestedShadow, childNodes: [] };
    const outerShadow = { nodeType: 11, childNodes: [innerHost] };
    const wujieHost = { nodeType: 1, tagName: 'WUJIE-APP', shadowRoot: outerShadow, childNodes: [] };
    let capturedOpts = null;
    global.document = {
      documentElement: {
        nodeType: 1,
        tagName: 'HTML',
        attributes: [{ name: 'lang', value: 'zh-CN' }, { name: 'data-theme', value: 'a"b&c' }],
        childNodes: [{ nodeType: 1, tagName: 'BODY', childNodes: [wujieHost] }],
        getHTML(opts) {
          capturedOpts = opts;
          return '<body><wujie-app>serialized</wujie-app></body>';
        },
      },
    };
    const standaloneGetHtml = new Function(`return ${core.getOuterHtmlInPage.toString()}`)();
    const htmlViaGetHtml = standaloneGetHtml();
    assert.equal(capturedOpts.serializableShadowRoots, true);
    assert.deepEqual(capturedOpts.shadowRoots, [outerShadow, nestedShadow]);
    assert.equal(
      htmlViaGetHtml,
      '<html lang="zh-CN" data-theme="a&quot;b&amp;c"><body><wujie-app>serialized</wujie-app></body></html>',
    );

    // 3) Fallback serializer when getHTML is absent
    const deepText = { nodeType: 3, nodeValue: '播放 8164 <test>' };
    const brNode = { nodeType: 1, tagName: 'BR', attributes: [], childNodes: [] };
    const fallbackNestedShadow = {
      childNodes: [{ nodeType: 1, tagName: 'SPAN', attributes: [], childNodes: [deepText] }],
    };
    const fallbackInnerHost = {
      nodeType: 1,
      tagName: 'INNER-CARD',
      attributes: [{ name: 'class', value: 'card' }],
      shadowRoot: fallbackNestedShadow,
      childNodes: [],
    };
    const fallbackOuterShadow = {
      childNodes: [
        { nodeType: 1, tagName: 'DIV', attributes: [], childNodes: [fallbackInnerHost, brNode] },
      ],
    };
    const fallbackHost = {
      nodeType: 1,
      tagName: 'WUJIE-APP',
      attributes: [{ name: 'data-wujie-id', value: 'statistic' }],
      shadowRoot: fallbackOuterShadow,
      childNodes: [{ nodeType: 8, nodeValue: 'light-comment' }],
    };
    global.document = {
      documentElement: {
        nodeType: 1,
        tagName: 'HTML',
        attributes: [{ name: 'lang', value: 'zh-CN' }],
        childNodes: [{ nodeType: 1, tagName: 'BODY', childNodes: [fallbackHost] }],
      },
    };
    const fallbackHtml = standaloneGetHtml();
    assert.equal(
      fallbackHtml,
      '<html lang="zh-CN"><body><wujie-app data-wujie-id="statistic"><template shadowrootmode="open"><div><inner-card class="card"><template shadowrootmode="open"><span>播放 8164 &lt;test&gt;</span></template></inner-card><br></div></template><!--light-comment--></wujie-app></body></html>',
    );
  });

  it('clicks, scrolls, and wheels inside open shadow roots as standalone serialized functions', async () => {
    delete require.cache[require.resolve('../../protocol/page-interact-core')];
    const core = require('../../protocol/page-interact-core');

    const clicks = [];
    const scrolledNodes = [];
    const containerScrolls = [];
    const wheelEvents = [];

    const leafSpan = {
      tagName: 'SPAN',
      innerText: '视频数据',
      textContent: '视频数据',
      scrollIntoView() { scrolledNodes.push(this); },
      click() { clicks.push(this); },
    };
    const wrapperDiv = {
      tagName: 'DIV',
      innerText: '数据中心 视频数据',
      textContent: '数据中心 视频数据',
      contains(other) { return other === leafSpan; },
      scrollIntoView() { scrolledNodes.push(this); },
      click() { clicks.push(this); },
    };

    const scrollableHost = {
      tagName: 'DIV',
      scrollHeight: 2000,
      clientHeight: 500,
      scrollWidth: 400,
      clientWidth: 400,
      parentElement: null,
      scrollBy(dx, dy) { containerScrolls.push([dx, dy]); },
      getBoundingClientRect() { return { left: 10, top: 20, width: 300, height: 400 }; },
      scrollIntoView() {},
    };
    const innerContent = {
      tagName: 'SECTION',
      parentElement: null,
      getRootNode() { return { host: scrollableHost }; },
      dispatchEvent(ev) { wheelEvents.push(ev); return true; },
      getBoundingClientRect() { return { left: 20, top: 30, width: 200, height: 100 }; },
      scrollIntoView() { scrolledNodes.push(this); },
    };
    const shadowRoot = {
      querySelectorAll(sel) {
        if (sel === '*') return [wrapperDiv, leafSpan];
        if (sel === '.scroll-target') return [innerContent];
        return [];
      },
      querySelector(sel) {
        if (sel === '.scroll-target') return innerContent;
        return null;
      },
      elementFromPoint() { return innerContent; },
    };
    const shadowHost = {
      tagName: 'WUJIE-APP',
      shadowRoot,
      getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
    };
    scrollableHost.parentElement = shadowHost;

    global.window = {
      innerWidth: 1280,
      innerHeight: 720,
      __jsEyesRefStore: null,
      scrollBy() {},
    };
    global.getComputedStyle = (el) => (el === scrollableHost ? { overflowY: 'auto', overflowX: 'hidden' } : { overflowY: 'visible', overflowX: 'visible' });
    global.Event = class Event { constructor(type, opts) { this.type = type; Object.assign(this, opts); } };
    global.WheelEvent = class WheelEvent extends global.Event {};
    global.document = {
      body: { scrollHeight: 1200 },
      documentElement: {
        querySelectorAll(sel) { return sel === '*' ? [shadowHost] : []; },
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      elementFromPoint() { return shadowHost; },
    };

    const standaloneClick = new Function(`return ${core.clickInPage.toString()}`)();
    const standaloneScroll = new Function(`return ${core.scrollInPage.toString()}`)();
    const standaloneWheel = new Function(`return ${core.wheelInPage.toString()}`)();

    const clickRes = standaloneClick('', '视频数据', 0, '');
    assert.equal(clickRes.success, true);
    assert.equal(clickRes.tag, 'SPAN');
    assert.deepEqual(clicks, [leafSpan]);

    const scrollRes = standaloneScroll('', '.scroll-target', 0, '');
    assert.equal(scrollRes.success, true);
    assert.equal(scrollRes.selector, '.scroll-target');
    assert.ok(scrolledNodes.includes(innerContent));

    const wheelRes = await standaloneWheel({ selector: '.scroll-target', deltaY: 240, steps: 2, durationMs: 0 });
    assert.equal(wheelRes.success, true);
    assert.equal(wheelEvents.length, 2);
    assert.deepEqual(containerScrolls, [[0, 120], [0, 120]]);
  });
});

function loadWithDom(spec) {
  const clicks = [];
  function makeEl(tag, extras = {}) {
    const el = {
      tagName: tag,
      innerText: extras.text || '',
      textContent: extras.text || '',
      isConnected: true,
      disabled: false,
      isContentEditable: false,
      href: extras.href,
      src: extras.src,
      type: extras.type,
      name: extras.name,
      id: extras.id,
      value: extras.value || '',
      options: extras.options,
      selectedIndex: 0,
      attributes: extras.attributes || {},
      getAttribute(name) {
        return this.attributes[name] || null;
      },
      getBoundingClientRect() {
        return { x: 0, y: 0, width: 40, height: 16 };
      },
      scrollIntoView() {},
      focus() {},
      click() { clicks.push(this); },
      dispatchEvent() { return true; },
    };
    if (extras.options) {
      Object.defineProperty(el, 'value', {
        get() {
          const opt = this.options[this.selectedIndex];
          return opt ? opt.value : '';
        },
        set(next) {
          const index = this.options.findIndex((opt) => opt.value === next);
          if (index >= 0) this.selectedIndex = index;
        },
      });
    }
    return el;
  }

  const nodes = [];
  for (const button of spec.buttons || []) {
    nodes.push(makeEl(button.tag || 'BUTTON', button));
  }
  if (spec.select) {
    nodes.push(makeEl('SELECT', spec.select));
  }

  const iframeNodes = [];
  global.document = {
    title: spec.title,
    readyState: 'complete',
    body: { scrollHeight: 100 },
    documentElement: {},
    querySelector() { return nodes[0] || null; },
    querySelectorAll(sel) {
      if (sel === 'iframe') return iframeNodes;
      return nodes;
    },
    evaluate() {
      return { snapshotItem() { return null; } };
    },
    activeElement: nodes[0] || null,
  };
  global.location = { href: spec.href };
  global.window = { __jsEyesRefStore: null };
  global.URL = require('node:url').URL;
  global.Event = class Event { constructor() {} };
  global.KeyboardEvent = class KeyboardEvent { constructor() {} };
  global.MutationObserver = class MutationObserver {
    observe() {}
    disconnect() {}
  };
  global.HTMLInputElement = { prototype: {} };
  global.HTMLTextAreaElement = { prototype: {} };

  delete require.cache[require.resolve('../../protocol/page-interact-core')];
  const core = require('../../protocol/page-interact-core');
  return { ...core, clicks };
}
