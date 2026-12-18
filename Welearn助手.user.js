// ==UserScript==
// @name         Welearn助手
// @namespace    https://bbs.tampermonkey.net.cn/
// @version      2.12.3
// @author       小川
// @homepageURL  https://github.com/xiaocuan221
// @description  WE Learn 章节目录、平台用时、定时切换小节与连续答题
// @match        *://welearn.sflep.com/student/course_info.aspx*
// @match        *://welearn.sflep.com/Student/course_info.aspx*
// @match        *://welearn.sflep.com/Student/StudyCourse.aspx*
// @match        *://welearn.sflep.com/student/StudyCourse.aspx*
// @match        *://welearn.sflep.com/student/studyCourse.aspx*
// @match        *://welearn.sflep.com/student/Studycourse.aspx*
// @match        *://welearn.sflep.com/student/studycourse.aspx*
// @match        *://welearn.sflep.com/course/trycourse.aspx*
// @match        *://welearn.sflep.com/course/Trycourse.aspx*
// @match        *://welearn.sflep.com/course/TryCourse.aspx*
// @match        *://welearn.sflep.com/*/TryCourse.aspx*
// @match        https://centercourseware.sflep.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==
(function () {
    'use strict';

    const coursewareOrigin = 'https://centercourseware.sflep.com';
    const inCourseware = location.origin === coursewareOrigin;
    if (inCourseware ? window === window.top : window !== window.top) return;
    if (document.getElementById('welearnHelperPanel')) return;

    const params = new URLSearchParams(location.search);
    const cid = params.get('cid') || params.get('courseId') || params.get('courseid');
    const classId = params.get('classid') || params.get('classId') || '';
    const durationKey = 'welearnHelper.durations.' + cid;
    const scopedDurationKey = classId ? durationKey + '.' + classId : durationKey;
    if (/\/course_info\.aspx$/i.test(location.pathname)) {
        if (cid) syncCourseInfo();
        return;
    }

    let defaultWaitTime = 30;
    let defaultAccuracyRate = 100;
    let autoSubmitEnabled = true;
    let autoNextEnabled = true;
    let activeRun = null;

    const selectors = {
        choice: 'et-choice[et-index], et-tof[et-index], div[data-controltype="choice"]',
        blank: 'span[autocapitalize="none"], textarea.blank, input[data-itemtype="input"], textarea[data-itemtype="input"], textarea[data-itemtype="textarea"], span[contenteditable][ng-class*="blank.isOverflowed"], input[data-solution], textarea[data-solution]',
        dropdown: 'select[ng-model]',
        matching: 'et-matching[et-index]',
        unit: 'span.unittestresult',
        picker: 'span.blank[ng-attr-tabindex]',
        tabs: 'li[ng-click*="tab.go"]'
    };
    const questionSelector = Object.values(selectors).join(', ');
    const frameSelector = 'iframe#contentFrame, iframe[name="contentFrame"], iframe[src*="//centercourseware.sflep.com/"]';
    const recordingWidgets = [
        'et-recorder', 'et-record', 'et-recording', 'et-audio-recorder',
        '[data-controltype="record"]', '[data-controltype="recording"]',
        '[data-controltype="recorder"]', '[data-itemtype="recorder"]',
        '[ng-click*="startRecord" i]', '[ng-click*=".record(" i]',
        'button .fa-microphone', '[role="button"] .fa-microphone', 'button .icon-microphone'
    ].join(', ');
    const labelAttributes = ['title', 'aria-label', 'data-original-title', 'uib-tooltip', 'tooltip', 'data-title'];
    const recordingSelector = [
        recordingWidgets, 'button', '[role="button"]',
        ...labelAttributes.map(name => `[${name}*="record" i], [${name}*="录音"]`)
    ].join(', ');

    function visibleControl(node) {
        if (node.closest('[hidden], [aria-hidden="true"]:not(i), .ng-hide, #welearnHelperPanel')) return false;
        if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
        const view = node.ownerDocument.defaultView;
        if (!view) return false;
        for (let parent = node; parent; parent = parent.parentElement) {
            const style = view.getComputedStyle(parent);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return true;
    }

    function recordingControl(doc) {
        const label = /^(?:(?:start|begin|stop|resume|retry|re-?)\s*record(?:ing)?|record(?:\s+(?:yourself|your (?:voice|answer|response)))?|(?:开始|点击|重新|停止|按住|我要)?录音)[.!。！…]*$/i;
        for (const node of doc.querySelectorAll(recordingSelector)) {
            if (node.closest('#welearnHelperPanel')) continue;
            const hasLabel = labelAttributes.some(name => label.test(node.getAttribute(name)?.trim() || ''));
            if (!hasLabel && !label.test(node.textContent.trim()) && !node.matches(recordingWidgets)) continue;
            if (visibleControl(node)) return node;
        }
        return null;
    }

    function pause(ms, signal) {
        signal.throwIfAborted();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', cancel);
                resolve();
            }, ms);
            function cancel() {
                clearTimeout(timer);
                reject(signal.reason);
            }
            signal.addEventListener('abort', cancel, { once: true });
        });
    }

    // 每轮使用同一个文档检测、作答和提交。导航后重新查找，避免持有失效的 iframe。
    function findPage(doc = document) {
        const primary = doc.querySelector(frameSelector);
        if (primary) {
            const child = primary.contentDocument;
            if (!child?.body || child.URL === 'about:blank' && !child.body.childElementCount) return null;
            return findPage(child);
        }
        if (doc.querySelector(questionSelector) || recordingControl(doc)) return doc;
        for (const frame of doc.querySelectorAll('iframe')) {
            if (frame.hasAttribute('data-wl-sync')) continue;
            const child = frame.contentDocument;
            if (!child?.body) continue;
            const nested = findPage(child);
            if (nested && (nested.querySelector(questionSelector) || recordingControl(nested))) return nested;
        }
        return doc;
    }

    const responseSelector = 'textarea, input[type="text"], input[data-itemtype="input"], [role="textbox"], [contenteditable]:not([contenteditable="false"]), span[autocapitalize="none"]';
    const structuredSelector = [selectors.choice, selectors.dropdown, selectors.matching,
        selectors.unit, selectors.picker, selectors.tabs].join(', ');

    // 开放题有输入区和提交按钮，但没有可填写的标准答案。空的答案占位符不算答案。
    function openResponse(doc) {
        const fields = doc.querySelectorAll(responseSelector);
        if (!fields.length) return null;
        const visible = node =>
            !node.closest('#welearnHelperPanel, [hidden], .ng-hide, [aria-hidden="true"]') &&
            (!node.checkVisibility || node.checkVisibility({ visibilityProperty: true }));
        const field = Array.from(fields).find(visible);
        if (!field) return null;
        if (Array.from(doc.querySelectorAll(structuredSelector)).some(visible)) return null;
        for (const node of doc.querySelectorAll('input[data-solution], textarea[data-solution], span.key, div.key, [ng-if="blank.hasKey"], [data-itemtype="result"]')) {
            const value = node.getAttribute('data-solution') ?? node.textContent;
            if (value.trim()) return null;
        }
        const heading = Array.from(doc.querySelectorAll('h2, [role="heading"][aria-level="2"]')).find(visible)?.textContent.trim() || '';
        const caption = /\bcaption\s+competition\b/i.test(heading);
        if (!caption && (field.matches('input') || !getSubmitButton(doc))) return null;
        return { field, heading, caption };
    }

    // 图文配对和 SVG 连线题的界面不同。用题干及图片列表判断，外层 sco 可能一直不变。
    function pictureMatch(doc) {
        const images = doc.querySelectorAll('li img, figure img, li [role="img"], [role="listitem"] img');
        if (images.length < 2) return null;
        const prompt = /\bmatch\s+(?:the\s+)?(?:words?|phrases?|sentences?|captions?|expressions?)\s+(?:to|with)\s+(?:the\s+)?(?:pictures?|photos?|images?)\b/i;
        if (!prompt.test(doc.body.textContent)) return null;
        const image = Array.from(images).find(node => !node.closest('[hidden], .ng-hide, [aria-hidden="true"]') &&
            (!node.checkVisibility || node.checkVisibility({ visibilityProperty: true })));
        if (!image) return null;
        return { image, src: image.getAttribute('src') };
    }

    function hasPictureControls(doc) {
        if (doc.querySelector('et-matching[key] circle, select[ng-model] option.key, ' + selectors.choice + ', ' + selectors.tabs)) return true;
        for (const node of doc.querySelectorAll('input[data-solution], textarea[data-solution], span.key, div.key, [ng-if="blank.hasKey"], [data-itemtype="result"]')) {
            if ((node.getAttribute('data-solution') ?? node.textContent).trim()) return true;
        }
        return false;
    }

    function snapshot(doc, response = null, picture = null) {
        const first = doc.querySelector(questionSelector);
        const recorder = recordingControl(doc);
        const content = recorder || picture?.image || response?.field || first || doc.querySelector('video, audio, article, p, canvas, object, embed, img, h2, main, [role=main]');
        const key = first?.getAttribute('data-solution') || first?.getAttribute('key');
        const heading = recorder && doc.querySelector('h1, h2, [role="heading"]')?.textContent;
        return { doc, url: doc.URL, body: doc.body, first, anchor: first, recorder, response, picture, heading, content, key, text: first?.textContent };
    }

    function pageChanged(previous, doc) {
        if (previous.frame) return previous.frame !== document.querySelector(frameSelector);
        if (!doc) return false;
        if (previous.doc !== doc || previous.body !== doc.body) return true;
        if (previous.recorder) {
            if (previous.recorder !== recordingControl(doc)) return true;
            // 路由可能先变，旧的录音按钮仍在。等实际内容切换，避免连续跳过下一节。
            return previous.url !== doc.URL &&
                (previous.heading !== doc.querySelector('h1, h2, [role="heading"]')?.textContent ||
                    previous.first !== doc.querySelector(questionSelector));
        }
        if (recordingControl(doc)) return true;
        if (previous.content && !previous.content.isConnected) return true;
        if (previous.picture) {
            const picture = pictureMatch(doc);
            return !picture || previous.picture.image !== picture.image ||
                (previous.url !== doc.URL && previous.picture.src !== picture.src);
        }
        if (previous.response) {
            // 地址可能先变，等待旧输入区被替换或下一题真正出现。
            const response = openResponse(doc);
            return !response || response.field !== previous.response.field ||
                (previous.url !== doc.URL && response.heading !== previous.response.heading);
        }
        const first = doc.querySelector(questionSelector);
        if (!previous.first) return Boolean(first) || previous.url !== doc.URL ||
            (previous.unknown && previous.signature !== lessonText(doc));
        if (first !== previous.first) return true;
        const key = first.getAttribute('data-solution') || first.getAttribute('key');
        return previous.key !== key || previous.text !== first.textContent;
    }

    function questionReady(doc) {
        const choices = doc.querySelectorAll(selectors.choice);
        for (const choice of choices) {
            if (!choice.querySelector('li, [ng-click*="choice.select"], .wrapper span, [ng-class*="tof.value"]')) return false;
        }
        if (doc.querySelector(selectors.blank + ', ' + selectors.picker) &&
            !doc.querySelector('input[data-solution], textarea[data-solution], span.key, div.key, [ng-if="blank.hasKey"], [data-itemtype="result"]')) return false;
        return Boolean(choices.length || doc.querySelector(
            'select[ng-model] option.key, et-matching[key], span.unittestresult [data-itemtype="result"], ' +
            selectors.blank + ', ' + selectors.picker
        ));
    }

    function lessonText(doc) {
        // 日志、进度条和按钮文字的变化不能作为换页依据。
        return Array.from(doc.body.childNodes)
            .filter(node => node.id !== 'welearnHelperPanel' && !node.matches?.('style,script,noscript'))
            .map(node => node.textContent).join(' ').trim().slice(0, 300);
    }

    function loadingOnly(text) {
        return /^(?:(?:please\s+wait[,，]?\s*)?loading|(?:正在)?加载中?|请稍候)[. …。!！]*$/i.test(text);
    }

    // 仅在等待期间检测。iframe 加载、题目渲染和章节切换可能发生在不同时间。
    async function waitForPage(signal, previous, limits) {
        let moved = !previous;
        let deadline = Date.now() + (moved ? limits.detect : limits.turn) * 1000;
        let candidate;
        let first;
        let since;
        let readySince;
        let count;
        while (Date.now() < deadline) {
            signal.throwIfAborted();
            if (!inCourseware) {
                const frame = document.querySelector(frameSelector);
                if (frame && !frame.contentDocument) {
                    const result = await callCourseware(frame, 'wait', { previousId: previous?.id, limits }, signal);
                    if (result.changed) continue;
                    return { ...result, frame };
                }
            }
            const doc = findPage();
            if (loginNeeded(doc)) throw new Error('登录失效');
            if (!doc?.body || doc.readyState === 'loading' || (previous && !pageChanged(previous, doc))) {
                candidate = null;
                await pause(160, signal);
                continue;
            }
            if (!moved) {
                moved = true;
                deadline = Date.now() + limits.detect * 1000;
            }
            const recorder = recordingControl(doc);
            const picture = recorder ? null : pictureMatch(doc);
            const unsupportedPicture = picture && !hasPictureControls(doc);
            const response = recorder || picture ? null : openResponse(doc);
            const marker = recorder || (unsupportedPicture && picture.image) || response?.field || doc.querySelector(questionSelector);
            if (doc !== candidate || marker !== first) {
                candidate = doc;
                first = marker;
                since = Date.now();
                readySince = 0;
            }
            if (recorder) {
                if (Date.now() - since >= 180) return snapshot(doc);
            } else if (unsupportedPicture) {
                // 等配对控件异步加载，空占位符不能触发答题或提交。
                if (Date.now() - since >= 1800) return snapshot(doc, null, picture);
            } else if (response) {
                // 已知的看图讨论题可快速跳过，其他文本题留出加载答案的时间。
                if (Date.now() - since >= (response.caption ? 850 : 5500)) return snapshot(doc, response);
            } else if (marker && questionReady(doc)) {
                const renderedCount = doc.querySelectorAll(questionSelector).length;
                if (!readySince || renderedCount !== count) readySince = Date.now();
                count = renderedCount;
                if (Date.now() - readySince >= 240) return snapshot(doc);
            } else {
                readySince = 0;
                const elapsed = Date.now() - since;
                if (doc.querySelector(selectors.tabs) && elapsed >= 1200) return snapshot(doc);
                // 部分配对页会残留非空的答案节点，却没有可操作的题目。
                if (picture && elapsed >= 5000 && doc.readyState === 'complete') return snapshot(doc, null, picture);
                if (!marker && doc.readyState === 'complete' && elapsed >= 6500 &&
                    doc.querySelector('video, audio, img, article, p, canvas, object, embed') &&
                    !loadingOnly(lessonText(doc))) return snapshot(doc);
            }
            const settle = readySince ? Math.max(10, 240 - (Date.now() - readySince)) : 100;
            await pause(marker ? Math.min(100, settle) : 220, signal);
        }
        if (!moved) throw new Error('翻页超时');
        if (candidate?.body && candidate === findPage() && candidate.readyState !== 'loading') {
            const content = candidate.querySelector(questionSelector + ', main, article, h2, p, video, audio, canvas, img, [role="main"]');
            const text = lessonText(candidate);
            if ((content || ((inCourseware || candidate !== document) && text)) && !loadingOnly(text)) {
                const page = snapshot(candidate);
                page.content ||= content;
                page.unknown = true;
                page.signature = text;
                return page;
            }
        }
        throw new Error('课件加载超时');
    }

    // 分页题允许切换内部标签。其余页面在提交前一旦题目被替换，就交回外层重新识别。
    function exerciseChanged(page) {
        return !page.doc.defaultView || page.doc.URL !== page.url || page.doc.body !== page.body ||
            (page.anchor && !page.anchor.isConnected) ||
            (page.anchor === page.first && page.first &&
                (page.first.getAttribute('data-solution') || page.first.getAttribute('key')) !== page.key);
    }

    function createExercise(page, signal, heartbeat) {
        const document = page.doc;
        const window = document.defaultView;
        const angular = window.angular;
        const createEvent = type => new window.Event(type, { bubbles: true, cancelable: true });

        function checkPage() {
            signal.throwIfAborted();
            if (exerciseChanged(page) || !window || window.document !== document) {
                throw new Error('练习页面已切换');
            }
        }

        async function sleep(ms) {
            await pause(ms, signal);
            checkPage();
            heartbeat();
        }

        // 有明确答案时分批更新，单批最多三题。页面事件本身耗时较长就提前让浏览器绘制。
        let batchSize = 0, batchStart = performance.now();
        async function afterAnswer(last) {
            if (++batchSize < 3 && !last && performance.now() - batchStart < 8) return;
            await sleep(last ? 32 : 16);
            batchSize = 0;
            batchStart = performance.now();
        }

        function wrongIndices(count, minimum = 0) {
            const indices = new Set();
            if (count <= minimum) return indices;
            const wrong = count - Math.ceil(count * defaultAccuracyRate / 100);
            // 不放回抽样，即使正确率为零也只循环 count 次。
            for (let i = count - wrong; i < count; i++) {
                const pick = Math.floor(Math.random() * (i + 1));
                indices.add(indices.has(pick) ? i : pick);
            }
            return indices;
        }

        async function autoFillAnswers() {
            const keys = document.querySelectorAll('span.key, div.key');
            const fields = document.querySelectorAll(selectors.blank);
            const wrong = wrongIndices(fields.length, 5);
            let keyIndex = 0;
            let filled = false;
            for (const [index, field] of fields.entries()) {
                checkPage();
                const inline = field.matches('span[autocapitalize="none"], textarea.blank');
                const fallback = inline ? keys[keyIndex++]?.textContent : null;
                const editable = field.matches('span[contenteditable]');
                const localKey = editable && (field.nextElementSibling?.querySelector('span.key') ||
                    field.parentElement?.querySelector('span.key[ng-if="blank.hasKey"]'));
                let answer = field.getAttribute('data-solution') || localKey?.textContent?.trim() ||
                    fallback || field.closest('div')?.querySelector('div[data-itemtype="result"]')?.textContent.trim();
                if (!answer) continue;
                if (wrong.has(index)) answer += String.fromCharCode(65 + Math.floor(Math.random() * 26));
                if (field.tagName === 'SPAN') field.textContent = answer;
                else field.value = answer;
                for (const type of ['click', 'focus', 'input', 'change', 'blur']) {
                    field.dispatchEvent(createEvent(type));
                }
                if (editable && angular) {
                    const scope = angular.element(field).scope?.();
                    if (scope?.blank && scope.blank.value !== answer) {
                        scope.blank.value = answer;
                        scope.$applyAsync?.();
                    }
                }
                filled = true;
                if (editable && angular) await sleep(35);
                else await afterAnswer(index === fields.length - 1);
            }
            return filled;
        }

        async function autoSelectCorrectAnswers() {
            const questions = document.querySelectorAll(selectors.choice);
            const wrong = wrongIndices(questions.length, 5);
            let answered = false;
            for (const [index, question] of questions.entries()) {
                checkPage();
                const tof = question.matches('et-tof');
                let options;
                if (tof) {
                    options = question.querySelectorAll('span[ng-class*="chosen:tof.value"], div.wrapper span');
                } else if (question.hasAttribute('data-controltype')) {
                    options = question.querySelectorAll('ul[data-itemtype="options"] li');
                } else {
                    options = question.querySelectorAll('ol > li, div.wrapper li, span[ng-click*="choice.select"], li[class]');
                }
                if (!options.length) continue;
                let correct = Array.from(options).find(option => option.hasAttribute('data-solution'));
                const known = Boolean(correct);
                if (correct) {
                    if (!wrong.has(index) || options.length === 1) correct.click();
                } else {
                    for (const option of options) {
                        checkPage();
                        option.click();
                        const wrapper = option.closest(tof ? 'div[ng-class*="isKeyVisible"]' : 'div.wrapper');
                        if (!wrapper?.classList.contains('correct')) {
                            await sleep(40);
                            if (!wrapper?.classList.contains('correct')) await sleep(140);
                        }
                        if (wrapper?.classList.contains('correct')) {
                            correct = option;
                            break;
                        }
                    }
                }
                if (correct && wrong.has(index)) {
                    const others = Array.from(options).filter(option => option !== correct);
                    if (others.length) others[Math.floor(Math.random() * others.length)].click();
                }
                answered = true;
                if (known) await afterAnswer(index === questions.length - 1);
                else await sleep(45);
            }
            return answered;
        }

        function autoSelectDropdownAnswers() {
            let answered = false;
            for (const dropdown of document.querySelectorAll(selectors.dropdown)) {
                checkPage();
                const correct = dropdown.querySelector('option.key');
                if (!correct) continue;
                dropdown.value = correct.value;
                dropdown.dispatchEvent(createEvent('change'));
                answered = true;
            }
            return answered;
        }

        async function handleUnitTestAnswers() {
            const questions = document.querySelectorAll(selectors.unit);
            const sheets = Array.from(document.querySelectorAll('div.AnswerSheet'));
            const wrong = wrongIndices(questions.length);
            let answered = false;
            for (const [index, span] of questions.entries()) {
                checkPage();
                const answer = span.querySelector('div[data-itemtype="result"]')?.textContent.trim();
                const number = span.closest('div[data-controltype="filling"]')?.querySelector('span[data-itemtype="sn"]')?.textContent.trim();
                if (!answer || !number) continue;
                const sheet = sheets.find(item => {
                    const title = item.querySelector('h6.unit_test_answersheet_tit')?.textContent.trim();
                    if (!title) return false;
                    if (title === number) return true;
                    const digits = number.match(/\d+/g);
                    if (digits?.length !== 1) return title.includes(number);
                    return title.match(/\d+/g)?.includes(digits[0]);
                });
                if (!sheet) continue;
                const options = Array.from(sheet.querySelectorAll('ul.AnswerSheet_chooseBox li h5'));
                const others = options.filter(option => option.textContent.trim() !== answer);
                const target = wrong.has(index) && others.length
                    ? others[Math.floor(Math.random() * others.length)]
                    : options.find(option => option.textContent.trim() === answer);
                if (!target) continue;
                target.click();
                answered = true;
                await sleep(45);
            }
            return answered;
        }

        async function autoMatchLines() {

            const matchingElements = document.querySelectorAll('et-matching[et-index]');
            let answered = false;

            for (const matchingElement of matchingElements) {
                checkPage();
                const matchingKey = matchingElement.getAttribute('key');
                if (!matchingKey) continue;

                try {

                    const pairs = matchingKey.split(',').map(pair => {
                        const [left, right] = pair.split('-');
                        return {
                            leftIndex: parseInt(left) - 1,
                            rightIndex: parseInt(right) - 1
                        };
                    });

                    let angularSuccess = false;

                    if (typeof angular !== 'undefined') {
                        try {
                            const scope = angular.element(matchingElement).scope();
                            if (scope?.matching) {

                                if (Array.isArray(scope.matching.lines)) {
                                    scope.matching.lines = [];
                                }

                                for (const { leftIndex, rightIndex } of pairs) {
                                    const leftCircle = scope.matching.circles?.A?.[leftIndex];
                                    const rightCircle = scope.matching.circles?.B?.[rightIndex];

                                    if (!leftCircle || !rightCircle) continue;

                                    if (typeof leftCircle.select === 'function') {
                                        leftCircle.select();
                                        await sleep(65);
                                        rightCircle.select?.();
                                    } else if (typeof scope.matching.connect === 'function') {
                                        scope.matching.connect(leftCircle, rightCircle);
                                    } else if (Array.isArray(scope.matching.lines)) {
                                        scope.matching.lines.push({
                                            x1: leftCircle.x,
                                            y1: leftCircle.y,
                                            x2: rightCircle.x,
                                            y2: rightCircle.y,
                                            circleA: leftCircle,
                                            circleB: rightCircle
                                        });
                                    }

                                    await sleep(65);
                                }

                                scope.$apply?.();
                                await sleep(90);

                                if (Array.isArray(scope.matching.lines) && scope.matching.lines.length > 0) {
                                    angularSuccess = true;
                                    answered = true;
                                }
                            }
                        } catch (e) {
                            checkPage();
                            console.error('Angular模型操作失败:', e);
                        }
                    }

                    if (angularSuccess) continue;

                    let leftCircles = [];
                    let rightCircles = [];

                    leftCircles = Array.from(matchingElement.querySelectorAll('circle[data-circle="A"]'));
                    rightCircles = Array.from(matchingElement.querySelectorAll('circle[data-circle="B"]'));

                    if (leftCircles.length === 0 || rightCircles.length === 0) {
                        const allCircles = matchingElement.querySelectorAll('circle[ng-repeat]');
                        leftCircles = [];
                        rightCircles = [];

                        for (const circle of allCircles) {
                            const ngRepeat = circle.getAttribute('ng-repeat');
                            if (ngRepeat?.includes('matching.circles.A')) {
                                leftCircles.push(circle);
                            } else if (ngRepeat?.includes('matching.circles.B')) {
                                rightCircles.push(circle);
                            }
                        }
                    }

                    if (leftCircles.length === 0 || rightCircles.length === 0) {
                        const allCircles = matchingElement.querySelectorAll('circle');

                        if (allCircles.length > 1) {

                            const circlesWithCoords = Array.from(allCircles)
                                .map(circle => ({
                                    element: circle,
                                    x: parseFloat(circle.getAttribute('cx')),
                                    y: parseFloat(circle.getAttribute('cy'))
                                }))
                                .filter(c => !isNaN(c.x) && !isNaN(c.y));

                            if (circlesWithCoords.length > 1) {
                                circlesWithCoords.sort((a, b) => a.x - b.x);
                                const midX = (circlesWithCoords[0].x + circlesWithCoords[circlesWithCoords.length - 1].x) / 2;

                                leftCircles = circlesWithCoords.filter(c => c.x < midX).map(c => c.element);
                                rightCircles = circlesWithCoords.filter(c => c.x >= midX).map(c => c.element);
                            }
                        }
                    }

                    if (leftCircles.length === 0 || rightCircles.length === 0) continue;

                    for (const { leftIndex, rightIndex } of pairs) {
                        if (leftIndex < 0 || leftIndex >= leftCircles.length ||
                            rightIndex < 0 || rightIndex >= rightCircles.length) continue;

                        const leftCircle = leftCircles[leftIndex];
                        const rightCircle = rightCircles[rightIndex];

                        const leftBounds = leftCircle.getBoundingClientRect();
                        const rightBounds = rightCircle.getBoundingClientRect();
                        const leftX = leftBounds.left + leftBounds.width / 2;
                        const leftY = leftBounds.top + leftBounds.height / 2;
                        const rightX = rightBounds.left + rightBounds.width / 2;
                        const rightY = rightBounds.top + rightBounds.height / 2;

                        try {

                            const createMouseEvent = (type, x, y) => new window.MouseEvent(type, {
                                bubbles: true, cancelable: true, view: window,
                                clientX: x, clientY: y
                            });

                            ['mousedown', 'click'].forEach(type =>
                                leftCircle.dispatchEvent(createMouseEvent(type, leftX, leftY)));

                            await sleep(75);

                            ['mousedown', 'click'].forEach(type =>
                                rightCircle.dispatchEvent(createMouseEvent(type, rightX, rightY)));
                            answered = true;

                            await sleep(75);

                            if (typeof angular !== 'undefined') {
                                const scope = angular.element(leftCircle).scope();
                                scope?.$apply?.();
                            }
                        } catch (e) {
                            checkPage();
                            console.error('点击圆圈出错:', e);
                        }
                    }
                } catch (error) {
                    checkPage();
                    console.error('处理连线题出错', error);
                }

                checkPage();
            }

            return answered;
        }

        async function handlePickerQuestions() {
            const blanks = document.querySelectorAll(selectors.picker);
            const answers = Array.from(blanks, blank =>
                blank.closest('et-blank')?.querySelector('span[ng-if="blank.hasKey"]')?.textContent.trim());
            const wrong = wrongIndices(blanks.length);
            let answered = false;
            for (const [index, blank] of blanks.entries()) {
                checkPage();
                if (!answers[index] || !blank.getClientRects().length) continue;
                document.querySelector('.optionsPicker.visible a.close')?.click();
                blank.click();
                let options;
                for (let attempt = 0; attempt < 20; attempt++) {
                    await sleep(75);
                    options = Array.from(document.querySelectorAll(
                        '.optionsPicker.visible li[ng-click*="options.toggle"], .optionsWrapper li[ng-click*="options.toggle"]'
                    )).filter(item => item.getClientRects().length);
                    if (options.length) break;
                    if (attempt === 9) blank.closest('et-blank')?.click();
                }
                const correct = options.find(option =>
                    option.getAttribute('ng-click').match(/toggle\(['"]([^'"]+)['"]\)/)?.[1] === answers[index]);
                if (correct) {
                    const alternate = wrong.has(index) && options.find(option => option !== correct);
                    (alternate || correct).click();
                    answered = true;
                    await sleep(100);
                }
                document.querySelector('.optionsPicker.visible a.close')?.click();
            }
            return answered;
        }

        async function answerVisibleExercise() {
            let answered = false;
            const steps = [
                [selectors.choice, autoSelectCorrectAnswers],
                [selectors.blank, autoFillAnswers],
                [selectors.dropdown, autoSelectDropdownAnswers],
                [selectors.matching, autoMatchLines],
                [selectors.unit, handleUnitTestAnswers],
                [selectors.picker, handlePickerQuestions]
            ];
            for (const [selector, action] of steps) {
                checkPage();
                if (!document.querySelector(selector)) continue;
                if (recordingControl(document)) return false;
                answered = await action() || answered;
            }
            return answered;
        }

        return async function answerPage() {
            const tabs = document.querySelectorAll(selectors.tabs);
            if (!tabs.length) return answerVisibleExercise();
            let answered = false;
            for (let i = 0; i < tabs.length; i++) {
                checkPage();
                const tab = document.querySelectorAll(selectors.tabs)[i];
                if (!tab) break;
                if (!tab.classList.contains('active')) tab.click();
                await sleep(300);
                if (recordingControl(document)) return false;
                for (let attempt = 0; attempt < 20 && !questionReady(document); attempt++) await sleep(100);
                if (recordingControl(document)) return false;
                answered = await answerVisibleExercise() || answered;
            }
            return answered;
        };
    }

    // 旧版本保存了完整的主题对象，按原来的主色恢复用户的选择。
    const themes = [
        { name: '蓝色', color: '#087bfa', legacy: '#1976D2' },
        { name: '海洋', color: '#009ab6', legacy: '#00CED1' },
        { name: '薄荷', color: '#00a184', legacy: '#00B894' },
        { name: '绿色', color: '#24a452', legacy: '#4CAF50' },
        { name: '金色', color: '#dc9100', legacy: '#F1C40F' },
        { name: '珊瑚', color: '#fa6638', legacy: '#FF7F50' },
        { name: '玫红', color: '#e33270', legacy: '#FF69B4' },
        { name: '樱花', color: '#ec8aa9', legacy: '#FFB7C5' },
        { name: '薰衣草', color: '#9672e8', legacy: '#9B59B6' },
        { name: '紫色', color: '#9d40cf', legacy: '#9C27B0' },
        { name: '靛蓝', color: '#5556df' },
        { name: '石墨', color: '#525867', legacy: '#424242' }
    ];

    function installPanelStyle() {
        const style = document.createElement('style');
        style.id = 'welearn-helper-style';
        style.textContent = `
            #welearnHelperPanel {
                all: initial;
                --ink: #181e2b;
                --secondary: #525e72;
                --frost: rgba(239, 244, 252, .76);
                --surface: rgba(255, 255, 255, .64);
                --field: rgba(81, 106, 142, .095);
                --rim: rgba(255, 255, 255, .86);
                --line: rgba(46, 71, 103, .13);
                --glint: rgba(255, 255, 255, .66);
                --muted: rgba(86, 101, 127, .23);
                --tint: color-mix(in srgb, var(--accent) 82%, #00205a);
                --cta: color-mix(in srgb, var(--accent) 84%, #002163);
                --danger: #d93239;
                color-scheme: light;
                position: fixed;
                top: 0;
                left: 0;
                transform: translate3d(20px, 20px, 0);
                width: min(318px, calc(100vw - 16px));
                max-height: calc(100dvh - 16px);
                overflow: auto;
                scrollbar-width: thin;
                overscroll-behavior: contain;
                box-sizing: border-box;
                z-index: 10000;
                display: block;
                border: 1px solid var(--rim);
                border-radius: 28px;
                padding: 15px;
                background:
                    linear-gradient(135deg, var(--glint), transparent 38%),
                    radial-gradient(ellipse at 90% 0%, color-mix(in srgb, var(--accent) 13%, transparent), transparent 66%),
                    var(--frost);
                backdrop-filter: saturate(175%) blur(26px);
                -webkit-backdrop-filter: saturate(175%) blur(26px);
                box-shadow: inset 0 1px 1px var(--glint), 0 15px 46px -10px rgba(21, 40, 74, .24),
                            0 3px 9px rgba(21, 40, 74, .08), 0 0 0 .5px rgba(50, 76, 120, .11);
                color: var(--ink);
                font: 500 14px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
                font-variant-numeric: tabular-nums;
                text-align: left;
                user-select: none;
                -webkit-font-smoothing: antialiased;
            }
            #welearnHelperPanel[data-scheme="dark"] {
                color-scheme: dark;
                --ink: #fafbff;
                --secondary: #c2ccdd;
                --frost: rgba(28, 31, 40, .82);
                --surface: rgba(255, 255, 255, .093);
                --field: rgba(0, 0, 0, .23);
                --rim: rgba(255, 255, 255, .18);
                --line: rgba(243, 246, 255, .13);
                --glint: rgba(255, 255, 255, .12);
                --muted: rgba(255, 255, 255, .23);
                --tint: color-mix(in srgb, var(--accent) 48%, white);
                --danger: #ff6469;
            }
            @supports not (backdrop-filter: blur(1px)) {
                #welearnHelperPanel { --frost: #eef3fa; }
                #welearnHelperPanel[data-scheme="dark"] { --frost: #242732; }
            }
            @media (prefers-reduced-transparency: reduce) {
                #welearnHelperPanel { --frost: #eef3fa; }
                #welearnHelperPanel[data-scheme="dark"] { --frost: #242732; }
            }
            #welearnHelperPanel * { box-sizing: border-box; font: inherit; color: inherit; margin: 0; padding: 0; }
            #welearnHelperPanel #wlSafety { display:flex; flex-wrap:wrap; gap:7px; margin:13px 6px 0; color:var(--secondary); font-size:12px; }
            #welearnHelperPanel #wlSafety details { flex:1 0 auto; min-width:0; }
            #welearnHelperPanel #wlSafety details[open] { flex-basis:100%; }
            #welearnHelperPanel #wlSafety summary { display:list-item; padding:4px 0; color:var(--tint); cursor:pointer; }
            #welearnHelperPanel #wlGuardFields { margin-top:6px; color:var(--ink); }
            #welearnHelperPanel #wlGuardFields .wl-row { min-height:39px; }
            #welearnHelperPanel #wlGuardFields .wl-row::before { left:12px; }
            #welearnHelperPanel #wlStats { margin:6px 0; }
            #welearnHelperPanel #wlLog { max-height:165px; overflow:auto; list-style:none; user-select:text; }
            #welearnHelperPanel #wlLog li { border-top:1px solid var(--line); padding:4px 0; overflow-wrap:anywhere; }
            #welearnHelperPanel #wlLog li[data-kind=error] { color:var(--danger); }
            #welearnHelperPanel #wlLog li[data-kind=ok] { color:var(--tint); }
            #welearnHelperPanel #wlContinue { width:100%; color:var(--tint); background:var(--field); border-radius:12px; margin-top:10px; padding:8px; }
            #welearnHelperPanel [hidden] { display: none !important; }
            #welearnHelperPanel :is(button, input) {
                appearance: none;
                border: 0;
                background: none;
                box-shadow: none;
                border-radius: 0;
                min-width: 0;
                min-height: 0;
                outline-offset: 3px;
            }
            #welearnHelperPanel button {
                display: inline-flex;
                justify-content: center;
                align-items: center;
                gap: 6px;
                cursor: pointer;
                transition: transform .15s ease, background-color .15s ease, filter .15s ease;
            }
            #welearnHelperPanel button:hover:not(:disabled) { filter: brightness(1.06); }
            #welearnHelperPanel button:active:not(:disabled) { transform: scale(.96); }
            #welearnHelperPanel :is(button, input):focus-visible { outline: 2px solid var(--tint); }
            #welearnHelperPanel svg { display: block; flex: none; width: 17px; height: 17px; pointer-events: none; }
            #welearnHelperPanel .wl-header {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 2px 2px 0;
                cursor: grab;
                touch-action: none;
            }
            #welearnHelperPanel .wl-header:active { cursor: grabbing; }
            #welearnHelperPanel .wl-logo {
                width: 42px;
                height: 42px;
                display: grid;
                place-items: center;
                flex: none;
                color: white;
                border-radius: 13px;
                background: linear-gradient(155deg, rgba(255,255,255,.33), transparent 62%),
                            linear-gradient(150deg, var(--accent), var(--cta));
                box-shadow: inset 0 1px 2px rgba(255,255,255,.65), 0 3px 9px color-mix(in srgb, var(--accent) 27%, transparent);
            }
            #welearnHelperPanel .wl-logo svg { width: 29px; height: 29px; }
            #welearnHelperPanel .wl-name { padding-left: 3px; flex: 1; min-width: 0; }
            #welearnHelperPanel .wl-name strong { display: block; font-size: 17px; line-height: 22px; font-weight: 650; letter-spacing: -.4px; }
            #welearnHelperPanel .wl-state {
                display: flex;
                align-items: center;
                gap: 6px;
                margin-top: 3px;
                color: var(--secondary);
                font-size: 12px;
                line-height: 16px;
                overflow-wrap: anywhere;
            }
            #welearnHelperPanel .wl-state::before {
                content: '';
                width: 7px;
                height: 7px;
                border-radius: 50%;
                flex: none;
                background: #28bf61;
            }
            #welearnHelperPanel[data-state="running"] .wl-state::before { background: var(--accent); }
            #welearnHelperPanel[data-state="error"] .wl-state::before { background: var(--danger); }
            #welearnHelperPanel[data-state="stopped"] .wl-state::before { background: #979fab; }
            #welearnHelperPanel .wl-tool {
                width: 30px;
                height: 30px;
                flex: none;
                border-radius: 50%;
                color: var(--secondary);
                background: var(--surface);
                box-shadow: inset 0 0 0 .6px var(--rim), 0 1px 3px rgba(20,36,64,.07);
            }
            #welearnHelperPanel .wl-tool:hover { color: var(--tint); }
            #welearnHelperPanel .wl-tool[aria-pressed="true"] { color: white; background: var(--cta); }
            #welearnHelperPanel .wl-group {
                margin-top: 15px;
                background: var(--surface);
                border-radius: 19px;
                box-shadow: inset 0 0 0 .7px var(--rim), 0 1px 3px rgba(23,42,76,.045);
                overflow: hidden;
            }
            #welearnHelperPanel .wl-row {
                min-height: 50px;
                display: flex;
                align-items: center;
                padding: 0 13px;
                gap: 10px;
                cursor: pointer;
                position: relative;
            }
            #welearnHelperPanel .wl-row + .wl-row::before {
                content: '';
                position: absolute;
                inset: 0 0 auto 49px;
                height: 1px;
                background: var(--line);
            }
            #welearnHelperPanel .wl-symbol {
                display: grid;
                place-items: center;
                width: 26px;
                height: 26px;
                border-radius: 8px;
                color: #fff;
                background: linear-gradient(180deg, rgba(255,255,255,.2), transparent 85%), var(--symbol);
                box-shadow: inset 0 1px 0 rgba(255,255,255,.18);
            }
            #welearnHelperPanel .wl-field {
                display: flex;
                align-items: center;
                gap: 4px;
                background: var(--field);
                border-radius: 10px;
                height: 31px;
                width: 90px;
                padding: 0 9px;
                font-size: 13px;
                color: var(--secondary);
                margin-left: auto;
            }
            #welearnHelperPanel #wlTimerOptions .wl-field:not(.wl-time) { width: 106px; }
            #welearnHelperPanel .wl-field.wl-time { width: 132px; padding-right: 5px; gap: 6px; }
            #welearnHelperPanel .wl-time select {
                appearance: auto;
                flex: 0 0 54px;
                width: 54px;
                height: 23px;
                padding-left: 4px;
                border: 0;
                border-left: 1px solid var(--line);
                border-radius: 0;
                background: transparent;
                color: var(--tint);
                font-size: 13px;
                cursor: pointer;
            }
            #welearnHelperPanel .wl-time select:focus-visible { outline: 2px solid var(--accent); }
            #welearnHelperPanel .wl-time option { background: Canvas; color: CanvasText; }
            #welearnHelperPanel .wl-field:focus-within { box-shadow: 0 0 0 2px var(--accent); }
            #welearnHelperPanel .wl-field input {
                flex: 1;
                width: 100%;
                height: 100%;
                text-align: right;
                font-size: 15px;
                font-weight: 600;
                color: var(--ink);
                outline: none;
                user-select: text;
                cursor: text;
                -webkit-user-select: text;
            }
            #welearnHelperPanel input[type=checkbox] {
                cursor: pointer;
                display: block;
                margin-left: auto;
                flex: none;
                position: relative;
                width: 44px;
                height: 26px;
                background: var(--muted);
                border-radius: 30px;
                transition: background-color .18s;
            }
            #welearnHelperPanel input[type=checkbox]::after {
                content: '';
                position: absolute;
                left: 2px;
                top: 2px;
                width: 22px;
                height: 22px;
                background: white;
                border-radius: 50%;
                box-shadow: 0 2px 4px rgba(0,0,0,.17), 0 0 1px rgba(0,0,0,.2);
                transition: transform .2s cubic-bezier(.2,.8,.25,1);
            }
            #welearnHelperPanel input[type=checkbox]:checked { background: #31c965; }
            #welearnHelperPanel input:checked::after { transform: translateX(18px); }
            #welearnHelperPanel #wlTimerSettings, #welearnHelperPanel .wl-pick-actions,
            #welearnHelperPanel #wlTimerProgress div {
                display: flex;
                width: 100%;
                align-items: center;
                gap: 6px;
                color: var(--secondary);
                font-size: 12px;
            }
            #welearnHelperPanel #wlTimerSettings {
                margin: 9px 0 -5px;
                min-height: 27px;
                padding: 0 6px;
                color: var(--tint);
                font-size: 13px;
            }
            #welearnHelperPanel #wlTimerSummary { margin-left: auto; color: var(--secondary); font-size: 12px; }
            #welearnHelperPanel #wlTimerSettings svg { width: 14px; }
            #welearnHelperPanel #wlTimerSettings[aria-expanded=true] svg { transform: rotate(90deg); }
            #welearnHelperPanel #wlTimerOptions .wl-row { min-height: 43px; font-size: 13px; }
            #welearnHelperPanel #wlTimerOptions .wl-row::before { left: 13px; }
            #welearnHelperPanel .wl-pick { padding: 0 12px 10px; }
            #welearnHelperPanel .wl-pick-actions { border-top: 1px solid var(--line); padding: 7px 0; }
            #welearnHelperPanel .wl-pick-actions span { margin-right: auto; }
            #welearnHelperPanel .wl-pick-actions button { color: var(--tint); padding: 4px; }
            #welearnHelperPanel #wlSections { max-height: min(310px, 38vh); overflow: auto; scrollbar-width: thin; }
            #welearnHelperPanel .wl-chapter {
                display: flex; align-items: center; gap: 6px; padding: 6px 0;
                border-top: 1px solid var(--line);
            }
            #welearnHelperPanel .wl-chapter button {
                flex: 1; text-align: left; min-width: 0; padding: 3px 0; font-size: 13px;
                font-weight: 600; overflow-wrap: anywhere;
            }
            #welearnHelperPanel .wl-chapter button::before { content: '▸ '; color: var(--tint); }
            #welearnHelperPanel .wl-chapter button[aria-expanded=true]::before { content: '▾ '; }
            #welearnHelperPanel .wl-duration {
                margin-left: auto; white-space: nowrap; color: var(--secondary);
                font-variant-numeric: tabular-nums; font-size: 12px;
            }
            #welearnHelperPanel #wlSyncNote { font-size: 11px; line-height: 1.5; color: var(--secondary); }
            #welearnHelperPanel #wlSections .wl-skip { color: var(--tint); }
            #welearnHelperPanel #wlLimitHint { margin: 0 13px 8px; font-size: 11px; color: var(--secondary); }
            #welearnHelperPanel #wlSections label span:first-of-type { overflow-wrap: anywhere; }
            #welearnHelperPanel #wlSections label {
                padding: 4px 1px 4px 14px;
                display: flex;
                align-items: center;
                gap: 7px;
                min-height: 31px;
                cursor: pointer;
                font-size: 12px;
            }
            #welearnHelperPanel #wlSections label[aria-current=true] { color: var(--tint); font-weight: 600; }
            #welearnHelperPanel #wlSections input {
                flex: none;
                background: revert;
                border-radius: 3px;
                appearance: auto;
                accent-color: var(--accent);
                margin: 0 2px;
                width: 15px;
                height: 15px;
            }
            #welearnHelperPanel #wlSections input::after { content: none; }
            #welearnHelperPanel #wlTimerProgress { margin: 13px 5px 0; }
            #welearnHelperPanel #wlTimerProgress progress { display: block; width: 100%; height: 6px; margin-top: 5px; accent-color: var(--accent); }
            #welearnHelperPanel #wlSectionName { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #welearnHelperPanel .wl-actions {
                display: grid;
                grid-template-columns: 1.12fr 1fr;
                gap: 10px;
                margin-top: 14px;
            }
            #welearnHelperPanel .wl-actions button {
                border-radius: 22px;
                height: 43px;
                font-size: 14px;
                font-weight: 600;
                color: var(--tint);
                background: var(--surface);
                box-shadow: inset 0 0 0 .7px var(--rim), 0 2px 5px rgba(23,42,76,.06);
            }
            #welearnHelperPanel #autoAnswerButton {
                background: linear-gradient(180deg, var(--accent), var(--cta));
                color: #fff;
                box-shadow: inset 0 1px 1px rgba(255,255,255,.4), 0 4px 10px color-mix(in srgb, var(--accent) 24%, transparent);
            }
            #welearnHelperPanel #autoAnswerButton:disabled { opacity: .75; cursor: default; }
            #welearnHelperPanel .wl-actions .welearn-loop-active { color: var(--danger); }
            #welearnHelperPanel #autoAnswerButton:disabled svg,
            #welearnHelperPanel .welearn-loop-active svg { display: none; }
            #welearnHelperPanel .welearn-loop-active::before {
                content: '';
                width: 11px;
                height: 11px;
                border-radius: 3px;
                background: currentColor;
            }
            #welearnHelperPanel .wl-footer {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin: 12px 5px -3px;
                font-size: 12px;
                color: var(--secondary);
            }
            #welearnHelperPanel .wl-author {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                min-height: 24px;
                color: var(--tint);
                text-decoration: none;
                font-weight: 600;
            }
            #welearnHelperPanel .wl-author svg { width: 12px; height: 12px; }
            #welearnHelperPanel .wl-author:is(:hover, :focus-visible) { text-decoration: underline; }
            #welearnHelperPanel .welearn-pay-btn { gap: 4px; min-height: 24px; }
            #welearnHelperPanel .welearn-pay-btn svg { color: #f24b73; width: 14px; height: 14px; }
            #welearnHelperPanel .wl-detail { padding: 15px; }
            #welearnHelperPanel .wl-detail strong { display: block; font-weight: 600; margin-bottom: 10px; }
            #welearnHelperPanel .wl-modes {
                display: flex;
                gap: 3px;
                padding: 3px;
                margin-bottom: 18px;
                background: var(--field);
                border-radius: 12px;
            }
            #welearnHelperPanel .wl-modes button { flex: 1; border-radius: 9px; height: 30px; font-size: 13px; }
            #welearnHelperPanel .wl-modes [aria-pressed=true] {
                background: var(--surface);
                box-shadow: 0 1px 4px rgba(25,35,58,.16), inset 0 0 0 .6px var(--rim);
            }
            #welearnHelperPanel .wl-colors {
                display: grid;
                grid-template-columns: repeat(6, 1fr);
                gap: 12px 4px;
                justify-items: center;
                margin: 14px 0 6px;
            }
            #welearnHelperPanel .wl-colors button {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                background: var(--sample);
                box-shadow: inset 0 0 0 1px rgba(0,0,0,.06);
                color: white;
            }
            #welearnHelperPanel .wl-colors [aria-pressed=true] { outline: 2px solid var(--sample); outline-offset: 2px; }
            #welearnHelperPanel .wl-colors [aria-pressed=false] svg { visibility: hidden; }
            #welearnHelperPanel .wl-done {
                height: 38px;
                margin-top: 12px;
                font-weight: 600;
                color: var(--tint);
                width: 100%;
                border-radius: 19px;
                background: var(--surface);
            }
            #welearnHelperPanel #wxPayModal { text-align: center; }
            #welearnHelperPanel #wxPayModal img {
                display: block;
                background: #fff;
                padding: 10px;
                border-radius: 14px;
                width: min(195px, 100%);
                margin: auto;
            }
            #welearnHelperPanel.wl-collapsed { width: min(241px, calc(100vw - 16px)); padding: 9px; border-radius: 24px; }
            #welearnHelperPanel.wl-collapsed .wl-header { padding: 0; }
            #welearnHelperPanel.wl-collapsed .wl-logo { width: 36px; height: 36px; border-radius: 11px; }
            #welearnHelperPanel.wl-collapsed .welearn-theme-button { display: none; }
            @media (max-width: 320px) {
                #welearnHelperPanel { padding: 10px; }
                #welearnHelperPanel .wl-row { padding: 0 9px; gap: 7px; }
                #welearnHelperPanel .wl-header { gap: 5px; }
                #welearnHelperPanel .wl-name strong { font-size: 15px; }
                #welearnHelperPanel .wl-actions button { font-size: 13px; gap: 3px; }
            }
            @media (prefers-reduced-motion: reduce) {
                #welearnHelperPanel *, #welearnHelperPanel *::after { transition: none; }
            }
        `;
        document.head.appendChild(style);
    }

    function icon(draw, filled = false) {
        return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="${filled ? 'currentColor' : 'none'}"
            stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${draw}</svg>`;
    }

    function configureAppearance(root) {
        const saved = GM_getValue('welearnTheme', null);
        const legacyColor = String(saved?.primaryColor || '').toUpperCase();
        let theme = themes.find(item => item.color === saved?.color || item.legacy === legacyColor) || themes[0];
        const defaultMode = legacyColor === '#424242' ? 'dark' : 'auto';
        let mode = ['light', 'dark', 'auto'].includes(saved?.mode) ? saved.mode : defaultMode;
        const system = window.matchMedia?.('(prefers-color-scheme: dark)');
        const colors = root.querySelector('.wl-colors');
        for (const item of themes) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = item.name;
            button.setAttribute('aria-label', item.name);
            button.style.setProperty('--sample', item.color);
            button.innerHTML = icon('<path d="m5 12 4.5 4.5L19 7"/>');
            button.onclick = () => {
                theme = item;
                save();
            };
            colors.appendChild(button);
        }
        const modes = root.querySelectorAll('[data-mode]');
        for (const button of modes) {
            button.onclick = () => {
                mode = button.dataset.mode;
                save();
            };
        }

        function apply() {
            root.dataset.scheme = mode === 'auto' ? (system?.matches ? 'dark' : 'light') : mode;
            root.style.setProperty('--accent', theme.color);
            for (const button of modes) button.setAttribute('aria-pressed', button.dataset.mode === mode);
            themes.forEach((item, index) => colors.children[index].setAttribute('aria-pressed', item === theme));
        }

        function save() {
            apply();
            GM_setValue('welearnTheme', { mode, color: theme.color });
        }

        system?.addEventListener('change', apply);
        apply();
    }

    function setupPanelPosition(root) {
        const header = root.querySelector('.wl-header');
        let x = 20;
        let y = 20;
        let frame = 0;
        let width;
        let height;

        function move() {
            frame = 0;
            x = Math.max(8, Math.min(x, window.innerWidth - width - 8));
            y = Math.max(8, Math.min(y, window.innerHeight - height - 8));
            root.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }

        function measure() {
            if (!window.innerWidth || !window.innerHeight) return;
            width = root.offsetWidth;
            height = root.offsetHeight;
            move();
        }

        header.addEventListener('pointerdown', event => {
            if (event.button !== 0 || event.target.closest('button')) return;
            event.preventDefault();
            const startX = event.clientX - x;
            const startY = event.clientY - y;
            header.setPointerCapture(event.pointerId);
            header.onpointermove = pointer => {
                if (pointer.pointerId !== event.pointerId) return;
                x = pointer.clientX - startX;
                y = pointer.clientY - startY;
                if (!frame) frame = requestAnimationFrame(move);
            };
        });
        header.addEventListener('lostpointercapture', () => { header.onpointermove = null; });
        window.addEventListener('resize', measure);
        if (window.ResizeObserver) new ResizeObserver(measure).observe(root);
        measure();
    }

    // 编辑中的文本和已保存的数值分开，删除、粘贴、输入小数时不重写光标。
    function bindNumberField(field, initial, save, { min = 0, max = Infinity, empty, decimal = false, unitKey } = {}) {
        let saved = initial;
        // 计时统一保存为整数秒。切换单位只改变显示，避免反复换算产生误差。
        const unit = unitKey && field.parentElement.querySelector('select');
        const inMinutes = () => unit && timerSettings[unitKey] === 'min';
        function render() {
            field.value = inMinutes() ? String(Number((saved / 60).toFixed(3))) : String(saved);
            if (unit) {
                field.inputMode = inMinutes() ? 'decimal' : 'numeric';
                field.title = inMinutes() ? '可填小数，按整秒计时（当前 ' + saved + ' 秒）' : '请输入整数秒';
            }
        }
        if (unit) {
            unit.value = timerSettings[unitKey];
            unit.addEventListener('keydown', event => event.stopPropagation());
            unit.addEventListener('change', event => {
                event.stopPropagation();
                if (document.activeElement === field) field.blur();
                timerSettings[unitKey] = unit.value;
                render();
                saveTimerSettings();
            });
        }
        render();
        field.autocomplete = 'off';
        field.spellcheck = false;
        field.addEventListener('focus', () => field.select());
        field.addEventListener('mousedown', event => {
            if (event.button !== 0 || document.activeElement === field) return;
            // 第一次按下时保留全选，后续点击仍能定位光标。
            event.preventDefault();
            field.focus();
        });

        function commit() {
            const text = field.value.normalize('NFKC').trim();
            const pattern = decimal || inMinutes() ? /^(?:\d+(?:\.\d*)?|\.\d+)$/ : /^\d+$/;
            let value = text === '' ? empty : pattern.test(text) ? Number(text) : NaN;
            if (inMinutes()) value = value <= max / 60 ? Math.round(value * 60) : NaN;
            if (Number.isFinite(value) && value >= min && value <= max && value !== saved) {
                saved = value;
                save(value);
            }
            render();
        }

        field.addEventListener('blur', commit);
        field.addEventListener('change', event => {
            event.stopPropagation();
            if (document.activeElement !== field) commit();
        });
        // 避免课程页快捷键接管退格、删除、全选等编辑操作。
        for (const type of ['keypress', 'keyup', 'beforeinput', 'input', 'paste', 'cut']) {
            field.addEventListener(type, event => event.stopPropagation());
        }
        field.addEventListener('keydown', event => {
            event.stopPropagation();
            if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
            event.preventDefault();
            if (event.key === 'Escape') render();
            field.blur();
        });
    }

    function createIntegratedUI() {
        installPanelStyle();
        const root = document.createElement('aside');
        root.id = 'welearnHelperPanel';
        root.setAttribute('aria-label', 'WE Learn 助手');
        root.innerHTML = `
            <div class="wl-header">
                <span class="wl-logo">
                    ${icon('<path d="M2.5 6.6C5 6 8.6 6.4 12 8.4c3.4-2 7-2.4 9.5-1.8v12c-3.2-.4-6.5.3-9.5 2-3-1.7-6.3-2.4-9.5-2z" fill="currentColor" opacity=".55" stroke="none"/><path d="M4 4c3.2 0 5.1.5 7.2 2v11.7c-2.1-1.5-4.5-2-7.2-2zm16 0c-3.2 0-5.1.5-7.2 2v11.7c2.1-1.5 4.5-2 7.2-2z" fill="currentColor" stroke="none"/>')}
                </span>
                <div class="wl-name">
                    <strong>WE Learn 助手</strong>
                    <div class="wl-state" role="status"><span id="countdownDisplay">就绪</span></div>
                </div>
                <button type="button" class="wl-tool welearn-theme-button" title="外观设置" aria-label="外观设置" aria-pressed="false">
                    ${icon('<path d="M21.5 11a4 4 0 0 1-4.3 4h-2.1c-1.8 0-2.4 1.5-1.5 3 1 1.9-.1 3.5-2.2 3.5A9.6 9.6 0 0 1 2.5 12a9.5 9.5 0 0 1 19-1Z"/><path d="M6.5 12h.1m2.3-4.4h.1m4.5-.9h.1m3 3.2h.1" stroke-width="2.8"/>')}
                </button>
                <button type="button" class="wl-tool welearn-minimize-btn" title="收起" aria-label="收起" aria-expanded="true">
                    ${icon('<path d="M5 12h14"/>')}
                </button>
            </div>
            <div id="welearnHelperContent">
                <div class="wl-group">
                    <label class="wl-row">
                        <span class="wl-symbol" style="--symbol:#1682fa">${icon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>')}</span>
                        正确率
                        <span class="wl-field"><input type="text" id="accuracyInput" aria-label="正确率" inputmode="numeric">%</span>
                    </label>
                    <label class="wl-row">
                        <span class="wl-symbol" style="--symbol:#8159ed">${icon('<path d="M4 7h11l-3.5-3.5M20 17H9l3.5 3.5M20 17v-5M4 7v5" stroke-width="2.4"/>')}</span>
                        答题后翻页
                        <input type="checkbox" role="switch" id="autoNextCheckbox" aria-label="自动翻页并继续答题">
                    </label>
                    <label class="wl-row">
                        <span class="wl-symbol" style="--symbol:#23bc66">${icon('<path d="M4.5 12.5 10 18 20 6.5" stroke-width="2.8"/>')}</span>
                        自动提交答案
                        <input type="checkbox" role="switch" id="autoSubmitCheckbox" aria-label="自动提交答案">
                    </label>
                    <div class="wl-row" id="waitTimerContainer">
                        <span class="wl-symbol" style="--symbol:#ff9208">${icon('<circle cx="12" cy="12" r="9"/><path d="M12 6.7V12l3.8 2.3"/>')}</span>
                        <label for="waitTimeInput">每节计时</label>
                        <span class="wl-field wl-time">
                            <input type="text" id="waitTimeInput" inputmode="numeric">
                            <select id="wlWaitUnit" aria-label="每节计时单位">
                                <option value="s">秒</option><option value="min">分钟</option>
                            </select>
                        </span>
                    </div>
                </div>
                <button type="button" id="wlTimerSettings" aria-controls="wlTimerOptions" aria-expanded="false">
                    章节与用时
                    <span id="wlTimerSummary"></span>
                    ${icon('<path d="m9 5 7 7-7 7"/>')}
                </button>
                <div id="wlTimerOptions" class="wl-group" hidden>
                    <label class="wl-row">用时达到就跳过
                        <span class="wl-field"><input type="text" id="wlSkipMinutes" inputmode="decimal" aria-describedby="wlLimitHint">分钟</span>
                    </label>
                    <div id="wlLimitHint">仅定时挂机生效，填 0 关闭。可填小数。</div>
                    <div class="wl-row">
                        <label for="wlVariation">随机浮动 ±</label>
                        <span class="wl-field wl-time">
                            <input type="text" id="wlVariation" inputmode="numeric">
                            <select id="wlVariationUnit" aria-label="随机浮动单位">
                                <option value="s">秒</option><option value="min">分钟</option>
                            </select>
                        </span>
                    </div>
                    <div class="wl-pick">
                        <div class="wl-pick-actions">
                            <span id="wlSyncNote" role="status"></span>
                        </div>
                        <div class="wl-pick-actions">
                            <span id="wlPickCount"></span>
                            <button type="button" id="wlSelectAll">全选</button>
                            <button type="button" id="wlClear">清空</button>
                        </div>
                        <div id="wlSections"></div>
                    </div>
                </div>
                <div id="wlTimerProgress" hidden>
                    <div><span id="wlSectionName"></span><span id="wlSectionGoal"></span></div>
                    <progress id="wlRemaining" max="1" value="0" aria-label="当前小节计时进度"></progress>
                </div>
                <div id="wlSafety">
                    <details id="wlGuard"><summary>防卡死设置</summary>
                        <div class="wl-group" id="wlGuardFields"></div>
                    </details>
                    <details id="wlHistory"><summary>运行日志</summary>
                        <div id="wlStats"></div>
                        <ol id="wlLog" aria-label="最近 60 条运行记录">任务开始后显示记录</ol>
                    </details>
                </div>
                <button type="button" id="wlContinue" hidden>继续任务</button>
                <div class="wl-actions">
                    <button type="button" id="autoAnswerButton">
                        ${icon('<path d="M6.8 4.8c0-1.2 1-1.6 2-1l11 7.2a1.2 1.2 0 0 1 0 2l-11 7.2c-1 .6-2 .2-2-1Z" stroke="none"/>', true)}
                        <span>${autoNextEnabled ? '连续答题' : '仅答本页'}</span>
                    </button>
                    <button type="button" id="autoLoopButton">
                        ${icon('<circle cx="12" cy="14" r="8"/><path d="M12 14l3-4M9 2h6m-3 0v3m6 3 2-2"/>')}
                        <span>定时挂机</span>
                    </button>
                </div>
                <div class="wl-footer">
                    <span>
                        <a class="wl-author" href="https://github.com/xiaocuan221" target="_blank"
                           rel="noopener noreferrer" title="在新标签页打开小川的 GitHub 主页">小川 GitHub${icon('<path d="M6 18 18 6M7 6h11v11"/>')}</a>
                        · v2.12.3
                    </span>
                    <button type="button" class="welearn-pay-btn">
                        ${icon('<path d="M12 20.5C9 18 2.5 14 2.5 8.8c0-5.4 6.4-7 9.5-2.3 3.1-4.7 9.5-3.1 9.5 2.3 0 5.2-6.5 9.2-9.5 11.7Z"/>')}赞赏作者
                    </button>
                </div>
            </div>
            <div id="welearnThemePanel" hidden>
                <div class="wl-group wl-detail">
                    <strong>外观</strong>
                    <div class="wl-modes" role="group" aria-label="外观">
                        <button data-mode="auto" type="button">跟随系统</button>
                        <button data-mode="light" type="button">浅色</button>
                        <button data-mode="dark" type="button">深色</button>
                    </div>
                    <strong>主题色</strong>
                    <div class="wl-colors" role="group" aria-label="主题色"></div>
                </div>
                <button class="wl-done" type="button">完成</button>
            </div>
            <div id="wxPayModal" hidden>
                <div class="wl-group wl-detail">
                    <strong>微信扫码赞赏</strong>
                    <img alt="赞赏作者的微信收款码">
                </div>
                <button class="wl-done" type="button">返回</button>
            </div>`;

        const content = root.querySelector('#welearnHelperContent');
        const appearance = root.querySelector('#welearnThemePanel');
        const support = root.querySelector('#wxPayModal');
        const palette = root.querySelector('.welearn-theme-button');
        const minimize = root.querySelector('.welearn-minimize-btn');
        const sponsor = root.querySelector('.welearn-pay-btn');
        const next = root.querySelector('#autoNextCheckbox');
        const submit = root.querySelector('#autoSubmitCheckbox');
        const accuracy = root.querySelector('#accuracyInput');
        const wait = root.querySelector('#waitTimeInput');
        const answer = root.querySelector('#autoAnswerButton');
        const loop = root.querySelector('#autoLoopButton');

        function showView(view) {
            root.scrollTop = 0;
            content.hidden = view !== content;
            appearance.hidden = view !== appearance;
            support.hidden = view !== support;
            palette.setAttribute('aria-pressed', view === appearance);
            const collapsed = !view;
            root.classList.toggle('wl-collapsed', collapsed);
            minimize.title = collapsed ? '展开' : '收起';
            minimize.setAttribute('aria-label', minimize.title);
            minimize.setAttribute('aria-expanded', !collapsed);
            minimize.innerHTML = icon(collapsed ? '<path d="M5 12h14M12 5v14"/>' : '<path d="M5 12h14"/>');
        }

        minimize.onclick = () => showView(root.classList.contains('wl-collapsed') ? content : null);
        palette.onclick = () => showView(appearance.hidden ? appearance : content);
        sponsor.onclick = () => {
            const qrcode = support.querySelector('img');
            if (!qrcode.hasAttribute('src')) {
                qrcode.src = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAJEAk0DASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD+/iiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAopMjOM8/5NLQAUUUUAFFFFABRRRQAUUUUAFFFFABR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ew/AD/g3w/4JC/sufGX4fftBfAj9kg+BPi98K9eTxN4D8XL8ev2mfEh0LW47W5s1vf7C8X/GbX/DWqD7LeXMLWus6NqNk6ykvbsyqy/s5RQAUUUUAFV6sVEy45HT+X+NADK/PX9uL/glV+wT/wAFItR+HOrfto/Af/hc1/8ACWx8T6d8Pp/+FofGb4d/8I/Z+MptEuPEkPlfCj4ieBYdV/tKbw7oz+ZrcepS2f2LbYParcXaz/oVRQF7f18/0PxB+FP/AAbh/wDBGP4I/FH4bfGj4X/sbf8ACMfEv4RePvB3xQ+HniX/AIaG/ar1r/hHvHPgHxFp3ivwlrn9j+Ifjlq2gat/ZOv6Tp9//ZmuaVqej3/2f7Lqen3llLPbSft9RRQB+Tn7W/8AwQ7/AOCXX7dPxn1X9oP9qj9l9fip8Xtb0XQPD2p+L3+NP7Q3gr7Ro/hixGm6HZDQPh38WvCPhi3WxslWHz7bRYbm5OZrya4nZpDD+yZ/wQ1/4Jb/ALDfxs0L9oj9lv8AZdHwu+MHhvSPEWh6N4uX40/tEeNfsemeKtLl0TXbY6B8Q/i34t8L3AvdLuLi18670Se4tfM86ylt7hElX9aaKC+ZWs0/PXfbXp2/q7JwcjNLRQSByaCAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACmv90/h/MU6mv90/h/MUAQ0UUUAWKKKKAImXHI6fy/xplWKiZccjp/L/GgCWiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACmv90/h/MUUUAQ0UUUASoTyPTp+tPoooAKa/wB0/h/MUUUAIhPI9On60+iigAooooAKKKKAP//ZNT3ZCwAAAACKx6nXJVwwHpfzFec+jYe6';
            }
            showView(support);
            support.querySelector('.wl-done').focus();
        };
        function closeDetails() {
            const previous = support.hidden ? palette : sponsor;
            showView(content);
            previous.focus();
        }
        root.querySelectorAll('.wl-done').forEach(button => { button.onclick = closeDetails; });
        root.addEventListener('keydown', event => {
            if (event.key === 'Escape' && (!appearance.hidden || !support.hidden)) closeDetails();
        });

        bindNumberField(accuracy, defaultAccuracyRate, value => {
            defaultAccuracyRate = value;
        }, { max: 100 });
        bindNumberField(wait, defaultWaitTime, value => {
            defaultWaitTime = value;
            saveTimerSettings();
        }, { min: 1, max: 3600, unitKey: 'waitUnit' });
        next.checked = autoNextEnabled;
        next.onchange = () => {
            autoNextEnabled = next.checked;
            if (!activeRun) answer.querySelector('span').textContent = next.checked ? '连续答题' : '仅答本页';
            if (!next.checked && activeRun?.waitingForNext &&
                !pageChanged(activeRun.waitingForNext, findPage())) {
                activeRun.stopReason = '已关闭答题后翻页';
                activeRun.controller.abort();
            }
        };
        submit.checked = autoSubmitEnabled;
        submit.onchange = () => { autoSubmitEnabled = submit.checked; };
        answer.onclick = () => startRun(false);
        loop.onclick = () => {
            if (activeRun) {
                clearCheckpoint();
                activeRun.controller.abort();
            }
            else return startRun(true);
        };
        configureTimer(root);
        configureGuard(root);
        configureAppearance(root);
        return root;
    }


    if (inCourseware) {
        serveCourseware();
        return;
    }

    const resumeKey = 'welearnHelper.pendingNavigation';
    const courseKey = [location.pathname.toLowerCase(), cid || location.search, classId].join('|');
    const timerKey = 'welearnHelper.timer.' + courseKey;
    const timerSettings = { variation: 0, skipMinutes: 0, selected: new Set(), waitUnit: 's', variationUnit: 's' };
    try {
        const saved = JSON.parse(localStorage.getItem(timerKey));
        if (saved) {
            if (saved.waitUnit === 'min') timerSettings.waitUnit = 'min';
            if (saved.variationUnit === 'min') timerSettings.variationUnit = 'min';
            if (Number.isInteger(saved.seconds) && saved.seconds > 0 && saved.seconds <= 3600) {
                defaultWaitTime = saved.seconds;
            }
            if (Number.isInteger(saved.variation) && saved.variation >= 0 && saved.variation <= 3600) {
                timerSettings.variation = saved.variation;
            }
            if (Number.isFinite(saved.skipMinutes) && saved.skipMinutes > 0) {
                timerSettings.skipMinutes = saved.skipMinutes;
            }
            if (Array.isArray(saved.selected)) {
                timerSettings.selected = new Set(saved.selected.filter(id => typeof id === 'string' && id));
            }
        }
    } catch (error) {
        console.warn('无法读取当前课程的计时设置', error);
    }

    function saveTimerSettings() {
        try {
            localStorage.setItem(timerKey, JSON.stringify({
                seconds: defaultWaitTime, skipMinutes: timerSettings.skipMinutes,
                waitUnit: timerSettings.waitUnit, variationUnit: timerSettings.variationUnit,
                variation: timerSettings.variation, selected: [...timerSettings.selected]
            }));
        } catch (error) {
            console.warn('无法保存计时设置', error);
        }
    }

    function parseDuration(row) {
        const spans = [...row.querySelectorAll('span.pull-right')].filter(span =>
            !span.hidden && span.style.display !== 'none');
        const labeled = spans.find(span => span.textContent.includes('用时'));
        for (const span of labeled ? [labeled] : spans) {
            const value = span.textContent.replace(/[\s用时]/g, '').replace(/：/g, ':').replace(/^:/, '');
            const parts = value.match(/^(?:(\d+):)?(\d+):([0-5]\d)$/);
            if (parts && (!parts[1] || Number(parts[2]) < 60)) {
                return Number(parts[1] || 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3]);
            }
        }
        return null;
    }

    // 只读取课程主页已经展示的用时，倒计时不参与平台统计。
    function readDurations(doc) {
        const values = Object.create(null);
        for (const row of doc.querySelectorAll('li[onclick*="StartSCO"], li[id^="liSCO_"]')) {
            const click = row.getAttribute('onclick') || '';
            const id = row.id.startsWith('liSCO_') ? row.id.slice(6) :
                (click.match(/['"](ITEM-[^'"]+)['"]/i) || click.match(/['"]([^'"]+)['"]/))?.[1];
            const seconds = parseDuration(row);
            if (id && Number.isSafeInteger(seconds)) values[id] = seconds;
        }
        return values;
    }

    // 目录可能分批返回。只补同一范围内缺失的小节，保留其原始时间戳，明确的 0 秒也要覆盖。
    function mergeTimes(values, previous) {
        const at = Date.now();
        const cached = Object.create(null);
        for (const [id, seconds] of Object.entries(previous?.values || {})) {
            const stamp = previous.cached?.[id] ?? previous.at;
            if (Object.hasOwn(values, id) || !Number.isSafeInteger(seconds) || seconds < 0 ||
                !Number.isFinite(stamp) || stamp > at || at - stamp > 86400000) continue;
            values[id] = seconds;
            cached[id] = stamp;
        }
        return { at, values, cached };
    }

    function syncCourseInfo() {
        let pending, last = '';
        const values = Object.create(null);
        const rows = 'li[onclick*="StartSCO"], li[id^="liSCO_"]';
        function collect() {
            Object.assign(values, readDurations(document));
            const serialized = JSON.stringify(values);
            if (serialized === last || serialized === '{}') return;
            try {
                const snapshot = mergeTimes({ ...values }, recordedTimes(true));
                localStorage.setItem(scopedDurationKey, JSON.stringify(snapshot));
                last = serialized;
            } catch (error) {
                console.warn('无法缓存课程用时', error);
            }
        }
        const observer = new MutationObserver(changes => {
            if (!changes.some(change => change.target.parentElement?.closest(rows) ||
                (change.type === 'attributes' && change.target.querySelector?.(rows)) ||
                change.target.closest?.(rows) || [...change.addedNodes].some(node =>
                    node.matches?.(rows) || node.querySelector?.(rows)))) return;
            clearTimeout(pending);
            pending = setTimeout(collect, 300);
        });
        observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ['style', 'hidden'] });
        collect();
    }

    function recordedTimes(scopedOnly = false) {
        if (!cid) return null;
        let latest = null;
        for (const key of new Set(scopedOnly ? [scopedDurationKey] : [scopedDurationKey, durationKey])) {
            try {
                const entry = JSON.parse(localStorage.getItem(key));
                if (entry?.values && typeof entry.values === 'object' && Number.isFinite(entry.at) &&
                    (!latest || entry.at > latest.at)) latest = entry;
            } catch { /* 单一缓存损坏不影响其他记录。 */ }
        }
        return latest;
    }

    let durationSnapshot = recordedTimes();
    let syncState = '';
    let syncJob;
    let dynamicInfo = false;
    const infoPath = '/student/course_info.aspx?cid=' + encodeURIComponent(cid);

    function notifyTimes() {
        panel.dispatchEvent(new Event('wl-durations'));
    }

    // 课程主页如果依赖脚本生成目录，只在同步期间载入同站页面，读完即移除。
    function loadDynamicTimes(signal) {
        return new Promise((resolve, reject) => {
            const frame = document.createElement('iframe');
            frame.hidden = true;
            frame.setAttribute('data-wl-sync', '');
            frame.setAttribute('aria-hidden', 'true');
            frame.title = '同步平台用时';
            let observer, settle;
            function finish(values) {
                clearTimeout(settle);
                observer?.disconnect();
                signal.removeEventListener('abort', cancel);
                frame.remove();
                if (values) resolve(values);
                else reject(new Error('未读取到平台用时'));
            }
            function cancel() { finish(null); }
            signal.addEventListener('abort', cancel, { once: true });
            frame.onload = () => {
                const doc = frame.contentDocument;
                if (!doc || !/\/course_info\.aspx$/i.test(doc.location.pathname)) return cancel();
                const check = () => {
                    const values = readDurations(doc);
                    if (Object.keys(values).length) finish(values);
                };
                observer = new MutationObserver(() => {
                    clearTimeout(settle);
                    settle = setTimeout(check, 250);
                });
                observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
                settle = setTimeout(check, 350);
            };
            frame.onerror = cancel;
            frame.src = infoPath;
            document.body.append(frame);
        });
    }

    async function loadPlatformTimes(signal) {
        if (!dynamicInfo) {
            const response = await fetch(infoPath, {
                credentials: 'same-origin', cache: 'no-store', signal
            });
            if (!response.ok || (response.redirected && !/\/course_info\.aspx$/i.test(new URL(response.url).pathname))) {
                throw new Error('课程主页暂不可用');
            }
            const html = await response.text();
            signal.throwIfAborted();
            const values = readDurations(new DOMParser().parseFromString(html, 'text/html'));
            if (Object.keys(values).length) return values;
        }
        const values = await loadDynamicTimes(signal);
        dynamicInfo = true;
        return values;
    }

    // 目录、课件加载和定时器可能同时报告同一次换节。按小节合并请求并废弃旧结果。
    function syncDurations(id = currentSectionId(), force = false) {
        if (!cid || typeof fetch !== 'function') return;
        if (syncJob?.id === id && (!force || syncJob.pending)) return syncJob.promise;
        syncJob?.controller.abort();
        const job = { id, controller: new AbortController(), pending: true };
        syncJob = job;
        const signal = job.controller.signal;
        const timeout = setTimeout(() => job.controller.abort(), 8500);
        syncState = '同步中';
        notifyTimes();
        job.promise = (async () => {
            try {
                // 等待平台处理上一节的离开事件。
                await pause(550, signal);
                const values = await loadPlatformTimes(signal);
                if (job !== syncJob || signal.aborted) return;
                durationSnapshot = mergeTimes(values, recordedTimes(true));
                try {
                    localStorage.setItem(scopedDurationKey, JSON.stringify(durationSnapshot));
                } catch { /* 缓存不可用时仍可在当前页使用同步结果。 */ }
                syncState = '';
            } catch {
                if (job === syncJob) syncState = durationSnapshot ? '同步失败，显示缓存' : '同步失败';
            } finally {
                clearTimeout(timeout);
                job.pending = false;
                if (job === syncJob) notifyTimes();
            }
        })();
        return job.promise;
    }

    function watchSectionChanges() {
        let pending;
        const changed = () => {
            clearTimeout(pending);
            pending = setTimeout(() => {
                const id = currentSectionId();
                if (id !== syncJob?.id) {
                    syncDurations(id);
                    panel.dispatchEvent(new Event('wl-section-change'));
                }
            }, 180);
        };
        const observer = new MutationObserver(records => {
            for (const { target, addedNodes } of records) {
                if (panel.contains(target)) continue;
                if (target.id?.startsWith('liSCO_') || target.matches?.(frameSelector) ||
                    [...addedNodes].some(node => node.matches?.('li.courseware_current') ||
                        node.querySelector?.('li.courseware_current'))) {
                    changed();
                    break;
                }
            }
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true,
            attributeFilter: ['class', 'src'] });
        document.addEventListener('load', event => {
            if (event.target.matches?.(frameSelector)) changed();
        }, true);
        window.addEventListener('popstate', changed);
        window.addEventListener('hashchange', changed);
        window.addEventListener('pageshow', event => {
            if (event.persisted) syncDurations(currentSectionId(), true);
        });
        syncDurations();
    }

    function exceedsLimit(seconds) {
        return timerSettings.skipMinutes > 0 && Number.isSafeInteger(seconds) &&
            seconds / 60 >= timerSettings.skipMinutes;
    }

    function shouldSkip(id) {
        if (!timerSettings.skipMinutes || !id) return false;
        const row = document.getElementById('liSCO_' + id);
        return exceedsLimit(durationSnapshot?.values[id] ?? (row && parseDuration(row)));
    }

    async function syncBeforeTiming(run, starting = false) {
        const signal = run.controller.signal;
        const id = currentSectionId();
        const stale = !durationSnapshot || Date.now() - durationSnapshot.at > 15000;
        const promise = syncDurations(id, Boolean(starting && timerSettings.skipMinutes && stale));
        if (promise && timerSettings.skipMinutes && syncJob.pending) {
            countdown.textContent = '同步平台用时…';
            signal.throwIfAborted();
            let abort;
            try {
                await Promise.race([promise, new Promise(resolve => {
                    abort = resolve;
                    signal.addEventListener('abort', abort, { once: true });
                })]);
            } finally {
                signal.removeEventListener('abort', abort);
            }
        }
        signal.throwIfAborted();
    }

    function durationText(seconds) {
        if (!Number.isSafeInteger(seconds) || seconds < 0) return '—';
        return seconds >= 3600 ? Math.floor(seconds / 3600) + ':' + formatDuration(seconds % 3600)
            : formatDuration(seconds);
    }


    function currentSectionId() {
        const item = document.querySelector('li.courseware_current[id^="liSCO_"]');
        return item?.id.slice(6) || new URLSearchParams(location.search).get('sco') || '';
    }

    function sectionName(link) {
        const unit = link.closest('.courseware_list_1')?.querySelector('.courseware_list_1_1 .v_1');
        const title = link.title || link.textContent.trim() || '未命名小节';
        return unit ? unit.textContent.trim() + ' · ' + title : title;
    }

    const sectionLinkSelector = 'a[onclick*="SelectSCO"], a[href*="SelectSCO"]';
    function readSections() {
        const sections = [];
        const seen = new Set();
        for (const row of document.querySelectorAll('li[id^="liSCO_"]')) {
            const id = row.id.slice(6);
            if (!id || seen.has(id)) continue;
            const link = row.querySelector(sectionLinkSelector);
            if (!link) continue;
            seen.add(id);
            sections.push({ id, link });
        }
        return sections;
    }

    function updateTimerSummary(root) {
        const count = timerSettings.selected.size;
        root.querySelector('#wlTimerSummary').textContent = count ? '已选 ' + count + ' 节' : '从当前节开始';
    }

    function configureTimer(root) {
        const settings = root.querySelector('#wlTimerSettings');
        const options = root.querySelector('#wlTimerOptions');
        const variation = root.querySelector('#wlVariation');
        const list = root.querySelector('#wlSections');
        const count = root.querySelector('#wlPickCount');
        const all = root.querySelector('#wlSelectAll');
        const clear = root.querySelector('#wlClear');
        const selected = timerSettings.selected;
        updateTimerSummary(root);

        const limit = root.querySelector('#wlSkipMinutes');
        const note = root.querySelector('#wlSyncNote');
        bindNumberField(limit, timerSettings.skipMinutes, value => {
            timerSettings.skipMinutes = value;
            saveTimerSettings();
            updateTimes();
        }, { decimal: true, empty: 0 });
        let groups = [];
        const expansion = new Map();

        function refresh(save = true) {
            const locked = Boolean(activeRun?.timed);
            all.disabled = clear.disabled = locked;
            count.textContent = !groups.length ? '请先打开课程目录' :
                selected.size ? (locked ? '剩余 ' : '已选 ') + selected.size + ' 节' :
                    (locked ? '按目录顺序运行' : '默认从当前节开始');
            for (const group of groups) {
                const n = group.items.filter(item => selected.has(item.id)).length;
                group.check.checked = n === group.items.length;
                group.check.indeterminate = n > 0 && n < group.items.length;
                group.check.disabled = locked;
                group.toggle.textContent = group.name + ' · ' + (n ? n + '/' : '') + group.items.length + ' 节';
                for (const item of group.items) {
                    item.box.checked = selected.has(item.id);
                    item.box.disabled = locked;
                }
            }
            updateTimerSummary(root);
            if (save) saveTimerSettings();
        }
        bindNumberField(variation, timerSettings.variation, value => {
            timerSettings.variation = value;
            saveTimerSettings();
        }, { max: 3600, empty: 0, unitKey: 'variationUnit' });

        function updateTimes() {
            const snapshot = durationSnapshot;
            let known = 0, total = 0, skipped = 0;
            for (const group of groups) {
                let sum = 0, matched = 0;
                for (const item of group.items) {
                    const seconds = snapshot?.values[item.id] ?? item.platformTime;
                    const skip = exceedsLimit(seconds);
                    if (skip) skipped++;
                    item.time.classList.toggle('wl-skip', skip);
                    const cached = snapshot?.cached?.[item.id] ? '缓存 · ' : '';
                    const label = cached + (skip ? '跳过 · ' : '') + durationText(seconds);
                    if (item.time.textContent !== label) item.time.textContent = label;
                    if (Number.isSafeInteger(seconds)) {
                        sum += seconds;
                        matched++;
                    }
                }
                known += matched;
                total += group.items.length;
                group.time.textContent = matched === group.items.length ? durationText(sum) : '—';
                group.time.title = matched === group.items.length ? '本章平台累计用时' : '部分小节尚无用时记录';
            }
            const stamp = snapshot ? new Date(snapshot.at).toLocaleString('zh-CN', {
                month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
            }) : '';
            note.textContent = [syncState || '平台用时', known + '/' + total + ' 节', stamp,
                skipped ? skipped + ' 节已达标' : '',
                known < total ? '— 暂无记录，按正常计时处理' : ''].filter(Boolean).join(' · ');
        }

        function createGroup(unit, index) {
            const name = unit?.querySelector('.courseware_list_1_1 .v_1')?.textContent.trim() ||
                unit?.querySelector('.courseware_list_1_1')?.textContent.trim() ||
                (unit ? '第 ' + (index + 1) + ' 章' : '课程目录');
            const header = document.createElement('div');
            const check = document.createElement('input');
            const toggle = document.createElement('button');
            const time = document.createElement('span');
            const body = document.createElement('div');
            header.className = 'wl-chapter';
            check.type = 'checkbox';
            check.setAttribute('aria-label', '选择整章 ' + name);
            toggle.type = 'button';
            time.className = 'wl-duration';
            body.id = 'wlChapter' + index;
            toggle.setAttribute('aria-controls', body.id);
            toggle.onclick = () => {
                body.hidden = !body.hidden;
                expansion.set(index, !body.hidden);
                toggle.setAttribute('aria-expanded', String(!body.hidden));
            };
            const items = [];
            check.onchange = () => {
                for (const item of items) {
                    if (check.checked) selected.add(item.id);
                    else selected.delete(item.id);
                }
                refresh();
            };
            header.append(check, toggle, time);
            list.append(header, body);
            return { name, items, body, check, toggle, time };
        }

        function renderSections() {
            const current = currentSectionId();
            const sections = readSections();
            const grouped = new Map();
            list.replaceChildren();
            all.textContent = sections.length ? '全选' : '刷新';
            for (const { id, link } of sections) {
                const unit = link.closest('.courseware_list_1');
                if (!grouped.has(unit)) grouped.set(unit, createGroup(unit, grouped.size));
                const group = grouped.get(unit);
                const row = document.createElement('label');
                const box = document.createElement('input');
                const name = document.createElement('span');
                const time = document.createElement('span');
                box.type = 'checkbox';
                box.value = id;
                box.onchange = () => {
                    if (box.checked) selected.add(id);
                    else selected.delete(id);
                    refresh();
                };
                name.textContent = link.title || link.textContent.trim() || '未命名小节';
                time.className = 'wl-duration';
                row.setAttribute('aria-current', String(id === current));
                row.append(box, name, time);
                group.body.appendChild(row);
                group.items.push({ id, link, box, time, platformTime: parseDuration(link.closest('li')) });
            }
            groups = [...grouped.values()];
            const currentIndex = groups.findIndex(group => group.items.some(item => item.id === current));
            groups.forEach((group, index) => {
                const open = expansion.get(index) ?? (index === Math.max(0, currentIndex) ||
                    group.items.some(item => selected.has(item.id)));
                group.body.hidden = !open;
                group.toggle.setAttribute('aria-expanded', String(open));
            });
            updateTimes();
            refresh(false);
        }
        all.onclick = () => {
            if (!groups.length) return renderSections();
            for (const group of groups) for (const item of group.items) selected.add(item.id);
            refresh();
        };
        clear.onclick = () => {
            selected.clear();
            refresh();
        };
        window.addEventListener('storage', event => {
            if (event.key !== durationKey && event.key !== scopedDurationKey) return;
            durationSnapshot = recordedTimes();
            if (!options.hidden) updateTimes();
        });
        root.addEventListener('wl-durations', () => {
            if (!options.hidden) updateTimes();
        });
        root.addEventListener('wl-section-change', () => {
            if (options.hidden) return;
            const current = currentSectionId();
            const rows = readSections();
            const items = groups.flatMap(group => group.items);
            if (items.length !== rows.length || items.some((item, i) => item.link !== rows[i].link)) {
                renderSections();
                return;
            }
            for (const item of items) {
                const row = item.box.parentElement;
                const selected = String(item.id === current);
                if (row.getAttribute('aria-current') !== selected) row.setAttribute('aria-current', selected);
            }
            refresh(false);
        });

        settings.onclick = () => {
            options.hidden = !options.hidden;
            settings.setAttribute('aria-expanded', !options.hidden);
            if (!options.hidden) renderSections();
        };
    }

    const guardKey = 'welearnHelper.guard.' + courseKey;
    const guard = {};
    const controls = {
        enabled: ['智能防卡死', true], unknown: ['跳过未知题型', true], resume: ['刷新后断点续跑', true],
        detect: ['题目识别超时', 8, 1, 60, '秒'], turn: ['翻页超时', 5, 1, 60, '秒'],
        stall: ['无进展判定', 20, 3, 180, '秒'], retries: ['自动重试上限', 2, 0, 5, '次'],
        limit: ['连续异常暂停', 5, 1, 30, '节']
    };
    let preferences;
    try { preferences = JSON.parse(localStorage.getItem(guardKey)); } catch { /* 使用默认设置 */ }
    for (const [key, [, initial, min, max]] of Object.entries(controls)) {
        const v = preferences?.[key];
        guard[key] = typeof initial === 'boolean' ? v !== false :
            Number.isInteger(v) && v >= min && v <= max ? v : initial;
    }

    function configureGuard(root) {
        for (const [key, [label, , min, max, unit]] of Object.entries(controls)) {
            const row = document.createElement('label');
            row.className = 'wl-row';
            const input = document.createElement('input');
            input.id = 'wlGuard-' + key;
            const store = value => {
                guard[key] = value;
                try { localStorage.setItem(guardKey, JSON.stringify(guard)); } catch { /* 本次有效 */ }
                if (!guard.resume) clearCheckpoint();
            };
            if (!unit) {
                input.type = 'checkbox';
                input.setAttribute('role', 'switch');
                input.checked = guard[key];
                input.onchange = () => store(input.checked);
                row.append(label, input);
            } else {
                const field = document.createElement('span');
                field.className = 'wl-field';
                input.type = 'text';
                input.inputMode = 'numeric';
                input.title = min + '–' + max + ' ' + unit;
                bindNumberField(input, guard[key], store, { min, max });
                field.append(input, unit);
                row.append(label, field);
            }
            root.querySelector('#wlGuardFields').append(row);
        }
        root.querySelector('#wlContinue').onclick = () => activeRun?.continueTask?.();
    }

    function record(run, message, kind = '') {
        run.logs.unshift({ kind, text: new Date().toTimeString().slice(0, 8) + '  ' + message.slice(0, 150) });
        if (run.logs.length > 60) run.logs.pop();
        panel.querySelector('#wlHistory summary').textContent = '运行日志 · ' + run.errors + ' 异常';
        panel.querySelector('#wlStats').textContent = '完成 ' + run.completed + ' · 跳过 ' + run.skipped +
            ' · 异常 ' + run.errors + ' · 恢复 ' + run.recovered;
        if (panel.querySelector('#wlHistory').open && !logPending) {
            logPending = true;
            queueMicrotask(() => {
                logPending = false;
                if (panel.querySelector('#wlHistory').open) showLog(lastLog);
            });
        }
        lastLog = run.logs;
    }

    let lastLog = [], logPending = false;
    function showLog(entries) {
        if (!entries.length) return;
        const list = panel.querySelector('#wlLog');
        list.replaceChildren(...entries.map(entry => {
            const li = document.createElement('li');
            li.dataset.kind = entry.kind;
            li.textContent = entry.text;
            return li;
        }));
    }

    function noteResult(run, id, reason = '', abnormal = false) {
        const link = document.getElementById('liSCO_' + id)?.querySelector(sectionLinkSelector);
        const name = link ? sectionName(link) : '第 ' + (run.completed + run.skipped + 1) + ' 节';
        if (reason) run.skipped++;
        else run.completed++;
        if (id) run.results[id] = reason || '完成';
        if (abnormal) {
            run.errors++;
            run.streak++;
        } else run.streak = 0;
        record(run, name + (reason ? ' · 跳过 · ' + reason : ' · 已完成'), abnormal ? 'error' : '');
    }

    function clearCheckpoint() {
        try { sessionStorage.removeItem(resumeKey); } catch { /* 无存储权限 */ }
    }

    function checkpoint(run, leaving = false) {
        if (run.controller.signal.aborted || (!guard.resume && !run.navigating)) return;
        const timer = run.timer;
        try {
            sessionStorage.setItem(resumeKey, JSON.stringify({
                courseKey, time: Date.now(), timed: run.timed, defaultWaitTime, defaultAccuracyRate,
                autoSubmitEnabled, autoNextEnabled, remaining: run.remaining, completed: run.completed,
                skipped: run.skipped, errors: run.errors, recovered: run.recovered, streak: run.streak,
                nextId: run.nextId, sectionId: run.restoreId || currentSectionId(), fromId: run.fromId,
                navigating: run.navigating, leaving, logs: run.logs, results: run.results,
                submitted: run.submitted || run.manualSubmit, paused: run.paused, retries: run.retryCount,
                timer: timer && { id: timer.id, seconds: timer.seconds, left: timer.end ?
                    Math.max(0, timer.end - Date.now()) : timer.left }
            }));
        } catch { /* 存储不可用时继续本次任务 */ }
    }

    window.addEventListener('pagehide', () => {
        const run = activeRun;
        if (!run || run.controller.signal.aborted) return;
        checkpoint(run, true);
        run.leaving = true;
        run.stopReason = '课程页已离开，任务暂停';
        run.controller.abort();
    });

    function restoreNavigation() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(resumeKey));
            if (!saved) return null;
            clearCheckpoint();
            const reload = performance.getEntriesByType?.('navigation')[0]?.type === 'reload';
            if (saved.courseKey !== courseKey || typeof saved.timed !== 'boolean' ||
                Date.now() - saved.time > (reload ? 300000 : 45000) ||
                (reload ? !guard.resume : !saved.leaving || !saved.navigating) ||
                !(saved.defaultWaitTime >= 1 && saved.defaultWaitTime <= 3600 &&
                saved.defaultAccuracyRate >= 0 && saved.defaultAccuracyRate <= 100)) return null;
            defaultWaitTime = Number(saved.defaultWaitTime);
            defaultAccuracyRate = Number(saved.defaultAccuracyRate);
            autoSubmitEnabled = saved.autoSubmitEnabled === true;
            autoNextEnabled = saved.autoNextEnabled !== false;
            saved.reload = reload;
            return saved;
        } catch { return null; }
    }

    function loginNeeded(doc) {
        if (!doc) return false;
        if (/\/(?:login|signin)(?:[./?#]|$)/i.test(doc.URL)) return true;
        for (const node of doc.querySelectorAll('input[type=password], [role="alert"], [role="dialog"], .layui-layer-content')) {
            if ((node.matches('input[type=password]') || /请重新登录|登录已失效|登录超时|请先登录/.test(node.textContent)) &&
                visibleControl(node)) return true;
        }
        return false;
    }

    function blockedByLogin() {
        const frame = document.querySelector(frameSelector);
        return loginNeeded(document) || loginNeeded(frame?.contentDocument) ||
            /\/(login|signin)(?:[./?#]|$)/i.test(frame?.src || '');
    }

    async function hold(run, message) {
        const signal = run.controller.signal;
        signal.throwIfAborted();
        const button = panel.querySelector('#wlContinue');
        run.paused = message;
        countdown.textContent = message;
        answerLabel.textContent = '已暂停';
        button.hidden = false;
        record(run, message, 'error');
        checkpoint(run);
        try {
            await new Promise(resolve => {
                run.continueTask = resolve;
                signal.addEventListener('abort', resolve, { once: true });
            });
        } finally {
            signal.removeEventListener('abort', run.continueTask);
            run.continueTask = null;
            run.paused = '';
            button.hidden = true;
        }
        signal.throwIfAborted();
        run.streak = run.retryCount = 0;
        run.continued = true;
        record(run, '手动继续任务');
        checkpoint(run);
    }

    async function available(run) {
        const signal = run.controller.signal;
        signal.throwIfAborted();
        while (blockedByLogin()) await hold(run, '请重新登录后继续');
        if (!run.offline && navigator.onLine !== false) return;
        record(run, '网络断开，暂停任务', 'error');
        countdown.textContent = '等待网络恢复';
        while (run.offline || navigator.onLine === false) await pause(350, signal);
        run.recovered++;
        record(run, '网络已恢复', 'ok');
        while (blockedByLogin()) await hold(run, '请重新登录后继续');
    }

    // 取消当前步骤和用户停止整个任务使用不同的信号，超时后旧步骤不能继续操作。
    async function step(run, task) {
        const signal = run.controller.signal;
        signal.throwIfAborted();
        const part = new AbortController();
        run.part = part;
        run.progress = Date.now();
        const stop = () => part.abort(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        try {
            return await task(part.signal);
        } finally {
            signal.removeEventListener('abort', stop);
            run.part = null;
        }
    }

    function monitor(run) {
        const offline = () => {
            run.offline = true;
            if (run.timer?.end) {
                run.timer.left = Math.max(0, run.timer.end - Date.now());
                run.timer.end = 0;
            }
            run.part?.abort(new Error('网络中断'));
        };
        const online = () => { run.offline = false; };
        window.addEventListener('offline', offline);
        window.addEventListener('online', online);
        const watch = setInterval(() => {
            if (!guard.enabled || !run.part || run.paused || run.offline) return;
            if (Date.now() - run.progress >= guard.stall * 1000) run.part.abort(new Error('操作无进展'));
        }, 3000);
        return () => {
            clearInterval(watch);
            window.removeEventListener('offline', offline);
            window.removeEventListener('online', online);
        };
    }

    function submitted(run) {
        run.submitted = true;
        run.progress = Date.now();
        answerLabel.textContent = '提交中…';
        checkpoint(run);
    }

    function retry(run, error) {
        if (!guard.enabled) throw error;
        run.errors++;
        const again = run.retryCount < guard.retries;
        if (again) run.retryCount++;
        record(run, error.message + (again ? ' · 重试 ' + run.retryCount + '/' + guard.retries : ' · 重试已用完'), 'error');
        checkpoint(run);
        return again;
    }

    function recovered(run) {
        if (!run.retryCount) return;
        run.retryCount = 0;
        run.recovered++;
        record(run, '已恢复运行', 'ok');
    }

    function directoryNext(id) {
        // 翻页只需要下一个可用节点，无需逐节查找整本书的链接。
        const current = document.getElementById('liSCO_' + id);
        if (!current?.querySelector(sectionLinkSelector)) return undefined;
        let found = false;
        for (const row of document.querySelectorAll('li[id^="liSCO_"]')) {
            if (row === current) found = true;
            if (!found || row.id === current.id || row.id.length === 6) continue;
            const link = row.querySelector(sectionLinkSelector);
            if (link) return { id: row.id.slice(6), link };
        }
        return found ? null : undefined;
    }

    function requestNext(allowEnd = false) {
        const link = document.querySelector('a[href*="NextSCO"], [onclick*="NextSCO"]');
        if (link && !link.matches('[disabled], .disabled, [aria-disabled="true"]')) {
            link.click();
        } else if (!link && typeof window.NextSCO === 'function') {
            window.NextSCO();
        } else {
            if (allowEnd) return false;
            throw new Error('没有可用的下一页');
        }
        return true;
    }

    function getSubmitButton(doc) {
        const label = /^(?:submit(?:\s+(?:all\s+)?answers?)?|提交(?:全部)?(?:答案|答卷)?)$/i;
        const controls = 'button, a[data-controltype="submit"], input[type="submit"], input[type="button"], [role="button"]';
        for (const button of doc.querySelectorAll(controls)) {
            // et-button 的 disabled 可能是 Angular 表达式，实际可点击状态以内部控件为准。
            if (button.closest('#welearnHelperPanel, [aria-disabled="true"]') ||
                button.matches(':disabled, [disabled], .disabled')) continue;
            const action = button.matches('[data-controltype="submit"], [ng-click*="submit" i]') ||
                button.closest('et-button[action*=".submit(" i]');
            const text = button.matches('input') ? button.value : button.textContent;
            if (!action && ![text, button.title, button.getAttribute('aria-label')].some(value =>
                value && label.test(value.trim().replace(/\s+/g, ' ')))) continue;
            if (button.getClientRects().length && visibleControl(button)) return button;
        }
        return null;
    }

    async function submitAnswers(page, signal, onSubmit, heartbeat) {
        const { doc } = page;
        const deadline = Date.now() + 5000;
        let button;
        while (true) {
            signal.throwIfAborted();
            if (exerciseChanged(page) || findPage() !== doc) return { changed: true };
            if (!autoSubmitEnabled || recordingControl(doc)) return;
            if (loginNeeded(doc) || (!inCourseware && blockedByLogin())) throw new Error('登录失效');
            button = getSubmitButton(doc);
            if (button) break;
            if (Date.now() >= deadline) return { blocked: true };
            heartbeat();
            await pause(180, signal);
        }
        signal.throwIfAborted();
        const owner = doc.defaultView?.frameElement;
        onSubmit();
        button.click();
        let confirmed = false;
        for (let i = 0; i < 24; i++) {
            await pause(100, signal);
            if (!doc.defaultView || doc.URL !== page.url || doc.body !== page.body ||
                (owner && (!owner.isConnected || owner.contentDocument !== doc))) return;
            if (loginNeeded(doc)) throw new Error('登录失效');
            const confirm = doc.querySelector('a.layui-layer-btn0, button.layui-layer-btn0');
            if (!confirmed && confirm?.getClientRects().length && visibleControl(confirm) && findPage() === doc &&
                /^(?:(?:确定|确认)(?:提交(?:答案|答卷)?)?|OK|Confirm(?: submission)?)$/i.test(confirm.textContent.trim())) {
                confirm.click();
                confirmed = true;
            }
            if (i >= 2 && /retry|reset|重做|重试/i.test(button.textContent)) return;
            if (i >= 6 && (!button.isConnected || !button.getClientRects().length)) return;
        }
        throw new Error('提交结果未确认');
    }

    // 课件独立域名下由子页面检查自己的 DOM。仅主页面可以请求处理当前小节和翻页。
    function serveCourseware() {
        let current;
        let pending;
        window.addEventListener('message', event => {
            if (event.source !== window.parent || window.parent !== window.top ||
                event.origin !== 'https://welearn.sflep.com' ||
                event.data !== 'welearn-helper:connect' || !event.ports[0]) return;
            const port = event.ports[0];
            const controller = new AbortController();
            port.onmessage = async ({ data }) => {
                if (data.action === 'cancel') {
                    controller.abort();
                    return;
                }
                if (data.action === 'disableSubmit') {
                    autoSubmitEnabled = false;
                    return;
                }
                if (pending && !pending.signal.aborted) {
                    port.postMessage({ error: '课件正在处理中' });
                    return;
                }
                pending = controller;
                try {
                    if (data.action === 'wait') {
                        const last = current && current.id === data.previousId ? current : null;
                        const page = await waitForPage(controller.signal, last, data.limits);
                        current = { ...page, id: crypto.randomUUID() };
                        port.postMessage({ id: current.id, recorder: Boolean(page.recorder),
                            response: Boolean(page.response), picture: Boolean(page.picture),
                            unknown: page.unknown, reading: !page.first && !page.unknown });
                    } else if (data.action === 'changed') {
                        const doc = findPage();
                        port.postMessage({ changed: !current || data.id !== current.id || !doc ||
                            current.url !== doc.URL || current.body !== doc.body ||
                            (!data.manualSubmit && pageChanged(current, doc)) });
                    } else if (data.action === 'answer' && current && data.id === current.id) {
                        defaultAccuracyRate = Math.max(0, Math.min(100, Number(data.accuracy)));
                        autoSubmitEnabled = data.submit === true;
                        let lastBeat = 0;
                        const result = await processPage(current, controller.signal, () => port.postMessage({ submitting: true }), () => {
                            if (Date.now() - lastBeat < 800) return;
                            lastBeat = Date.now();
                            port.postMessage({ progress: true });
                        });
                        if (!result.changed) current = { ...result.page, id: current.id };
                        port.postMessage({ changed: result.changed, recorder: Boolean(result.page?.recorder),
                            picture: Boolean(result.page?.picture), blocked: result.blocked });
                    } else {
                        port.postMessage({ changed: true });
                    }
                } catch (error) {
                    port.postMessage({ error: error.message });
                } finally {
                    if (pending === controller) pending = null;
                    port.close();
                }
            };
            port.postMessage({ ready: true });
        });
        window.addEventListener('pagehide', () => pending?.abort());
        window.parent.postMessage('welearn-helper:available', 'https://welearn.sflep.com');
    }

    function callCourseware(frame, action, options, signal) {
        signal.throwIfAborted();
        return new Promise((resolve, reject) => {
            const channel = new MessageChannel();
            const port = channel.port1;
            const run = activeRun;
            let settled = false;
            const submit = document.getElementById('autoSubmitCheckbox');
            const onSubmitChange = () => {
                if (!submit.checked) port.postMessage({ action: 'disableSubmit' });
            };
            const cancel = () => finish(null, signal.reason);
            const available = event => {
                if (event.source === frame.contentWindow && event.origin === coursewareOrigin &&
                    event.data === 'welearn-helper:available') loaded();
            };
            const loaded = () => {
                port.postMessage({ action: 'cancel' });
                finish({ changed: true });
            };
            let timeout = setTimeout(() => finish(null, new Error('课件未响应，请刷新页面')), 6000);
            const removed = setInterval(() => {
                if (!frame.isConnected) loaded();
            }, 500);
            function finish(result, error) {
                if (settled) return;
                settled = true;
                port.onmessage = null;
                clearTimeout(timeout);
                clearInterval(removed);
                frame.removeEventListener('load', loaded);
                window.removeEventListener('message', available);
                signal.removeEventListener('abort', cancel);
                submit.removeEventListener('change', onSubmitChange);
                if (error) port.postMessage({ action: 'cancel' });
                port.close();
                if (error) reject(error);
                else resolve(result);
            }
            signal.addEventListener('abort', cancel, { once: true });
            frame.addEventListener('load', loaded, { once: true });
            window.addEventListener('message', available);
            submit.addEventListener('change', onSubmitChange);
            port.onmessage = ({ data }) => {
                if (settled || signal.aborted || !run || activeRun !== run) return;
                if (data.ready) {
                    window.removeEventListener('message', available);
                    clearTimeout(timeout);
                    timeout = setTimeout(() => finish(null, new Error('课件处理超时')), action === 'wait' ? (options.limits.detect + options.limits.turn + 2) * 1000 : 180000);
                    port.postMessage({ action, ...options, accuracy: defaultAccuracyRate, submit: autoSubmitEnabled });
                } else if (data.submitting) {
                    submitted(activeRun);
                } else if (data.progress) {
                    activeRun.progress = Date.now();
                } else {
                    finish(data, data.error ? new Error(data.error) : null);
                }
            };
            try {
                frame.contentWindow.postMessage('welearn-helper:connect', coursewareOrigin, [channel.port2]);
            } catch (error) {
                finish(null, error);
            }
        });
    }

    async function processPage(initial, signal, onSubmit, heartbeat) {
        const doc = findPage();
        if (!doc || initial.doc !== doc || initial.url !== doc.URL) return { changed: true };
        if (recordingControl(doc)) return { page: snapshot(doc) };
        if (pageChanged(initial, doc)) return { changed: true };
        if (!initial.first) return { page: initial };

        const exercise = { ...initial, anchor: doc.querySelector(selectors.tabs)?.parentElement || initial.first };
        let answered;
        try {
            answered = await createExercise(exercise, signal, heartbeat)();
        } catch (error) {
            signal.throwIfAborted();
            if (exerciseChanged(exercise) || findPage() !== doc) return { changed: true };
            throw error;
        }
        signal.throwIfAborted();
        if (exerciseChanged(exercise) || findPage() !== doc) return { changed: true };
        const page = snapshot(doc);
        if (page.recorder) return { page };
        if (!answered) {
            const picture = pictureMatch(doc);
            if (picture) return { page: snapshot(doc, null, picture) };
            throw new Error('未能完成当前题目');
        }
        if (autoSubmitEnabled) {
            const result = await submitAnswers(page, signal, onSubmit, heartbeat);
            if (result?.changed) return result;
            if (result?.blocked) return { page: snapshot(doc), blocked: true };
        }
        // 判分可能更新题目文本。文档已切换时由外层重新识别，避免重复翻页。
        if (findPage() !== doc || page.url !== doc.URL || page.body !== doc.body) return { changed: true };
        // 同一地址的判分重绘可能整块替换输入区，保留新快照，不能再次提交。
        return { page: snapshot(doc) };
    }

    function formatDuration(seconds) {
        const minutes = Math.floor(seconds / 60);
        return String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    }

    function targetSeconds() {
        const min = Math.max(1, defaultWaitTime - timerSettings.variation);
        const max = Math.min(3600, defaultWaitTime + timerSettings.variation);
        return min + Math.floor(Math.random() * (max - min + 1));
    }

    // 计时只跟踪目录和课件导航，不读取或操作题目。
    async function selectSection(run, target) {
        const signal = run.controller.signal;
        const start = currentSectionId();
        while (true) {
            await available(run);
            if ((target && currentSectionId() === target.id) || (!target && currentSectionId() !== start)) {
                recovered(run);
                return true;
            }
            try {
                const moved = await step(run, part => switchTimerSection(run, target, part));
                recovered(run);
                return moved;
            } catch (error) {
                signal.throwIfAborted();
                if (run.offline || error.message === '网络中断' || blockedByLogin()) continue;
                if (!retry(run, error)) {
                    await hold(run, '小节切换失败，请检查目录后继续');
                } else if (target) {
                    await pause(350, signal);
                } else {
                    target = directoryNext(start);
                    if (!target) await hold(run, '无法确认下一节，请手动切换后继续');
                }
            } finally {
                run.navigating = false;
            }
        }
    }

    async function switchTimerSection(run, target, signal) {
        signal.throwIfAborted();
        const current = currentSectionId();
        if (target && current === target.id) return true;
        const frame = document.querySelector(frameSelector);
        const src = frame?.src;
        const doc = frame?.contentDocument;
        const url = doc?.URL;
        run.nextId = target?.id || null;
        run.fromId = current;
        run.navigating = true;
        checkpoint(run);
        answerLabel.textContent = '切换小节…';
        countdown.textContent = '等待下一节';
        const timeout = guard.enabled ? guard.turn * 1000 : 20000;
        if (target) {
            const until = Date.now() + timeout;
            while (currentSectionId() !== target.id) {
                signal.throwIfAborted();
                if (blockedByLogin()) throw new Error('登录失效');
                const link = document.getElementById('liSCO_' + target.id)?.querySelector(sectionLinkSelector);
                if (link && !link.closest('[disabled], .disabled, [aria-disabled="true"]')) {
                    link.click();
                    break;
                }
                if (Date.now() >= until) throw new Error('目标小节暂不可用');
                await pause(200, signal);
            }
        } else if (!requestNext(true)) {
            run.navigating = false;
            return false;
        }
        const deadline = Date.now() + timeout;
        while (true) {
            signal.throwIfAborted();
            const id = currentSectionId();
            if (target ? id === target.id : (id && id !== current)) break;
            if (blockedByLogin()) throw new Error('登录失效');
            if (!target && frame && (!frame.isConnected || frame.src !== src ||
                frame.contentDocument !== doc || doc?.URL !== url)) break;
            if (Date.now() >= deadline) throw new Error('小节切换超时');
            await pause(200, signal);
        }
        run.navigating = false;
        run.nextId = null;
        return true;
    }

    async function prepareSelection(run, saved) {
        const ids = saved?.remaining || [...timerSettings.selected];
        if (!ids.length) return;
        const deadline = Date.now() + 10000;
        const selected = new Set(ids);
        let sections;
        do {
            sections = readSections().filter(section => selected.has(section.id));
            if (sections.length === selected.size) break;
            if (Date.now() >= deadline) throw new Error('请打开目录，重新选择小节');
            countdown.textContent = '等待读取课程目录';
            await pause(300, run.controller.signal);
        } while (true);
        run.remaining = sections.map(section => section.id);
        const target = nextSelected(run, sections);
        if (target) await selectSection(run, target);
    }

    function nextSelected(run, sections) {
        // 只检查队首，后续小节在真正切换前使用最近一次同步的记录。
        const before = run.remaining.length;
        while (run.remaining.length && shouldSkip(run.remaining[0])) {
            const id = run.remaining.shift();
            timerSettings.selected.delete(id);
            noteResult(run, id, '用时已达标');
        }
        if (before !== run.remaining.length) {
            saveTimerSettings();
            updateTimerSummary(panel);
        }
        if (!run.remaining.length) return null;
        // 目录重绘时目标节点可能暂时不存在。保留选定 ID，交给切节流程重新查找及重试。
        return sections.find(item => item.id === run.remaining[0]) || { id: run.remaining[0] };
    }

    // 以本节的绝对截止时间为准，后台计时器被延迟时不会少算时间。
    async function timeSection(run, sectionId) {
        const signal = run.controller.signal;
        const saved = run.timer?.id === sectionId ? run.timer : null;
        const seconds = saved?.seconds || targetSeconds();
        const leftMs = saved?.left ?? seconds * 1000;
        const timer = run.timer = { id: sectionId, seconds, left: leftMs, end: Date.now() + leftMs };
        let nextSave = 0;
        record(run, (saved ? '继续计时 · 剩余 ' : '开始计时 · ') + formatDuration(Math.ceil(leftMs / 1000)));
        const progress = panel.querySelector('#wlRemaining');
        const title = panel.querySelector('#wlSectionName');
        const link = document.getElementById('liSCO_' + sectionId)?.querySelector(sectionLinkSelector);
        title.textContent = link ? sectionName(link) : '第 ' + (run.completed + 1) + ' 节';
        title.title = title.textContent;
        panel.querySelector('#wlSectionGoal').textContent = '目标 ' + formatDuration(seconds);
        progress.max = seconds;
        progress.value = 0;
        timerProgress.hidden = false;
        panel.dispatchEvent(new Event('wl-section-change'));
        answerLabel.textContent = '计时中…';
        while (true) {
            signal.throwIfAborted();
            if (currentSectionId() !== sectionId) return false;
            if (run.offline || navigator.onLine === false || blockedByLogin() || !timer.end) {
                if (timer.end) timer.left = Math.max(0, timer.end - Date.now());
                timer.end = 0;
                checkpoint(run);
                await available(run);
                timer.end = Date.now() + timer.left;
                answerLabel.textContent = '计时中…';
                continue;
            }
            if (Date.now() >= nextSave) {
                checkpoint(run);
                nextSave = Date.now() + 5000;
            }
            const left = Math.max(0, timer.end - Date.now());
            const remaining = Math.ceil(left / 1000);
            countdown.textContent = '剩余 ' + formatDuration(remaining);
            progress.value = seconds - remaining;
            if (!left) return true;
            await pause(Math.min(left, 1000), signal);
        }
    }

    async function runTimer(run, saved) {
        await syncBeforeTiming(run, true);
        await prepareSelection(run, saved);
        while (!run.remaining || run.remaining.length) {
            await available(run);
            await syncBeforeTiming(run);
            await available(run);
            const id = currentSectionId();
            if (run.remaining && !run.remaining.includes(id)) throw new Error('已离开选定小节');
            if (shouldSkip(id)) {
                run.timer = null;
                noteResult(run, id, '用时已达标');
            } else {
                const finished = await timeSection(run, id);
                timerProgress.hidden = true;
                run.timer = null;
                if (!finished) continue;
                noteResult(run, id);
            }
            const sections = readSections();
            let target;
            if (run.remaining) {
                run.remaining = run.remaining.filter(item => item !== id);
                timerSettings.selected.delete(id);
                saveTimerSettings();
                updateTimerSummary(panel);
                target = nextSelected(run, sections);
                if (!target) break;
            } else {
                const index = sections.findIndex(item => item.id === id);
                if (index >= 0) {
                    let next = index + 1;
                    while (next < sections.length && shouldSkip(sections[next].id)) {
                        noteResult(run, sections[next].id, '用时已达标');
                        next++;
                    }
                    target = sections[next];
                    if (!target) break;
                }
            }
            if (!await selectSection(run, target)) break;
        }
        countdown.textContent = '已完成 ' + run.completed + ' 节' +
            (run.skipped ? '，跳过 ' + run.skipped + ' 节' : '');
        if (run.completed) syncDurations(currentSectionId(), true);
    }

    async function answerCurrentPage(run, page, signal) {
        answerLabel.textContent = '答题中…';
        countdown.textContent = '答题中';
        if (page.frame) {
            if (!page.frame.isConnected) return null;
            const result = await callCourseware(page.frame, 'answer', { id: page.id }, signal);
            return result.changed ? null : { ...page, recorder: result.recorder, picture: result.picture, blocked: result.blocked };
        }
        const result = await processPage(page, signal, () => submitted(run), () => { run.progress = Date.now(); });

        return result.changed ? null : { ...result.page, blocked: result.blocked };
    }

    function retryLoad(run, previous) {
        const id = currentSectionId();
        const frame = document.querySelector(frameSelector);
        const same = previous && (!run.fromId || run.fromId === id);
        const target = same && run.nextId && readSections().find(item => item.id === run.nextId);
        if (target && !target.link.closest('[disabled],.disabled,[aria-disabled=true]')) {
            record(run, '通过目录切换至 ' + sectionName(target.link));
            target.link.click();
            return;
        }
        // 已发出翻页指令时只重选确定的目标，不重复点击相对的“下一页”。
        if (same) return;
        const row = document.querySelector('li.courseware_current[id^="liSCO_"]');
        const link = row?.querySelector(sectionLinkSelector);
        if (link) link.click();
        else if (frame && frame.src && frame.src !== 'about:blank' &&
            [location.origin, coursewareOrigin].includes(new URL(frame.src).origin)) frame.src = frame.src;
        else return;
        record(run, '重新载入当前课件');
    }

    async function runAnswers(run, saved) {
        const signal = run.controller.signal;
        let previous = null;
        let restore = saved;
        while (true) {
            await available(run);
            run.waitingForNext = previous;
            answerLabel.textContent = previous ? '等待下一页…' : '等待页面加载…';
            let page;
            try {
                const limits = guard.enabled ? { detect: guard.detect, turn: guard.turn } : { detect: 30, turn: 30 };
                page = await step(run, part => waitForPage(part, previous, limits));
                signal.throwIfAborted();
            } catch (error) {
                signal.throwIfAborted();
                if (run.offline || error.message === '网络中断') continue;
                if (error.message === '登录失效' || blockedByLogin()) {
                    await hold(run, '请重新登录后继续');
                    continue;
                }
                if (!retry(run, error)) {
                    await hold(run, '请检查课件或手动翻页后继续');
                    continue;
                }
                if (error.message !== '操作无进展' || run.retryCount > 1) retryLoad(run, previous);
                await pause(350, signal);
                continue;
            }
            run.waitingForNext = null;
            run.navigating = false;
            run.continued = false;
            if (!run.answerRetry) recovered(run);
            const id = currentSectionId();
            const origin = page;
            const interrupted = restore && (restore.submitted || (restore.reload && restore.navigating)) &&
                (!id || id === (restore.fromId || restore.sectionId));
            restore = null;
            run.fromId = id;
            run.nextId = null;
            run.manualSubmit = false;
            run.submitted = Boolean(interrupted);
            checkpoint(run);
            let reason = '';
            let abnormal = false;
            if (interrupted) {
                if (!saved.paused) await hold(run, '上一操作未确认，继续将跳过本页');
                reason = '刷新前操作未确认';
                abnormal = true;
            } else if (page.unknown) {
                reason = '未识别题型';
                abnormal = true;
            } else if (!page.recorder && !page.picture && !page.response && (page.reading || (!page.frame && !page.first))) {
                reason = '阅读或媒体页';
            } else if (!page.recorder && !page.response && !page.picture) {
                try {
                    page = await step(run, part => answerCurrentPage(run, page, part));
                    if (run.answerRetry) recovered(run);
                } catch (error) {
                    signal.throwIfAborted();
                    if (error.message === '登录失效' || blockedByLogin()) {
                        await hold(run, '请重新登录后继续');
                        if (!run.submitted) {
                            previous = null;
                            continue;
                        }
                    }
                    if (!run.submitted && (run.offline || error.message === '网络中断')) {
                        previous = null;
                        continue;
                    }
                    if (!run.submitted && error.message === '操作无进展' && retry(run, error)) {
                        run.answerRetry = true;
                        previous = null;
                        continue;
                    }
                    reason = run.submitted ? '提交结果未确认，不重复提交' : error.message || '答题异常';
                    abnormal = true;
                    page = origin;
                }
            }
            signal.throwIfAborted();
            if (page?.recorder || page?.response || page?.picture) {
                reason = page.recorder ? '录音题' : page.picture ? '图文配对题' : '开放题';
            }
            run.answerRetry = false;
            run.retryCount = 0;
            if (!page && !run.submitted && autoNextEnabled) {
                // 题目被持续重建也会不断触发进度更新，单靠无进展计时器无法终止这类循环。
                if (guard.enabled && currentSectionId() === id) {
                    run.redraws = run.redrawId === id ? run.redraws + 1 : 1;
                    run.redrawId = id;
                    if (run.redraws >= guard.limit) {
                        run.redraws = 0;
                        run.errors++;
                        await hold(run, '题目反复刷新，请检查后继续');
                    }
                }
                previous = null;
                continue;
            }
            run.redraws = 0;
            // 已填答但没有触发提交，不能按未知题型自动跳过，也不能记为已完成。
            if (page?.blocked && autoSubmitEnabled && !run.submitted) {
                reason = '提交按钮未就绪';
                abnormal = true;
                if (autoNextEnabled) {
                    // 手动提交也可能重绘题目，同一页继续后不能重新作答并再次提交。
                    run.manualSubmit = true;
                    await hold(run, reason + '，请手动提交后继续');
                }
            } else if (abnormal && !guard.enabled) throw new Error(reason);
            if (abnormal && !guard.unknown && !run.submitted && autoNextEnabled && !run.continued) {
                await hold(run, reason + '，请手动处理，继续将跳过本页');
            }
            if (abnormal && !guard.unknown && run.submitted && !interrupted) await hold(run, reason);
            noteResult(run, id, reason, abnormal);
            if (reason) countdown.textContent = autoNextEnabled ? '跳过' + reason : reason + '，已跳过';
            if (!autoNextEnabled) {
                if (page?.blocked) countdown.textContent = '未自动提交，请手动提交';
                else if (!reason) countdown.textContent = '完成';
                return;
            }
            if (!run.continued && run.streak >= guard.limit) await hold(run, '连续 ' + run.streak + ' 节异常，已暂停');
            await available(run);
            signal.throwIfAborted();
            // 自动跳页、人工切换、课件被替换后，不再对新页面发出第二次翻页。
            let moved = !page || (id && currentSectionId() !== id) ||
                (page.frame ? !page.frame.isConnected : !page.doc?.defaultView || page.url !== page.doc.URL ||
                    page.doc.body !== page.body || (run.continued && !run.submitted && !run.manualSubmit && pageChanged(page, page.doc)));
            if (!moved && run.continued && page.frame && !run.submitted) {
                // 跨域课件可能在暂停时原地换题，父页无法通过 iframe 地址确认。
                try {
                    const result = await step(run, part => callCourseware(page.frame, 'changed',
                        { id: page.id, manualSubmit: run.manualSubmit }, part));
                    moved = result.changed;
                } catch {
                    signal.throwIfAborted();
                    moved = true;
                }
            }
            if (moved) {
                previous = null;
                run.submitted = false;
                continue;
            }
            if (!autoNextEnabled) return;
            // 目录尚未标亮时，地址栏可能仍是旧小节，不能据此宣告到达末节。
            const current = document.querySelector('li.courseware_current[id^="liSCO_"]');
            const next = current ? directoryNext(current.id.slice(6)) : undefined;
            if (next === null) break;
            previous = page;
            run.nextId = next?.id || null;
            run.navigating = true;
            checkpoint(run);
            answerLabel.textContent = '翻页中…';
            try {
                if (page.picture && next && !next.link.closest('[disabled], .disabled, [aria-disabled="true"]')) next.link.click();
                else if (!requestNext(true)) {
                    if (!next) break;
                    next.link.click();
                }
            } catch (error) {
                signal.throwIfAborted();
                if (retry(run, error)) retryLoad(run, previous);
                else await hold(run, '翻页失败，请手动切换后继续');
            }
        }
        countdown.textContent = '完成';
    }



    // 刷新后站点有时会按地址栏回到旧小节。先按目录定位，再读取题目或恢复倒计时。
    async function restoreSection(run) {
        if (!run.restoreId) return;
        const until = Date.now() + guard.turn * 1000;
        const signal = run.controller.signal;
        while (currentSectionId() !== run.restoreId) {
            signal.throwIfAborted();
            const target = readSections().find(item => item.id === run.restoreId);
            if (target) {
                record(run, '返回断点 · ' + sectionName(target.link));
                await selectSection(run, target);
                break;
            }
            if (Date.now() >= until) await hold(run, '未找到断点，请回到原小节后继续');
            else await pause(250, signal);
        }
        run.restoreId = null;
    }

    async function startRun(timed, saved = null) {
        if (activeRun) return;
        const run = {
            timed, controller: new AbortController(), navigating: false, waitingForNext: null,
            logs: saved?.logs || [], results: Object.assign(Object.create(null), saved?.results),
            errors: saved?.errors || 0, recovered: saved?.recovered || 0, streak: saved?.streak || 0,
            retryCount: saved?.retries || 0, timer: saved?.timer, submitted: saved?.submitted,
            restoreId: saved?.reload && !(timed && saved.remaining?.length)
                ? (saved.navigating && saved.nextId) || saved.timer?.id || saved.sectionId : null,
            fromId: saved?.fromId, nextId: saved?.nextId, remaining: saved?.remaining || null, completed: saved?.completed || 0, skipped: saved?.skipped || 0
        };
        const signal = run.controller.signal;
        activeRun = run;
        const cleanup = monitor(run);
        record(run, (saved ? '恢复' : '开始') + (timed ? '定时挂机' : '答题'));
        checkpoint(run);
        answerButton.disabled = true;
        loopLabel.textContent = timed ? '停止挂机' : '停止答题';
        loopButton.className = 'welearn-button welearn-loop-active';
        panel.dataset.state = 'running';
        countdown.textContent = timed ? '准备计时' : '运行中';
        const settingsButton = panel.querySelector('#wlTimerSettings');
        if (timed) {
            panel.querySelector('#wlSkipMinutes').disabled = true;
            if (!panel.querySelector('#wlTimerOptions').hidden) settingsButton.click();
        }
        try {
            if (saved?.paused) await hold(run, saved.paused);
            await available(run);
            if (run.restoreId) await restoreSection(run);
            if (timed) await runTimer(run, saved);
            else await runAnswers(run, saved);
            record(run, '本次任务结束', 'ok');
        } catch (error) {
            if (signal.aborted) {
                panel.dataset.state = 'stopped';
                countdown.textContent = run.stopReason || '已停止';
            } else {
                panel.dataset.state = 'error';
                countdown.textContent = error.message;
                run.errors++;
                record(run, error.message, 'error');
                console.error('Welearn助手运行中断', error);
            }
        } finally {
            cleanup();
            if (!run.leaving) clearCheckpoint();
            if (signal.aborted && !run.leaving) record(run, run.stopReason || '已手动停止');
            activeRun = null;
            timerProgress.hidden = true;
            panel.querySelector('#wlSkipMinutes').disabled = false;
            if (timed && !panel.querySelector('#wlTimerOptions').hidden) settingsButton.click();
            answerButton.disabled = false;
            answerLabel.textContent = autoNextEnabled ? '连续答题' : '仅答本页';
            loopLabel.textContent = '定时挂机';
            loopButton.className = 'welearn-button welearn-loop-button';
            if (panel.dataset.state === 'running') panel.dataset.state = 'ready';
        }
    }

    const resume = restoreNavigation();
    const panel = createIntegratedUI();
    document.body.appendChild(panel);
    const answerButton = panel.querySelector('#autoAnswerButton');
    const loopButton = panel.querySelector('#autoLoopButton');
    const answerLabel = answerButton.querySelector('span');
    const loopLabel = loopButton.querySelector('span');
    const countdown = panel.querySelector('#countdownDisplay');
    const timerProgress = panel.querySelector('#wlTimerProgress');
    panel.querySelector('#wlHistory').ontoggle = () => showLog(lastLog);
    setupPanelPosition(panel);

    // 只观察面板所在层级，复用原面板及事件处理器。
    const panelObserver = new MutationObserver(() => {
        if (!panel.isConnected && document?.body) document.body.appendChild(panel);
    });
    panelObserver.observe(document.body, { childList: true });
    if (cid) watchSectionChanges();
    if (resume) startRun(resume.timed === true, resume);
})();
