import './style.css';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';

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
    documentName: document.querySelector('#document-name'),
    pageNumber: document.querySelector('#page-number'),
    pageCount: document.querySelector('#page-count'),
    previous: document.querySelector('#previous-page'),
    next: document.querySelector('#next-page'),
    zoomIn: document.querySelector('#zoom-in'),
    zoomOut: document.querySelector('#zoom-out'),
    zoomLevel: document.querySelector('#zoom-level'),
    spreadToggle: document.querySelector('#spread-toggle'),
};

const canvases = [elements.canvas, elements.secondaryCanvas];
let pdfDocument = null;
let currentPage = 1;
let spreadMode = false;
let zoom = null;
let currentScale = 1;
let renderTasks = [];
let loadSequence = 0;
let renderSequence = 0;
let wheelZoomTimer = null;
let panStart = null;

function updatePageControls() {
    elements.pageNumber.value = String(currentPage);
    const step = spreadMode ? 2 : 1;
    elements.previous.disabled = !pdfDocument || currentPage <= 1;
    elements.next.disabled = !pdfDocument || currentPage + step > pdfDocument.numPages;
}

function setControlsEnabled(enabled) {
    elements.pageNumber.disabled = !enabled;
    elements.zoomIn.disabled = !enabled;
    elements.zoomOut.disabled = !enabled;
    elements.spreadToggle.disabled = !enabled || pdfDocument.numPages < 2;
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
    const tasks = pages.map((page, index) => {
        const canvas = canvases[index];
        const context = canvas.getContext('2d', { alpha: false });
        const viewport = page.getViewport({ scale });
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        canvas.hidden = false;
        return page.render({
            canvasContext: context,
            viewport,
            transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0],
        });
    });
    elements.secondaryCanvas.hidden = pages.length < 2;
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
    for (const canvas of canvases) canvas.hidden = true;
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
        zoom = null;
        elements.spreadToggle.setAttribute('aria-pressed', 'false');
        elements.pageCount.textContent = String(document.numPages);
        elements.documentName.textContent = name;
        elements.pageNumber.max = String(document.numPages);
        setControlsEnabled(true);
        await renderPage();
    } catch (error) {
        if (sequence !== loadSequence) return;
        elements.loading.hidden = true;
        for (const canvas of canvases) canvas.hidden = true;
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
    renderPage().catch(showRenderError);
});

for (const canvas of canvases) {
    canvas.addEventListener(
        'wheel',
        (event) => {
            if (!pdfDocument) return;
            event.preventDefault();

            let delta = event.deltaY;
            if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
            if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= elements.stage.clientHeight;

            zoom = Math.max(0.25, Math.min(4, (zoom ?? currentScale) * Math.exp(-delta * 0.0015)));
            elements.zoomLevel.textContent = `${Math.round(zoom * 100)}%`;
            clearTimeout(wheelZoomTimer);
            wheelZoomTimer = setTimeout(() => renderPage().catch(showRenderError), 70);
        },
        { passive: false },
    );

    canvas.addEventListener('pointerdown', (event) => {
        if (!pdfDocument || event.button !== 0) return;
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

let resizeTimer = null;
window.addEventListener('resize', () => {
    if (zoom !== null || !pdfDocument) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderPage().catch(showRenderError), 120);
});

openPdf({ url: new URL('/sample.pdf', window.location.origin).href }, 'Sample PDF');
