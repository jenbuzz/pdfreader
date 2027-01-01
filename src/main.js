import 'bootstrap/dist/css/bootstrap.min.css';
import '@fortawesome/fontawesome-free/css/all.min.css';
import './style.scss';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { TextLayerBuilder } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import { PDFDocument } from 'pdf-lib';

const PDFJS_ROOT = new URL('/pdfjs/', window.location.origin);
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const elements = {
    canvas: document.querySelector('#pdf-canvas'),
    secondaryCanvas: document.querySelector('#pdf-canvas-secondary'),
    stage: document.querySelector('#page-stage'),
    empty: document.querySelector('#empty-state'),
    loading: document.querySelector('#loading-state'),
    error: document.querySelector('#error-state'),
    fileInput: document.querySelector('#file-input'),
    savePdf: document.querySelector('#save-pdf'),
    documentName: document.querySelector('#document-name'),
    pageNumber: document.querySelector('#page-number'),
    pageCount: document.querySelector('#page-count'),
    previous: document.querySelector('#previous-page'),
    next: document.querySelector('#next-page'),
    zoomIn: document.querySelector('#zoom-in'),
    zoomOut: document.querySelector('#zoom-out'),
    zoomLevel: document.querySelector('#zoom-level'),
    rotateCounterclockwise: document.querySelector('#rotate-counterclockwise'),
    rotateClockwise: document.querySelector('#rotate-clockwise'),
    spreadToggle: document.querySelector('#spread-toggle'),
    panTool: document.querySelector('#pan-tool'),
    selectTool: document.querySelector('#select-tool'),
    drawTool: document.querySelector('#draw-tool'),
    textTool: document.querySelector('#text-tool'),
    annotationColor: document.querySelector('#annotation-color'),
    annotationWidth: document.querySelector('#annotation-width'),
    deleteAnnotation: document.querySelector('#delete-annotation'),
    undoAnnotation: document.querySelector('#undo-annotation'),
    redoAnnotation: document.querySelector('#redo-annotation'),
};

const canvases = [elements.canvas, elements.secondaryCanvas];
const layers = [document.querySelector('#annotation-layer'), document.querySelector('#annotation-layer-secondary')];
const sheets = [...document.querySelectorAll('.page-sheet')];
const textLayers = [...document.querySelectorAll('.pdf-text-layer')];
const pageView = document.querySelector('#page-view');
let pdfDocument = null;
let currentPage = 1;
let spreadMode = false;
let documentRotation = 0;
let zoom = null;
let currentScale = 1;
let renderTasks = [];
let loadSequence = 0;
let renderSequence = 0;
let wheelZoomTimer = null;
let panStart = null;
let activeTool = 'pan';
let annotationPages = {};
let annotationKey = null;
let selectedAnnotation = null;
let undoStack = [];
let redoStack = [];
let activeStroke = null;
let activeAnnotationDrag = null;
let textEditor = null;
let selectionStartedOnText = false;
const svgNamespace = 'http://www.w3.org/2000/svg';

function saveAnnotations() {
    if (!annotationKey) return;
    try { localStorage.setItem(annotationKey, JSON.stringify(annotationPages)); } catch { /* Storage can be unavailable or full. */ }
}

function updateAnnotationControls() {
    elements.panTool.setAttribute('aria-pressed', String(activeTool === 'pan'));
    elements.selectTool.setAttribute('aria-pressed', String(activeTool === 'select'));
    elements.drawTool.setAttribute('aria-pressed', String(activeTool === 'draw'));
    elements.textTool.setAttribute('aria-pressed', String(activeTool === 'text'));
    elements.deleteAnnotation.disabled = !selectedAnnotation;
    elements.undoAnnotation.disabled = undoStack.length === 0;
    elements.redoAnnotation.disabled = redoStack.length === 0;
    layers.forEach((layer) => layer.classList.toggle('is-drawing', activeTool === 'draw'));
    layers.forEach((layer) => layer.classList.add('is-interactive'));
    textLayers.forEach((layer) => layer.classList.toggle('is-selectable', activeTool === 'select'));
}

async function savePdf() {
    if (!pdfDocument) return;
    if (textEditor) textEditor.input.blur();
    const button = elements.savePdf;
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
        const output = await PDFDocument.create();
        for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
            const page = await pdfDocument.getPage(pageNumber);
            const viewport = page.getViewport({ scale: 2, rotation: page.rotate + documentRotation });
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            const context = canvas.getContext('2d');
            await page.render({ canvasContext: context, viewport }).promise;

            const rotation = documentRotation;
            for (const annotation of annotationPages[pageNumber] ?? []) {
                context.save();
                context.strokeStyle = annotation.color;
                context.fillStyle = annotation.color;
                if (annotation.type === 'path') {
                    context.beginPath();
                    annotation.points.forEach((originalPoint, index) => {
                        const point = rotatePoint(originalPoint, rotation);
                        const x = point.x * viewport.width;
                        const y = point.y * viewport.height;
                        if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
                    });
                    context.lineWidth = annotation.width * viewport.width / 800;
                    context.lineCap = 'round';
                    context.lineJoin = 'round';
                    context.stroke();
                } else {
                    context.font = `${annotation.size * viewport.width / 800}px sans-serif`;
                    context.textBaseline = 'alphabetic';
                    const point = rotatePoint(annotation, rotation);
                    context.fillText(annotation.text, point.x * viewport.width, point.y * viewport.height);
                }
                context.restore();
            }

            const image = await output.embedPng(canvas.toDataURL('image/png'));
            const pdfPage = output.addPage([viewport.width / 2, viewport.height / 2]);
            pdfPage.drawImage(image, { x: 0, y: 0, width: viewport.width / 2, height: viewport.height / 2 });
            canvas.width = 0;
            canvas.height = 0;
        }
        const bytes = await output.save();
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `${(elements.documentName.textContent || 'document').replace(/\.pdf$/i, '')}-annotated.pdf`;
        link.click();
        URL.revokeObjectURL(url);
    } catch (error) {
        elements.error.textContent = `Could not save this PDF: ${error.message}`;
        elements.error.hidden = false;
    } finally {
        button.disabled = !pdfDocument;
        button.textContent = 'Save';
    }
}

function currentAnnotations(pageNumber) {
    return annotationPages[pageNumber] ?? (annotationPages[pageNumber] = []);
}

function rotatePoint(point, degrees) {
    switch (((degrees % 360) + 360) % 360) {
        case 90: return { x: 1 - point.y, y: point.x };
        case 180: return { x: 1 - point.x, y: 1 - point.y };
        case 270: return { x: point.y, y: 1 - point.x };
        default: return point;
    }
}

function renderAnnotations(index, pageNumber, viewport) {
    const layer = layers[index];
    layer.setAttribute('viewBox', `0 0 ${viewport.width} ${viewport.height}`);
    layer.setAttribute('width', viewport.width);
    layer.setAttribute('height', viewport.height);
    layer.replaceChildren();
    const rotation = documentRotation;
    for (const annotation of currentAnnotations(pageNumber)) {
        const node = document.createElementNS(svgNamespace, annotation.type === 'path' ? 'path' : 'text');
        node.dataset.annotationId = annotation.id;
        if (annotation.type === 'path') {
            node.setAttribute('d', annotation.points.map((point, pointIndex) => {
                const rotated = rotatePoint(point, rotation);
                return `${pointIndex ? 'L' : 'M'} ${rotated.x * viewport.width} ${rotated.y * viewport.height}`;
            }).join(' '));
            node.setAttribute('fill', 'none');
            node.setAttribute('stroke', annotation.color);
            node.setAttribute('stroke-width', String(annotation.width * viewport.width / 800));
            node.setAttribute('stroke-linecap', 'round');
            node.setAttribute('stroke-linejoin', 'round');
        } else {
            const point = rotatePoint(annotation, rotation);
            node.setAttribute('x', String(point.x * viewport.width));
            node.setAttribute('y', String(point.y * viewport.height));
            node.setAttribute('fill', annotation.color);
            node.setAttribute('font-size', String(annotation.size * viewport.width / 800));
            node.textContent = annotation.text;
        }
        node.classList.toggle('is-selected', annotation.id === selectedAnnotation);
        layer.append(node);
    }
}

function snapshotAnnotations() {
    undoStack.push(JSON.stringify(annotationPages));
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
    saveAnnotations();
    updateAnnotationControls();
}

function applyHistory(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(annotationPages));
    annotationPages = JSON.parse(from.pop());
    selectedAnnotation = null;
    saveAnnotations();
    renderPage().catch(showRenderError);
    updateAnnotationControls();
}

function setTool(tool) {
    activeTool = tool;
    updateAnnotationControls();
}

function eventPoint(event, layer) {
    const box = layer.getBoundingClientRect();
    const displayedPoint = {
        x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
        y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)),
    };
    return rotatePoint(displayedPoint, -documentRotation);
}

function beginTextEdit(index, pageNumber, point, annotation = null) {
    textEditor?.input.remove();
    if (!annotation) {
        selectedAnnotation = null;
        updateAnnotationControls();
    }
    const layer = layers[index];
    const viewport = layer.viewBox.baseVal;
    const value = annotation?.text ?? '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'inline-text-editor';
    input.value = value;
    input.placeholder = 'Type text…';
    input.setAttribute('aria-label', 'Annotation text');
    const x = annotation?.x ?? point.x;
    const y = annotation?.y ?? point.y;
    const size = annotation?.size ?? Number(elements.annotationWidth.value) * 7;
    const displayPoint = rotatePoint({ x, y }, documentRotation);
    const fontSize = size * viewport.width / 800;
    const left = Math.min(displayPoint.x * viewport.width, viewport.width - 4);
    const baseline = Math.max(fontSize, Math.min(displayPoint.y * viewport.height, viewport.height - fontSize * 0.15));
    input.style.left = `${left}px`;
    input.style.top = `${baseline}px`;
    input.style.maxWidth = `${Math.max(0, viewport.width - left - 4)}px`;
    input.style.minWidth = `${Math.min(100, Math.max(0, viewport.width - left - 4))}px`;
    input.style.fontSize = `${fontSize}px`;
    input.style.color = annotation?.color ?? elements.annotationColor.value;
    layer.parentElement.append(input);
    textEditor = { input, index, pageNumber, annotation, original: value, point: { x, y }, size };
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit) => {
        if (finished) return;
        finished = true;
        const editor = textEditor;
        textEditor = null;
        input.remove();
        if (!commit || !editor) return;
        const text = input.value.trim();
        if (editor.annotation) {
            if (!text || text === editor.original) return;
            snapshotAnnotations();
            editor.annotation.text = text;
        } else {
            if (!text) return;
            snapshotAnnotations();
            const created = {
                id: crypto.randomUUID(), type: 'text', text,
                x: editor.point.x, y: editor.point.y,
                color: elements.annotationColor.value, size: editor.size,
            };
            currentAnnotations(editor.pageNumber).push(created);
            selectedAnnotation = created.id;
            setTool('pan');
        }
        saveAnnotations();
        redrawVisibleAnnotations();
        updateAnnotationControls();
    };
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        if (event.key === 'Escape') { event.preventDefault(); finish(false); }
        event.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
}

pageView.addEventListener('pointerdown', (event) => {
    if (!pdfDocument || activeTool !== 'text' || event.button !== 0) return;
    if (event.target.closest('.inline-text-editor') || event.target.closest('[data-annotation-id]')) return;
    const sheet = event.target.closest('.page-sheet');
    const index = sheets.indexOf(sheet);
    if (index < 0 || sheet.hidden) return;
    beginTextEdit(index, currentPage + index, eventPoint(event, sheet));
    event.preventDefault();
    event.stopPropagation();
}, true);

function redrawVisibleAnnotations() {
    const visiblePages = [currentPage, ...(spreadMode && currentPage < pdfDocument.numPages ? [currentPage + 1] : [])];
    visiblePages.forEach((pageNumber, index) => {
        if (pdfDocument) {
            pdfDocument.getPage(pageNumber).then((page) => {
                if (pageNumber === currentPage + index) renderAnnotations(index, pageNumber, page.getViewport({ scale: currentScale, rotation: page.rotate + documentRotation }));
            });
        }
    });
}

function isPdfTextHit(event) {
    const target = event.target instanceof Element ? event.target : null;
    const span = target?.closest('.pdf-text-layer.is-selectable .textLayer span');
    if (!span) return false;
    const range = document.createRange();
    range.selectNodeContents(span);
    return [...range.getClientRects()].some((rect) => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
}

elements.stage.addEventListener('pointerdown', (event) => {
    if (activeTool !== 'select' || event.button !== 0) return;
    if (!isPdfTextHit(event)) event.preventDefault();
}, true);

elements.stage.addEventListener('mousedown', (event) => {
    if (activeTool !== 'select' || event.button !== 0) return;
    selectionStartedOnText = isPdfTextHit(event);
    if (!selectionStartedOnText) event.preventDefault();
}, true);
document.addEventListener('selectstart', (event) => {
    if (activeTool === 'select' && !selectionStartedOnText) event.preventDefault();
}, true);
elements.stage.addEventListener('mouseup', () => { selectionStartedOnText = false; }, true);
elements.stage.addEventListener('dblclick', (event) => {
    if (activeTool !== 'select') return;
    if (isPdfTextHit(event)) return;
    event.preventDefault();
    document.getSelection()?.removeAllRanges();
}, true);

function updatePageControls() {
    elements.pageNumber.value = String(currentPage);
    const step = spreadMode ? 2 : 1;
    elements.previous.disabled = !pdfDocument || currentPage <= 1;
    elements.next.disabled = !pdfDocument || currentPage + step > pdfDocument.numPages;
}

function setControlsEnabled(enabled) {
    elements.savePdf.disabled = !enabled;
    elements.pageNumber.disabled = !enabled;
    elements.zoomIn.disabled = !enabled;
    elements.zoomOut.disabled = !enabled;
    elements.spreadToggle.disabled = !enabled || !pdfDocument || pdfDocument.numPages < 2;
    elements.rotateCounterclockwise.disabled = !enabled || spreadMode;
    elements.rotateClockwise.disabled = !enabled || spreadMode;
    [
        elements.panTool,
        elements.selectTool,
        elements.drawTool,
        elements.textTool,
        elements.annotationColor,
        elements.annotationWidth,
    ].forEach((control) => { control.disabled = !enabled; });
    updatePageControls();
}

function fitScale(pages) {
    const viewports = pages.map((page) => page.getViewport({ scale: 1 }));
    const totalWidth = viewports.reduce((sum, viewport) => sum + viewport.width, 0) + (pages.length - 1) * 16;
    const totalHeight = Math.max(...viewports.map((viewport) => viewport.height));
    const availableWidth = Math.max(100, elements.stage.clientWidth - 64);
    const availableHeight = Math.max(100, elements.stage.clientHeight - 48);
    return Math.min(availableWidth / totalWidth, availableHeight / totalHeight, 2.5);
}

async function renderPage() {
    if (!pdfDocument) return;

    const sequence = ++renderSequence;
    for (const task of renderTasks) task.cancel();
    renderTasks = [];

    const pageNumbers = [currentPage];
    if (spreadMode && currentPage < pdfDocument.numPages) pageNumbers.push(currentPage + 1);
    const pages = await Promise.all(pageNumbers.map((pageNumber) => pdfDocument.getPage(pageNumber)));
    if (sequence !== renderSequence) return;

    const scale = zoom ?? fitScale(pages);
    currentScale = scale;
    const outputScale = Math.min(window.devicePixelRatio || 1, 2);
    const textLayerTasks = [];
    const tasks = pages.map((page, index) => {
        const canvas = canvases[index];
        const context = canvas.getContext('2d', { alpha: false });
        const viewport = page.getViewport({ scale, rotation: page.rotate + documentRotation });
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        sheets[index].style.width = `${Math.floor(viewport.width)}px`;
        sheets[index].style.height = `${Math.floor(viewport.height)}px`;
        sheets[index].hidden = false;
        renderAnnotations(index, pageNumbers[index], viewport);
        const textLayer = textLayers[index];
        textLayer.replaceChildren();
        textLayer.style.width = `${Math.floor(viewport.width)}px`;
        textLayer.style.height = `${Math.floor(viewport.height)}px`;
        const textLayerBuilder = new TextLayerBuilder({ pdfPage: page });
        textLayerBuilder.div.style.setProperty('--total-scale-factor', String(viewport.scale));
        textLayer.append(textLayerBuilder.div);
        textLayerTasks.push(textLayerBuilder.render({ viewport }));
        canvas.hidden = false;
        return page.render({
            canvasContext: context,
            viewport,
            transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0],
        });
    });
    elements.secondaryCanvas.hidden = pages.length < 2;
    sheets[1].hidden = pages.length < 2;
    elements.empty.hidden = true;
    elements.loading.hidden = true;
    elements.error.hidden = true;
    elements.zoomLevel.textContent = `${Math.round(scale * 100)}%`;
    updatePageControls();
    renderTasks = tasks;

    try {
        await Promise.all(
            tasks.map((task) =>
                task.promise.catch((error) => {
                    if (error?.name !== 'RenderingCancelledException') throw error;
                }),
            ),
        );
        await Promise.all(textLayerTasks);
    } finally {
        if (sequence === renderSequence) renderTasks = [];
    }
}

async function openPdf(source, name) {
    const sequence = ++loadSequence;
    renderSequence += 1;
    for (const task of renderTasks) task.cancel();
    renderTasks = [];
    elements.error.hidden = true;
    elements.empty.hidden = true;
    selectedAnnotation = null;
    undoStack = [];
    redoStack = [];
    updateAnnotationControls();
    for (const canvas of canvases) canvas.hidden = true;
    sheets.forEach((sheet) => { sheet.hidden = true; });
    elements.loading.hidden = false;

    try {
        const loadingTask = pdfjsLib.getDocument({
            ...source,
            cMapUrl: new URL('web/cmaps/', PDFJS_ROOT).href,
            cMapPacked: true,
            standardFontDataUrl: new URL('web/standard_fonts/', PDFJS_ROOT).href,
            wasmUrl: new URL('web/wasm/', PDFJS_ROOT).href,
        });
        const document = await loadingTask.promise;
        if (sequence !== loadSequence) {
            await document.destroy();
            return;
        }

        pdfDocument = document;
        currentPage = 1;
        spreadMode = false;
        documentRotation = 0;
        zoom = null;
        elements.spreadToggle.setAttribute('aria-pressed', 'false');
        elements.pageCount.textContent = String(document.numPages);
        elements.documentName.textContent = name;
        annotationKey = `pdfreader-annotations-${document.fingerprints?.[0] ?? name}`;
        try { annotationPages = JSON.parse(localStorage.getItem(annotationKey) ?? '{}'); } catch { annotationPages = {}; }
        undoStack = [];
        redoStack = [];
        selectedAnnotation = null;
        updateAnnotationControls();
        elements.pageNumber.max = String(document.numPages);
        setControlsEnabled(true);
        await renderPage();
    } catch (error) {
        if (sequence !== loadSequence) return;
        elements.loading.hidden = true;
        for (const canvas of canvases) canvas.hidden = true;
        sheets.forEach((sheet) => { sheet.hidden = true; });
        elements.error.textContent = `Could not open this PDF: ${error.message}`;
        elements.error.hidden = false;
        setControlsEnabled(false);
    }
}

function goToPage(value) {
    if (!pdfDocument) return;
    const requestedPage = Math.max(1, Math.min(pdfDocument.numPages, Number(value) || 1));
    currentPage = spreadMode ? Math.floor((requestedPage - 1) / 2) * 2 + 1 : requestedPage;
    renderPage().catch(showRenderError);
}

function showRenderError(error) {
    elements.error.textContent = `Could not render this page: ${error.message}`;
    elements.error.hidden = false;
}

elements.previous.addEventListener('click', () => goToPage(currentPage - (spreadMode ? 2 : 1)));
elements.next.addEventListener('click', () => goToPage(currentPage + (spreadMode ? 2 : 1)));
elements.pageNumber.addEventListener('change', () => goToPage(elements.pageNumber.value));
elements.pageNumber.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
        goToPage(elements.pageNumber.value);
        elements.pageNumber.blur();
    }
});

elements.zoomIn.addEventListener('click', () => {
    zoom = Math.min(currentScale * 1.2, 4);
    renderPage().catch(showRenderError);
});
elements.zoomOut.addEventListener('click', () => {
    zoom = Math.max(currentScale / 1.2, 0.25);
    renderPage().catch(showRenderError);
});

elements.spreadToggle.addEventListener('click', () => {
    if (!pdfDocument || pdfDocument.numPages < 2) return;
    spreadMode = !spreadMode;
    if (spreadMode && currentPage % 2 === 0) currentPage -= 1;
    elements.spreadToggle.setAttribute('aria-pressed', String(spreadMode));
    elements.rotateCounterclockwise.disabled = spreadMode;
    elements.rotateClockwise.disabled = spreadMode;
    renderPage().catch(showRenderError);
});

function rotateCurrentPage(degrees) {
    if (!pdfDocument) return;
    if (spreadMode) {
        spreadMode = false;
        elements.spreadToggle.setAttribute('aria-pressed', 'false');
    }
    documentRotation = ((documentRotation + degrees) % 360 + 360) % 360;
    elements.rotateCounterclockwise.disabled = false;
    elements.rotateClockwise.disabled = false;
    renderPage().catch(showRenderError);
}

elements.rotateCounterclockwise.addEventListener('click', () => rotateCurrentPage(-90));
elements.rotateClockwise.addEventListener('click', () => rotateCurrentPage(90));

for (const canvas of canvases) {
    canvas.addEventListener('pointerdown', (event) => {
        const index = canvases.indexOf(canvas);
        if (!pdfDocument || event.button !== 0 || activeTool !== 'text') return;
        beginTextEdit(index, currentPage + index, eventPoint(event, canvas));
        event.preventDefault();
    });
    canvas.addEventListener('pointerdown', (event) => {
        if (!pdfDocument || event.button !== 0 || activeTool !== 'pan') return;
        panStart = {
            canvas,
            x: event.clientX,
            y: event.clientY,
            scrollLeft: elements.stage.scrollLeft,
            scrollTop: elements.stage.scrollTop,
        };
        canvas.setPointerCapture(event.pointerId);
        canvas.classList.add('is-panning');
        event.preventDefault();
    });

    canvas.addEventListener('pointermove', (event) => {
        if (!panStart) return;
        elements.stage.scrollLeft = panStart.scrollLeft - (event.clientX - panStart.x);
        elements.stage.scrollTop = panStart.scrollTop - (event.clientY - panStart.y);
        event.preventDefault();
    });

    const stopPanning = (event) => {
        if (!panStart) return;
        const activeCanvas = panStart.canvas;
        panStart = null;
        activeCanvas.classList.remove('is-panning');
        if (activeCanvas.hasPointerCapture(event.pointerId)) {
            activeCanvas.releasePointerCapture(event.pointerId);
        }
    };
    canvas.addEventListener('pointerup', stopPanning);
    canvas.addEventListener('pointercancel', stopPanning);
}

elements.stage.addEventListener('wheel', (event) => {
    if (!pdfDocument) return;
    event.preventDefault();

    let delta = event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= elements.stage.clientHeight;

    zoom = Math.max(0.25, Math.min(4, (zoom ?? currentScale) * Math.exp(-delta * 0.0015)));
    elements.zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
    clearTimeout(wheelZoomTimer);
    wheelZoomTimer = setTimeout(() => renderPage().catch(showRenderError), 70);
}, { passive: false });

layers.forEach((layer, index) => {
    layer.addEventListener('pointerdown', (event) => {
        if (!pdfDocument || event.button !== 0 || !layer.closest('.page-sheet') || layer.closest('.page-sheet').hidden) return;
        const pageNumber = currentPage + index;
        const hit = event.target.closest('[data-annotation-id]');
        if (hit && activeTool !== 'draw') {
            if (activeTool === 'pan' && selectedAnnotation === hit.dataset.annotationId) {
                const annotation = currentAnnotations(pageNumber).find((item) => item.id === selectedAnnotation);
                if (!annotation) return;
                snapshotAnnotations();
                activeAnnotationDrag = { annotation, start: eventPoint(event, layer), original: JSON.parse(JSON.stringify(annotation)) };
                layer.setPointerCapture(event.pointerId);
                event.preventDefault();
                return;
            }
            selectedAnnotation = hit.dataset.annotationId;
            redrawVisibleAnnotations();
            updateAnnotationControls();
            return;
        }
        if (activeTool === 'pan') {
            panStart = { canvas: canvases[index], layer, x: event.clientX, y: event.clientY, scrollLeft: elements.stage.scrollLeft, scrollTop: elements.stage.scrollTop };
            layer.setPointerCapture(event.pointerId);
            canvases[index].classList.add('is-panning');
            event.preventDefault();
            return;
        }
        if (activeTool === 'text') {
            beginTextEdit(index, pageNumber, eventPoint(event, layer));
            return;
        }
        if (activeTool !== 'draw') return;
        snapshotAnnotations();
        const point = eventPoint(event, layer);
        activeStroke = { id: crypto.randomUUID(), type: 'path', points: [point], color: elements.annotationColor.value, width: Number(elements.annotationWidth.value) };
        currentAnnotations(pageNumber).push(activeStroke);
        layer.setPointerCapture(event.pointerId);
        const viewport = layer.viewBox.baseVal;
        renderAnnotations(index, pageNumber, { width: viewport.width, height: viewport.height });
    });
    layer.addEventListener('dblclick', (event) => {
        const hit = event.target.closest('[data-annotation-id]');
        if (!hit) return;
        const annotation = currentAnnotations(currentPage + index).find((item) => item.id === hit.dataset.annotationId);
        if (annotation?.type === 'text') {
            event.preventDefault();
            beginTextEdit(index, currentPage + index, { x: annotation.x, y: annotation.y }, annotation);
        }
    });
    layer.addEventListener('pointermove', (event) => {
        if (panStart?.layer === layer) {
            elements.stage.scrollLeft = panStart.scrollLeft - (event.clientX - panStart.x);
            elements.stage.scrollTop = panStart.scrollTop - (event.clientY - panStart.y);
            event.preventDefault();
            return;
        }
        if (activeAnnotationDrag && layer.hasPointerCapture(event.pointerId)) {
            const point = eventPoint(event, layer);
            let dx = point.x - activeAnnotationDrag.start.x;
            let dy = point.y - activeAnnotationDrag.start.y;
            if (activeAnnotationDrag.annotation.type === 'path') {
                const xs = activeAnnotationDrag.original.points.map((item) => item.x);
                const ys = activeAnnotationDrag.original.points.map((item) => item.y);
                dx = Math.max(-Math.min(...xs), Math.min(1 - Math.max(...xs), dx));
                dy = Math.max(-Math.min(...ys), Math.min(1 - Math.max(...ys), dy));
                activeAnnotationDrag.annotation.points = activeAnnotationDrag.original.points.map((item) => ({ x: item.x + dx, y: item.y + dy }));
            } else {
                dx = Math.max(-activeAnnotationDrag.original.x, Math.min(1 - activeAnnotationDrag.original.x, dx));
                dy = Math.max(-activeAnnotationDrag.original.y, Math.min(1 - activeAnnotationDrag.original.y, dy));
                activeAnnotationDrag.annotation.x = activeAnnotationDrag.original.x + dx;
                activeAnnotationDrag.annotation.y = activeAnnotationDrag.original.y + dy;
            }
            const viewport = layer.viewBox.baseVal;
            renderAnnotations(index, currentPage + index, { width: viewport.width, height: viewport.height });
            return;
        }
        if (!activeStroke || !layer.hasPointerCapture(event.pointerId)) return;
        activeStroke.points.push(eventPoint(event, layer));
        const viewport = layer.viewBox.baseVal;
        renderAnnotations(index, currentPage + index, { width: viewport.width, height: viewport.height });
    });
    const finishStroke = (event) => {
        if (panStart?.layer === layer) {
            panStart.canvas.classList.remove('is-panning');
            panStart = null;
            if (layer.hasPointerCapture(event.pointerId)) layer.releasePointerCapture(event.pointerId);
            return;
        }
        if (activeAnnotationDrag) {
            activeAnnotationDrag = null;
            if (layer.hasPointerCapture(event.pointerId)) layer.releasePointerCapture(event.pointerId);
            saveAnnotations();
            return;
        }
        if (!activeStroke) return;
        activeStroke = null;
        if (layer.hasPointerCapture(event.pointerId)) layer.releasePointerCapture(event.pointerId);
        saveAnnotations();
    };
    layer.addEventListener('pointerup', finishStroke);
    layer.addEventListener('pointercancel', finishStroke);
});

elements.panTool.addEventListener('click', () => setTool('pan'));
elements.selectTool.addEventListener('click', () => setTool('select'));
elements.drawTool.addEventListener('click', () => setTool('draw'));
elements.textTool.addEventListener('click', () => setTool('text'));
elements.deleteAnnotation.addEventListener('click', () => {
    if (!selectedAnnotation) return;
    snapshotAnnotations();
    for (const page of Object.values(annotationPages)) {
        const position = page.findIndex((annotation) => annotation.id === selectedAnnotation);
        if (position >= 0) page.splice(position, 1);
    }
    selectedAnnotation = null;
    saveAnnotations();
    redrawVisibleAnnotations();
    updateAnnotationControls();
});
elements.undoAnnotation.addEventListener('click', () => applyHistory(undoStack, redoStack));
elements.redoAnnotation.addEventListener('click', () => applyHistory(redoStack, undoStack));
window.addEventListener('keydown', (event) => {
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedAnnotation && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
        elements.deleteAnnotation.click();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        (event.shiftKey ? elements.redoAnnotation : elements.undoAnnotation).click();
    }
});

elements.fileInput.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    file.arrayBuffer()
        .then((data) => {
            return openPdf({ data: new Uint8Array(data) }, file.name);
        })
        .catch(showRenderError);
    event.target.value = '';
});
elements.savePdf.addEventListener('click', savePdf);

let resizeTimer = null;
window.addEventListener('resize', () => {
    if (zoom !== null || !pdfDocument) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderPage().catch(showRenderError), 120);
});

openPdf({ url: new URL('/sample.pdf', window.location.origin).href }, 'Sample PDF');
